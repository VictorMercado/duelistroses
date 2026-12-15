import { useMemo, useRef } from "react";
import { useFrame } from "@react-three/fiber";
import {
  AdditiveBlending,
  CanvasTexture,
  Mesh,
  MeshBasicMaterial,
  PlaneGeometry,
  RingGeometry,
  SphereGeometry,
} from "three";
import { playSfx } from "@/game/sfx";
import type { GameEvent, GameView } from "@/net/protocol";
import { clamp01, easeIn, easeOut, useEffectQueue } from "../effectQueue";
import type { EffectProps } from "./types";

/*
 * Jigen (Horn Imp, Mystery Hand, Bat): a jagged violet dimensional crack
 * rips open beneath the adjacent target and pulls it through, then tears
 * open at the enemy summoning square where it emerges.
 */

const PLANE = new PlaneGeometry(1, 1);
const RING = new RingGeometry(0.32, 0.42, 36);
const SPARK = new SphereGeometry(1, 6, 5);

const OPEN = 0.28;
const HOLD = 0.56;
const SHUT = 0.36;
const EXIT_AT = 0.45;
const SPARKS = 10;

const reducedMotion = () => window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;

let cachedCrack: CanvasTexture | null = null;
function crackTexture(): CanvasTexture {
  if (cachedCrack) return cachedCrack;
  const c = document.createElement("canvas");
  c.width = c.height = 256;
  const g = c.getContext("2d")!;
  g.clearRect(0, 0, 256, 256);

  // Outer violet dimensional glow
  const glow = g.createRadialGradient(128, 128, 6, 128, 128, 118);
  glow.addColorStop(0, "rgba(215, 130, 255, 0.95)");
  glow.addColorStop(0.38, "rgba(130, 40, 235, 0.55)");
  glow.addColorStop(0.72, "rgba(70, 12, 140, 0.18)");
  glow.addColorStop(1, "rgba(40, 0, 90, 0)");
  g.fillStyle = glow;
  g.fillRect(0, 0, 256, 256);

  // Jagged violet tear polygon
  const pts: [number, number][] = [
    [22, 168], [62, 138], [86, 146], [116, 112], [148, 122],
    [186, 94], [234, 84], [196, 114], [164, 108], [134, 144],
    [102, 134], [68, 162],
  ];
  g.beginPath();
  g.moveTo(pts[0][0], pts[0][1]);
  for (let i = 1; i < pts.length; i++) g.lineTo(pts[i][0], pts[i][1]);
  g.closePath();
  g.fillStyle = "rgba(180, 90, 255, 0.95)";
  g.fill();

  // Bright white-lavender core seam
  g.strokeStyle = "#f6e5ff";
  g.lineWidth = 4;
  g.lineJoin = "miter";
  g.beginPath();
  g.moveTo(28, 164);
  g.lineTo(74, 142);
  g.lineTo(118, 128);
  g.lineTo(164, 114);
  g.lineTo(226, 88);
  g.stroke();

  // Hairline side fractures
  g.strokeStyle = "rgba(225, 165, 255, 0.85)";
  g.lineWidth = 2;
  const forks: [number, number, number, number][] = [
    [74, 142, 58, 106],
    [118, 128, 108, 78],
    [134, 144, 154, 184],
    [164, 114, 188, 148],
    [96, 138, 86, 182],
  ];
  for (const [x1, y1, x2, y2] of forks) {
    g.beginPath();
    g.moveTo(x1, y1);
    g.lineTo((x1 + x2) / 2 + 6, (y1 + y2) / 2 - 4);
    g.lineTo(x2, y2);
    g.stroke();
  }

  cachedCrack = new CanvasTexture(c);
  return cachedCrack;
}

interface Tear { x: number; y: number; at: number; pull: boolean; }
interface CrackEvent { key: string; tears: Tear[]; end: number; }

function make(events: GameEvent[], _view: GameView, prior: GameView | null, key: string): CrackEvent | null {
  const ab = events.find((e) => e.type === "ability" && e.op === "jigen");
  if (!ab) return null;
  const move = events.find((e) => e.type === "move");
  const tears: Tear[] = [];
  if (move) {
    const was = prior?.cards.find((c) => c.id === move.cardId);
    if (was && (was.x !== move.x || was.y !== move.y)) {
      tears.push({ x: was.x, y: was.y, at: 0, pull: true });
      tears.push({ x: move.x, y: move.y, at: EXIT_AT, pull: false });
    } else {
      tears.push({ x: move.x, y: move.y, at: 0, pull: true });
    }
  } else {
    tears.push({ x: ab.x, y: ab.y, at: 0, pull: true });
  }
  const lastAt = tears[tears.length - 1].at;
  return { key, tears, end: lastAt + OPEN + HOLD + SHUT + 0.1 };
}

function TearVisual({ tear, lift, clock, reduced }: { tear: Tear; lift: number; clock: { current: number }; reduced: boolean }) {
  const backing = useRef<Mesh>(null);
  const crack = useRef<Mesh>(null);
  const ringA = useRef<Mesh>(null);
  const ringB = useRef<Mesh>(null);
  const sparks = useRef<(Mesh | null)[]>([]);
  const tex = useMemo(() => crackTexture(), []);
  const seeds = useMemo(
    () => Array.from({ length: SPARKS }, (_, i) => ({
      angle: (i / SPARKS) * Math.PI * 2 + (i % 2 ? 0.2 : -0.15),
      delay: (i % 5) * 0.08,
      radius: 0.45 + (i % 3) * 0.14,
      height: 0.35 + (i % 4) * 0.14,
    })),
    [],
  );

  useFrame(() => {
    const t = clock.current - tear.at;
    if (reduced) {
      const k = clamp01(t / 0.65);
      const a = Math.sin(k * Math.PI);
      const on = t >= 0 && k < 1;
      if (crack.current) {
        crack.current.visible = on;
        crack.current.scale.set(1.15, 1.0, 1);
        (crack.current.material as MeshBasicMaterial).opacity = a * 0.9;
      }
      if (backing.current) {
        backing.current.visible = on;
        backing.current.scale.set(0.85, 0.5, 1);
        (backing.current.material as MeshBasicMaterial).opacity = a * 0.55;
      }
      return;
    }

    const open = easeOut(t / OPEN);
    const shut = easeIn((t - OPEN - HOLD) / SHUT);
    const size = open * (1 - shut);
    const on = t >= 0 && shut < 1;

    if (backing.current) {
      backing.current.visible = on;
      backing.current.scale.set(0.95 * size, 0.52 * size, 1);
      backing.current.rotation.z = -0.32;
      (backing.current.material as MeshBasicMaterial).opacity = 0.72 * size;
    }
    if (crack.current) {
      crack.current.visible = on;
      const jitter = 1 + 0.06 * Math.sin(t * 28);
      crack.current.scale.set(1.35 * open * (1 - shut * 0.8) * jitter, 1.15 * size, 1);
      (crack.current.material as MeshBasicMaterial).opacity = Math.min(1, size * 1.25);
    }
    if (ringA.current && ringB.current) {
      ringA.current.visible = ringB.current.visible = on;
      ringA.current.scale.setScalar(0.35 + 0.8 * size);
      ringA.current.rotation.z = t * (tear.pull ? -4.2 : 4.2);
      (ringA.current.material as MeshBasicMaterial).opacity = 0.7 * size;

      ringB.current.scale.setScalar(0.2 + 0.55 * size);
      ringB.current.rotation.z = t * (tear.pull ? 6.5 : -6.5);
      (ringB.current.material as MeshBasicMaterial).opacity = 0.55 * size;
    }

    sparks.current.forEach((m, i) => {
      if (!m) return;
      const s = seeds[i];
      const u = clamp01((t - 0.08 - s.delay) / 0.65);
      const show = on && t >= 0.08 + s.delay && u < 1;
      m.visible = show;
      if (!show) return;
      const p = tear.pull ? 1 - easeIn(u) : easeOut(u);
      const a = s.angle + u * (tear.pull ? 2.4 : -2.0);
      const r = s.radius * p;
      const z = s.height * (tear.pull ? p : Math.sin(u * Math.PI));
      m.position.set(Math.cos(a) * r, Math.sin(a) * r, 0.04 + z);
      m.scale.setScalar(0.035 + 0.025 * Math.sin(u * Math.PI));
      (m.material as MeshBasicMaterial).opacity = Math.sin(u * Math.PI) * 0.95;
    });
  });

  return (
    <group position={[tear.x, tear.y, lift + 0.12]}>
      <mesh ref={backing} geometry={PLANE} visible={false} raycast={() => null} renderOrder={10}>
        <meshBasicMaterial color="#19042e" transparent opacity={0} depthWrite={false} toneMapped={false} />
      </mesh>
      <mesh ref={crack} geometry={PLANE} visible={false} raycast={() => null} renderOrder={11} position={[0, 0, 0.01]}>
        <meshBasicMaterial map={tex} transparent opacity={0} depthWrite={false} blending={AdditiveBlending} toneMapped={false} />
      </mesh>
      <mesh ref={ringA} geometry={RING} visible={false} raycast={() => null} renderOrder={11} position={[0, 0, 0.015]}>
        <meshBasicMaterial color="#9c42ff" transparent opacity={0} depthWrite={false} blending={AdditiveBlending} toneMapped={false} />
      </mesh>
      <mesh ref={ringB} geometry={RING} visible={false} raycast={() => null} renderOrder={11} position={[0, 0, 0.02]}>
        <meshBasicMaterial color="#e0a8ff" transparent opacity={0} depthWrite={false} blending={AdditiveBlending} toneMapped={false} />
      </mesh>
      {seeds.map((_, i) => (
        <mesh key={i} ref={(m) => { sparks.current[i] = m; }} geometry={SPARK} visible={false} raycast={() => null} renderOrder={12}>
          <meshBasicMaterial color={i % 2 ? "#f0ccff" : "#a855ff"} transparent opacity={0} depthWrite={false} blending={AdditiveBlending} toneMapped={false} />
        </mesh>
      ))}
    </group>
  );
}

function CrackEffect({ item, liftAt, onDone }: { item: CrackEvent; liftAt: (x: number, y: number) => number; onDone: () => void }) {
  const clock = useRef(0);
  const done = useRef(false);
  const heard = useRef(false);
  const reduced = useMemo(() => reducedMotion(), []);
  const end = reduced ? 0.75 : item.end;

  useFrame((state, delta) => {
    if (done.current) return;
    if (!heard.current) {
      heard.current = true;
      playSfx("effect", 0.5);
    }
    clock.current += Math.min(delta, 0.05);
    if (clock.current >= end) {
      done.current = true;
      onDone();
      return;
    }
    state.invalidate();
  });

  return (
    <>
      {item.tears.map((tear, i) => (
        <TearVisual key={i} tear={tear} lift={liftAt(tear.x, tear.y)} clock={clock} reduced={reduced} />
      ))}
    </>
  );
}

/** Jagged violet dimensional crack for Horn Imp, Mystery Hand, and Bat. */
export default function JigenCrack({ liftAt }: EffectProps) {
  const [items, finish] = useEffectQueue(make);
  return <>{items.map((item) => <CrackEffect key={item.key} item={item} liftAt={liftAt} onDone={() => finish(item.key)} />)}</>;
}
