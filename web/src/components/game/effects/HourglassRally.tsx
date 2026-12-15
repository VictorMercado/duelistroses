import { useMemo, useRef } from "react";
import { useFrame } from "@react-three/fiber";
import { AdditiveBlending, CanvasTexture, DoubleSide, Mesh, MeshBasicMaterial, PlaneGeometry, RingGeometry, SphereGeometry } from "three";
import type { GameEvent, GameView } from "@/net/protocol";
import { playSfx } from "@/game/sfx";
import { clamp01, easeIn, easeOut, useEffectQueue } from "../effectQueue";
import type { EffectProps } from "./types";

/*
 * Hourglass of Courage (390, op: "rally"): a golden hourglass rises above
 * the monster, flips 180°, pours sparkling golden sand outward across the
 * field, and washes each rallied ally in a warm gold pulse.
 */

const PLANE = new PlaneGeometry(1, 1);
const RING = new RingGeometry(0.38, 0.5, 40);
const GRAIN = new SphereGeometry(1, 6, 5);
const GRAINS = 24;

const reducedMotion = () => window.matchMedia?.("(prefers-reduced-motion: reduce)").matches ?? false;

let hourglassTex: CanvasTexture | null = null;
function getHourglassTexture(): CanvasTexture {
  if (hourglassTex) return hourglassTex;
  const c = document.createElement("canvas");
  c.width = 256;
  c.height = 256;
  const g = c.getContext("2d")!;
  g.clearRect(0, 0, 256, 256);

  // Soft gold aura behind the hourglass
  const aura = g.createRadialGradient(128, 128, 14, 128, 128, 118);
  aura.addColorStop(0, "rgba(255, 226, 128, 0.55)");
  aura.addColorStop(0.6, "rgba(255, 188, 56, 0.18)");
  aura.addColorStop(1, "rgba(255, 180, 40, 0)");
  g.fillStyle = aura;
  g.fillRect(0, 0, 256, 256);

  // Top & bottom ornate caps
  g.fillStyle = "#f5c242";
  g.strokeStyle = "#fff4c2";
  g.lineWidth = 4;
  g.beginPath();
  g.roundRect(62, 34, 132, 18, 6);
  g.fill();
  g.stroke();
  g.beginPath();
  g.roundRect(62, 204, 132, 18, 6);
  g.fill();
  g.stroke();

  // Glass bulbs
  g.fillStyle = "rgba(255, 245, 200, 0.35)";
  g.strokeStyle = "#ffe596";
  g.lineWidth = 5;
  g.beginPath();
  g.moveTo(76, 52);
  g.lineTo(180, 52);
  g.quadraticCurveTo(176, 108, 134, 128);
  g.quadraticCurveTo(176, 148, 180, 204);
  g.lineTo(76, 204);
  g.quadraticCurveTo(80, 148, 122, 128);
  g.quadraticCurveTo(80, 108, 76, 52);
  g.closePath();
  g.fill();
  g.stroke();

  // Golden sand in top & bottom cones
  g.fillStyle = "#ffd24d";
  g.beginPath();
  g.moveTo(92, 74);
  g.lineTo(164, 74);
  g.lineTo(128, 122);
  g.closePath();
  g.fill();
  g.beginPath();
  g.moveTo(128, 146);
  g.lineTo(168, 200);
  g.lineTo(88, 200);
  g.closePath();
  g.fill();

  // Falling trickle through the waist
  g.fillStyle = "#fff6cc";
  g.fillRect(126, 120, 4, 34);

  hourglassTex = new CanvasTexture(c);
  return hourglassTex;
}

interface Ally { x: number; y: number; at: number; }
interface Rally {
  key: string;
  origin: { x: number; y: number };
  allies: Ally[];
  reduced: boolean;
  end: number;
}

function rallyOf(events: GameEvent[], view: GameView, _prior: GameView | null, key: string): Rally | null {
  const ab = events.find((e) => e.type === "ability" && e.op === "rally");
  if (!ab) return null;
  const origin = { x: ab.x, y: ab.y };
  const boosted = events.filter((e) => e.type === "boost" && e.seat === ab.seat);
  const rawTargets = boosted.length
    ? boosted.map((b) => ({ x: b.x, y: b.y }))
    : view.cards.filter((c) => c.owner === ab.seat && !c.faceDown).map((c) => ({ x: c.x, y: c.y }));

  const reduced = reducedMotion();
  const allies = rawTargets.map((pt) => {
    const dist = Math.hypot(pt.x - origin.x, pt.y - origin.y);
    return { x: pt.x, y: pt.y, at: reduced ? 0.15 : 0.45 + Math.min(dist, 5) * 0.08 };
  });
  const lastAt = allies.reduce((m, a) => Math.max(m, a.at), 0.45);
  return { key, origin, allies, reduced, end: reduced ? 0.95 : Math.max(1.85, lastAt + 0.95) };
}

function HourglassSpin({ origin, lift, upright, clock, reduced }: {
  origin: { x: number; y: number }; lift: number; upright: number; clock: { current: number }; reduced: boolean;
}) {
  const glass = useRef<Mesh>(null);
  const halo = useRef<Mesh>(null);
  const grains = useRef<(Mesh | null)[]>([]);
  const tex = useMemo(() => getHourglassTexture(), []);
  const seeds = useMemo(() => Array.from({ length: GRAINS }, (_, i) => ({
    angle: (i / GRAINS) * Math.PI * 2 + (i % 3) * 0.25,
    delay: 0.25 + (i / GRAINS) * 0.55,
    radius: 0.35 + (i % 5) * 0.36,
    spin: (i % 2 === 0 ? 1 : -1) * (1.2 + (i % 3) * 0.6),
    size: 0.035 + (i % 3) * 0.014,
  })), []);

  useFrame(() => {
    const t = clock.current;
    const dur = reduced ? 0.85 : 1.5;
    const k = clamp01(t / dur);
    const fadeIn = clamp01(t / 0.22);
    const fadeOut = 1 - easeIn(clamp01((t - (dur - 0.35)) / 0.35));
    const alpha = fadeIn * fadeOut;

    if (glass.current) {
      glass.current.visible = k > 0 && k < 1;
      const flip = reduced ? 0 : Math.PI * easeOut(clamp01((t - 0.12) / 0.65));
      glass.current.position.z = 0.62 + (reduced ? 0 : 0.16 * Math.sin(k * Math.PI));
      glass.current.rotation.set(Math.PI / 2, upright, flip);
      const sc = 0.88 * (0.8 + 0.25 * Math.sin(fadeIn * Math.PI * 0.5));
      glass.current.scale.set(sc, sc, 1);
      (glass.current.material as MeshBasicMaterial).opacity = 0.95 * alpha;
    }

    if (halo.current) {
      const r = clamp01((t - 0.25) / 0.9);
      halo.current.visible = t >= 0.25 && r < 1;
      halo.current.scale.setScalar(reduced ? 1.2 : 0.4 + 2.4 * easeOut(r));
      (halo.current.material as MeshBasicMaterial).opacity = 0.8 * (1 - r);
    }

    grains.current.forEach((gr, i) => {
      if (!gr) return;
      if (reduced) { gr.visible = false; return; }
      const s = seeds[i];
      const g = clamp01((t - s.delay) / 0.7);
      gr.visible = t >= s.delay && g < 1;
      const dist = s.radius * easeOut(g);
      const a = s.angle + s.spin * g;
      gr.position.set(Math.cos(a) * dist, Math.sin(a) * dist, 0.68 * (1 - g) + 0.18 * Math.sin(g * Math.PI));
      gr.scale.setScalar(s.size * (1 - g * 0.4));
      (gr.material as MeshBasicMaterial).opacity = 0.95 * Math.sin(g * Math.PI);
    });
  });

  return (
    <group position={[origin.x, origin.y, lift + 0.13]}>
      <mesh ref={glass} geometry={PLANE} visible={false} raycast={() => null} renderOrder={13}>
        <meshBasicMaterial map={tex} transparent opacity={0} depthWrite={false} blending={AdditiveBlending} side={DoubleSide} toneMapped={false} />
      </mesh>
      <mesh ref={halo} geometry={RING} visible={false} raycast={() => null} renderOrder={11}>
        <meshBasicMaterial color="#ffd966" transparent opacity={0} depthWrite={false} blending={AdditiveBlending} toneMapped={false} />
      </mesh>
      {seeds.map((_, i) => (
        <mesh key={i} ref={(m) => { grains.current[i] = m; }} geometry={GRAIN} visible={false} raycast={() => null} renderOrder={12}>
          <meshBasicMaterial color={i % 3 === 0 ? "#fff6cc" : "#ffc633"} transparent opacity={0} depthWrite={false} blending={AdditiveBlending} toneMapped={false} />
        </mesh>
      ))}
    </group>
  );
}

function AllyPulse({ ally, lift, clock, reduced }: {
  ally: Ally; lift: number; clock: { current: number }; reduced: boolean;
}) {
  const ring = useRef<Mesh>(null);
  const glow = useRef<Mesh>(null);

  useFrame(() => {
    const t = clock.current - ally.at;
    const dur = reduced ? 0.65 : 0.85;
    const k = clamp01(t / dur);
    if (ring.current) {
      ring.current.visible = t >= 0 && k < 1;
      ring.current.scale.setScalar(reduced ? 0.95 : 0.45 + 1.15 * easeOut(k));
      (ring.current.material as MeshBasicMaterial).opacity = 0.9 * (1 - k);
    }
    if (glow.current) {
      glow.current.visible = t >= 0 && k < 1;
      (glow.current.material as MeshBasicMaterial).opacity = 0.45 * Math.sin(k * Math.PI);
    }
  });

  return (
    <group position={[ally.x, ally.y, lift + 0.13]}>
      <mesh ref={ring} geometry={RING} visible={false} raycast={() => null} renderOrder={11}>
        <meshBasicMaterial color="#ffe484" transparent opacity={0} depthWrite={false} blending={AdditiveBlending} toneMapped={false} />
      </mesh>
      <mesh ref={glow} geometry={PLANE} scale={[0.78, 1.06, 1]} position={[0, 0, 0.01]} visible={false} raycast={() => null} renderOrder={10}>
        <meshBasicMaterial color="#ffbe2e" transparent opacity={0} depthWrite={false} blending={AdditiveBlending} toneMapped={false} />
      </mesh>
    </group>
  );
}

function RallyEffect({ rally, liftAt, upright, onDone }: {
  rally: Rally; liftAt: (x: number, y: number) => number; upright: number; onDone: () => void;
}) {
  const clock = useRef(0);
  const done = useRef(false);
  const sounded = useRef(false);

  useFrame((state, delta) => {
    if (done.current) return;
    if (!sounded.current) {
      sounded.current = true;
      playSfx("powerup", 0.55);
    }
    clock.current += Math.min(delta, 0.05);
    if (clock.current >= rally.end) { done.current = true; onDone(); return; }
    state.invalidate();
  });

  return (
    <>
      <HourglassSpin
        origin={rally.origin}
        lift={liftAt(rally.origin.x, rally.origin.y)}
        upright={upright}
        clock={clock}
        reduced={rally.reduced}
      />
      {rally.allies.map((a, i) => (
        <AllyPulse key={i} ally={a} lift={liftAt(a.x, a.y)} clock={clock} reduced={rally.reduced} />
      ))}
    </>
  );
}

/** Spinning golden hourglass, cascading sand, and gold ally pulses for Hourglass of Courage. */
export default function HourglassRally({ liftAt, upright }: EffectProps) {
  const [items, finish] = useEffectQueue(rallyOf);
  return <>{items.map((r) => <RallyEffect key={r.key} rally={r} liftAt={liftAt} upright={upright} onDone={() => finish(r.key)} />)}</>;
}
