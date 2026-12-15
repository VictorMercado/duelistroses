import { useMemo, useRef } from "react";
import { useFrame } from "@react-three/fiber";
import { AdditiveBlending, CanvasTexture, Mesh, MeshBasicMaterial, PlaneGeometry, RingGeometry, SRGBColorSpace } from "three";
import { catalogCard } from "@/game/catalog";
import { playSfx } from "@/game/sfx";
import type { GameEvent, GameView } from "@/net/protocol";
import { castOf, clamp01, easeOut, leaderAt, useEffectQueue } from "../effectQueue";
import type { EffectProps } from "./types";

/*
 * Magic Drain: blue star motes are pulled out of every enemy deck leader and
 * stream along arcs into the caster's leader, which flares as they land. The
 * server sends one "drain" event per enemy (Seat: drained, Target: caster,
 * Amount: stars taken).
 */

const OPS = new Set(["drainStars"]);
const opOf = (num: number) => catalogCard(num)?.effect?.op;
const reducedMotion = () => window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;

const PLANE = new PlaneGeometry(1, 1);
const RING = new RingGeometry(0.4, 0.5, 48);

const AFTER_CAST = 0.5;
const PULL = 0.35; // the source ring opens before the first mote leaves
const STAGGER = 0.7; // spread of the motes' departures
const FLIGHT = 0.8; // each mote's trip
const LAND = 0.5; // the caster's flare after the last mote lands
const END = AFTER_CAST + PULL + STAGGER + FLIGHT + LAND;

/** A point on a hop from a to b, `height` up at its middle (board space, z up). */
function arcAt(a: { x: number; y: number; }, b: { x: number; y: number; }, height: number, t: number) {
  return { x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t, z: 4 * height * t * (1 - t) };
}

/** The seats on another team than `seat`, still in the duel. */
function enemySeatsOf(seat: number, view: GameView, prior: GameView | null) {
  const seats = (prior ?? view).seats;
  const team = seats.find((s) => s.index === seat)?.team;
  return seats.filter((s) => s.alive && s.team !== team);
}

let star: CanvasTexture | null = null;
/** A soft four-pointed star, painted once. */
function starTexture() {
  if (star) return star;
  const c = document.createElement("canvas");
  c.width = c.height = 64;
  const g = c.getContext("2d")!;
  const glow = g.createRadialGradient(32, 32, 0, 32, 32, 30);
  glow.addColorStop(0, "rgba(255,255,255,1)");
  glow.addColorStop(0.25, "rgba(255,255,255,0.55)");
  glow.addColorStop(1, "rgba(255,255,255,0)");
  g.fillStyle = glow;
  g.fillRect(0, 0, 64, 64);
  g.fillStyle = "#fff";
  g.beginPath();
  for (let i = 0; i < 8; i++) {
    const r = i % 2 === 0 ? 30 : 6;
    const a = (i / 8) * Math.PI * 2 - Math.PI / 2;
    g.lineTo(32 + Math.cos(a) * r, 32 + Math.sin(a) * r);
  }
  g.closePath();
  g.fill();
  star = new CanvasTexture(c);
  star.colorSpace = SRGBColorSpace;
  return star;
}

interface Stream { from: { x: number; y: number; }; motes: number; }
interface Drain { key: string; to: { x: number; y: number; }; streams: Stream[]; }

function make(events: GameEvent[], view: GameView, prior: GameView | null, key: string): Drain | null {
  const cast = castOf(events, "spell", OPS, opOf);
  if (!cast) return null;
  const to = leaderAt(cast.seat, view, prior);
  if (!to) return null;
  const drains = events.filter((e) => e.type === "drain");
  // An older server sends no drain events: every enemy is drained of what it had.
  const sources = drains.length
    ? drains.map((e) => ({ seat: e.seat, amount: e.amount ?? 0 }))
    : enemySeatsOf(cast.seat, view, prior).map((s) => ({ seat: s.index, amount: s.stars }));
  const streams = sources.flatMap(({ seat, amount }) => {
    const from = leaderAt(seat, view, prior);
    return from ? [{ from, motes: amount > 0 ? Math.min(14, Math.max(5, amount * 2)) : 3 }] : [];
  });
  if (!streams.length) return null;
  return { key, to, streams };
}

function StreamOf({ stream, to, liftAt, clock }: { stream: Stream; to: { x: number; y: number; }; liftAt: EffectProps["liftAt"]; clock: { current: number; }; }) {
  const ring = useRef<Mesh>(null);
  const pool = useRef<Mesh>(null);
  const motes = useRef<(Mesh | null)[]>([]);
  const lanes = useMemo(() => Array.from({ length: stream.motes }, (_, i) => ({
    start: AFTER_CAST + PULL + (i / stream.motes) * STAGGER,
    height: 0.9 + ((i * 37) % 7) / 10 + Math.hypot(to.x - stream.from.x, to.y - stream.from.y) * 0.12,
    wobble: ((i * 53) % 11) / 11 - 0.5,
    spin: (i % 2 ? 1 : -1) * (3 + (i % 3)),
  })), [stream, to]);
  const fromLift = liftAt(stream.from.x, stream.from.y);
  const toLift = liftAt(to.x, to.y);

  useFrame(() => {
    const t = clock.current;
    if (ring.current) {
      // Pulses inward: the stars are being pulled out.
      const k = clamp01((t - AFTER_CAST) / (PULL + STAGGER));
      ring.current.visible = t >= AFTER_CAST && k < 1;
      ring.current.scale.setScalar(1.6 - 1.2 * ((k * 3) % 1));
      (ring.current.material as MeshBasicMaterial).opacity = 0.75 * (1 - k);
    }
    if (pool.current) {
      const k = clamp01((t - AFTER_CAST) / (PULL + STAGGER + 0.3));
      pool.current.visible = t >= AFTER_CAST && k < 1;
      (pool.current.material as MeshBasicMaterial).opacity = 0.5 * Math.sin(Math.PI * k);
    }
    motes.current.forEach((mote, i) => {
      if (!mote) return;
      const lane = lanes[i];
      const k = clamp01((t - lane.start) / FLIGHT);
      mote.visible = t >= lane.start && k < 1;
      if (!mote.visible) return;
      const e = k * k * (3 - 2 * k);
      const p = arcAt(stream.from, to, lane.height, e);
      const side = Math.sin(Math.PI * e) * lane.wobble * 0.6;
      const dx = to.x - stream.from.x, dy = to.y - stream.from.y, len = Math.hypot(dx, dy) || 1;
      mote.position.set(p.x - (dy / len) * side, p.y + (dx / len) * side, p.z + 0.25 + fromLift + (toLift - fromLift) * e);
      mote.rotation.z = t * lane.spin;
      mote.scale.setScalar(0.2 + 0.08 * Math.sin(k * Math.PI));
      (mote.material as MeshBasicMaterial).opacity = Math.min(1, k * 6) * (1 - clamp01((k - 0.85) / 0.15));
    });
  });

  return (
    <>
      <group position={[stream.from.x, stream.from.y, fromLift + 0.13]}>
        <mesh ref={pool} geometry={PLANE} scale={0.9} visible={false} raycast={() => null} renderOrder={10}>
          <meshBasicMaterial color="#2f6dff" transparent opacity={0} depthWrite={false} blending={AdditiveBlending} toneMapped={false} />
        </mesh>
        <mesh ref={ring} geometry={RING} visible={false} raycast={() => null} renderOrder={11}>
          <meshBasicMaterial color="#8fc4ff" transparent opacity={0} depthWrite={false} blending={AdditiveBlending} toneMapped={false} />
        </mesh>
      </group>
      {lanes.map((_, i) => (
        <mesh key={i} ref={(m) => { motes.current[i] = m; }} geometry={PLANE} visible={false} raycast={() => null} renderOrder={13}>
          <meshBasicMaterial map={starTexture()} color={i % 3 === 0 ? "#e8f4ff" : "#6fb0ff"} transparent opacity={0} depthWrite={false} blending={AdditiveBlending} toneMapped={false} />
        </mesh>
      ))}
    </>
  );
}

function DrainEffect({ drain, liftAt, onDone }: { drain: Drain; liftAt: EffectProps["liftAt"]; onDone: () => void; }) {
  const clock = useRef(0);
  const done = useRef(false);
  const heard = useRef(false);
  const flare = useRef<Mesh>(null);
  const burst = useRef<Mesh>(null);
  const firstLand = AFTER_CAST + PULL + FLIGHT;
  const lastLand = AFTER_CAST + PULL + STAGGER + FLIGHT;
  const still = useMemo(() => reducedMotion(), []);

  useFrame((state, delta) => {
    if (done.current) return;
    clock.current += Math.min(delta, 0.05);
    const t = clock.current;
    if (t >= END) { done.current = true; onDone(); return; }
    if (!heard.current && t >= firstLand) { heard.current = true; playSfx("powerup", 0.35); }
    if (flare.current) {
      // The caster's leader glows brighter with every star that lands.
      const fill = clamp01((t - firstLand) / (lastLand - firstLand));
      const fade = 1 - clamp01((t - lastLand) / LAND);
      flare.current.visible = t >= firstLand && fade > 0;
      flare.current.scale.setScalar(0.7 + 0.5 * fill + (still ? 0 : 0.06 * Math.sin(t * 20)));
      (flare.current.material as MeshBasicMaterial).opacity = (0.3 + 0.5 * fill) * fade;
    }
    if (burst.current) {
      const k = clamp01((t - lastLand) / LAND);
      burst.current.visible = t >= lastLand && k < 1;
      burst.current.scale.setScalar(0.4 + 1.8 * easeOut(k));
      (burst.current.material as MeshBasicMaterial).opacity = 0.9 * (1 - k);
    }
    state.invalidate();
  });

  return (
    <>
      {drain.streams.map((s, i) => <StreamOf key={i} stream={s} to={drain.to} liftAt={liftAt} clock={clock} />)}
      <group position={[drain.to.x, drain.to.y, liftAt(drain.to.x, drain.to.y) + 0.14]}>
        <mesh ref={flare} geometry={PLANE} visible={false} raycast={() => null} renderOrder={12}>
          <meshBasicMaterial map={starTexture()} color="#7fb8ff" transparent opacity={0} depthWrite={false} blending={AdditiveBlending} toneMapped={false} />
        </mesh>
        <mesh ref={burst} geometry={RING} visible={false} raycast={() => null} renderOrder={12}>
          <meshBasicMaterial color="#cfe6ff" transparent opacity={0} depthWrite={false} blending={AdditiveBlending} toneMapped={false} />
        </mesh>
      </group>
    </>
  );
}

/** Star motes drained from the enemy leaders into the caster's (Magic Drain). */
export default function MagicDrain({ liftAt }: EffectProps) {
  const [drains, finish] = useEffectQueue(make);
  return <>{drains.map((d) => <DrainEffect key={d.key} drain={d} liftAt={liftAt} onDone={() => finish(d.key)} />)}</>;
}
