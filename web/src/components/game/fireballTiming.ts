import { catalogCard } from "@/game/catalog";
import type { GameEvent } from "@/net/protocol";
import { castOf } from "./effectQueue";

/*
 * When a burn spell's fireballs (see Fireballs) land, shared with what waits
 * for them: the leader's flash and LP number (LeaderStrikes), its reel
 * (GameBoard's Leader) and the screen's red glow (LifeGlow).
 */

export const BURNS = new Set(["burn", "burnPerEnemy"]);
export const opOf = (num: number) => catalogCard(num)?.effect?.op;

// Seconds from the step. The first waits for the spell's card to light up (see SpellCasts).
export const FIRST = 0.55;
export const FLY = 0.6;

/** When a burn spell's fireballs reach their leaders, in seconds from the step; null when the step burns no one. */
export function burnLanding(events: GameEvent[]): number | null {
  const cast = castOf(events, "spell", BURNS, opOf);
  if (!cast || !events.some((e) => e.type === "damage" && e.text === cast.text)) return null;
  return FIRST + FLY;
}
