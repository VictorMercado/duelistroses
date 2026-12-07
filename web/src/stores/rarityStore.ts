import { create } from 'zustand';
import type { Rarity } from '@/types';

/**
 * The cards of ours that reached a new rarity in a duel. They are not shown
 * during the duel (the log and the card's foil tell it there): they wait for
 * us to return to the lobby, where each is celebrated in turn (see
 * components/ui/RarityCelebration). A card that rose twice is shown once, at
 * the rarity it ended on.
 */
export interface RarityUp { key: number; num: number; rarity: Rarity; }

export const useRarityStore = create<{ queue: RarityUp[]; }>(() => ({ queue: [] }));
let key = 0;

/** One of our cards reached `rarity`: kept for the lobby. */
export function earnRarity(num: number, rarity: Rarity) {
  useRarityStore.setState((s) => ({ queue: [...s.queue.filter((r) => r.num !== num), { key: ++key, num, rarity }] }));
}

export function nextRarity() {
  useRarityStore.setState((s) => ({ queue: s.queue.slice(1) }));
}
