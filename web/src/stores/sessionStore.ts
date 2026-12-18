import { create } from 'zustand';
import { persist } from 'zustand/middleware';
import type { RoseTeam, User } from '@/net/api';

interface SessionState {
  token: string | null;
  user: User | null;
  deckId: string;
  /** The map chosen in the lobby; empty for a random saved map, "generate" for a newly generated one. */
  mapId: string;
  /** The Claude model LLM opponents play as; empty for the server's default. */
  llmModel: string;
  /** The rule-based bot's personality an administrator picked; empty for a random one. */
  botStyle: BotStyle;
  /** Temporary live HUD preview while choosing a Rose allegiance (not persisted). */
  rosePreview: RoseTeam | null;
  /** Opens the Rose allegiance ceremony modal manually (e.g. from profile/header). */
  rosePickerOpen: boolean;
  setSession: (token: string | null, user: User | null) => void;
  setDeckId: (deckId: string) => void;
  setMapId: (mapId: string) => void;
  setLlmModel: (llmModel: string) => void;
  setBotStyle: (botStyle: BotStyle) => void;
  setRosePreview: (rose: RoseTeam | null) => void;
  setRosePickerOpen: (open: boolean) => void;
}

/** The rule-based bot's personalities, as the server names them. */
export type BotStyle = '' | 'balanced' | 'aggressive' | 'builder' | 'defensive';

/** The rose of the seat being played or watched, while a duel is on screen: it outranks the account's (see setDuelRose). */
let duelRose: RoseTeam | null = null;

function applyDomRose(rose: RoseTeam) {
  if (typeof document !== 'undefined') {
    document.documentElement.dataset.rose = duelRose ?? rose;
  }
}

/**
 * Themes the page with a duel's rose (the seat we play or watch) while the
 * duel is on screen; null goes back to the account's rose.
 */
export function setDuelRose(rose: RoseTeam | null) {
  duelRose = rose;
  const state = useSessionStore.getState();
  applyDomRose(state.rosePreview ?? state.user?.rose ?? 'red');
}

/** Who is signed in, with the token the game server issued. */
export const useSessionStore = create<SessionState>()(persist((set) => ({
  token: null,
  user: null,
  deckId: '',
  mapId: '',
  llmModel: '',
  botStyle: '',
  rosePreview: null,
  rosePickerOpen: false,
  // The chosen deck and map belong to whoever chose them: another account may not use them.
  setSession: (token, user) => set((state) => {
    const next = user?.id === state.user?.id
      ? { token, user, rosePreview: null }
      : { token, user, deckId: '', mapId: '', rosePreview: null, rosePickerOpen: false };
    applyDomRose(user?.rose ?? 'red');
    return next;
  }),
  setDeckId: (deckId) => set({ deckId }),
  setMapId: (mapId) => set({ mapId }),
  setLlmModel: (llmModel) => set({ llmModel }),
  setBotStyle: (botStyle) => set({ botStyle }),
  setRosePreview: (rosePreview) => set((state) => {
    applyDomRose(rosePreview ?? state.user?.rose ?? 'red');
    return { rosePreview };
  }),
  setRosePickerOpen: (rosePickerOpen) => set((state) => {
    if (!rosePickerOpen) applyDomRose(state.user?.rose ?? 'red');
    return { rosePickerOpen, rosePreview: rosePickerOpen ? state.rosePreview : null };
  }),
}), {
  name: 'duelist-session',
  partialize: (state) => ({
    token: state.token,
    user: state.user,
    deckId: state.deckId,
    mapId: state.mapId,
    llmModel: state.llmModel,
    botStyle: state.botStyle,
  }),
  onRehydrateStorage: () => (state) => {
    applyDomRose(state?.user?.rose ?? 'red');
  },
}));

/** Active Rose theme ("red" default when signed out or before selection). */
export function useActiveRose(): RoseTeam {
  return useSessionStore((s) => s.rosePreview ?? s.user?.rose ?? 'red');
}
