import { useRef } from "react";
import { useFrame } from "@react-three/fiber";
import { AdditiveBlending, CanvasTexture, Mesh, MeshBasicMaterial, PlaneGeometry, RingGeometry, SRGBColorSpace } from "three";
import { catalogCard } from "@/game/catalog";
import type { GameEvent, GameView } from "@/net/protocol";
import { castOf, clamp01, easeIn, easeOut, leaderAt, useEffectQueue } from "../effectQueue";
import type { EffectProps } from "./types";

/*
 * Call of the Haunted: every monster of the caster's turns Zombie. A sickly
 * green fog wells up at the caster's deck leader (their side of the dead),
 * drifts out to each converted monster, coils round it, and the card flashes
 * zombie green as it changes type. The server sends one "retype" event per
 * card that changed (abilities.go, case "convert").
 */

const OPS = new Set(["convert"]);
const opOf = (num: number) => catalogCard(num)?.effect?.op;

const PLANE = new PlaneGeometry(1, 1);
const CARD = new PlaneGeometry(0.68, 0.98);
const RING = new RingGeometry(0.42, 0.5, 36);
const PUFFS = 5; // per monster
const WELL = 7; // at the source
const MAX_TARGETS = 10;

// Timeline, in seconds from the step: it waits for the spell's card to light up.
const AFTER_CAST = 0.5;
const SWELL = 0.4;
const TRAVEL_AT = AFTER_CAST + 0.2;
const TRAVEL = 0.6;
const WRAP = 0.75; // coiling round the card, after arriving
const FLASH_AT = TRAVEL_AT + TRAVEL + 0.3;
const FLASH = 0.45;
const FADE = 0.35;
const END = TRAVEL_AT + TRAVEL + WRAP + FADE + 0.05;

let fogTexture: CanvasTexture | null = null;
/** A soft round wisp of fog, painted once. */
function fog() {
  if (fogTexture) return fogTexture;
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = 64;
  const g = canvas.getContext("2d");
  if (g) {
    const grad = g.createRadialGradient(32, 32, 0, 32, 32, 32);
    grad.addColorStop(0, "rgba(255,255,255,0.9)");
    grad.addColorStop(0.45, "rgba(255,255,255,0.45)");
    grad.addColorStop(1, "rgba(255,255,255,0)");
    g.fillStyle = grad;
    g.fillRect(0, 0, 64, 64);
  }
  fogTexture = new CanvasTexture(canvas);
  fogTexture.colorSpace = SRGBColorSpace;
  return fogTexture;
}

interface Target { x: number; y: number; seat: number; }
interface Haunting { key: string; source: { x: number; y: number; }; targets: Target[]; }

function hauntingOf(events: GameEvent[], view: GameView, prior: GameView | null, key: string): Haunting | null {
  const cast = castOf(events, "spell", OPS, opOf);
  if (!cast) return null;
  const targets = events.filter((e) => e.type === "retype").slice(0, MAX_TARGETS).map((e) => ({ x: e.x, y: e.y, seat: e.seat }));
  const source = leaderAt(cast.seat, view, prior) ?? { x: cast.x, y: cast.y };
  return { key, source, targets };
}

/** Fog wisps, each painted with the shared texture; sickly green, normal blending (fog darkens, it doesn't glow). */
function Wisp({ setRef, tint }: { setRef: (m: Mesh | null) => void; tint: string; }) {
  return (
    <mesh ref={setRef} geometry={PLANE} visible={false} raycast={() => null} renderOrder={12}>
      <meshBasicMaterial map={fog()} color={tint} transparent opacity={0} depthWrite={false} toneMapped={false} />
    </mesh>
  );
}

function Possess({ target, index, source, liftAt, facing, clock }: {
  target: Target; index: number; source: { x: number; y: number; }; liftAt: EffectProps["liftAt"]; facing: number; clock: { current: number; };
}) {
  const wisps = useRef<(Mesh | null)[]>([]);
  const flash = useRef<Mesh>(null);
  const ring = useRef<Mesh>(null);
  const lift = liftAt(target.x, target.y);
  const srcLift = liftAt(source.x, source.y);
  const delay = index * 0.06;
  useFrame(() => {
    const t = clock.current - TRAVEL_AT - delay;
    const fade = 1 - clamp01((t - TRAVEL - WRAP) / FADE);
    wisps.current.forEach((m, i) => {
      if (!m) return;
      const lag = i * 0.05;
      const go = easeOut((t - lag) / TRAVEL);
      m.visible = t - lag >= 0 && fade > 0;
      if (!m.visible) return;
      // Out from the source in a low arc, then round and round the card.
      const wrap = Math.max(0, t - lag - TRAVEL);
      const spin = i * ((Math.PI * 2) / PUFFS) + wrap * 5.5;
      const r = 0.55 - 0.15 * easeOut(wrap / WRAP);
      const ox = Math.cos(spin) * r * go;
      const oy = Math.sin(spin) * r * go * 1.2;
      m.position.set(
        source.x + (target.x - source.x) * go + ox,
        source.y + (target.y - source.y) * go + oy,
        srcLift + (lift - srcLift) * go + 0.16 + Math.sin(go * Math.PI) * 0.35 + wrap * 0.12,
      );
      m.scale.setScalar(0.42 + 0.18 * Math.sin(i + t * 3));
      (m.material as MeshBasicMaterial).opacity = 0.55 * fade * clamp01((t - lag) / 0.15);
    });
    const f = (clock.current - FLASH_AT - delay) / FLASH;
    const lit = f >= 0 && f < 1;
    if (flash.current) {
      flash.current.visible = lit;
      (flash.current.material as MeshBasicMaterial).opacity = 0.9 * (f < 0.15 ? f / 0.15 : 1 - easeIn((f - 0.15) / 0.85));
    }
    if (ring.current) {
      ring.current.visible = lit;
      ring.current.scale.setScalar(0.9 + easeOut(f) * 0.8);
      (ring.current.material as MeshBasicMaterial).opacity = 0.8 * (1 - clamp01(f));
    }
  });
  return (
    <>
      {Array.from({ length: PUFFS }, (_, i) => <Wisp key={i} setRef={(m) => { wisps.current[i] = m; }} tint={i % 2 ? "#6f9a3c" : "#8fbf55"} />)}
      <group position={[target.x, target.y, lift + 0.13]} rotation={[0, 0, facing]}>
        <mesh ref={flash} geometry={CARD} visible={false} raycast={() => null} renderOrder={13}>
          <meshBasicMaterial color="#9dff4a" transparent opacity={0} depthWrite={false} blending={AdditiveBlending} toneMapped={false} />
        </mesh>
        <mesh ref={ring} geometry={RING} visible={false} raycast={() => null} renderOrder={14}>
          <meshBasicMaterial color="#5cff7a" transparent opacity={0} depthWrite={false} blending={AdditiveBlending} toneMapped={false} />
        </mesh>
      </group>
    </>
  );
}

/** The fog welling up at the source before it spreads. */
function Well({ source, lift, clock }: { source: { x: number; y: number; }; lift: number; clock: { current: number; }; }) {
  const wisps = useRef<(Mesh | null)[]>([]);
  useFrame(() => {
    const t = clock.current - AFTER_CAST;
    const fade = 1 - clamp01((t - SWELL - TRAVEL * 0.6) / 0.4);
    wisps.current.forEach((m, i) => {
      if (!m) return;
      const a = i * ((Math.PI * 2) / WELL) + t * 1.4;
      const s = easeOut(t / SWELL);
      m.visible = t >= 0 && fade > 0;
      if (!m.visible) return;
      m.position.set(source.x + Math.cos(a) * 0.3 * s, source.y + Math.sin(a) * 0.3 * s, lift + 0.12 + s * 0.25 + (i % 3) * 0.04);
      m.scale.setScalar(0.35 + s * 0.35);
      (m.material as MeshBasicMaterial).opacity = 0.5 * s * fade;
    });
  });
  return <>{Array.from({ length: WELL }, (_, i) => <Wisp key={i} setRef={(m) => { wisps.current[i] = m; }} tint={i % 2 ? "#4e7a2a" : "#7fae48"} />)}</>;
}

function HauntEffect({ haunting, liftAt, facingFor, onDone }: { haunting: Haunting; liftAt: EffectProps["liftAt"]; facingFor: EffectProps["facingFor"]; onDone: () => void; }) {
  const clock = useRef(0);
  const done = useRef(false);
  useFrame((state, delta) => {
    if (done.current) return;
    clock.current += Math.min(delta, 0.05);
    if (clock.current >= END + haunting.targets.length * 0.06) { done.current = true; onDone(); return; }
    state.invalidate(); // the board renders on demand: keep frames coming
  });
  const { source } = haunting;
  return (
    <>
      <Well source={source} lift={liftAt(source.x, source.y)} clock={clock} />
      {haunting.targets.map((t, i) => (
        <Possess key={i} target={t} index={i} source={source} liftAt={liftAt} facing={facingFor(t.seat)} clock={clock} />
      ))}
    </>
  );
}

/** Zombie fog from the caster's side to each monster Call of the Haunted converts. */
export default function CallOfTheHaunted({ liftAt, facingFor }: EffectProps) {
  const [hauntings, finish] = useEffectQueue(hauntingOf);
  return <>{hauntings.map((h) => <HauntEffect key={h.key} haunting={h} liftAt={liftAt} facingFor={facingFor} onDone={() => finish(h.key)} />)}</>;
}
