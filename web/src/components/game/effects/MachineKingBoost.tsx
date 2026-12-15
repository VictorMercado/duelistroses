import { useMemo, useRef } from "react";
import { useFrame } from "@react-three/fiber";
import { AdditiveBlending, CanvasTexture, DoubleSide, Mesh, MeshBasicMaterial, PlaneGeometry, RingGeometry, Shape, ShapeGeometry } from "three";
import { catalogCard } from "@/game/catalog";
import { playSfx } from "@/game/sfx";
import type { GameEvent, GameView } from "@/net/protocol";
import { clamp01, easeIn, easeOut, useEffectQueue } from "../effectQueue";
import type { EffectProps } from "./types";

/*
 * Machine King (514, op: "flipBoostMachines", emits "flipBoost"): when
 * flipped face-up, interlocking brass gears spin up on Machine King while
 * crackling cyan-gold bolts arc in from every other face-up Machine on the
 * field, finishing with a power-up surge on Machine King.
 */

const PLANE = new PlaneGeometry(1, 1);
const RING = new RingGeometry(0.4, 0.5, 40);
const CHEVRON = (() => {
  const s = new Shape();
  s.moveTo(-0.22, -0.06);
  s.lineTo(0, 0.12);
  s.lineTo(0.22, -0.06);
  s.lineTo(0.22, -0.13);
  s.lineTo(0, 0.05);
  s.lineTo(-0.22, -0.13);
  s.closePath();
  return new ShapeGeometry(s);
})();

const BOLT_SEGMENTS = 7;
const CHEVRONS = 3;

const reducedMotion = () => window.matchMedia?.("(prefers-reduced-motion: reduce)").matches ?? false;

let gearTex: CanvasTexture | null = null;
function getGearTexture(): CanvasTexture {
  if (gearTex) return gearTex;
  const c = document.createElement("canvas");
  c.width = 256;
  c.height = 256;
  const g = c.getContext("2d")!;
  g.clearRect(0, 0, 256, 256);
  g.translate(128, 128);

  const teeth = 10;
  const outer = 108;
  const inner = 84;
  g.fillStyle = "#f2b838";
  g.strokeStyle = "#fff1b8";
  g.lineWidth = 4;
  g.beginPath();
  for (let i = 0; i < teeth; i++) {
    const a0 = (i / teeth) * Math.PI * 2;
    const a1 = ((i + 0.35) / teeth) * Math.PI * 2;
    const a2 = ((i + 0.5) / teeth) * Math.PI * 2;
    const a3 = ((i + 0.85) / teeth) * Math.PI * 2;
    if (i === 0) g.moveTo(Math.cos(a0) * inner, Math.sin(a0) * inner);
    else g.lineTo(Math.cos(a0) * inner, Math.sin(a0) * inner);
    g.lineTo(Math.cos(a1) * outer, Math.sin(a1) * outer);
    g.lineTo(Math.cos(a2) * outer, Math.sin(a2) * outer);
    g.lineTo(Math.cos(a3) * inner, Math.sin(a3) * inner);
  }
  g.closePath();
  g.fill();
  g.stroke();

  // Inner hub cutout + spokes
  g.globalCompositeOperation = "destination-out";
  g.beginPath();
  g.arc(0, 0, 56, 0, Math.PI * 2);
  g.fill();
  g.globalCompositeOperation = "source-over";

  g.strokeStyle = "#ffd966";
  g.lineWidth = 12;
  for (let i = 0; i < 4; i++) {
    const a = (i * Math.PI) / 2;
    g.beginPath();
    g.moveTo(Math.cos(a) * 22, Math.sin(a) * 22);
    g.lineTo(Math.cos(a) * 62, Math.sin(a) * 62);
    g.stroke();
  }
  g.beginPath();
  g.arc(0, 0, 24, 0, Math.PI * 2);
  g.stroke();

  gearTex = new CanvasTexture(c);
  return gearTex;
}

interface Pt { x: number; y: number; }
interface MachineBoost {
  key: string;
  king: Pt;
  machines: Pt[];
  reduced: boolean;
  surgeAt: number;
  end: number;
}

function boostOf(events: GameEvent[], view: GameView, _prior: GameView | null, key: string): MachineBoost | null {
  const ev = events.find((e) => e.type === "flipBoost" || (e.type === "ability" && e.op === "flipBoostMachines"));
  if (!ev) return null;
  const king = { x: ev.x, y: ev.y };
  const machines = view.cards
    .filter((c) => !c.faceDown && c.id !== ev.cardId && c.num >= 0 && catalogCard(c.num)?.type === "machine")
    .map((c) => ({ x: c.x, y: c.y }));
  const reduced = reducedMotion();
  const surgeAt = reduced ? 0.25 : machines.length ? 0.65 : 0.45;
  return { key, king, machines, reduced, surgeAt, end: reduced ? 0.95 : surgeAt + 1.15 };
}

function ElectricBolt({ from, to, delay, liftAt, clock, reduced }: {
  from: Pt; to: Pt; delay: number; liftAt: (x: number, y: number) => number; clock: { current: number }; reduced: boolean;
}) {
  const segs = useRef<(Mesh | null)[]>([]);
  const spark = useRef<Mesh>(null);
  const dx = to.x - from.x;
  const dy = to.y - from.y;
  const len = Math.hypot(dx, dy) || 1;
  const nx = -dy / len;
  const ny = dx / len;
  const liftFrom = liftAt(from.x, from.y) + 0.24;
  const liftTo = liftAt(to.x, to.y) + 0.26;
  const jitters = useMemo(() => Array.from({ length: BOLT_SEGMENTS + 1 }, (_, i) => (i === 0 || i === BOLT_SEGMENTS ? 0 : (i % 2 === 0 ? 1 : -1) * 0.14)), []);

  useFrame(() => {
    const t = clock.current - delay;
    const dur = reduced ? 0.55 : 0.65;
    const k = clamp01(t / dur);

    if (spark.current) {
      const s = clamp01(t / 0.35);
      spark.current.visible = t >= 0 && s < 1;
      spark.current.scale.setScalar(0.35 + 0.75 * easeOut(s));
      (spark.current.material as MeshBasicMaterial).opacity = 0.9 * (1 - s);
    }

    const head = reduced ? 1 : easeOut(clamp01(t / 0.3));
    const fade = 1 - easeIn(clamp01((t - 0.3) / (dur - 0.3)));
    const flicker = reduced ? 1 : 0.75 + 0.25 * Math.sin(t * 70);

    for (let i = 0; i < BOLT_SEGMENTS; i++) {
      const seg = segs.current[i];
      if (!seg) continue;
      const f0 = (i / BOLT_SEGMENTS) * head;
      const f1 = ((i + 1) / BOLT_SEGMENTS) * head;
      seg.visible = t >= 0 && k < 1 && head > 0.02;
      if (!seg.visible) continue;
      const j0 = reduced ? 0 : jitters[i] * Math.sin(t * 48 + i * 2.1);
      const j1 = reduced ? 0 : jitters[i + 1] * Math.sin(t * 48 + (i + 1) * 2.1);
      const x0 = from.x + dx * f0 + nx * j0;
      const y0 = from.y + dy * f0 + ny * j0;
      const z0 = liftFrom + (liftTo - liftFrom) * f0 + 0.45 * 4 * f0 * (1 - f0);
      const x1 = from.x + dx * f1 + nx * j1;
      const y1 = from.y + dy * f1 + ny * j1;
      const z1 = liftFrom + (liftTo - liftFrom) * f1 + 0.45 * 4 * f1 * (1 - f1);
      const sx = x1 - x0;
      const sy = y1 - y0;
      const segLen = Math.hypot(sx, sy) || 0.01;
      seg.position.set((x0 + x1) / 2, (y0 + y1) / 2, (z0 + z1) / 2);
      seg.rotation.set(0, 0, Math.atan2(sy, sx));
      seg.scale.set(segLen * 1.08, i % 2 === 0 ? 0.075 : 0.055, 1);
      (seg.material as MeshBasicMaterial).opacity = 0.95 * fade * flicker;
    }
  });

  return (
    <>
      <mesh ref={spark} geometry={RING} position={[from.x, from.y, liftFrom]} visible={false} raycast={() => null} renderOrder={11}>
        <meshBasicMaterial color="#70f0ff" transparent opacity={0} depthWrite={false} blending={AdditiveBlending} toneMapped={false} />
      </mesh>
      {Array.from({ length: BOLT_SEGMENTS }, (_, i) => (
        <mesh key={i} ref={(m) => { segs.current[i] = m; }} geometry={PLANE} visible={false} raycast={() => null} renderOrder={12}>
          <meshBasicMaterial color={i % 2 === 0 ? "#8ef6ff" : "#ffe680"} transparent opacity={0} depthWrite={false} blending={AdditiveBlending} toneMapped={false} />
        </mesh>
      ))}
    </>
  );
}

function GearsAndSurge({ king, lift, surgeAt, clock, reduced }: {
  king: Pt; lift: number; surgeAt: number; clock: { current: number }; reduced: boolean;
}) {
  const gears = useRef<(Mesh | null)[]>([]);
  const ring = useRef<Mesh>(null);
  const chevrons = useRef<(Mesh | null)[]>([]);
  const tex = useMemo(() => getGearTexture(), []);

  // Three meshed gears: big center gear + two smaller satellite gears.
  const specs = useMemo(() => [
    { ox: 0, oy: 0, size: 0.92, dir: 1, z: 0.02 },
    { ox: 0.44, oy: 0.36, size: 0.52, dir: -1.6, z: 0.03 },
    { ox: -0.44, oy: -0.34, size: 0.46, dir: -1.8, z: 0.03 },
  ], []);

  useFrame(() => {
    const t = clock.current;
    const gearDur = reduced ? 0.85 : surgeAt + 0.85;
    const fadeIn = clamp01(t / 0.22);
    const fadeOut = 1 - easeIn(clamp01((t - (gearDur - 0.35)) / 0.35));
    const alpha = fadeIn * fadeOut;

    gears.current.forEach((m, i) => {
      if (!m) return;
      const sp = specs[i];
      m.visible = t < gearDur;
      const sc = sp.size * (reduced ? 1 : 0.7 + 0.35 * easeOut(fadeIn));
      m.scale.set(sc, sc, 1);
      m.rotation.z = reduced ? i * 0.4 : sp.dir * (t * 2.2 + t * t * 2.8);
      (m.material as MeshBasicMaterial).opacity = 0.88 * alpha;
    });

    const st = t - surgeAt;
    if (ring.current) {
      const r = clamp01(st / 0.55);
      ring.current.visible = st >= 0 && r < 1;
      ring.current.scale.setScalar(reduced ? 1.05 : 0.4 + 1.45 * easeOut(r));
      (ring.current.material as MeshBasicMaterial).opacity = 0.95 * (1 - r);
    }

    chevrons.current.forEach((ch, i) => {
      if (!ch) return;
      const c = clamp01((st - i * 0.14) / (reduced ? 0.5 : 0.6));
      ch.visible = c > 0 && c < 1;
      const climb = reduced ? 0.5 : easeOut(c);
      ch.position.z = 0.15 + 0.95 * climb;
      (ch.material as MeshBasicMaterial).opacity = Math.sin(c * Math.PI);
    });
  });

  return (
    <group position={[king.x, king.y, lift + 0.13]}>
      {specs.map((sp, i) => (
        <mesh key={i} ref={(m) => { gears.current[i] = m; }} geometry={PLANE} position={[sp.ox, sp.oy, sp.z]} visible={false} raycast={() => null} renderOrder={11}>
          <meshBasicMaterial map={tex} color={i === 0 ? "#ffd24d" : "#7ef2ff"} transparent opacity={0} depthWrite={false} blending={AdditiveBlending} toneMapped={false} />
        </mesh>
      ))}
      <mesh ref={ring} geometry={RING} position={[0, 0, 0.04]} visible={false} raycast={() => null} renderOrder={12}>
        <meshBasicMaterial color="#fff3b0" transparent opacity={0} depthWrite={false} blending={AdditiveBlending} toneMapped={false} />
      </mesh>
      {Array.from({ length: CHEVRONS }, (_, i) => (
        <mesh key={i} ref={(m) => { chevrons.current[i] = m; }} geometry={CHEVRON} rotation={[Math.PI / 2, 0, 0]} visible={false} raycast={() => null} renderOrder={13}>
          <meshBasicMaterial color={i === 1 ? "#fff4bd" : "#ffcc33"} transparent opacity={0} depthWrite={false} blending={AdditiveBlending} side={DoubleSide} toneMapped={false} />
        </mesh>
      ))}
    </group>
  );
}

function MachineBoostEffect({ boost, liftAt, onDone }: {
  boost: MachineBoost; liftAt: (x: number, y: number) => number; onDone: () => void;
}) {
  const clock = useRef(0);
  const done = useRef(false);
  const gearSound = useRef(false);
  const surgeSound = useRef(false);

  useFrame((state, delta) => {
    if (done.current) return;
    if (!gearSound.current) {
      gearSound.current = true;
      playSfx("effect", 0.5);
    }
    clock.current += Math.min(delta, 0.05);
    if (!surgeSound.current && clock.current >= boost.surgeAt) {
      surgeSound.current = true;
      playSfx("powerup", 0.55);
    }
    if (clock.current >= boost.end) { done.current = true; onDone(); return; }
    state.invalidate();
  });

  return (
    <>
      {boost.machines.map((m, i) => (
        <ElectricBolt
          key={i}
          from={m}
          to={boost.king}
          delay={boost.reduced ? 0 : 0.1 + Math.min(i, 5) * 0.06}
          liftAt={liftAt}
          clock={clock}
          reduced={boost.reduced}
        />
      ))}
      <GearsAndSurge
        king={boost.king}
        lift={liftAt(boost.king.x, boost.king.y)}
        surgeAt={boost.surgeAt}
        clock={clock}
        reduced={boost.reduced}
      />
    </>
  );
}

/** Spinning gears, arcing machine bolts, and power-up surge for Machine King. */
export default function MachineKingBoost({ liftAt }: EffectProps) {
  const [items, finish] = useEffectQueue(boostOf);
  return <>{items.map((b) => <MachineBoostEffect key={b.key} boost={b} liftAt={liftAt} onDone={() => finish(b.key)} />)}</>;
}
