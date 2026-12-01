import { create } from 'zustand';
import type { CardView } from '@/net/protocol';

/**
 * What the board shows differently from the server's latest state while that
 * state's steps are still being played back (see game/director): the server
 * sends where things ended up, the board catches up one step at a time.
 *
 * - `withheld`: cards already in the state that have not been put on the
 *   board yet (a fusion's result, until the fusion has played).
 * - `ghosts`: cards the state no longer has that the board keeps showing
 *   until the step that takes them away (a monster about to be crushed, a
 *   fusion's material still standing on its square). They are only drawn:
 *   nothing can be done with them.
 */
interface StageState {
  withheld: number[];
  ghosts: CardView[];
  /** A short announcement over the board ("FUSION"), see components/ui/BeatBanner. */
  banner: Banner | null;
  set: (stage: { withheld: number[]; ghosts: CardView[]; }) => void;
  /** Puts withheld cards on the board, takes ghosts off it, adds ghosts of cards only seen in passing, and turns ghosts face up. */
  advance: (step: { reveal?: number[]; drop?: number[]; add?: CardView[]; flip?: { id: number; num: number; }[]; }) => void;
  clear: () => void;
}

export interface Banner { key: number; title: string; who: string; seat: number; high?: boolean; }

export const useStageStore = create<StageState>()((set) => ({
  withheld: [],
  ghosts: [],
  banner: null,
  set: ({ withheld, ghosts }) => set({ withheld, ghosts }),
  advance: ({ reveal = [], drop = [], add = [], flip = [] }) => set((s) => {
    if (!reveal.length && !drop.length && !add.length && !flip.length) return s;
    const gone = new Set(drop);
    // A card turned face up in this step (a spell flipped to cast it) that a later step takes away.
    const turned = new Map(flip.map((f) => [f.id, f.num]));
    const ghosts = s.ghosts.map((g) => (turned.has(g.id) ? { ...g, num: turned.get(g.id)!, faceDown: false, hidden: false } : g));
    return {
      withheld: reveal.length ? s.withheld.filter((id) => !reveal.includes(id)) : s.withheld,
      ghosts: [...ghosts.filter((g) => !gone.has(g.id)), ...add.filter((g) => !gone.has(g.id))],
    };
  }),
  clear: () => set({ withheld: [], ghosts: [], banner: null }),
}));

let bannerKey = 0;
let bannerDone: (() => void) | null = null;

/** Shows a banner; resolves once it has gone (see BeatBanner). high puts it near the top, clear of an animation in the middle. */
export function showBanner(title: string, who: string, seat: number, high = false): Promise<void> {
  bannerDone?.();
  return new Promise((resolve) => {
    bannerDone = resolve;
    useStageStore.setState({ banner: { key: ++bannerKey, title, who, seat, high } });
  });
}

/** The banner on screen is done. */
export function hideBanner() {
  useStageStore.setState({ banner: null });
  const done = bannerDone;
  bannerDone = null;
  done?.();
}
