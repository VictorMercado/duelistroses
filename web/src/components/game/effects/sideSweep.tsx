/* eslint-disable react-refresh/only-export-components -- the batch's shared sweep helpers: plain functions and pieces together */
import { useRef } from "react";
import { useFrame } from "@react-three/fiber";
import { AdditiveBlending, CanvasTexture, Group, Mesh, MeshBasicMaterial, NormalBlending, PlaneGeometry, SRGBColorSpace, type Texture } from "three";
import { playSfx } from "@/game/sfx";
import type { GameView } from "@/net/protocol";
import { clamp01 } from "../effectQueue";

/*
 * Shared pieces for spells that sweep over a side of the field: a plan of
 * when the sweep reaches each card, a band that travels across it, a wave
 * that rolls out from the cast square, and the clock that drives it all.
 */

export const reducedMotion = () => window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;

export const PLANE = new PlaneGeometry(1, 1);

export interface Point { x: number; y: number; }
export interface Hit extends Point { id: number; at: number; }

export interface SweepPlan {
  /** Where it starts (the cast square). */
  ox: number;
  oy: number;
  /** Direction a linear sweep travels in, radians about z. */
  angle: number;
  /** How far it travels, in squares. */
  reach: number;
  /** Seconds from the step it sets off, and squares a second. */
  start: number;
  speed: number;
  /** When it has gone its whole reach. */
  arrive: number;
}

/**
 * When a sweep from `origin` reaches each point. Linear: a band travels
 * toward `toward` (or the points' middle) and reaches each point as it
 * passes. Radial: a wave reaches each point by its distance. It never takes
 * longer than `maxTime` to cross.
 */
export function planSweep(
  origin: Point,
  points: (Point & { id: number; })[],
  opts: { start: number; speed: number; mode: "linear" | "radial"; toward?: Point; maxTime?: number; minReach?: number; },
): { plan: SweepPlan; hits: Hit[]; } {
  const fast = reducedMotion();
  let dx = 0, dy = 1;
  const aim = opts.toward ?? (points.length
    ? { x: points.reduce((s, p) => s + p.x, 0) / points.length, y: points.reduce((s, p) => s + p.y, 0) / points.length }
    : null);
  if (aim) {
    const len = Math.hypot(aim.x - origin.x, aim.y - origin.y);
    if (len > 0.01) { dx = (aim.x - origin.x) / len; dy = (aim.y - origin.y) / len; }
  }
  const dist = (p: Point) => opts.mode === "radial"
    ? Math.hypot(p.x - origin.x, p.y - origin.y)
    : Math.max(0, (p.x - origin.x) * dx + (p.y - origin.y) * dy);
  const far = points.reduce((m, p) => Math.max(m, dist(p)), 0);
  const reach = Math.max(opts.minReach ?? 2.5, far + 0.8);
  const speed = fast ? reach / 0.25 : Math.max(opts.speed, reach / (opts.maxTime ?? 1.2));
  const hits = points
    .map((p) => ({ ...p, at: opts.start + dist(p) / speed }))
    .sort((a, b) => a.at - b.at);
  return {
    plan: { ox: origin.x, oy: origin.y, angle: Math.atan2(dy, dx), reach, start: opts.start, speed, arrive: opts.start + reach / speed },
    hits,
  };
}

/** A seat's team, from the board. */
export const teamOf = (view: GameView, seat: number) => view.seats.find((s) => s.index === seat)?.team ?? seat;

/** Advances a paced clock for an effect, and calls onDone once at `end`. */
export function useEffectClock(end: number, onDone: () => void) {
  const clock = useRef(0);
  const done = useRef(false);
  useFrame((state, delta) => {
    if (done.current) return;
    clock.current += Math.min(delta, 0.05); // from delta: it is paced
    if (clock.current >= end) { done.current = true; onDone(); return; }
    state.invalidate(); // the board renders on demand: keep frames coming
  });
  return clock;
}

// --- textures (painted once) -----------------------------------------------------------

const cache = new Map<string, Texture>();
function painted(name: string, w: number, h: number, paint: (ctx: CanvasRenderingContext2D) => void): Texture {
  const had = cache.get(name);
  if (had) return had;
  const c = document.createElement("canvas");
  c.width = w;
  c.height = h;
  const ctx = c.getContext("2d");
  if (ctx) paint(ctx);
  const tex = new CanvasTexture(c);
  tex.colorSpace = SRGBColorSpace;
  cache.set(name, tex);
  return tex;
}

/** A band of light (or shadow): bright along its middle, soft at its ends. */
export const bandTexture = () => painted("band", 128, 64, (ctx) => {
  const across = ctx.createLinearGradient(0, 0, 0, 64);
  across.addColorStop(0, "rgba(255,255,255,0)");
  across.addColorStop(0.5, "rgba(255,255,255,1)");
  across.addColorStop(1, "rgba(255,255,255,0)");
  ctx.fillStyle = across;
  ctx.fillRect(0, 0, 128, 64);
  ctx.globalCompositeOperation = "destination-in";
  const along = ctx.createLinearGradient(0, 0, 128, 0);
  along.addColorStop(0, "rgba(255,255,255,0)");
  along.addColorStop(0.2, "rgba(255,255,255,1)");
  along.addColorStop(0.8, "rgba(255,255,255,1)");
  along.addColorStop(1, "rgba(255,255,255,0)");
  ctx.fillStyle = along;
  ctx.fillRect(0, 0, 128, 64);
});

/** A soft round dot, for glows and glints. */
export const dotTexture = () => painted("dot", 64, 64, (ctx) => {
  const g = ctx.createRadialGradient(32, 32, 0, 32, 32, 32);
  g.addColorStop(0, "rgba(255,255,255,1)");
  g.addColorStop(0.35, "rgba(255,255,255,0.55)");
  g.addColorStop(1, "rgba(255,255,255,0)");
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, 64, 64);
});

/** A soft ring; `filled` also shades the inside, fading toward the middle. */
export const waveTexture = (filled: boolean) => painted(filled ? "waveFilled" : "wave", 256, 256, (ctx) => {
  const g = ctx.createRadialGradient(128, 128, 0, 128, 128, 128);
  g.addColorStop(0, `rgba(255,255,255,${filled ? 0.25 : 0})`);
  g.addColorStop(0.72, `rgba(255,255,255,${filled ? 0.45 : 0})`);
  g.addColorStop(0.88, "rgba(255,255,255,1)");
  g.addColorStop(1, "rgba(255,255,255,0)");
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, 256, 256);
});

/** A card-sized patch with soft edges, to lay a veil or a sheen on a card. */
export const patchTexture = () => painted("patch", 64, 96, (ctx) => {
  const g = ctx.createRadialGradient(32, 48, 8, 32, 48, 52);
  g.addColorStop(0, "rgba(255,255,255,1)");
  g.addColorStop(0.6, "rgba(255,255,255,0.9)");
  g.addColorStop(1, "rgba(255,255,255,0)");
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, 64, 96);
});

// --- pieces ------------------------------------------------------------------------------

interface PieceLook {
  color: string;
  opacity: number;
  /** Glow (additive) or shadow (normal blending). */
  additive?: boolean;
}

/** A band that travels the plan's reach, square across its path. */
export function SweepBand({ plan, clock, liftAt, span, thickness, look }: {
  plan: SweepPlan; clock: { current: number; }; liftAt: (x: number, y: number) => number;
  /** How wide it is across its path, and how thick along it, in squares. */
  span: number; thickness: number; look: PieceLook;
}) {
  const mesh = useRef<Mesh>(null);
  useFrame(() => {
    const m = mesh.current;
    if (!m) return;
    const t = clock.current - plan.start;
    const d = t * plan.speed;
    const on = t >= 0 && d <= plan.reach + thickness;
    m.visible = on;
    if (!on) return;
    const along = d / plan.reach;
    const fade = clamp01(along / 0.12) * clamp01((1.05 - along) / 0.25);
    const wx = plan.ox + Math.cos(plan.angle) * d;
    const wy = plan.oy + Math.sin(plan.angle) * d;
    m.position.set(wx, wy, liftAt(Math.round(wx), Math.round(wy)) + 0.2);
    (m.material as MeshBasicMaterial).opacity = look.opacity * fade;
  });
  return (
    <mesh ref={mesh} geometry={PLANE} rotation={[0, 0, plan.angle - Math.PI / 2]} scale={[span, thickness, 1]} visible={false} raycast={() => null} renderOrder={12}>
      <meshBasicMaterial map={bandTexture()} color={look.color} transparent opacity={0} depthWrite={false} toneMapped={false} blending={look.additive === false ? NormalBlending : AdditiveBlending} />
    </mesh>
  );
}

/** A ring (or a filled wave) that rolls out from the plan's origin to its reach, then fades. */
export function WaveRing({ plan, clock, lift, filled, look, linger = 0.25 }: {
  plan: SweepPlan; clock: { current: number; }; lift: number; filled?: boolean; look: PieceLook;
  /** Seconds it takes to fade once it has rolled its reach. */
  linger?: number;
}) {
  const mesh = useRef<Mesh>(null);
  useFrame(() => {
    const m = mesh.current;
    if (!m) return;
    const t = clock.current - plan.start;
    const r = Math.min(t * plan.speed, plan.reach);
    const out = (clock.current - plan.arrive) / linger;
    const on = t >= 0 && out < 1;
    m.visible = on;
    if (!on) return;
    // The ring's bright edge sits at 0.88 of the texture's radius.
    m.scale.setScalar(Math.max(0.01, (r / 0.88) * 2));
    (m.material as MeshBasicMaterial).opacity = look.opacity * clamp01(t / 0.1) * (1 - clamp01(out));
  });
  return (
    <mesh ref={mesh} geometry={PLANE} position={[plan.ox, plan.oy, lift + 0.17]} visible={false} raycast={() => null} renderOrder={11}>
      <meshBasicMaterial map={waveTexture(!!filled)} color={look.color} transparent opacity={0} depthWrite={false} toneMapped={false} blending={look.additive === false ? NormalBlending : AdditiveBlending} />
    </mesh>
  );
}

/** A four-point glint that pops on a square at `at` and fades. */
export function Glint({ hit, clock, lift, color, size = 0.9, life = 0.5 }: {
  hit: Hit; clock: { current: number; }; lift: number; color: string; size?: number; life?: number;
}) {
  const group = useRef<Group>(null);
  const rays = useRef<(Mesh | null)[]>([]);
  useFrame(() => {
    const t = (clock.current - hit.at) / life;
    const on = t >= 0 && t < 1;
    const g = group.current;
    if (!g) return;
    g.visible = on;
    if (!on) return;
    const pop = t < 0.3 ? t / 0.3 : 1 - (t - 0.3) / 0.7;
    g.scale.setScalar(size * (0.4 + 0.8 * pop));
    g.rotation.z = t * 1.4;
    for (const r of rays.current) if (r) (r.material as MeshBasicMaterial).opacity = pop;
  });
  const mat = <meshBasicMaterial map={dotTexture()} color={color} transparent opacity={0} depthWrite={false} toneMapped={false} blending={AdditiveBlending} />;
  return (
    <group ref={group} position={[hit.x, hit.y, lift + 0.22]} visible={false}>
      <mesh ref={(m) => { rays.current[0] = m; }} geometry={PLANE} scale={[1, 0.08, 1]} raycast={() => null} renderOrder={13}>{mat}</mesh>
      <mesh ref={(m) => { rays.current[1] = m; }} geometry={PLANE} scale={[0.08, 1, 1]} raycast={() => null} renderOrder={13}>{mat}</mesh>
      <mesh ref={(m) => { rays.current[2] = m; }} geometry={PLANE} scale={[0.35, 0.35, 1]} raycast={() => null} renderOrder={13}>{mat}</mesh>
    </group>
  );
}

/** Plays one extra sound when the clock reaches `at` (the cast sound has already played). */
export function SoundAt({ at, clock, name, volume }: { at: number; clock: { current: number; }; name: Parameters<typeof playSfx>[0]; volume: number; }) {
  const played = useRef(false);
  useFrame(() => {
    if (played.current || clock.current < at) return;
    played.current = true;
    playSfx(name, volume);
  });
  return null;
}
