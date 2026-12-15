import { useRef } from "react";
import { useFrame } from "@react-three/fiber";
import { AdditiveBlending, Mesh, MeshBasicMaterial } from "three";
import { catalogCard } from "@/game/catalog";
import type { GameEvent, GameView } from "@/net/protocol";
import { castOf, clamp01, easeOut, useEffectQueue } from "../effectQueue";
import { Glint, PLANE, SoundAt, SweepBand, planSweep, teamOf, useEffectClock, waveTexture, type Hit, type SweepPlan } from "./sideSweep";
import type { EffectProps } from "./types";

/*
 * The Inexperienced Spy (spyTypes): a spyglass glint sweeps across the enemy
 * side, a lens ring catching on each hidden card. SpyMarks shows the type
 * icons for the caster from the start of the step, so this starts at once
 * rather than after the cast.
 */

const OPS = new Set(["spyTypes"]);
const opOf = (num: number) => catalogCard(num)?.effect?.op;

const START = 0.05;
const LENS = 0.55;

interface Spy { key: string; plan: SweepPlan; hits: Hit[]; span: number; end: number; }

function make(events: GameEvent[], view: GameView, _prior: GameView | null, key: string): Spy | null {
  const cast = castOf(events, "spell", OPS, opOf);
  if (!cast || !events.some((e) => e.type === "peek" && e.text === "types" && e.seat === cast.seat)) return null;
  const team = teamOf(view, cast.seat);
  const hidden = view.cards.filter((c) => (c.faceDown || c.hidden) && teamOf(view, c.owner) !== team);
  const foes = view.seats.filter((s) => s.alive && s.team !== team);
  const toward = hidden.length || !foes.length ? undefined
    : { x: foes.reduce((s, f) => s + f.leaderX, 0) / foes.length, y: foes.reduce((s, f) => s + f.leaderY, 0) / foes.length };
  const { plan, hits } = planSweep(cast, hidden, { start: START, speed: 9, mode: "linear", toward, maxTime: 0.6 });
  const last = hits.length ? hits[hits.length - 1].at + LENS : 0;
  return { key, plan, hits, span: view.size + 2, end: Math.max(plan.arrive + 0.25, last) + 0.05 };
}

/** A lens ring that narrows onto a card, as if a spyglass focused on it. */
function Lens({ hit, clock, lift }: { hit: Hit; clock: { current: number; }; lift: number; }) {
  const mesh = useRef<Mesh>(null);
  useFrame(() => {
    const m = mesh.current;
    if (!m) return;
    const t = (clock.current - hit.at) / LENS;
    const on = t >= 0 && t < 1;
    m.visible = on;
    if (!on) return;
    m.scale.setScalar(1.6 - 0.75 * easeOut(t / 0.5));
    (m.material as MeshBasicMaterial).opacity = 0.9 * clamp01(t / 0.15) * (1 - clamp01((t - 0.6) / 0.4));
  });
  return (
    <mesh ref={mesh} geometry={PLANE} position={[hit.x, hit.y, lift + 0.21]} visible={false} raycast={() => null} renderOrder={12}>
      <meshBasicMaterial map={waveTexture(false)} color="#7fe8ff" transparent opacity={0} depthWrite={false} toneMapped={false} blending={AdditiveBlending} />
    </mesh>
  );
}

function Sweep({ spy, liftAt, onDone }: { spy: Spy; liftAt: EffectProps["liftAt"]; onDone: () => void; }) {
  const clock = useEffectClock(spy.end, onDone);
  return (
    <>
      <SweepBand plan={spy.plan} clock={clock} liftAt={liftAt} span={spy.span} thickness={0.25} look={{ color: "#a8f0ff", opacity: 0.75 }} />
      {spy.hits.map((h) => (
        <group key={h.id}>
          <Lens hit={h} clock={clock} lift={liftAt(h.x, h.y)} />
          <Glint hit={{ ...h, x: h.x + 0.22, y: h.y + 0.3 }} clock={clock} lift={liftAt(h.x, h.y)} color="#e6fbff" size={0.55} life={0.4} />
        </group>
      ))}
      <SoundAt at={START} clock={clock} name="blip" volume={0.3} />
    </>
  );
}

/** The spyglass sweep for every Inexperienced Spy cast. */
export default function InexperiencedSpy({ liftAt }: EffectProps) {
  const [items, finish] = useEffectQueue(make);
  return <>{items.map((s) => <Sweep key={s.key} spy={s} liftAt={liftAt} onDone={() => finish(s.key)} />)}</>;
}
