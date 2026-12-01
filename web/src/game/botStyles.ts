import type { BotStyle } from "@/stores/sessionStore";

/** The rule-based bot's personalities; '' leaves it to chance. */
export const BOT_STYLES: { id: BotStyle; label: string; note: string; }[] = [
  { id: "", label: "Random", note: "a surprise each duel" },
  { id: "balanced", label: "Balanced", note: "plays what looks best" },
  { id: "aggressive", label: "Aggressive", note: "leader charges, attacks fast" },
  { id: "builder", label: "Builder", note: "builds a field, then attacks" },
  { id: "defensive", label: "Defensive", note: "walls up and counters" },
];
