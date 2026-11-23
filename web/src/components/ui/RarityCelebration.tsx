import { useEffect } from "react";
import CardFace from "./CardFace";
import { rarityInfo } from "@/const";
import { catalogCard } from "@/game/catalog";
import { useActivationStore } from "@/stores/activationStore";
import { nextRarity, useRarityStore } from "@/stores/rarityStore";

/**
 * "Rarity up!": a monster crossed a rarity threshold by destroying a monster
 * or finishing off a deck leader. Its card rises in the middle of the screen
 * at its new rarity, with light rays and a burst of sparks in the rarity's
 * colour, for about three seconds. It never blocks the duel (no pointer
 * events) and waits for the kill's own popup (ActivationFlash) to clear, so
 * the destroyed card shows first and the reward after.
 */

// Sparks flying out of the card: angle (deg), distance (vmin), delay (s), size (rem).
const SPARKS = Array.from({ length: 14 }, (_, i) => {
  const angle = (360 / 14) * i + (i % 2 ? 9 : -6);
  return [angle, 26 + (i % 3) * 7, (i % 4) * 0.06, 0.8 + (i % 3) * 0.35] as const;
});

export default function RarityCelebration() {
  const shown = useRarityStore((s) => s.queue[0]);
  const flashing = useActivationStore((s) => s.queue.length > 0);
  // Leaving the duel drops whatever was still waiting.
  useEffect(() => () => useRarityStore.setState({ queue: [] }), []);
  if (!shown || flashing) return null;

  const rarity = rarityInfo(shown.rarity);
  const name = catalogCard(shown.num)?.name ?? "A card";
  const style = { "--rarity": rarity.color } as React.CSSProperties;
  return (
    <div
      key={shown.key}
      onAnimationEnd={(e) => { if (e.target === e.currentTarget) nextRarity(); }}
      className="rarity-celebration pointer-events-none fixed inset-0 z-40 flex flex-col items-center justify-center gap-3 px-4 font-mono"
      style={style}
      role="status"
      aria-label={`${shown.mine ? "Your" : `${shown.who}'s`} ${name} is now ${rarity.name}`}
    >
      <div className="rarity-vignette absolute inset-0" />
      <p className="rarity-title relative text-2xl font-black tracking-[0.2em] text-white sm:text-4xl">RARITY UP!</p>
      <div className="relative w-36 [perspective:800px] sm:w-44 lg:w-52">
        {/* Rays turning slowly behind the card. */}
        <div className="rarity-rays absolute left-1/2 top-1/2 aspect-square w-[260%]" />
        <div className="rarity-card relative">
          <CardFace num={shown.num} rarity={shown.rarity} className="w-full" />
          <div className="rarity-burst pointer-events-none absolute inset-0 bg-white" />
        </div>
        {SPARKS.map(([angle, distance, delay, size], i) => (
          <span
            key={i}
            className="rarity-spark absolute left-1/2 top-1/2 leading-none text-white"
            style={{
              "--angle": `${angle}deg`, "--distance": `${distance}vmin`, animationDelay: `${delay}s`,
              fontSize: `${size}rem`, marginLeft: `${-size / 2}rem`, marginTop: `${-size / 2}rem`,
            } as React.CSSProperties}
          >
            ✦
          </span>
        ))}
      </div>
      <div className="rarity-name relative flex flex-col items-center gap-1 text-center">
        <p className="text-xl font-black tracking-widest sm:text-3xl" style={{ color: rarity.color }}>{rarity.name.toUpperCase()}</p>
        <p className="max-w-[85vw] truncate text-xs text-white/85 [text-shadow:0_0_6px_#000] sm:text-sm">
          {shown.mine ? `Your ${name} earned a new rarity!` : `${shown.who}'s ${name} earned a new rarity`}
        </p>
      </div>
    </div>
  );
}
