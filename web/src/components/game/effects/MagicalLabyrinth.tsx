import { useRef } from "react";
import { useFrame } from "@react-three/fiber";
import { AdditiveBlending, CanvasTexture, Mesh, MeshBasicMaterial, PlaneGeometry, RingGeometry, SRGBColorSpace } from "three";
import { catalogCard } from "@/game/catalog";
import type { GameEvent, GameView } from "@/net/protocol";
import { castOf, clamp01, easeOut, useEffectQueue } from "../effectQueue";
import { Streak } from "./Shift";
import type { EffectProps } from "./types";

/*
 * Magical Labyrinth: a labyrinth square elsewhere opens and the cast square
 * closes. A rune circle flares on the square that opens, a trail of glowing
 * runes traces a beam across to the cast square, and a second circle
 * flares there. The terrain swaps themselves animate on their own.
 */

const OPS = new Set(["magicLabyrinth"]);
const opOf = (num: number) => catalogCard(num)?.effect?.op;

const PLANE = new PlaneGeometry(1, 1);
const CIRCLE = new RingGeometry(0.38, 0.45, 40);
const RUNES = 6;

// Timeline, in seconds from the step: it waits for the spell's card to light up.
const AFTER_CAST = 0.5;
const PULSE = 0.55;
const TRACE_AT = AFTER_CAST + 0.15;
const TRACE = 0.8;
const LAND_AT = TRACE_AT + TRACE - 0.15;
const END = LAND_AT + PULSE + 0.05;

let runeTexture: CanvasTexture | null = null;
/** One angular rune in a ring, painted once. */
function rune() {
  if (runeTexture) return runeTexture;
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = 128;
  const g = canvas.getContext("2d");
  if (g) {
    g.strokeStyle = "#ffffff";
    g.lineCap = "round";
    g.lineJoin = "round";
    g.shadowColor = "#ffffff";
    g.shadowBlur = 8;
    g.lineWidth = 7;
    g.beginPath();
    g.arc(64, 64, 52, 0, Math.PI * 2);
    g.stroke();
    g.lineWidth = 9;
    g.beginPath();
    g.moveTo(52, 28); g.lineTo(52, 100);
    g.moveTo(52, 40); g.lineTo(80, 58); g.lineTo(52, 72);
    g.moveTo(52, 72); g.lineTo(82, 98);
    g.stroke();
  }
  runeTexture = new CanvasTexture(canvas);
  runeTexture.colorSpace = SRGBColorSpace;
  return runeTexture;
}

interface Square { x: number; y: number; }
interface Trace { key: string; from: Square | null; to: Square; }

function traceOf(events: GameEvent[], _view: GameView, _prior: GameView | null, key: string): Trace | null {
  const cast = castOf(events, "spell", OPS, opOf);
  if (!cast) return null;
  const terrains = events.filter((e) => e.type === "terrain" && e.seat === cast.seat);
  const opened = terrains.find((e) => e.text === "normal");
  const closed = terrains.find((e) => e.text === "labyrinth") ?? cast;
  return { key, from: opened ? { x: opened.x, y: opened.y } : null, to: { x: closed.x, y: closed.y } };
}

/** A rune circle that flares and spreads on a square from `at`. */
function Flare({ at, x, y, z, clock }: { at: number; x: number; y: number; z: number; clock: { current: number; }; }) {
  const ring = useRef<Mesh>(null);
  const glyph = useRef<Mesh>(null);
  useFrame(() => {
    const p = (clock.current - at) / PULSE;
    const on = p >= 0 && p < 1;
    const fade = 1 - clamp01((p - 0.45) / 0.55);
    if (ring.current) {
      ring.current.visible = on;
      ring.current.scale.setScalar(0.6 + easeOut(p) * 0.7);
      (ring.current.material as MeshBasicMaterial).opacity = 0.9 * fade;
    }
    if (glyph.current) {
      glyph.current.visible = on;
      glyph.current.scale.setScalar(0.55 + easeOut(p * 2) * 0.25);
      glyph.current.rotation.z = p * 1.2;
      (glyph.current.material as MeshBasicMaterial).opacity = fade;
    }
  });
  return (
    <group position={[x, y, z]}>
      <mesh ref={ring} geometry={CIRCLE} visible={false} raycast={() => null} renderOrder={11}>
        <meshBasicMaterial color="#c79bff" transparent opacity={0} depthWrite={false} blending={AdditiveBlending} toneMapped={false} />
      </mesh>
      <mesh ref={glyph} geometry={PLANE} visible={false} raycast={() => null} renderOrder={12}>
        <meshBasicMaterial map={rune()} color="#ffe2a8" transparent opacity={0} depthWrite={false} blending={AdditiveBlending} toneMapped={false} />
      </mesh>
    </group>
  );
}

/** Runes marching from one square to the other, each fading in behind the last. */
function RuneTrail({ from, to, z, clock }: { from: Square; to: Square; z: number; clock: { current: number; }; }) {
  const runes = useRef<(Mesh | null)[]>([]);
  useFrame(() => {
    const t = clock.current - TRACE_AT;
    runes.current.forEach((m, i) => {
      if (!m) return;
      // Rune i sits at its own stop along the path and lights when the trace passes it.
      const s = (i + 1) / (RUNES + 1);
      const lit = t / TRACE - s * 0.75;
      const on = lit >= 0 && lit < 0.6;
      m.visible = on;
      if (!on) return;
      m.position.set(from.x + (to.x - from.x) * s, from.y + (to.y - from.y) * s, z + Math.sin(lit * Math.PI) * 0.05);
      m.scale.setScalar(0.22 + 0.08 * Math.sin(lit * Math.PI));
      m.rotation.z = i * 1.9 + lit * 2;
      (m.material as MeshBasicMaterial).opacity = Math.sin((lit / 0.6) * Math.PI);
    });
  });
  return (
    <>
      {Array.from({ length: RUNES }, (_, i) => (
        <mesh key={i} ref={(m) => { runes.current[i] = m; }} geometry={PLANE} visible={false} raycast={() => null} renderOrder={13}>
          <meshBasicMaterial map={rune()} color={i % 2 ? "#ffd27a" : "#d6a8ff"} transparent opacity={0} depthWrite={false} blending={AdditiveBlending} toneMapped={false} />
        </mesh>
      ))}
    </>
  );
}

function TraceEffect({ trace, liftAt, onDone }: { trace: Trace; liftAt: EffectProps["liftAt"]; onDone: () => void; }) {
  const clock = useRef(0);
  const done = useRef(false);
  useFrame((state, delta) => {
    if (done.current) return;
    clock.current += Math.min(delta, 0.05);
    if (clock.current >= END) { done.current = true; onDone(); return; }
    state.invalidate(); // the board renders on demand: keep frames coming
  });
  const { from, to } = trace;
  const toZ = liftAt(to.x, to.y) + 0.13;
  const fromZ = from ? liftAt(from.x, from.y) + 0.13 : toZ;
  const pathZ = Math.max(fromZ, toZ) + 0.04;
  return (
    <>
      {from && <Flare at={AFTER_CAST} x={from.x} y={from.y} z={fromZ} clock={clock} />}
      {from && <Streak from={from} to={to} z={pathZ} at={TRACE_AT} span={TRACE} clock={clock} color="#fff0cf" glow="#9a5cff" width={0.06} />}
      {from && <RuneTrail from={from} to={to} z={pathZ + 0.01} clock={clock} />}
      <Flare at={from ? LAND_AT : AFTER_CAST} x={to.x} y={to.y} z={toZ} clock={clock} />
    </>
  );
}

/** A rune-traced beam from the labyrinth square that opens to the one Magical Labyrinth closes. */
export default function MagicalLabyrinth({ liftAt }: EffectProps) {
  const [traces, finish] = useEffectQueue(traceOf);
  return <>{traces.map((t) => <TraceEffect key={t.key} trace={t} liftAt={liftAt} onDone={() => finish(t.key)} />)}</>;
}
