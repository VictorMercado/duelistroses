import { useRef } from "react";
import { useFrame } from "@react-three/fiber";
import { AdditiveBlending, CanvasTexture, Mesh, MeshBasicMaterial, PlaneGeometry, SRGBColorSpace } from "three";
import { catalogCard } from "@/game/catalog";
import { playSfx } from "@/game/sfx";
import type { GameEvent, GameView } from "@/net/protocol";
import { castOf, clamp01, easeOut, useEffectQueue, type Played } from "../effectQueue";
import type { EffectProps } from "./types";

/*
 * Creature Swap: a swirl opens at the field's centre and every card crosses
 * through it to the square diagonally opposite, each leaving a streak of
 * light behind it from its old square to its new one. The cards themselves
 * are moved by the board; this only draws the swirl and the trails.
 */

const OPS = new Set(["creatureSwap"]);
const opOf = (num: number) => catalogCard(num)?.effect?.op;
const reducedMotion = () => typeof window !== "undefined" && window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;

const PLANE = new PlaneGeometry(1, 1);

// Timeline, in seconds from the step.
const AFTER_CAST = 0.5;
const SWIRL_OPEN = 0.35;
const TRAILS_FROM = AFTER_CAST + 0.2;
const TRAIL_STAGGER = 0.06;
const TRAIL_TIME = 0.6; // the head crosses...
const TAIL_LAG = 0.3; // ...and the tail follows it in
const SWIRL_CLOSE = 0.35;
const TRAIL_Z = 0.45;

const opacity = (m: Mesh | null | undefined, v: number) => { if (m) (m.material as MeshBasicMaterial).opacity = v; };
const easeInOut = (t: number) => (t < 0.5 ? 2 * t * t : 1 - Math.pow(-2 * t + 2, 2) / 2);

let swirlTexture: CanvasTexture | null = null;
/** Two arms of light winding into the middle, white on clear. */
function swirl(): CanvasTexture {
  if (swirlTexture) return swirlTexture;
  const size = 256, c = size / 2;
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = size;
  const ctx = canvas.getContext("2d")!;
  ctx.globalCompositeOperation = "lighter";
  for (let arm = 0; arm < 2; arm++) {
    for (let i = 0; i < 160; i++) {
      const r = 0.08 + (i / 160) * 0.88;
      const a = arm * Math.PI + 3.2 * Math.log(r + 0.05);
      ctx.fillStyle = `rgba(255,255,255,${0.35 * (1 - r)})`;
      ctx.beginPath();
      ctx.arc(c + Math.cos(a) * r * c, c + Math.sin(a) * r * c, 2 + 9 * r, 0, Math.PI * 2);
      ctx.fill();
    }
  }
  const g = ctx.createRadialGradient(c, c, 0, c, c, c * 0.45);
  g.addColorStop(0, "rgba(255,255,255,0.7)");
  g.addColorStop(1, "rgba(255,255,255,0)");
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, size, size);
  swirlTexture = new CanvasTexture(canvas);
  swirlTexture.colorSpace = SRGBColorSpace;
  return swirlTexture;
}

let streakTexture: CanvasTexture | null = null;
/** A streak, clear at its tail (left) and bright at its head (right), soft along its edges. */
function streak(): CanvasTexture {
  if (streakTexture) return streakTexture;
  const w = 128, h = 32;
  const canvas = document.createElement("canvas");
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext("2d")!;
  const along = ctx.createLinearGradient(0, 0, w, 0);
  along.addColorStop(0, "rgba(255,255,255,0)");
  along.addColorStop(0.85, "rgba(255,255,255,0.9)");
  along.addColorStop(1, "rgba(255,255,255,1)");
  ctx.fillStyle = along;
  ctx.fillRect(0, 0, w, h);
  ctx.globalCompositeOperation = "destination-in";
  const across = ctx.createLinearGradient(0, 0, 0, h);
  across.addColorStop(0, "rgba(0,0,0,0)");
  across.addColorStop(0.5, "rgba(0,0,0,1)");
  across.addColorStop(1, "rgba(0,0,0,0)");
  ctx.fillStyle = across;
  ctx.fillRect(0, 0, w, h);
  streakTexture = new CanvasTexture(canvas);
  return streakTexture;
}

interface Trail { key: string; fromX: number; fromY: number; toX: number; toY: number; at: number; }
interface Swap extends Played { trails: Trail[]; close: number; end: number; }

function make(events: GameEvent[], _view: GameView, prior: GameView | null, key: string): Swap | null {
  if (!castOf(events, "spell", OPS, opOf)) return null;
  const fast = reducedMotion();
  const trails: Trail[] = [];
  events.filter((e) => e.type === "move").forEach((e, i) => {
    const was = prior?.cards.find((c) => c.id === e.cardId);
    // Every card crosses to the opposite square, so its old one is the mirror of the new.
    const fromX = was?.x ?? -e.x, fromY = was?.y ?? -e.y;
    trails.push({ key: `${key}:${i}`, fromX, fromY, toX: e.x, toY: e.y, at: TRAILS_FROM + (fast ? 0 : Math.min(i, 8) * TRAIL_STAGGER) });
  });
  const close = Math.max(AFTER_CAST + SWIRL_OPEN + 0.5, ...trails.map((t) => t.at + TRAIL_TIME + TAIL_LAG));
  return { key, trails, close, end: close + SWIRL_CLOSE };
}

/** One card's streak of light from its old square to its new one. */
function TrailStreak({ trail, z, clock }: { trail: Trail; z: number; clock: { current: number; }; }) {
  const bar = useRef<Mesh>(null);
  const head = useRef<Mesh>(null);
  const dx = trail.toX - trail.fromX, dy = trail.toY - trail.fromY;
  const angle = Math.atan2(dy, dx);
  useFrame(() => {
    const t = clock.current - trail.at;
    const h = easeInOut(clamp01(t / TRAIL_TIME));
    const tl = easeInOut(clamp01((t - TAIL_LAG) / TRAIL_TIME));
    const live = t >= 0 && tl < 1;
    const len = Math.max(0.001, h - tl);
    if (bar.current) {
      bar.current.position.set(trail.fromX + dx * (h + tl) / 2, trail.fromY + dy * (h + tl) / 2, z);
      bar.current.scale.set(Math.hypot(dx, dy) * len, 0.42, 1);
      opacity(bar.current, live ? 0.85 : 0);
    }
    if (head.current) {
      head.current.position.set(trail.fromX + dx * h, trail.fromY + dy * h, z + 0.01);
      const s = 0.5 + 0.25 * Math.sin(Math.PI * h);
      head.current.scale.set(s, s, 1);
      opacity(head.current, live && h < 1 ? 0.9 : live ? 0.9 * (1 - clamp01((t - TRAIL_TIME) / TAIL_LAG)) : 0);
    }
  });
  return (
    <>
      <mesh ref={bar} geometry={PLANE} rotation={[0, 0, angle]} renderOrder={12} raycast={() => null}>
        <meshBasicMaterial map={streak()} color="#7fe9ff" transparent opacity={0} depthWrite={false} blending={AdditiveBlending} toneMapped={false} />
      </mesh>
      <mesh ref={head} geometry={PLANE} renderOrder={13} raycast={() => null}>
        <meshBasicMaterial map={swirl()} color="#e8fbff" transparent opacity={0} depthWrite={false} blending={AdditiveBlending} toneMapped={false} />
      </mesh>
    </>
  );
}

function SwapEffect({ swap, size, liftAt, onDone }: { swap: Swap; size: number; liftAt: EffectProps["liftAt"]; onDone: () => void; }) {
  const clock = useRef(0);
  const done = useRef(false);
  const sounded = useRef(false);
  const spin = useRef(0);
  const inner = useRef<Mesh>(null);
  const outer = useRef<Mesh>(null);
  // Over the highest square, so trails clear mountains on the way.
  const z = TRAIL_Z + liftAt(0, 0);
  const span = Math.min(3.2, size * 0.45);

  useFrame((state, delta) => {
    if (done.current) return;
    const dt = Math.min(delta, 0.05);
    clock.current += dt;
    const t = clock.current;
    if (t >= swap.end) { done.current = true; onDone(); return; }
    if (!sounded.current && t >= AFTER_CAST) { sounded.current = true; playSfx("effect", 0.35); }
    const open = easeOut((t - AFTER_CAST) / SWIRL_OPEN) * (t >= AFTER_CAST ? 1 : 0);
    const shut = clamp01((t - swap.close) / SWIRL_CLOSE);
    const s = span * open * (1 - shut * shut);
    spin.current += (2.5 + 4 * open) * dt;
    if (inner.current) {
      inner.current.scale.set(s, s, 1);
      inner.current.rotation.z = spin.current;
      opacity(inner.current, 0.85 * open * (1 - shut));
    }
    if (outer.current) {
      outer.current.scale.set(s * 1.5, s * 1.5, 1);
      outer.current.rotation.z = -spin.current * 0.6;
      opacity(outer.current, 0.5 * open * (1 - shut));
    }
    state.invalidate(); // the board renders on demand: keep frames coming
  });

  return (
    <group>
      <mesh ref={outer} geometry={PLANE} position={[0, 0, z - 0.02]} scale={[0.0001, 0.0001, 1]} renderOrder={10} raycast={() => null}>
        <meshBasicMaterial map={swirl()} color="#b05cff" transparent opacity={0} depthWrite={false} blending={AdditiveBlending} toneMapped={false} />
      </mesh>
      <mesh ref={inner} geometry={PLANE} position={[0, 0, z - 0.01]} scale={[0.0001, 0.0001, 1]} renderOrder={11} raycast={() => null}>
        <meshBasicMaterial map={swirl()} color="#5fe0ff" transparent opacity={0} depthWrite={false} blending={AdditiveBlending} toneMapped={false} />
      </mesh>
      {swap.trails.map((tr) => <TrailStreak key={tr.key} trail={tr} z={z} clock={clock} />)}
    </group>
  );
}

/** Creature Swap's swirl and crossing trails on the board. */
export default function CreatureSwap({ size, liftAt }: EffectProps) {
  const [swaps, finish] = useEffectQueue(make);
  return <>{swaps.map((s) => <SwapEffect key={s.key} swap={s} size={size} liftAt={liftAt} onDone={() => finish(s.key)} />)}</>;
}
