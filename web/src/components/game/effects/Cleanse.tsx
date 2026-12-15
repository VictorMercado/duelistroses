import { useMemo, useRef } from "react";
import { useFrame } from "@react-three/fiber";
import { AdditiveBlending, CanvasTexture, Mesh, MeshBasicMaterial, NormalBlending, PlaneGeometry, RingGeometry, SRGBColorSpace } from "three";
import { catalogCard } from "@/game/catalog";
import { isDestruction, registerStrikes } from "@/game/destruction";
import { playSfx } from "@/game/sfx";
import type { GameEvent } from "@/net/protocol";
import { castOf, clamp01, easeOut, useEffectQueue, type Played } from "../effectQueue";
import type { EffectProps } from "./types";

/*
 * Cleanse (Magical Neutralizing Force Field, Cursebreaker): a ring of clean
 * light expands from the cast square over the whole field. Every card that
 * was spellbound wears a ring of chain links, and every card that was powered
 * up or down a few aura motes; as the ring passes, they shatter off and fly
 * away. A card the spell destroys goes as the ring reaches it (registerStrikes;
 * the destruction layer tears it up). The server sends a "cleansed" event per
 * card it cleared (text "bind" or "mods"; effects.go, cleanse).
 */

const OPS = new Set(["cleanse"]);
const opOf = (num: number) => catalogCard(num)?.effect?.op;
const reducedMotion = () => typeof window !== "undefined" && window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;

const PLANE = new PlaneGeometry(1, 1);
const RING = new RingGeometry(0.46, 0.5, 72);
const BAND = new RingGeometry(0.34, 0.5, 72);

// Timeline, in seconds from the step.
const AFTER_CAST = 0.5;
const RING_TIME = 1.2; // the ring crosses the field
const BURST = 0.6; // pieces flying off after the ring passes
const AFTER = 0.25;
const SHARDS = 8;

const opacity = (m: Mesh | null | undefined, v: number) => { if (m) (m.material as MeshBasicMaterial).opacity = v; };

let linkTexture: CanvasTexture | null = null;
/** One chain link, an outlined oval. */
function link(): CanvasTexture {
  if (linkTexture) return linkTexture;
  const canvas = document.createElement("canvas");
  canvas.width = 64;
  canvas.height = 64;
  const ctx = canvas.getContext("2d")!;
  ctx.strokeStyle = "#ffffff";
  ctx.lineWidth = 9;
  ctx.beginPath();
  ctx.ellipse(32, 32, 14, 25, 0, 0, Math.PI * 2);
  ctx.stroke();
  linkTexture = new CanvasTexture(canvas);
  linkTexture.colorSpace = SRGBColorSpace;
  return linkTexture;
}

let moteTexture: CanvasTexture | null = null;
function mote(): CanvasTexture {
  if (moteTexture) return moteTexture;
  const canvas = document.createElement("canvas");
  canvas.width = 64;
  canvas.height = 64;
  const ctx = canvas.getContext("2d")!;
  const g = ctx.createRadialGradient(32, 32, 0, 32, 32, 32);
  g.addColorStop(0, "rgba(255,255,255,1)");
  g.addColorStop(0.35, "rgba(255,255,255,0.6)");
  g.addColorStop(1, "rgba(255,255,255,0)");
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, 64, 64);
  moteTexture = new CanvasTexture(canvas);
  return moteTexture;
}

interface Freed { key: string; cardId?: number; x: number; y: number; kind: "bind" | "mods" | "destroyed"; at: number; }
interface Wave extends Played { x: number; y: number; reach: number; freed: Freed[]; end: number; }

/** The field's wave from one step: where it starts, how far it runs, and when it reaches each card. */
function waveOf(events: GameEvent[], size: number, key: string): Wave | null {
  const cast = castOf(events, "spell", OPS, opOf);
  if (!cast) return null;
  const half = size / 2;
  // Far enough to pass the farthest corner.
  const reach = Math.max(...[[-half, -half], [-half, half], [half, -half], [half, half]].map(([cx, cy]) => Math.hypot(cx - cast.x, cy - cast.y)));
  const fast = reducedMotion();
  const when = (x: number, y: number) => AFTER_CAST + (fast ? 0.2 : (Math.hypot(x - cast.x, y - cast.y) / reach) * RING_TIME);
  const freed: Freed[] = [
    ...events.filter((e) => e.type === "cleansed").map((e, i): Freed => ({
      key: `${key}:c${i}`, cardId: e.cardId, x: e.x, y: e.y, kind: e.text === "bind" ? "bind" : "mods", at: when(e.x, e.y),
    })),
    ...events.filter((e) => isDestruction(e) && e.cardId !== cast.cardId).map((e, i): Freed => ({
      key: `${key}:d${i}`, cardId: e.cardId, x: e.x, y: e.y, kind: "destroyed", at: when(e.x, e.y),
    })),
  ];
  const last = Math.max(AFTER_CAST + RING_TIME, ...freed.map((f) => f.at + BURST));
  return { key, x: cast.x, y: cast.y, reach, freed, end: last + AFTER };
}

// A card the field destroys goes as the ring reaches it.
registerStrikes("cleanse", (events, view) => new Map(
  (waveOf(events, view.size, "")?.freed ?? []).filter((f) => f.kind === "destroyed" && f.cardId != null).map((f) => [f.cardId!, { at: f.at }]),
));

/** What breaks off one card as the ring passes: chain links, aura motes, or just a flash. */
function Shatter({ freed, ground, clock }: { freed: Freed; ground: number; clock: { current: number; }; }) {
  const pieces = useRef<(Mesh | null)[]>([]);
  const flash = useRef<Mesh>(null);
  const count = freed.kind === "destroyed" ? 0 : SHARDS;
  const spec = useMemo(() => Array.from({ length: count }, (_, i) => {
    const a = (i / SHARDS) * Math.PI * 2;
    return { a, spin: (i % 2 ? 1 : -1) * (3 + (i % 3)), speed: 0.7 + ((i * 37) % 10) / 25 };
  }), [count]);
  const chain = freed.kind === "bind";

  useFrame(() => {
    const t = clock.current;
    const b = clamp01((t - freed.at) / BURST);
    const broken = t >= freed.at;
    const gone = b >= 1;
    // Before the ring: links ring the card (slowly turning); motes drift round it.
    pieces.current.forEach((m, i) => {
      if (!m) return;
      const s = spec[i];
      const orbit = chain ? 0.48 : 0.42 + 0.05 * Math.sin(t * 3 + i);
      const turn = chain ? t * 0.4 : t * 1.4;
      const a = s.a + turn;
      const out = broken ? easeOut(b) * s.speed : 0;
      const r = orbit + out;
      m.position.set(Math.cos(a) * r, Math.sin(a) * r, 0.15 + (chain ? 0 : 0.1 * Math.sin(t * 2 + i)) + out * 0.4 - b * b * 0.3);
      m.rotation.z = chain ? a + (broken ? s.spin * b : 0) : 0;
      const size = chain ? 0.2 : 0.16;
      m.scale.set(size * (1 - 0.4 * b), size * (1 - 0.4 * b), 1);
      const appear = clamp01((t - 0.1) / 0.3);
      opacity(m, gone ? 0 : (chain ? 0.95 : 0.85) * appear * (1 - b));
    });
    if (flash.current) {
      const f = broken && !gone ? 1 - b : 0;
      const s = 0.6 + easeOut(b) * 0.9;
      flash.current.scale.set(s, s * 1.3, 1);
      opacity(flash.current, 0.8 * f);
    }
  });

  return (
    <group position={[freed.x, freed.y, ground + 0.11]}>
      {spec.map((_, i) => (
        <mesh key={i} ref={(m) => { pieces.current[i] = m; }} geometry={PLANE} renderOrder={12} raycast={() => null}>
          <meshBasicMaterial
            map={chain ? link() : mote()}
            color={chain ? "#b9b2d6" : "#ffcf5a"}
            transparent opacity={0} depthWrite={false} toneMapped={false}
            blending={chain ? NormalBlending : AdditiveBlending}
          />
        </mesh>
      ))}
      <mesh ref={flash} geometry={PLANE} position={[0, 0, 0.2]} renderOrder={13} raycast={() => null}>
        <meshBasicMaterial map={mote()} color="#eafcff" transparent opacity={0} depthWrite={false} blending={AdditiveBlending} toneMapped={false} />
      </mesh>
    </group>
  );
}

function WaveEffect({ wave, liftAt, onDone }: { wave: Wave; liftAt: EffectProps["liftAt"]; onDone: () => void; }) {
  const clock = useRef(0);
  const done = useRef(false);
  const sounded = useRef(false);
  const ring = useRef<Mesh>(null);
  const band = useRef<Mesh>(null);
  const core = useRef<Mesh>(null);
  const fast = reducedMotion();
  const ground = liftAt(wave.x, wave.y);

  useFrame((state, delta) => {
    if (done.current) return;
    clock.current += Math.min(delta, 0.05);
    const t = clock.current;
    if (t >= wave.end) { done.current = true; onDone(); return; }
    if (!sounded.current && t >= AFTER_CAST) { sounded.current = true; playSfx("featherDuster", 0.35); }
    // RING radius is 0.5, so a scale of 2r puts the ring at r.
    const p = clamp01((t - AFTER_CAST) / (fast ? 0.2 : RING_TIME));
    const live = t >= AFTER_CAST && p < 1;
    const r = 0.2 + p * wave.reach;
    const fade = live ? Math.min(1, (1 - p) * 4) : 0;
    if (ring.current) { ring.current.scale.set(2 * r, 2 * r, 1); opacity(ring.current, 0.95 * fade); }
    if (band.current) { band.current.scale.set(2 * r, 2 * r, 1); opacity(band.current, 0.35 * fade); }
    if (core.current) {
      const c = clamp01((t - AFTER_CAST) / 0.5);
      const s = 0.6 + easeOut(c) * 1.2;
      core.current.scale.set(s, s, 1);
      opacity(core.current, t >= AFTER_CAST ? 0.8 * (1 - c) : 0);
    }
    state.invalidate(); // the board renders on demand: keep frames coming
  });

  return (
    <group>
      <group position={[wave.x, wave.y, ground + 0.16]}>
        <mesh ref={band} geometry={BAND} scale={[0.0001, 0.0001, 1]} renderOrder={10} raycast={() => null}>
          <meshBasicMaterial color="#7fdcff" transparent opacity={0} depthWrite={false} blending={AdditiveBlending} toneMapped={false} />
        </mesh>
        <mesh ref={ring} geometry={RING} scale={[0.0001, 0.0001, 1]} position={[0, 0, 0.01]} renderOrder={11} raycast={() => null}>
          <meshBasicMaterial color="#f2fdff" transparent opacity={0} depthWrite={false} blending={AdditiveBlending} toneMapped={false} />
        </mesh>
        <mesh ref={core} geometry={PLANE} position={[0, 0, 0.02]} renderOrder={12} raycast={() => null}>
          <meshBasicMaterial map={mote()} color="#bff3ff" transparent opacity={0} depthWrite={false} blending={AdditiveBlending} toneMapped={false} />
        </mesh>
      </group>
      {wave.freed.map((f) => <Shatter key={f.key} freed={f} ground={liftAt(f.x, f.y)} clock={clock} />)}
    </group>
  );
}

/** The cleansing ring of Magical Neutralizing Force Field and Cursebreaker. */
export default function Cleanse({ liftAt }: EffectProps) {
  const [waves, finish] = useEffectQueue((events, view, _prior, key) => waveOf(events, view.size, key));
  return <>{waves.map((w) => <WaveEffect key={w.key} wave={w} liftAt={liftAt} onDone={() => finish(w.key)} />)}</>;
}
