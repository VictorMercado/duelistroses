import { useRef } from "react";
import { useFrame } from "@react-three/fiber";
import { AdditiveBlending, CanvasTexture, Group, Mesh, MeshBasicMaterial, SRGBColorSpace, type Texture } from "three";
import { catalogCard } from "@/game/catalog";
import type { GameEvent, GameView } from "@/net/protocol";
import { castOf, clamp01, easeIn, easeOut, useEffectQueue } from "../effectQueue";
import { PLANE, SoundAt, WaveRing, dotTexture, planSweep, teamOf, useEffectClock, waveTexture, type Hit, type SweepPlan } from "./sideSweep";
import type { EffectProps } from "./types";

/*
 * Stop Defense (stopDefense): one red shockwave rolls out from the cast
 * square, and as it reaches each enemy monster that was in defense, red
 * chevrons slam down on it, pointing the way it attacks. The server has
 * already set it to attack; this only shows it.
 */

const OPS = new Set(["stopDefense"]);
const opOf = (num: number) => catalogCard(num)?.effect?.op;

const AFTER_CAST = 0.5;
const FALL = 0.14;
const HOLD = 0.35;
const FADE = 0.3;
const SLAM = FALL + HOLD + FADE;
const DROP = 0.9; // how high the chevrons fall from

interface Slam extends Hit { owner: number; }
interface Stop { key: string; plan: SweepPlan; hits: Slam[]; end: number; }

let chevrons: Texture | null = null;
function chevronTexture(): Texture {
  if (chevrons) return chevrons;
  const c = document.createElement("canvas");
  c.width = 128;
  c.height = 128;
  const ctx = c.getContext("2d");
  if (ctx) {
    ctx.lineJoin = "miter";
    ctx.lineCap = "butt";
    // Two chevrons pointing up (+y on the board), with a dark edge to read on any card.
    for (const [y, a] of [[44, 1], [84, 0.75]] as const) {
      ctx.beginPath();
      ctx.moveTo(22, y + 26);
      ctx.lineTo(64, y - 14);
      ctx.lineTo(106, y + 26);
      ctx.strokeStyle = `rgba(40,0,0,${0.9 * a})`;
      ctx.lineWidth = 26;
      ctx.stroke();
      ctx.strokeStyle = `rgba(255,${a === 1 ? 70 : 40},${a === 1 ? 50 : 30},${a})`;
      ctx.lineWidth = 16;
      ctx.stroke();
    }
  }
  const tex = new CanvasTexture(c);
  tex.colorSpace = SRGBColorSpace;
  chevrons = tex;
  return tex;
}

function make(events: GameEvent[], view: GameView, prior: GameView | null, key: string): Stop | null {
  const cast = castOf(events, "spell", OPS, opOf);
  if (!cast) return null;
  const team = teamOf(view, cast.seat);
  const wasDefending = new Set((prior?.cards ?? []).filter((c) => c.defense).map((c) => c.id));
  const forced = view.cards.filter((c) => !c.defense && wasDefending.has(c.id) && teamOf(view, c.owner) !== team);
  const { plan, hits } = planSweep(cast, forced, { start: AFTER_CAST, speed: 8, mode: "radial", maxTime: 0.8, minReach: 3 });
  const owner = new Map(forced.map((c) => [c.id, c.owner]));
  const slams = hits.map((h) => ({ ...h, owner: owner.get(h.id) ?? cast.seat }));
  const last = slams.length ? slams[slams.length - 1].at + SLAM : 0;
  return { key, plan, hits: slams, end: Math.max(plan.arrive + 0.3, last) + 0.05 };
}

function Chevrons({ hit, clock, lift, facing }: { hit: Slam; clock: { current: number; }; lift: number; facing: number; }) {
  const group = useRef<Group>(null);
  const arrows = useRef<Mesh>(null);
  const flash = useRef<Mesh>(null);
  const ring = useRef<Mesh>(null);
  useFrame(() => {
    const g = group.current;
    if (!g || !arrows.current || !flash.current || !ring.current) return;
    const t = clock.current - (hit.at - FALL); // they land as the wave arrives
    const on = t >= 0 && t < SLAM;
    g.visible = on;
    if (!on) return;
    const fall = easeIn(t / FALL);
    const after = t - FALL;
    const fade = 1 - clamp01((after - HOLD) / FADE);
    arrows.current.position.z = 0.1 + (1 - fall) * DROP;
    arrows.current.scale.setScalar(0.62 * (1.5 - 0.5 * fall) * (after > 0 ? 1 + 0.12 * Math.max(0, 1 - after / 0.12) : 1));
    (arrows.current.material as MeshBasicMaterial).opacity = (0.4 + 0.6 * fall) * fade;
    const burst = after >= 0 ? clamp01(after / 0.3) : 0;
    flash.current.visible = after >= 0 && burst < 1;
    (flash.current.material as MeshBasicMaterial).opacity = 0.9 * (1 - burst);
    ring.current.visible = after >= 0 && burst < 1;
    ring.current.scale.setScalar(0.5 + 0.9 * easeOut(burst));
    (ring.current.material as MeshBasicMaterial).opacity = 0.8 * (1 - burst);
  });
  return (
    <group ref={group} position={[hit.x, hit.y, lift + 0.11]} rotation={[0, 0, facing]} visible={false}>
      <mesh ref={arrows} geometry={PLANE} raycast={() => null} renderOrder={14}>
        <meshBasicMaterial map={chevronTexture()} transparent opacity={0} depthWrite={false} toneMapped={false} />
      </mesh>
      <mesh ref={flash} geometry={PLANE} position={[0, 0, 0.05]} scale={[0.9, 1.2, 1]} visible={false} raycast={() => null} renderOrder={12}>
        <meshBasicMaterial map={dotTexture()} color="#ff3a2a" transparent opacity={0} depthWrite={false} toneMapped={false} blending={AdditiveBlending} />
      </mesh>
      <mesh ref={ring} geometry={PLANE} position={[0, 0, 0.04]} visible={false} raycast={() => null} renderOrder={12}>
        <meshBasicMaterial map={waveTexture(false)} color="#ff5a3a" transparent opacity={0} depthWrite={false} toneMapped={false} blending={AdditiveBlending} />
      </mesh>
    </group>
  );
}

function Shock({ stop, liftAt, facingFor, onDone }: { stop: Stop; liftAt: EffectProps["liftAt"]; facingFor: EffectProps["facingFor"]; onDone: () => void; }) {
  const clock = useEffectClock(stop.end, onDone);
  return (
    <>
      <WaveRing plan={stop.plan} clock={clock} lift={liftAt(stop.plan.ox, stop.plan.oy)} look={{ color: "#ff3020", opacity: 0.85 }} linger={0.25} />
      {stop.hits.map((h) => <Chevrons key={h.id} hit={h} clock={clock} lift={liftAt(h.x, h.y)} facing={facingFor(h.owner)} />)}
      {stop.hits.slice(0, 3).map((h, i) => <SoundAt key={h.id} at={h.at} clock={clock} name="bonk" volume={i ? 0.3 : 0.5} />)}
    </>
  );
}

/** The shockwave and chevrons for every Stop Defense cast. */
export default function StopDefense({ liftAt, facingFor }: EffectProps) {
  const [items, finish] = useEffectQueue(make);
  return <>{items.map((s) => <Shock key={s.key} stop={s} liftAt={liftAt} facingFor={facingFor} onDone={() => finish(s.key)} />)}</>;
}
