import { catalogCard } from "@/game/catalog";
import type { GameEvent, GameView } from "@/net/protocol";
import { castOf, useEffectQueue } from "../effectQueue";
import { Glint, SoundAt, SweepBand, planSweep, teamOf, useEffectClock, type Hit, type SweepPlan } from "./sideSweep";
import type { EffectProps } from "./types";

/*
 * Dark-Piercing Light (revealEnemy): a beam of white-gold light sweeps from
 * the cast square across the enemy side, and a glint lands on each card it
 * turns face up as the beam passes it (nearer cards first).
 */

const OPS = new Set(["revealEnemy"]);
const opOf = (num: number) => catalogCard(num)?.effect?.op;

const AFTER_CAST = 0.5;
const GLINT = 0.5;

interface Beam { key: string; plan: SweepPlan; hits: Hit[]; span: number; end: number; }

function make(events: GameEvent[], view: GameView, _prior: GameView | null, key: string): Beam | null {
  const cast = castOf(events, "spell", OPS, opOf);
  if (!cast) return null;
  const flipped = events
    .filter((e) => e.type === "reveal" && e.seat !== cast.seat)
    .map((e) => ({ id: e.cardId ?? 0, x: e.x, y: e.y }));
  // With nothing to turn over, the beam still sweeps toward the enemy leaders.
  const team = teamOf(view, cast.seat);
  const foes = view.seats.filter((s) => s.alive && s.team !== team);
  const toward = flipped.length || !foes.length ? undefined
    : { x: foes.reduce((s, f) => s + f.leaderX, 0) / foes.length, y: foes.reduce((s, f) => s + f.leaderY, 0) / foes.length };
  const { plan, hits } = planSweep(cast, flipped, { start: AFTER_CAST, speed: 6, mode: "linear", toward, maxTime: 1.0 });
  const last = hits.length ? hits[hits.length - 1].at + GLINT : 0;
  return { key, plan, hits, span: view.size + 2, end: Math.max(plan.arrive + 0.3, last) + 0.05 };
}

function Sweep({ beam, liftAt, onDone }: { beam: Beam; liftAt: EffectProps["liftAt"]; onDone: () => void; }) {
  const clock = useEffectClock(beam.end, onDone);
  return (
    <>
      <SweepBand plan={beam.plan} clock={clock} liftAt={liftAt} span={beam.span} thickness={1.1} look={{ color: "#ffd77a", opacity: 0.5 }} />
      <SweepBand plan={beam.plan} clock={clock} liftAt={liftAt} span={beam.span} thickness={0.3} look={{ color: "#fffbe8", opacity: 0.9 }} />
      {beam.hits.map((h, i) => (
        <Glint key={h.id || i} hit={h} clock={clock} lift={liftAt(h.x, h.y)} color={i % 2 ? "#fff3c4" : "#ffe08a"} life={GLINT} />
      ))}
      <SoundAt at={beam.plan.start} clock={clock} name="infoUp" volume={0.35} />
    </>
  );
}

/** The sweeping beam for every Dark-Piercing Light cast. */
export default function DarkPiercingLight({ liftAt }: EffectProps) {
  const [items, finish] = useEffectQueue(make);
  return <>{items.map((b) => <Sweep key={b.key} beam={b} liftAt={liftAt} onDone={() => finish(b.key)} />)}</>;
}
