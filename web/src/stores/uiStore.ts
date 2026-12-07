import { create } from 'zustand';
import { persist } from 'zustand/middleware';
import { BOARD_SIZE } from '@/const';

interface UIState {
  // Camera controls
  enableZoom: boolean;
  enableRotate: boolean;
  enablePan: boolean;
  enableFreeCamera: boolean;

  // Display settings
  showControlPanel: boolean;
  showTiles: boolean;
  showTilePositions: boolean;
  showFPS: boolean;
  showCards: boolean;
  /** The lobby's chosen deck laid out on the board behind the menu (off shows the bare field). */
  showMenuDeck: boolean;
  /** The table and its squares behind the menu (off leaves the deck's cards on their own). */
  showMenuBoard: boolean;
  setShowMenuBoard: (show: boolean) => void;
  setShowMenuDeck: (show: boolean) => void;
  showPlayers: boolean;
  showSettings: boolean;
  showKeyBindings: boolean;
  show3jsStats: boolean;
  /** Battery saver: freeze card shimmer and render at a lower resolution. */
  lowPower: boolean;

  // Game state UI
  showCardDetails: boolean;
  showPlayerDetails: boolean;
  showDevTools: boolean;

  /**
   * The arena display's own settings (see ArenaDisplay): quarter turns of the
   * board, looking straight down so the screen can lie on a table, and
   * whether each player's d-pad follows their own edge of the table.
   */
  arenaTurn: number;
  arenaFlat: boolean;
  arenaSeatControls: boolean;
  setArenaTurn: (quarters: number) => void;
  setArenaFlat: (on: boolean) => void;
  setArenaSeatControls: (on: boolean) => void;
  /**
   * Sandbox only: this screen shows the board as the arena display would
   * (turned and tilted or flat as set above), and the d-pad follows the
   * direction the server gives the seat being played, as a phone's would.
   */
  arenaTest: boolean;
  setArenaTest: (on: boolean) => void;

  boardSize: number;
  tileArrangement: 'random' | 'player' | 'opponent';
  // Actions
  setShowControlPanel: (show: boolean) => void;
  setEnableZoom: (enable: boolean) => void;
  setEnableRotate: (enable: boolean) => void;
  setEnablePan: (enable: boolean) => void;
  setEnableFreeCamera: (enable: boolean) => void;
  setShowTiles: (show: boolean) => void;
  setShowTilePositions: (show: boolean) => void;
  setShowFPS: (show: boolean) => void;
  setShowCardDetails: (show: boolean) => void;
  setShowPlayerDetails: (show: boolean) => void;
  setShowSettings: (show: boolean) => void;
  setShowKeyBindings: (show: boolean) => void;
  setShowCards: (show: boolean) => void;
  setShowPlayers: (show: boolean) => void;
  setShow3jsStats: (show: boolean) => void;
  setLowPower: (on: boolean) => void;

  setBoardSize: (size: number) => void;
  setTileArrangement: (arrangement: 'random' | 'player' | 'opponent') => void;
  setShowDevTools: (show: boolean) => void;
}

export const useUIStore = create<UIState>()(persist((set) => ({
  // Initial state
  enableFreeCamera: false,
  enableZoom: true,
  enableRotate: true,
  enablePan: true,
  showControlPanel: false,
  showTiles: true,
  showTilePositions: false,
  showFPS: false,
  showCardDetails: false,
  showPlayerDetails: false,
  showSettings: false,
  hoveredTile: null,
  showKeyBindings: true,
  showCards: true,
  showMenuDeck: true,
  showMenuBoard: true,
  showPlayers: true,
  show3jsStats: false,
  // On by default for touch devices (phones and tablets run on battery).
  lowPower: typeof window !== 'undefined' && window.matchMedia?.('(pointer: coarse)').matches === true,
  arenaTurn: 0,
  arenaFlat: false,
  arenaSeatControls: false,
  setArenaTurn: (quarters) => set({ arenaTurn: ((quarters % 4) + 4) % 4 }),
  setArenaFlat: (on) => set({ arenaFlat: on }),
  setArenaSeatControls: (on) => set({ arenaSeatControls: on }),
  arenaTest: false,
  setArenaTest: (on) => set({ arenaTest: on }),
  boardSize: BOARD_SIZE,
  tileArrangement: 'random',
  showDevTools: false,

  // Actions
  setShowControlPanel: (show) => set({ showControlPanel: show }),
  setEnableZoom: (enable) => set({ enableZoom: enable }),
  setEnableRotate: (enable) => set({ enableRotate: enable }),
  setEnablePan: (enable) => set({ enablePan: enable }),
  setEnableFreeCamera: (enable) => set({ enableFreeCamera: enable }),
  setShowTiles: (show) => set({ showTiles: show }),
  setShowTilePositions: (show) => set({ showTilePositions: show }),
  setShowFPS: (show) => set({ showFPS: show }),
  setShowCardDetails: (show) => set({ showCardDetails: show }),
  setShowPlayerDetails: (show) => set({ showPlayerDetails: show }),
  setShowSettings: (show) => set({ showSettings: show }),
  setShowKeyBindings: (show) => set({ showKeyBindings: show }),
  setShowCards: (show) => set({ showCards: show }),
  setShowMenuDeck: (show) => set({ showMenuDeck: show }),
  setShowMenuBoard: (show) => set({ showMenuBoard: show }),
  setShowPlayers: (show) => set({ showPlayers: show }),
  setShow3jsStats: (show) => set({ show3jsStats: show }),
  setLowPower: (on) => set({ lowPower: on }),
  setBoardSize: (size) => set({ boardSize: size }),
  setTileArrangement: (arrangement) => set({ tileArrangement: arrangement }),
  setShowDevTools: (show) => set({ showDevTools: show }),
}), {
  name: 'ui-storage',
  // Version 1: the FPS counter is off unless chosen in Settings, so it starts off once for everyone.
  version: 1,
  migrate: (saved, version) => {
    const state = (saved ?? {}) as Partial<UIState>;
    return (version < 1 ? { ...state, showFPS: false } : state) as UIState;
  },
}));
