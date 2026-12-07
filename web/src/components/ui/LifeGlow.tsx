import { useEffect, useState } from "react";
import { useGameStore } from "@/stores/gameStore";
import { hideAtkDrop, useAtkDropStore } from "@/stores/atkDropStore";
import type { GameEvent } from "@/net/protocol";
import { burnLanding } from "@/components/game/fireballTiming";

/**
 * A player's LP changing: an aura glows in from the edges of the screen, and
 * as it starts to fade the LP changed rises over the board, gone just before
 * the aura is. White with a green "+500" for LP gained, red with a red "-500"
 * for LP lost to a card's effect (a burn). Battle damage shows none of this:
 * the battle overlay already tells the difference, and the hit is heard as
 * the attacker's blade lands (hurt.wav, see AttackSlashes). Played as the step
 * plays (see game/director); it never blocks the board (no pointer events).
 * Changes of one kind in one step show as one, added up.
 */
const inBattle = (e: GameEvent) => e.text === "battle" || e.text === "direct attack";

const KINDS = {
  heal: { event: "heal", sign: "+", glow: "heal-glow", amount: "heal-amount text-emerald-400" },
  damage: { event: "damage", sign: "-", glow: "hurt-glow", amount: "hurt-amount text-red-500" },
};

export default function LifeGlow({ kind }: { kind: keyof typeof KINDS; }) {
  const style = KINDS[kind];
  const [shown, setShown] = useState<{ key: number; amount: number; } | null>(null);
  const [timers] = useState<ReturnType<typeof setTimeout>[]>(() => []);
  useEffect(() => useGameStore.subscribe((state, previous) => {
    if (state.eventSeq === previous.eventSeq) return;
    const amount = state.lastEvents.filter((e: GameEvent) => e.type === style.event && !inBattle(e)).reduce((sum, e) => sum + Math.max(0, e.amount ?? 0), 0);
    if (amount <= 0) return;
    const show = () => setShown((current) => ({ key: (current?.key ?? 0) + 1, amount }));
    // A burn spell's LP goes as its fireball lands on the leader (see Fireballs).
    const wait = style.event === "damage" ? burnLanding(state.lastEvents) : null;
    if (wait) timers.push(setTimeout(show, wait * 1000));
    else show();
  }), [style.event, timers]);
  useEffect(() => () => timers.forEach(clearTimeout), [timers]);
  if (!shown) return null;
  return (
    <div
      key={shown.key}
      className={`${style.glow} pointer-events-none fixed inset-0 z-30 flex items-start justify-center pt-[22vh] font-mono`}
      aria-live="polite"
      onAnimationEnd={(e) => { if (e.target === e.currentTarget) setShown(null); }}
    >
      <span className={`${style.amount} text-5xl font-black sm:text-7xl`}>{style.sign}{shown.amount}</span>
    </div>
  );
}

export function AtkDropFloat() {
  const shown = useAtkDropStore((s) => s.shown);
  if (!shown) return null;
  return (
    <div
      key={shown.key}
      className="pointer-events-none fixed inset-0 z-30 flex items-start justify-center pt-[22vh] font-mono"
      aria-live="polite"
    >
      <span
        className="atk-drop text-5xl font-black text-red-500 sm:text-7xl"
        onAnimationEnd={hideAtkDrop}
      >
        -{shown.amount} <span className="text-3xl sm:text-5xl">ATK</span>
      </span>
    </div>
  );
}
