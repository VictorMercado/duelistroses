import { useEffect, useMemo, useRef } from "react";
import { useFrame } from "@react-three/fiber";
import { AdditiveBlending, CanvasTexture, Group, Mesh, MeshBasicMaterial, PlaneGeometry, SRGBColorSpace } from "three";
import { catalogCard } from "@/game/catalog";
import { playSfx } from "@/game/sfx";
import type { GameEvent, GameView } from "@/net/protocol";
import { castOf, clamp01, easeOut, useEffectQueue, type Played } from "../effectQueue";
import type { EffectProps } from "./types";

/*
 * Shield & Sword: over every monster it swaps, a sword and a shield appear
 * side by side and cross over each other to trade places, flashing as they
 * pass. Above the card its ATK / DEF flips like a sign to the swapped values.
 * The server sends one swapStats event per monster (effects.go, swapStats).
 */

const OPS = new Set(["swapStats"]);
const opOf = (num: number) => catalogCard(num)?.effect?.op;
const reducedMotion = () => typeof window !== "undefined" && window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;

const PLANE = new PlaneGeometry(1, 1);

// Timeline, in seconds from the step.
const AFTER_CAST = 0.5;
const STAGGER = 0.07;
const POP = 0.2; // icons pop in
const CROSS = 0.6; // they trade places
const HOLD = 0.45; // the new numbers stay up
const FADE = 0.3;
const ICON = 0.36;
const ICON_Z = 0.5;

const opacity = (m: Mesh | null | undefined, v: number) => { if (m) (m.material as MeshBasicMaterial).opacity = v; };

function canvasTexture(w: number, h: number, draw: (ctx: CanvasRenderingContext2D) => void) {
  const canvas = document.createElement("canvas");
  canvas.width = w;
  canvas.height = h;
  draw(canvas.getContext("2d")!);
  const t = new CanvasTexture(canvas);
  t.colorSpace = SRGBColorSpace;
  return t;
}

let swordTexture: CanvasTexture | null = null;
/** A sword, point up. */
function sword(): CanvasTexture {
  swordTexture ??= canvasTexture(128, 128, (ctx) => {
    ctx.lineJoin = "round";
    ctx.strokeStyle = "#2a1a08";
    ctx.lineWidth = 5;
    ctx.fillStyle = "#e8eef8";
    ctx.beginPath(); // blade
    ctx.moveTo(64, 6); ctx.lineTo(76, 26); ctx.lineTo(76, 88); ctx.lineTo(52, 88); ctx.lineTo(52, 26); ctx.closePath();
    ctx.stroke(); ctx.fill();
    ctx.fillStyle = "#f2c24a";
    ctx.beginPath(); // guard
    ctx.rect(32, 86, 64, 12);
    ctx.stroke(); ctx.fill();
    ctx.fillStyle = "#7a4a1e";
    ctx.beginPath(); // grip
    ctx.rect(57, 98, 14, 20);
    ctx.stroke(); ctx.fill();
    ctx.fillStyle = "#f2c24a";
    ctx.beginPath(); // pommel
    ctx.arc(64, 120, 6, 0, Math.PI * 2);
    ctx.stroke(); ctx.fill();
  });
  return swordTexture;
}

let shieldTexture: CanvasTexture | null = null;
/** A heater shield. */
function shield(): CanvasTexture {
  shieldTexture ??= canvasTexture(128, 128, (ctx) => {
    const outline = () => {
      ctx.beginPath();
      ctx.moveTo(18, 14); ctx.lineTo(110, 14); ctx.lineTo(110, 58);
      ctx.quadraticCurveTo(108, 100, 64, 122);
      ctx.quadraticCurveTo(20, 100, 18, 58); ctx.closePath();
    };
    ctx.lineJoin = "round";
    ctx.lineWidth = 6;
    ctx.strokeStyle = "#2a1a08";
    ctx.fillStyle = "#3d6fd6";
    outline(); ctx.stroke(); ctx.fill();
    ctx.strokeStyle = "#f2c24a";
    ctx.lineWidth = 5;
    outline(); ctx.stroke();
    ctx.beginPath(); // a cross on its face
    ctx.moveTo(64, 26); ctx.lineTo(64, 106); ctx.moveTo(32, 52); ctx.lineTo(96, 52);
    ctx.stroke();
  });
  return shieldTexture;
}

let glowTexture: CanvasTexture | null = null;
function glow(): CanvasTexture {
  glowTexture ??= canvasTexture(64, 64, (ctx) => {
    const g = ctx.createRadialGradient(32, 32, 0, 32, 32, 32);
    g.addColorStop(0, "rgba(255,255,255,1)");
    g.addColorStop(1, "rgba(255,255,255,0)");
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, 64, 64);
  });
  return glowTexture;
}

/** "ATK / DEF" as a little sign, made per card (and disposed with it). */
function statSign(atk: number, def: number) {
  return canvasTexture(256, 64, (ctx) => {
    ctx.fillStyle = "rgba(12,10,24,0.78)";
    ctx.beginPath();
    ctx.roundRect(4, 4, 248, 56, 14);
    ctx.fill();
    ctx.font = "bold 30px system-ui, sans-serif";
    ctx.textBaseline = "middle";
    ctx.textAlign = "right";
    ctx.fillStyle = "#ff9a6a";
    ctx.fillText(`${atk}`, 116, 34);
    ctx.textAlign = "center";
    ctx.fillStyle = "#cfd6e6";
    ctx.fillText("/", 128, 34);
    ctx.textAlign = "left";
    ctx.fillStyle = "#7fc4ff";
    ctx.fillText(`${def}`, 140, 34);
  });
}

interface Swapped { key: string; x: number; y: number; at: number; before?: [number, number]; after?: [number, number]; }
interface SwapAll extends Played { cards: Swapped[]; end: number; }

function make(events: GameEvent[], view: GameView, prior: GameView | null, key: string): SwapAll | null {
  if (!castOf(events, "spell", OPS, opOf)) return null;
  const fast = reducedMotion();
  const cards = events.filter((e) => e.type === "swapStats").map((e, i): Swapped => {
    const now = view.cards.find((c) => c.id === e.cardId);
    const was = prior?.cards.find((c) => c.id === e.cardId);
    // Numbers only for a card we can see.
    const known = now && now.num >= 0;
    const after: [number, number] | undefined = known ? [now.atk, now.def] : undefined;
    const before: [number, number] | undefined = known ? (was && was.num >= 0 ? [was.atk, was.def] : [now.def, now.atk]) : undefined;
    return { key: `${key}:${i}`, x: e.x, y: e.y, at: AFTER_CAST + (fast ? 0 : Math.min(i, 10) * STAGGER), before, after };
  });
  const last = Math.max(AFTER_CAST, ...cards.map((c) => c.at));
  return { key, cards, end: last + POP + CROSS + HOLD + FADE };
}

/** The sword, shield and sign over one monster. */
function SwapOver({ card, ground, upright, clock }: { card: Swapped; ground: number; upright: number; clock: { current: number; }; }) {
  const swordMesh = useRef<Mesh>(null);
  const shieldMesh = useRef<Mesh>(null);
  const flash = useRef<Mesh>(null);
  const sign = useRef<Group>(null);
  const oldSign = useRef<Mesh>(null);
  const newSign = useRef<Mesh>(null);
  const signs = useMemo(() => (card.before && card.after ? [statSign(...card.before), statSign(...card.after)] : null), [card.before, card.after]);
  useEffect(() => () => signs?.forEach((s) => s.dispose()), [signs]);

  useFrame(() => {
    const t = clock.current - card.at;
    const live = t >= 0;
    const pop = easeOut(t / POP);
    const p = clamp01((t - POP) / CROSS);
    const cross = p < 0.5 ? 2 * p * p : 1 - Math.pow(-2 * p + 2, 2) / 2;
    const fade = 1 - clamp01((t - POP - CROSS - HOLD) / FADE);
    const show = live ? pop * fade : 0;
    // Sword goes over the top from left to right, shield under from right to left.
    const x = 0.3 * Math.cos(Math.PI * cross);
    const arc = 0.22 * Math.sin(Math.PI * cross);
    const s = ICON * (0.4 + 0.6 * pop) * (1 + 0.25 * arc);
    if (swordMesh.current) {
      swordMesh.current.position.set(-x, 0.05 + arc, 0.02);
      swordMesh.current.rotation.z = -0.5 + cross;
      swordMesh.current.scale.set(s, s, 1);
      opacity(swordMesh.current, show);
    }
    if (shieldMesh.current) {
      shieldMesh.current.position.set(x, 0.05 - arc, 0);
      shieldMesh.current.scale.set(s, s, 1);
      opacity(shieldMesh.current, show);
    }
    if (flash.current) {
      const f = live ? Math.max(0, 1 - Math.abs(p - 0.5) / 0.18) : 0;
      flash.current.scale.set(0.3 + f * 0.6, 0.3 + f * 0.6, 1);
      opacity(flash.current, f * 0.9);
    }
    // The sign flips over (squashed to nothing) as the icons pass, showing the new numbers.
    if (sign.current) sign.current.scale.set(1, Math.max(0.02, Math.abs(Math.cos(Math.PI * cross))), 1);
    opacity(oldSign.current, cross < 0.5 ? show : 0);
    opacity(newSign.current, cross >= 0.5 ? show : 0);
  });

  return (
    <group position={[card.x, card.y, ground + 0.11 + ICON_Z]} rotation={[0, 0, upright]}>
      <mesh ref={shieldMesh} geometry={PLANE} renderOrder={12} raycast={() => null}>
        <meshBasicMaterial map={shield()} transparent opacity={0} depthWrite={false} toneMapped={false} />
      </mesh>
      <mesh ref={swordMesh} geometry={PLANE} renderOrder={13} raycast={() => null}>
        <meshBasicMaterial map={sword()} transparent opacity={0} depthWrite={false} toneMapped={false} />
      </mesh>
      <mesh ref={flash} geometry={PLANE} position={[0, 0.05, 0.04]} renderOrder={14} raycast={() => null}>
        <meshBasicMaterial map={glow()} color="#fff4c8" transparent opacity={0} depthWrite={false} blending={AdditiveBlending} toneMapped={false} />
      </mesh>
      {signs && (
        <group ref={sign} position={[0, 0.5, 0.04]}>
          <mesh ref={oldSign} geometry={PLANE} scale={[0.72, 0.18, 1]} renderOrder={14} raycast={() => null}>
            <meshBasicMaterial map={signs[0]} transparent opacity={0} depthWrite={false} toneMapped={false} />
          </mesh>
          <mesh ref={newSign} geometry={PLANE} scale={[0.72, 0.18, 1]} renderOrder={14} raycast={() => null}>
            <meshBasicMaterial map={signs[1]} transparent opacity={0} depthWrite={false} toneMapped={false} />
          </mesh>
        </group>
      )}
    </group>
  );
}

function SwapAllEffect({ swap, liftAt, upright, onDone }: { swap: SwapAll; liftAt: EffectProps["liftAt"]; upright: number; onDone: () => void; }) {
  const clock = useRef(0);
  const done = useRef(false);
  const sounded = useRef(false);
  useFrame((state, delta) => {
    if (done.current) return;
    clock.current += Math.min(delta, 0.05);
    if (clock.current >= swap.end) { done.current = true; onDone(); return; }
    if (!sounded.current && swap.cards.length && clock.current >= AFTER_CAST + POP + CROSS * 0.5) { sounded.current = true; playSfx("flip", 0.45); }
    state.invalidate(); // the board renders on demand: keep frames coming
  });
  return <>{swap.cards.map((c) => <SwapOver key={c.key} card={c} ground={liftAt(c.x, c.y)} upright={upright} clock={clock} />)}</>;
}

/** Shield & Sword's crossing icons and flipping stats over every monster. */
export default function ShieldAndSword({ liftAt, upright }: EffectProps) {
  const [swaps, finish] = useEffectQueue(make);
  return <>{swaps.map((s) => <SwapAllEffect key={s.key} swap={s} liftAt={liftAt} upright={upright} onDone={() => finish(s.key)} />)}</>;
}
