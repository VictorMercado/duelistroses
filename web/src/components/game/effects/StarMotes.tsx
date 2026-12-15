import { useMemo, useRef } from "react";
import { useFrame } from "@react-three/fiber";
import { AdditiveBlending, CanvasTexture, DoubleSide, Mesh, MeshBasicMaterial, PlaneGeometry, RingGeometry } from "three";
import type { GameEvent, GameView } from "@/net/protocol";
import { playSfx } from "@/game/sfx";
import { clamp01, easeIn, easeOut, leaderAt, useEffectQueue } from "../effectQueue";
import type { EffectProps } from "./types";

/*
 * Star motes added to or drained from a deck leader:
 *  - Servant of Catabolism (680, starsPlus): golden star motes added to your leader
 *  - Fiend's Mirror (338, starsMinus): violet-crimson star motes drained from enemy leader
 *  - Sinister Serpent (456, zeroStars): burst of star motes ripped from enemy leaders
 *  - Gate Deeg (224) / Berfomet (364, maxStars): shower of golden stars into your leader
 *
 * Also exports `StarMotesBurst` so spell effects (e.g. Magic Drain) can share
 * the same leader star-mote visual.
 */

const PLANE = new PlaneGeometry(1, 1);
const RING = new RingGeometry(0.36, 0.46, 40);
const STAR_OPS = new Set(["starsPlus", "starsMinus", "zeroStars", "maxStars"]);

const reducedMotion = () => window.matchMedia?.("(prefers-reduced-motion: reduce)").matches ?? false;

let starTex: CanvasTexture | null = null;
function getStarTexture(): CanvasTexture {
  if (starTex) return starTex;
  const c = document.createElement("canvas");
  c.width = 128;
  c.height = 128;
  const g = c.getContext("2d")!;
  g.clearRect(0, 0, 128, 128);
  const glow = g.createRadialGradient(64, 64, 4, 64, 64, 58);
  glow.addColorStop(0, "rgba(255, 255, 255, 1)");
  glow.addColorStop(0.35, "rgba(255, 240, 180, 0.7)");
  glow.addColorStop(1, "rgba(255, 220, 120, 0)");
  g.fillStyle = glow;
  g.fillRect(0, 0, 128, 128);

  // Crisp 5-point star core
  g.fillStyle = "#ffffff";
  g.beginPath();
  for (let i = 0; i < 10; i++) {
    const r = i % 2 === 0 ? 44 : 18;
    const a = (i * Math.PI) / 5 - Math.PI / 2;
    const px = 64 + Math.cos(a) * r;
    const py = 64 + Math.sin(a) * r;
    if (i === 0) g.moveTo(px, py);
    else g.lineTo(px, py);
  }
  g.closePath();
  g.fill();
  starTex = new CanvasTexture(c);
  return starTex;
}

export interface StarMotesBurstProps {
  /** Board square of the deck leader gaining or losing stars. */
  x: number;
  y: number;
  /** Ground lift at (x, y). */
  lift: number;
  /** Shared animation clock in seconds. */
  clock: { current: number };
  /** Start time on the clock (default 0). */
  at?: number;
  /** true = golden stars added into the leader; false = violet-crimson stars drained away. */
  gain: boolean;
  /** Number of star motes (default 10; use ~16 for maxStars/zeroStars). */
  count?: number;
  /** Optional source square to arc motes from (gain) or siphon toward (drain). */
  from?: { x: number; y: number; lift: number };
  /** Respect prefers-reduced-motion. */
  reduced?: boolean;
}

/** Reusable star-mote burst/drain visual around a deck leader. */
export function StarMotesBurst({ x, y, lift, clock, at = 0, gain, count = 10, from, reduced = false }: StarMotesBurstProps) {
  const ring = useRef<Mesh>(null);
  const motes = useRef<(Mesh | null)[]>([]);
  const tex = useMemo(() => getStarTexture(), []);
  const seeds = useMemo(() => Array.from({ length: count }, (_, i) => ({
    angle: (i / count) * Math.PI * 2 + (i % 3) * 0.28,
    delay: (i / Math.max(count, 1)) * 0.42,
    radius: 0.55 + (i % 4) * 0.22,
    height: 0.7 + (i % 3) * 0.32,
    size: 0.16 + (i % 3) * 0.05,
    spin: (i % 2 === 0 ? 1 : -1) * (2.5 + (i % 3)),
  })), [count]);

  const primary = gain ? "#ffd84d" : "#c85cff";
  const accent = gain ? "#fff8d6" : "#ff4d79";

  useFrame(() => {
    const t = clock.current - at;
    if (ring.current) {
      const r = clamp01((t - (gain ? 0.3 : 0.05)) / (reduced ? 0.55 : 0.75));
      ring.current.visible = r > 0 && r < 1;
      const sc = reduced ? 1.0 : gain ? 0.35 + 1.35 * easeOut(r) : 1.45 - 1.0 * easeOut(r);
      ring.current.scale.setScalar(sc);
      (ring.current.material as MeshBasicMaterial).opacity = 0.9 * Math.sin(r * Math.PI);
    }

    motes.current.forEach((m, i) => {
      if (!m) return;
      const s = seeds[i];
      const travel = reduced ? 0.55 : 0.72;
      const k = clamp01((t - s.delay) / travel);
      m.visible = t >= s.delay && k < 1;
      if (!m.visible) return;

      if (from && !reduced) {
        const dx = x - from.x;
        const dy = y - from.y;
        const p = gain ? easeOut(k) : easeIn(k);
        const startX = gain ? from.x : x;
        const startY = gain ? from.y : y;
        const dir = gain ? 1 : -1;
        const sway = Math.sin(k * Math.PI) * 0.24 * Math.sin(s.angle);
        const zFrom = (gain ? from.lift : lift) + 0.35;
        const zTo = (gain ? lift : from.lift) + 0.35;
        m.position.set(
          startX + dir * dx * p + sway - x,
          startY + dir * dy * p + Math.cos(s.angle) * 0.16 * Math.sin(k * Math.PI) - y,
          zFrom + (zTo - zFrom) * p + 0.65 * 4 * k * (1 - k) - (lift + 0.14),
        );
      } else {
        const p = reduced ? 0.5 : gain ? 1 - easeOut(k) : easeOut(k);
        const a = s.angle + (reduced ? 0 : k * s.spin * 0.6);
        m.position.set(
          Math.cos(a) * s.radius * p,
          Math.sin(a) * s.radius * p,
          0.18 + s.height * (gain ? 1 - easeIn(k) : easeOut(k)),
        );
      }
      m.rotation.z = reduced ? 0 : k * s.spin;
      const sc = s.size * (0.65 + 0.55 * Math.sin(k * Math.PI));
      m.scale.set(sc, sc, 1);
      (m.material as MeshBasicMaterial).opacity = Math.sin(k * Math.PI);
    });
  });

  return (
    <group position={[x, y, lift + 0.14]}>
      <mesh ref={ring} geometry={RING} visible={false} raycast={() => null} renderOrder={11}>
        <meshBasicMaterial color={accent} transparent opacity={0} depthWrite={false} blending={AdditiveBlending} toneMapped={false} />
      </mesh>
      {seeds.map((_, i) => (
        <mesh key={i} ref={(m) => { motes.current[i] = m; }} geometry={PLANE} visible={false} raycast={() => null} renderOrder={13}>
          <meshBasicMaterial map={tex} color={i % 3 === 0 ? accent : primary} transparent opacity={0} depthWrite={false} blending={AdditiveBlending} side={DoubleSide} toneMapped={false} />
        </mesh>
      ))}
    </group>
  );
}

interface BurstItem {
  x: number;
  y: number;
  gain: boolean;
  count: number;
  from?: { x: number; y: number };
}
interface StarStep {
  key: string;
  bursts: BurstItem[];
  reduced: boolean;
  end: number;
}

function starStepOf(events: GameEvent[], view: GameView, prior: GameView | null, key: string): StarStep | null {
  const bursts: BurstItem[] = [];

  // Prefer explicit `stars` events when the server emits them.
  const starEvents = events.filter((e) => e.type === "stars" && (e.amount ?? 0) !== 0);
  if (starEvents.length) {
    for (const e of starEvents) {
      const pos = leaderAt(e.seat, view, prior) ?? { x: e.x, y: e.y };
      const src = e.cardId !== undefined ? (view.cards.find((c) => c.id === e.cardId) ?? prior?.cards.find((c) => c.id === e.cardId)) : undefined;
      const amt = e.amount ?? 0;
      bursts.push({
        x: pos.x,
        y: pos.y,
        gain: amt > 0,
        count: Math.min(18, Math.max(8, Math.abs(amt) * 4)),
        from: src ? { x: src.x, y: src.y } : undefined,
      });
    }
  } else {
    // Fall back to `ability` events for maxStars, zeroStars, starsPlus, starsMinus.
    for (const ab of events) {
      if (ab.type !== "ability" || !ab.op || !STAR_OPS.has(ab.op)) continue;
      const from = { x: ab.x, y: ab.y };
      if (ab.op === "maxStars" || ab.op === "starsPlus") {
        const pos = leaderAt(ab.seat, view, prior);
        if (pos) bursts.push({ x: pos.x, y: pos.y, gain: true, count: ab.op === "maxStars" ? 16 : 9, from });
      } else if (ab.op === "zeroStars") {
        const ownerSeat = view.seats.find((s) => s.index === ab.seat);
        const enemies = view.seats.filter((s) => s.alive && (!ownerSeat || s.team !== ownerSeat.team));
        for (const foe of enemies) {
          const pos = leaderAt(foe.index, view, prior);
          if (pos) bursts.push({ x: pos.x, y: pos.y, gain: false, count: 16, from });
        }
      } else if (ab.op === "starsMinus") {
        const pos = leaderAt(view.turn, view, prior);
        if (pos) bursts.push({ x: pos.x, y: pos.y, gain: false, count: 9, from });
      }
    }
  }

  if (!bursts.length) return null;
  const reduced = reducedMotion();
  return { key, bursts, reduced, end: reduced ? 0.85 : 1.45 };
}

function StarStepEffect({ step, liftAt, onDone }: {
  step: StarStep; liftAt: (x: number, y: number) => number; onDone: () => void;
}) {
  const clock = useRef(0);
  const done = useRef(false);
  const sounded = useRef(false);

  useFrame((state, delta) => {
    if (done.current) return;
    if (!sounded.current) {
      sounded.current = true;
      const anyGain = step.bursts.some((b) => b.gain);
      playSfx(anyGain ? "powerup" : "effect", 0.45);
    }
    clock.current += Math.min(delta, 0.05);
    if (clock.current >= step.end) { done.current = true; onDone(); return; }
    state.invalidate();
  });

  return (
    <>
      {step.bursts.map((b, i) => (
        <StarMotesBurst
          key={i}
          x={b.x}
          y={b.y}
          lift={liftAt(b.x, b.y)}
          clock={clock}
          gain={b.gain}
          count={b.count}
          from={b.from ? { ...b.from, lift: liftAt(b.from.x, b.from.y) } : undefined}
          reduced={step.reduced}
        />
      ))}
    </>
  );
}

/** Star motes added to or drained from deck leaders (starsPlus/starsMinus/zeroStars/maxStars). */
export default function StarMotes({ liftAt }: EffectProps) {
  const [items, finish] = useEffectQueue(starStepOf);
  return <>{items.map((s) => <StarStepEffect key={s.key} step={s} liftAt={liftAt} onDone={() => finish(s.key)} />)}</>;
}
