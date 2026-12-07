import { useEffect, useRef, useState } from "react";
import { useFrame } from "@react-three/fiber";
import { SEAT_COLORS } from "@/const";
import { hearBlow, isDestruction, registerStrikes } from "@/game/destruction";
import { useGameStore } from "@/stores/gameStore";
import { useStageStore } from "@/stores/stageStore";
import { holdFlash } from "@/stores/activationStore";
import type { GameEvent, GameView } from "@/net/protocol";
import { Blade, Cut, type SlashMark } from "./WindSlash";
import { STRIKE_TRAVEL } from "./LeaderStrikes";

/*
 * A monster attacking: a blade of wind flies from the attacker and cuts a
 * cross through the monster or deck leader it attacks, hurt.wav playing as it
 * lands, so it is plain which card hit which. A leader's flash and the LP it
 * lost come as the blade lands (see LeaderStrikes). If the attacker loses and falls,
 * the defender's blade flies back and cuts it the same way. The cards each
 * blade destroys are the destruction layer's (game/destruction): they stand
 * until their blade lands, then are destroyed like any other card (its hurt
 * is the blade's: heard once).
 */

// Timeline, in seconds from the step.
const FLY = STRIKE_TRAVEL; // a blade's flight (a leader's hit waits for it)
const LINGER = 0.4; // after the last blade lands, while its cut fades

interface Slash { key: string; from: { x: number; y: number; }; mark: SlashMark; seat: number; color: string; }
interface Clash { key: string; slashes: Slash[]; end: number; }

/** An attack in one step's events, on a monster or (target -1) a deck leader. */
const attackIn = (events: GameEvent[]) => events.find((e) => e.type === "attack");

/** When the blades land: on the defender, then (if the attacker falls) back on the attacker. */
function timesOf(events: GameEvent[], attack: GameEvent) {
  const attackerFalls = attack.target !== -1 && events.some((e) => isDestruction(e) && e.cardId != null && e.cardId === attack.cardId);
  return { defender: FLY, attacker: attackerFalls ? 2 * FLY : null };
}

// Each monster a battle destroys goes as its blade lands.
registerStrikes("attack", (events) => {
  const strikes = new Map<number, { at: number; }>();
  const attack = attackIn(events);
  if (!attack) return strikes;
  const times = timesOf(events, attack);
  for (const e of events) {
    if (!isDestruction(e) || e.cardId == null) continue;
    strikes.set(e.cardId, { at: e.cardId === attack.cardId ? times.attacker ?? times.defender : times.defender });
  }
  return strikes;
});

/** Works out the blades of one step's attack, from where the attacker stood (the board before the step). */
function clashOf(events: GameEvent[], prior: GameView | null, view: GameView, key: string): Clash | null {
  const attack = attackIn(events);
  if (!attack || (attack.target != null && attack.target !== -1)) return null;
  const times = timesOf(events, attack);
  const to = { x: attack.x, y: attack.y };
  const same = (p: { x: number; y: number; }) => p.x === to.x && p.y === to.y;
  const fell = (id?: number) => events.find((e) => isDestruction(e) && id != null && e.cardId === id);

  // Where the attacker struck from: its square before the step, or where it fell.
  const stood = attack.cardId != null ? (prior ?? view).cards.find((c) => c.id === attack.cardId) : undefined;
  const attackerFell = fell(attack.cardId);
  const from = stood && !same(stood) ? { x: stood.x, y: stood.y }
    : attackerFell && !same(attackerFell) ? { x: attackerFell.x, y: attackerFell.y }
      : { x: to.x, y: to.y + 1 };
  const leaderAt = (v: GameView | null) => v?.seats.findIndex((s) => s.leaderX === to.x && s.leaderY === to.y) ?? -1;
  const leader = attack.target === -1 ? Math.max(leaderAt(prior), leaderAt(view)) : -1;
  const defenderSeat = (leader >= 0 ? leader : undefined)
    ?? fell(attack.target)?.seat
    ?? prior?.cards.find((c) => c.id === attack.target)?.owner
    ?? view.cards.find((c) => c.id === attack.target)?.owner
    ?? (attack.seat === 0 ? 1 : 0);

  const slashes: Slash[] = [{
    key: `${key}:hit`, from, seat: defenderSeat,
    mark: { ...to, launch: 0, hit: times.defender },
    color: SEAT_COLORS[attack.seat] ?? "#ffffff",
  }];
  if (times.attacker != null) {
    slashes.push({
      key: `${key}:back`, from: to, seat: attack.seat,
      mark: { ...from, launch: times.attacker - FLY, hit: times.attacker },
      color: SEAT_COLORS[defenderSeat] ?? "#ffffff",
    });
  }
  return { key, slashes, end: (times.attacker ?? times.defender) + LINGER };
}

function ClashEffect({ clash, liftAt, facingFor, onDone }: {
  clash: Clash; liftAt: (x: number, y: number) => number; facingFor: (seat: number) => number; onDone: () => void;
}) {
  const clock = useRef(0);
  const done = useRef(false);
  const landed = useRef(new Set<string>());
  useFrame((state, delta) => {
    if (done.current) return;
    clock.current += Math.min(delta, 0.05);
    // Each blade is heard on the frame it lands.
    for (const s of clash.slashes) {
      if (clock.current >= s.mark.hit && !landed.current.has(s.key)) { landed.current.add(s.key); hearBlow(); }
    }
    if (clock.current >= clash.end) { done.current = true; onDone(); return; }
    state.invalidate(); // the board renders on demand: keep frames coming
  });
  return (
    <>
      {clash.slashes.map((s) => {
        const lift = liftAt(s.mark.x, s.mark.y);
        const heading = Math.atan2(s.mark.y - s.from.y, s.mark.x - s.from.x);
        return (
          <group key={s.key}>
            <Blade from={s.from} mark={s.mark} lift={lift} clock={clock} glow={s.color} trail={s.color} core="#ffffff" />
            <Cut mark={s.mark} heading={heading} lift={lift} facing={facingFor(s.seat)} clock={clock} glow={s.color} flash="#fff6f2" />
          </group>
        );
      })}
    </>
  );
}

/** Attacks on the board: a blade of wind from the attacker through the monster or leader it attacks. */
export default function AttackSlashes({ liftAt, facingFor }: {
  liftAt: (x: number, y: number) => number; facingFor: (seat: number) => number;
}) {
  const [clashes, setClashes] = useState<Clash[]>([]);
  // The popup waits for each one (see holdFlash): taken as it starts, before the popup is queued.
  const holds = useRef(new Map<string, () => void>());
  useEffect(() => {
    const live = holds.current;
    const stop = useGameStore.subscribe((state, previous) => {
      if (state.eventSeq === previous.eventSeq || !state.view || useStageStore.getState().attackAnnounced) return;
      const clash = clashOf(state.lastEvents, state.priorView, state.view, `${state.eventSeq}`);
      if (!clash) return;
      live.set(clash.key, holdFlash());
      setClashes((current) => [...current, clash]);
    });
    return () => { stop(); live.forEach((release) => release()); live.clear(); };
  }, []);
  const finish = (key: string) => {
    holds.current.get(key)?.();
    holds.current.delete(key);
    setClashes((current) => current.filter((c) => c.key !== key));
  };
  return (
    <>
      {clashes.map((clash) => (
        <ClashEffect key={clash.key} clash={clash} liftAt={liftAt} facingFor={facingFor} onDone={() => finish(clash.key)} />
      ))}
    </>
  );
}
