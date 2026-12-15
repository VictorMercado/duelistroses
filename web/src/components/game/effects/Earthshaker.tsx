import { useMemo, useRef } from "react";
import { useFrame } from "@react-three/fiber";
import { CanvasTexture, Mesh, MeshBasicMaterial, PlaneGeometry, RingGeometry } from "three";
import { catalogCard } from "@/game/catalog";
import { playSfx } from "@/game/sfx";
import type { GameEvent, GameView } from "@/net/protocol";
import { castOf, clamp01, easeOut, useEffectQueue, type Played } from "../effectQueue";
import type { EffectProps } from "./types";

/*
 * Earthshaker: the whole field quakes. Tremor bands roll out from the cast
 * square and the ground haze shudders; dust bursts up off every square a card
 * was shaken loose from, then again where it lands. The camera stays still
 * (it is locked during announcements): the quake is all on the board.
 */

const OPS = new Set(["earthshaker"]);
const opOf = (num: number) => catalogCard(num)?.effect?.op;
const reducedMotion = () => typeof window !== "undefined" && window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;

const PLANE = new PlaneGeometry(1, 1);
const BAND = new RingGeometry(0.4, 0.5, 64);

// Timeline, in seconds from the step.
const AFTER_CAST = 0.5;
const QUAKE_FOR = 1.1; // the ground shudders
const BANDS = [0, 0.22, 0.44]; // tremor bands, after AFTER_CAST
const BAND_TIME = 0.9;
const LEAVE_AT = AFTER_CAST + 0.35; // dust off the old squares...
const LAND_AT = AFTER_CAST + 0.8; // ...and on the new ones
const PUFF_TIME = 0.75;
const CLUMPS = 5;

const opacity = (m: Mesh | null | undefined, v: number) => { if (m) (m.material as MeshBasicMaterial).opacity = v; };

let dotTexture: CanvasTexture | null = null;
/** A soft round puff of dust, white on clear (tinted by the material). */
function dot(): CanvasTexture {
  if (dotTexture) return dotTexture;
  const size = 64, c = size / 2;
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = size;
  const ctx = canvas.getContext("2d")!;
  const g = ctx.createRadialGradient(c, c, 0, c, c, c);
  g.addColorStop(0, "rgba(255,255,255,1)");
  g.addColorStop(0.5, "rgba(255,255,255,0.55)");
  g.addColorStop(1, "rgba(255,255,255,0)");
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, size, size);
  dotTexture = new CanvasTexture(canvas);
  return dotTexture;
}

let crackTexture: CanvasTexture | null = null;
/** Jagged cracks running out from the middle, white on clear. */
function cracks(): CanvasTexture {
  if (crackTexture) return crackTexture;
  const size = 256, c = size / 2;
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = size;
  const ctx = canvas.getContext("2d")!;
  let seed = 5;
  const rand = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  ctx.strokeStyle = "rgba(255,255,255,0.9)";
  ctx.lineCap = "round";
  for (let arm = 0; arm < 7; arm++) {
    let a = (arm / 7) * Math.PI * 2 + rand() * 0.5;
    let x = c, y = c, w = 5;
    ctx.beginPath();
    ctx.moveTo(x, y);
    for (let step = 0; step < 9; step++) {
      a += (rand() - 0.5) * 0.9;
      x += Math.cos(a) * 13;
      y += Math.sin(a) * 13;
      ctx.lineWidth = w;
      ctx.lineTo(x, y);
      w = Math.max(1, w * 0.82);
    }
    ctx.stroke();
  }
  crackTexture = new CanvasTexture(canvas);
  return crackTexture;
}

interface Puff { key: string; x: number; y: number; at: number; seed: number; }
interface Quake extends Played { x: number; y: number; puffs: Puff[]; end: number; }

function make(events: GameEvent[], _view: GameView, prior: GameView | null, key: string): Quake | null {
  const cast = castOf(events, "spell", OPS, opOf);
  if (!cast) return null;
  const fast = reducedMotion();
  const puffs: Puff[] = [];
  events.filter((e) => e.type === "move").forEach((e, i) => {
    const jitter = fast ? 0 : (((e.cardId ?? i) * 389) % 97) / 97 * 0.15;
    const was = prior?.cards.find((c) => c.id === e.cardId);
    if (was) puffs.push({ key: `${key}:o${i}`, x: was.x, y: was.y, at: LEAVE_AT + jitter, seed: i * 2 + 1 });
    puffs.push({ key: `${key}:n${i}`, x: e.x, y: e.y, at: LAND_AT + jitter, seed: i * 2 + 2 });
  });
  const last = Math.max(AFTER_CAST + QUAKE_FOR, ...puffs.map((p) => p.at + PUFF_TIME));
  return { key, x: cast.x, y: cast.y, puffs, end: last + 0.1 };
}

/** Dust thrown up off one square: a ring spreading over the ground and a few clumps tossed up. */
function DustPuff({ puff, ground, clock }: { puff: Puff; ground: number; clock: { current: number; }; }) {
  const ring = useRef<Mesh>(null);
  const clumps = useRef<(Mesh | null)[]>([]);
  const dirs = useMemo(() => Array.from({ length: CLUMPS }, (_, i) => {
    const a = (i / CLUMPS) * Math.PI * 2 + puff.seed * 1.7;
    return { dx: Math.cos(a), dy: Math.sin(a), up: 0.35 + ((puff.seed * 7 + i * 3) % 5) * 0.08 };
  }), [puff.seed]);
  useFrame(() => {
    const p = clamp01((clock.current - puff.at) / PUFF_TIME);
    const live = clock.current >= puff.at && p < 1;
    const fade = live ? (p < 0.15 ? p / 0.15 : 1 - (p - 0.15) / 0.85) : 0;
    if (ring.current) {
      const s = 0.4 + easeOut(p) * 0.9;
      ring.current.scale.set(s, s, 1);
      opacity(ring.current, 0.7 * fade);
    }
    clumps.current.forEach((m, i) => {
      if (!m) return;
      const d = dirs[i];
      const out = easeOut(p) * 0.45;
      m.position.set(d.dx * out, d.dy * out, 0.05 + d.up * Math.sin(p * Math.PI));
      const s = 0.18 + p * 0.22;
      m.scale.set(s, s, 1);
      opacity(m, 0.8 * fade);
    });
  });
  return (
    <group position={[puff.x, puff.y, ground + 0.13]}>
      <mesh ref={ring} geometry={PLANE} renderOrder={11} raycast={() => null}>
        <meshBasicMaterial map={dot()} color="#b89668" transparent opacity={0} depthWrite={false} toneMapped={false} />
      </mesh>
      {dirs.map((_, i) => (
        <mesh key={i} ref={(m) => { clumps.current[i] = m; }} geometry={PLANE} renderOrder={12} raycast={() => null}>
          <meshBasicMaterial map={dot()} color="#d6bb8e" transparent opacity={0} depthWrite={false} toneMapped={false} />
        </mesh>
      ))}
    </group>
  );
}

function QuakeEffect({ quake, size, liftAt, onDone }: { quake: Quake; size: number; liftAt: EffectProps["liftAt"]; onDone: () => void; }) {
  const clock = useRef(0);
  const done = useRef(false);
  const sounded = useRef(false);
  const haze = useRef<Mesh>(null);
  const crack = useRef<Mesh>(null);
  const bands = useRef<(Mesh | null)[]>([]);
  const shake = !reducedMotion();
  const ground = liftAt(quake.x, quake.y);
  const reach = size * 1.5;

  useFrame((state, delta) => {
    if (done.current) return;
    clock.current += Math.min(delta, 0.05);
    const t = clock.current;
    if (t >= quake.end) { done.current = true; onDone(); return; }
    if (!sounded.current && t >= AFTER_CAST) { sounded.current = true; playSfx("fissure", 0.35); }

    // The ground haze shudders, hardest at first.
    const q = clamp01((t - AFTER_CAST) / QUAKE_FOR);
    const live = t >= AFTER_CAST && q < 1;
    const strength = live ? Math.sin(Math.min(q * 6, 1) * Math.PI * 0.5) * (1 - q) : 0;
    if (haze.current) {
      const j = shake ? 0.06 * strength : 0;
      haze.current.position.set(j * Math.sin(t * 91), j * Math.cos(t * 77), 0.12);
      opacity(haze.current, 0.28 * strength);
    }
    if (crack.current) {
      const s = 0.6 + easeOut(q * 3) * 2.6;
      crack.current.scale.set(s, s, 1);
      opacity(crack.current, live ? 0.75 * Math.min(1, (1 - q) * 2) : 0);
    }
    bands.current.forEach((m, i) => {
      if (!m) return;
      const p = clamp01((t - AFTER_CAST - BANDS[i]) / BAND_TIME);
      const on = t >= AFTER_CAST + BANDS[i] && p < 1;
      const s = 0.5 + easeOut(p) * reach;
      m.scale.set(s, s, 1);
      opacity(m, on ? 0.55 * (1 - p) : 0);
    });
    state.invalidate(); // the board renders on demand: keep frames coming
  });

  const extent = size + 2;
  return (
    <group>
      <mesh ref={haze} geometry={PLANE} scale={[extent, extent, 1]} renderOrder={10} raycast={() => null}>
        <meshBasicMaterial color="#3b2a12" transparent opacity={0} depthWrite={false} toneMapped={false} />
      </mesh>
      <group position={[quake.x, quake.y, ground + 0.12]}>
        <mesh ref={crack} geometry={PLANE} renderOrder={11} raycast={() => null}>
          <meshBasicMaterial map={cracks()} color="#2a1a08" transparent opacity={0} depthWrite={false} toneMapped={false} />
        </mesh>
        {BANDS.map((_, i) => (
          <mesh key={i} ref={(m) => { bands.current[i] = m; }} geometry={BAND} position={[0, 0, 0.02]} renderOrder={11} raycast={() => null}>
            <meshBasicMaterial color="#a07c4a" transparent opacity={0} depthWrite={false} toneMapped={false} />
          </mesh>
        ))}
      </group>
      {quake.puffs.map((p) => <DustPuff key={p.key} puff={p} ground={liftAt(p.x, p.y)} clock={clock} />)}
    </group>
  );
}

/** Earthshaker's quake on the board. */
export default function Earthshaker({ size, liftAt }: EffectProps) {
  const [quakes, finish] = useEffectQueue(make);
  return <>{quakes.map((q) => <QuakeEffect key={q.key} quake={q} size={size} liftAt={liftAt} onDone={() => finish(q.key)} />)}</>;
}
