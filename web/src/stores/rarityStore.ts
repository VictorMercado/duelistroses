import { create } from 'zustand';
import type { Rarity } from '@/types';

/**
 * A card that just reached a new rarity, celebrated in the middle of the
 * screen (see components/ui/RarityCelebration). Several can arrive in one
 * update (a Raigeki-style sweep): they queue and play one after another.
 */
export interface RarityUp { key: number; who: string; num: number; rarity: Rarity; mine: boolean; }

export const useRarityStore = create<{ queue: RarityUp[]; }>(() => ({ queue: [] }));
let key = 0;

export function celebrateRarity(who: string, num: number, rarity: Rarity, mine: boolean) {
  useRarityStore.setState((s) => ({ queue: [...s.queue, { key: ++key, who, num, rarity, mine }] }));
}

export function nextRarity() {
  useRarityStore.setState((s) => ({ queue: s.queue.slice(1) }));
}
