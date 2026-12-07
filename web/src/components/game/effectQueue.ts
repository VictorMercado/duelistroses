import { useEffect, useRef, useState } from "react";
import { useGameStore } from "@/stores/gameStore";
import { holdFlash } from "@/stores/activationStore";
import type { GameEvent, GameView } from "@/net/protocol";

/** Every board effect is keyed by the step that set it off. */
export interface Played { key: string; }

const clamp01 = (t: number) => Math.min(1, Math.max(0, t));
export { clamp01 };
export const easeOut = (t: number) => 1 - Math.pow(1 - clamp01(t), 3);
export const easeIn = (t: number) => Math.pow(clamp01(t), 2);

/**
 * A board effect's plumbing: each step's events are worked out (by `make`)
 * into one effect to play, or none. The spell's popup waits for every effect
 * playing (see holdFlash), taken as it starts; `finish` lets it go.
 */
export function useEffectQueue<T extends Played>(make: (events: GameEvent[], view: GameView, prior: GameView | null, key: string) => T | null) {
  const [effects, setEffects] = useState<T[]>([]);
  const holds = useRef(new Map<string, () => void>());
  const maker = useRef(make);
  useEffect(() => { maker.current = make; });
  useEffect(() => {
    const live = holds.current;
    const stop = useGameStore.subscribe((state, previous) => {
      if (state.eventSeq === previous.eventSeq || !state.view) return;
      const effect = maker.current(state.lastEvents, state.view, state.priorView, `${state.eventSeq}`);
      if (!effect) return;
      live.set(effect.key, holdFlash());
      setEffects((current) => [...current, effect]);
    });
    return () => { stop(); live.forEach((release) => release()); live.clear(); };
  }, []);
  const finish = (key: string) => {
    holds.current.get(key)?.();
    holds.current.delete(key);
    setEffects((current) => current.filter((e) => e.key !== key));
  };
  return [effects, finish] as const;
}

/** A spell or trap of these ops in a step, unless a counter trap negated it. */
export function castOf(events: GameEvent[], kind: "spell" | "trap", ops: Set<string>, opOf: (num: number) => string | undefined): GameEvent | undefined {
  const cast = events.find((e) => e.type === kind && ops.has(opOf(e.num ?? -1) ?? ""));
  if (!cast) return undefined;
  if (events.some((e) => e.type === "destroyed" && e.text === "negated" && e.cardId === cast.cardId)) return undefined;
  return cast;
}

/** Where a seat's deck leader stands, before the step or after it. */
export function leaderAt(seat: number, view: GameView, prior: GameView | null) {
  const s = (prior ?? view).seats.find((x) => x.index === seat) ?? view.seats.find((x) => x.index === seat);
  return s ? { x: s.leaderX, y: s.leaderY } : null;
}
