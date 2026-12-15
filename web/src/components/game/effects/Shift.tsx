import { useRef, useState } from "react";
import { useFrame } from "@react-three/fiber";
import { AdditiveBlending, Group, Mesh, MeshBasicMaterial, PlaneGeometry, RingGeometry } from "three";
import { catalogCard } from "@/game/catalog";
import type { GameEvent, GameView } from "@/net/protocol";
import { castOf, clamp01, easeIn, easeOut, useEffectQueue } from "../effectQueue";
import type { EffectProps } from "./types";

/*
 * Shift: the caster's strongest monster is folded through space. A green-teal
 * portal opens under it, another on the square the spell was cast on, and a
 * streak of light runs from one to the other while the card glides across;
 * then both pinch shut. (Dimensionhole's violet vortex, in another colour.)
 */

const OPS = new Set(["shift"]);
const opOf = (num: number) => catalogCard(num)?.effect?.op;
const reducedMotion = () => window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;

const RING = new RingGeometry(0.36, 0.44, 40);
const PLANE = new PlaneGeometry(1, 1);
const RINGS = 4;

// Timeline, in seconds from the step: it waits for the spell's card to light up.
const AFTER_CAST = 0.5;
const OPEN = 0.3;
const SPIN = 0.85;
const SHUT = 0.3;
const ARRIVE_LAG = 0.15; // the far portal opens a little after the near one
const STREAK_AT = AFTER_CAST + 0.25;
const STREAK = 0.5;
const END = AFTER_CAST + ARRIVE_LAG + OPEN + SPIN + SHUT + 0.05;

interface Portal { x: number; y: number; at: number; }
interface Fold { key: string; from: Portal | null; to: Portal; }

function foldOf(events: GameEvent[], _view: GameView, prior: GameView | null, key: string): Fold | null {
  const cast = castOf(events, "spell", OPS, opOf);
  if (!cast) return null;
  const moved = events.find((e) => e.type === "move" && e.seat === cast.seat && e.cardId != null);
  const to = moved ?? cast;
  const was = moved && prior?.cards.find((c) => c.id === moved.cardId);
  const from = was && (was.x !== to.x || was.y !== to.y) ? { x: was.x, y: was.y, at: AFTER_CAST } : null;
  return { key, from, to: { x: to.x, y: to.y, at: AFTER_CAST + (from ? ARRIVE_LAG : 0) } };
}

/** A swirl of rings that opens, spins and pinches shut. Colours are [outer, inner, core]. */
export function FoldPortal({ portal, lift, clock, colors }: { portal: Portal; lift: number; clock: { current: number; }; colors: [string, string, string]; }) {
  const rings = useRef<(Mesh | null)[]>([]);
  const core = useRef<Mesh>(null);
  useFrame(() => {
    const t = clock.current - portal.at;
    const size = easeOut(t / OPEN) * (1 - easeIn((t - OPEN - SPIN) / SHUT));
    const on = t >= 0 && t < OPEN + SPIN + SHUT;
    rings.current.forEach((ring, i) => {
      if (!ring) return;
      ring.visible = on;
      const depth = i / (RINGS - 1);
      ring.scale.set(size * (1.2 - depth * 0.75), size * (1.2 - depth * 0.75) * 0.82, 1);
      ring.position.z = -depth * 0.04 + 0.02;
      // Inner rings fold the other way, faster: a twist rather than a funnel.
      ring.rotation.z = t * (2.5 + depth * 6) * (i % 2 ? -1 : 1) + i * 0.7;
      (ring.material as MeshBasicMaterial).opacity = (0.9 - depth * 0.35) * size;
    });
    if (core.current) {
      core.current.visible = on;
      core.current.scale.setScalar(0.85 * size);
      (core.current.material as MeshBasicMaterial).opacity = 0.6 * size * (0.85 + 0.15 * Math.sin(t * 16));
    }
  });
  return (
    <group position={[portal.x, portal.y, lift + 0.11]}>
      <mesh ref={core} geometry={PLANE} visible={false} raycast={() => null} renderOrder={10}>
        <meshBasicMaterial color={colors[2]} transparent opacity={0} depthWrite={false} toneMapped={false} />
      </mesh>
      {Array.from({ length: RINGS }, (_, i) => (
        <mesh key={i} ref={(m) => { rings.current[i] = m; }} geometry={RING} visible={false} raycast={() => null} renderOrder={11}>
          <meshBasicMaterial color={i % 2 ? colors[1] : colors[0]} transparent opacity={0} depthWrite={false} blending={AdditiveBlending} toneMapped={false} />
        </mesh>
      ))}
    </group>
  );
}

/**
 * A streak of light running from one square to another over `span` seconds
 * from `at`: its head races ahead, its tail catches up. Shared with Magical Labyrinth.
 */
export function Streak({ from, to, z, at, span, clock, color, glow, width = 0.09 }: {
  from: { x: number; y: number; }; to: { x: number; y: number; }; z: number; at: number; span: number;
  clock: { current: number; }; color: string; glow: string; width?: number;
}) {
  const group = useRef<Group>(null);
  const core = useRef<Mesh>(null);
  const halo = useRef<Mesh>(null);
  const dx = to.x - from.x;
  const dy = to.y - from.y;
  const length = Math.hypot(dx, dy);
  const angle = Math.atan2(dy, dx);
  useFrame(() => {
    const p = (clock.current - at) / span;
    const on = p >= 0 && p < 1 && length > 0;
    if (group.current) group.current.visible = on;
    if (!on || !group.current) return;
    const head = easeOut(p * 1.3);
    const tail = easeIn(p);
    const mid = (head + tail) / 2;
    group.current.position.set(from.x + dx * mid, from.y + dy * mid, z);
    const seg = Math.max(0.001, (head - tail) * length);
    const fade = 1 - clamp01((p - 0.75) / 0.25);
    if (core.current) {
      core.current.scale.set(seg, width, 1);
      (core.current.material as MeshBasicMaterial).opacity = fade;
    }
    if (halo.current) {
      halo.current.scale.set(seg + width * 2, width * 3.5, 1);
      (halo.current.material as MeshBasicMaterial).opacity = 0.45 * fade;
    }
  });
  return (
    <group ref={group} rotation={[0, 0, angle]} visible={false}>
      <mesh ref={halo} geometry={PLANE} raycast={() => null} renderOrder={12}>
        <meshBasicMaterial color={glow} transparent opacity={0} depthWrite={false} blending={AdditiveBlending} toneMapped={false} />
      </mesh>
      <mesh ref={core} geometry={PLANE} raycast={() => null} renderOrder={13}>
        <meshBasicMaterial color={color} transparent opacity={0} depthWrite={false} blending={AdditiveBlending} toneMapped={false} />
      </mesh>
    </group>
  );
}

const COLORS: [string, string, string] = ["#2be8b0", "#9dffe0", "#06352f"];

function FoldEffect({ fold, liftAt, onDone }: { fold: Fold; liftAt: EffectProps["liftAt"]; onDone: () => void; }) {
  const clock = useRef(0);
  const done = useRef(false);
  const [calm] = useState(reducedMotion);
  useFrame((state, delta) => {
    if (done.current) return;
    clock.current += Math.min(delta, 0.05);
    if (clock.current >= END) { done.current = true; onDone(); return; }
    state.invalidate(); // the board renders on demand: keep frames coming
  });
  const { from, to } = fold;
  const z = Math.max(from ? liftAt(from.x, from.y) : 0, liftAt(to.x, to.y)) + 0.16;
  return (
    <>
      {from && <FoldPortal portal={from} lift={liftAt(from.x, from.y)} clock={clock} colors={COLORS} />}
      <FoldPortal portal={to} lift={liftAt(to.x, to.y)} clock={clock} colors={COLORS} />
      {from && !calm && <Streak from={from} to={to} z={z} at={STREAK_AT} span={STREAK} clock={clock} color="#d8fff2" glow="#1fd1a0" />}
    </>
  );
}

/** A teal portal at both ends of the Shift move, with a streak between them. */
export default function Shift({ liftAt }: EffectProps) {
  const [folds, finish] = useEffectQueue(foldOf);
  return <>{folds.map((f) => <FoldEffect key={f.key} fold={f} liftAt={liftAt} onDone={() => finish(f.key)} />)}</>;
}
