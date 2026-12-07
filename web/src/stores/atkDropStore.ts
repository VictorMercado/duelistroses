import { create } from 'zustand';

/** The floating red ATK-decrease popup on screen, if any (see components/ui/LifeGlow). */
export interface AtkDrop { key: number; amount: number; }

export const useAtkDropStore = create<{ shown: AtkDrop | null; }>(() => ({ shown: null }));
let key = 0;

export function showAtkDrop(amount: number) {
  if (amount <= 0) return;
  useAtkDropStore.setState({ shown: { key: ++key, amount } });
}

export function hideAtkDrop() {
  useAtkDropStore.setState({ shown: null });
}
