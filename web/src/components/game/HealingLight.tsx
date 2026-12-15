import { useMemo, useRef } from "react";
import { useFrame } from "@react-three/fiber";
import { AdditiveBlending, CylinderGeometry, DoubleSide, Mesh, MeshBasicMaterial, PlaneGeometry, RingGeometry, SphereGeometry } from "three";
import type { GameEvent } from "@/net/protocol";
import { clamp01, easeOut, useEffectQueue } from "./effectQueue";

/*
 * A deck leader recovering LP (Mooyan Curry, Red Medicine, Dian Keto, a
 * monster's healing ability): a ring of light opens on the leader's square, a
 * low double ring of green-gold light rises from it, and motes of light spiral
 * up from it and fade. A spell's heal waits for its card to light up.
 */

const COLUMN = new CylinderGeometry(0.38, 0.46, 1, 32, 1, true);
const RING = new RingGeometry(0.4, 0.5, 48);
const PLANE = new PlaneGeometry(1, 1);
const MOTE = new SphereGeometry(1, 8, 6);

const AFTER_CAST = 0.5; // a spell's light waits for its card to light up (see SpellCasts)
const RISE = 0.35; // the column grows to full height
const HOLD = 0.9;
const FADE = 0.45;
const HEIGHT = 0.28; // two short rings of light, not a tower
const MOTE_RISE = 0.7; // the motes drift a little above them
const MOTES = 14;

interface Glow { x: number; y: number; }
interface Recovery { key: string; at: number; glows: Glow[]; end: number; }

function recoveryOf(events: GameEvent[], _view: unknown, _prior: unknown, key: string): Recovery | null {
  const glows = events.filter((e) => e.type === "heal" && (e.amount ?? 0) > 0).map((e) => ({ x: e.x, y: e.y }));
  if (!glows.length) return null;
  const at = events.some((e) => e.type === "spell") ? AFTER_CAST : 0;
  return { key, at, glows, end: at + RISE + HOLD + FADE + 0.1 };
}

function Column({ glow, at, lift, clock }: { glow: Glow; at: number; lift: number; clock: { current: number; }; }) {
  const column = useRef<Mesh>(null);
  const inner = useRef<Mesh>(null);
  const ring = useRef<Mesh>(null);
  const pool = useRef<Mesh>(null);
  const motes = useRef<(Mesh | null)[]>([]);
  // Each mote's lane round the column, and when it sets off.
  const lanes = useMemo(() => Array.from({ length: MOTES }, (_, i) => ({ angle: (i / MOTES) * Math.PI * 2 * 3.1, start: (i / MOTES) * (RISE + HOLD * 0.7), r: 0.18 + ((i * 37) % 11) / 40 })), []);

  useFrame(() => {
    const t = clock.current - at;
    const grow = easeOut(t / RISE);
    const fade = 1 - clamp01((t - RISE - HOLD) / FADE);
    const on = t >= 0 && fade > 0;
    for (const [mesh, peak, width] of [[column.current, 0.32, 1], [inner.current, 0.5, 0.45]] as const) {
      if (!mesh) continue;
      mesh.visible = on;
      mesh.scale.set(width, HEIGHT * grow, width);
      mesh.position.y = (HEIGHT * grow) / 2; // along the column, which stands up the board's z
      (mesh.material as MeshBasicMaterial).opacity = peak * fade * (0.85 + 0.15 * Math.sin(t * 9));
    }
    if (ring.current) {
      const k = clamp01(t / 0.6);
      ring.current.visible = t >= 0 && k < 1;
      ring.current.scale.setScalar(0.3 + 1.6 * easeOut(k));
      (ring.current.material as MeshBasicMaterial).opacity = 0.9 * (1 - k);
    }
    if (pool.current) {
      pool.current.visible = on;
      (pool.current.material as MeshBasicMaterial).opacity = 0.55 * grow * fade;
    }
    motes.current.forEach((mote, i) => {
      if (!mote) return;
      const lane = lanes[i];
      const k = clamp01((t - lane.start) / 0.9);
      mote.visible = t >= lane.start && k < 1 && fade > 0;
      const a = lane.angle + k * Math.PI * 1.5;
      mote.position.set(Math.cos(a) * lane.r, Math.sin(a) * lane.r, 0.05 + MOTE_RISE * easeOut(k));
      mote.scale.setScalar(0.035 * (1 - k * 0.6));
      (mote.material as MeshBasicMaterial).opacity = (1 - k) * fade;
    });
  });

  return (
    <group position={[glow.x, glow.y, lift + 0.12]}>
      {/* Upright: the cylinder's axis is y, the board's up is z. */}
      <group rotation={[Math.PI / 2, 0, 0]}>
        <mesh ref={column} geometry={COLUMN} visible={false} raycast={() => null} renderOrder={10}>
          <meshBasicMaterial color="#9dffb0" transparent opacity={0} depthWrite={false} blending={AdditiveBlending} side={DoubleSide} toneMapped={false} />
        </mesh>
        <mesh ref={inner} geometry={COLUMN} visible={false} raycast={() => null} renderOrder={11}>
          <meshBasicMaterial color="#fff4c2" transparent opacity={0} depthWrite={false} blending={AdditiveBlending} side={DoubleSide} toneMapped={false} />
        </mesh>
      </group>
      <mesh ref={pool} geometry={PLANE} visible={false} raycast={() => null} position={[0, 0, -0.02]}>
        <meshBasicMaterial color="#7dffa0" transparent opacity={0} depthWrite={false} blending={AdditiveBlending} toneMapped={false} />
      </mesh>
      <mesh ref={ring} geometry={RING} visible={false} raycast={() => null}>
        <meshBasicMaterial color="#e8ffd8" transparent opacity={0} depthWrite={false} blending={AdditiveBlending} toneMapped={false} />
      </mesh>
      {lanes.map((_, i) => (
        <mesh key={i} ref={(m) => { motes.current[i] = m; }} geometry={MOTE} visible={false} raycast={() => null} renderOrder={12}>
          <meshBasicMaterial color={i % 3 === 0 ? "#fff6b0" : "#c8ffd4"} transparent opacity={0} depthWrite={false} blending={AdditiveBlending} toneMapped={false} />
        </mesh>
      ))}
    </group>
  );
}

function RecoveryEffect({ recovery, liftAt, onDone }: { recovery: Recovery; liftAt: (x: number, y: number) => number; onDone: () => void; }) {
  const clock = useRef(0);
  const done = useRef(false);
  useFrame((state, delta) => {
    if (done.current) return;
    clock.current += Math.min(delta, 0.05);
    if (clock.current >= recovery.end) { done.current = true; onDone(); return; }
    state.invalidate(); // the board renders on demand: keep frames coming
  });
  return <>{recovery.glows.map((g, i) => <Column key={i} glow={g} at={recovery.at} lift={liftAt(g.x, g.y)} clock={clock} />)}</>;
}

/** A column of healing light on every deck leader that recovers LP. */
export default function HealingLight({ liftAt }: { liftAt: (x: number, y: number) => number; }) {
  const [recoveries, finish] = useEffectQueue(recoveryOf);
  return <>{recoveries.map((r) => <RecoveryEffect key={r.key} recovery={r} liftAt={liftAt} onDone={() => finish(r.key)} />)}</>;
}
