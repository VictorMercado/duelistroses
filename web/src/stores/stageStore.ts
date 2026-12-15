import { create } from 'zustand';
import type { CardView, SeatView } from '@/net/protocol';
import type { Rarity } from '@/types';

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
 * - `terrain`: the squares the board shows instead of the state's, until the
 *   step that changes them (a field spell): then those squares drop through
 *   the board and the new ones rise into place (`shift`, see GameBoard's Tiles).
 */
/** Squares whose terrain changes at a step: the old ones fall away, the new rise. */
export interface TerrainShift {
  key: number;
  /** Where the change spreads out from. */
  x: number; y: number;
  squares: { index: number; x: number; y: number; from: string; to: string; }[];
}

/** Where a step changes the terrain: squares within `radius` of (x, y), or every square. */
export interface TerrainArea { x: number; y: number; radius: number | null; }

export interface BattleFighter {
  seat: number;
  who: string;
  num: number;
  stat: number;
  atk: number;
  def: number;
  bonus: number;
  rarity?: Rarity;
  defense: boolean;
  /** A deck leader taking a direct attack: `stat` is its LP before the hit. */
  leader?: boolean;
  /** The leader's team, for its rose. */
  team?: number;
  /** Type/attribute battle bonus applied in this fight (e.g. Kinetic Soldier +2000 vs Warrior). */
  battleBonus?: { amount: number; vs: string; };
  fell: boolean;
}

export interface BattleAnnouncement {
  key: number;
  terrain: string;
  attacker: BattleFighter;
  defender: BattleFighter;
  damage?: { seat: number; who: string; amount: number; };
}

interface StageState {
  withheld: number[];
  ghosts: CardView[];
  staged: CardView[];
  terrain: string[] | null;
  shift: TerrainShift | null;
  /** A short announcement over the board ("FUSION"), see components/ui/BeatBanner. */
  banner: Banner | null;
  /** Pre-battle LP held until the battle resolves and inflicts damage. */
  lpOverrides: Record<number, number> | null;
  /** Active battle announcement overlay: monster against monster, or a direct hit on a deck leader. */
  battle: BattleAnnouncement | null;
  /** This step's direct attack was shown in the battle overlay, so the board plays no blade for it (see AttackSlashes). */
  attackAnnounced: boolean;
  /** Seats the update knocks out at a step still to play: their deck leaders stay drawn, as they stood, until then. */
  fallen: SeatView[];
  set: (stage: { withheld: number[]; ghosts: CardView[]; staged?: CardView[]; terrain: string[] | null; }) => void;
  /**
   * Puts withheld cards on the board, takes ghosts off it, adds ghosts of
   * cards only seen in passing, turns ghosts face up, updates staged card
   * positions/orientations, and changes the terrain of the step's areas.
   */
  advance: (step: {
    reveal?: number[]; drop?: number[]; add?: CardView[];
    flip?: { id: number; num: number; }[];
    moves?: { id: number; x: number; y: number; final?: CardView; }[];
    positions?: { id: number; defense: boolean; }[];
    land?: { tiles: string[]; areas: TerrainArea[]; };
    /** Seats knocked out at this step: their leaders leave the board. */
    out?: number[];
  }) => void;
  clear: () => void;
}

export interface Banner { key: number; title: string; who: string; seat: number; high?: boolean; }

export const useStageStore = create<StageState>()((set) => ({
  withheld: [],
  ghosts: [],
  staged: [],
  terrain: null,
  shift: null,
  banner: null,
  lpOverrides: null,
  battle: null,
  attackAnnounced: false,
  fallen: [],
  set: ({ withheld, ghosts, staged = [], terrain }) => set({ withheld, ghosts, staged, terrain }),
  advance: ({ reveal = [], drop = [], add = [], flip = [], moves = [], positions = [], land, out = [] }) => set((s) => {
    const shifted = land && s.terrain ? shiftTerrain(s.terrain, land.tiles, land.areas) : null;
    if (!reveal.length && !drop.length && !add.length && !flip.length && !moves.length && !positions.length && !shifted && !out.length) return s;
    const gone = new Set(drop);
    // A card turned face up in this step (a spell flipped to cast it) that a later step takes away.
    const turned = new Map(flip.map((f) => [f.id, f.num]));
    const moved = new Map(moves.map((m) => [m.id, m]));
    const posed = new Map(positions.map((p) => [p.id, p.defense]));
    // A card on its way out still makes the step's moves first: a spell flipped as it
    // moves goes to its new square, and only then is cast there and used up.
    const ghosts = s.ghosts.map((g) => {
      let updated = g;
      if (turned.has(g.id)) updated = { ...updated, num: turned.get(g.id)!, faceDown: false, hidden: false };
      if (posed.has(g.id)) updated = { ...updated, defense: posed.get(g.id)! };
      const mv = moved.get(g.id);
      if (mv) updated = { ...updated, x: mv.x, y: mv.y };
      return updated;
    });
    const nextStaged: CardView[] = [];
    for (const st of s.staged) {
      if (gone.has(st.id)) continue;
      let updated = st;
      if (turned.has(st.id)) updated = { ...updated, num: turned.get(st.id)!, faceDown: false, hidden: false };
      if (posed.has(st.id)) updated = { ...updated, defense: posed.get(st.id)! };
      const mv = moved.get(st.id);
      if (mv) {
        updated = { ...updated, x: mv.x, y: mv.y };
        if (mv.final && mv.final.x === updated.x && mv.final.y === updated.y && mv.final.defense === updated.defense && mv.final.faceDown === updated.faceDown) {
          continue; // reached final state: let live view take over
        }
      }
      nextStaged.push(updated);
    }
    return {
      withheld: reveal.length ? s.withheld.filter((id) => !reveal.includes(id)) : s.withheld,
      ghosts: [...ghosts.filter((g) => !gone.has(g.id)), ...add.filter((g) => !gone.has(g.id))],
      staged: nextStaged,
      fallen: out.length ? s.fallen.filter((f) => !out.includes(f.index)) : s.fallen,
      ...(shifted ?? {}),
    };
  }),
  clear: () => set({ withheld: [], ghosts: [], staged: [], terrain: null, shift: null, banner: null, lpOverrides: null, battle: null, attackAnnounced: false, fallen: [] }),
}));

let shiftKey = 0;
/** The staged terrain with the areas changed to `next`'s, and the shift that shows it; null when nothing there changes. */
function shiftTerrain(staged: string[], next: string[], areas: TerrainArea[]): { terrain: string[] | null; shift: TerrainShift; } | null {
  const size = Math.round(Math.sqrt(next.length));
  const half = Math.floor(size / 2);
  const tiles = [...staged];
  const squares: TerrainShift['squares'] = [];
  next.forEach((to, index) => {
    const x = (index % size) - half, y = Math.floor(index / size) - half;
    if (staged[index] === to) return;
    if (!areas.some((a) => a.radius === null || Math.max(Math.abs(x - a.x), Math.abs(y - a.y)) <= a.radius)) return;
    squares.push({ index, x, y, from: staged[index], to });
    tiles[index] = to;
  });
  if (!squares.length) return null;
  shiftDone?.();
  shiftDone = null;
  const done = tiles.every((t, i) => t === next[i]);
  return { terrain: done ? null : tiles, shift: { key: ++shiftKey, x: areas[0].x, y: areas[0].y, squares } };
}

let shiftDone: (() => void) | null = null;
/** Resolves once the terrain shift on the board has played (see GameBoard's Tiles). */
export function untilShifted(): Promise<void> {
  if (!useStageStore.getState().shift) return Promise.resolve();
  return new Promise((resolve) => { shiftDone = resolve; });
}
/** The board has played the shift. */
export function endShift(key: number) {
  if (useStageStore.getState().shift?.key !== key) return;
  useStageStore.setState({ shift: null });
  const done = shiftDone;
  shiftDone = null;
  done?.();
}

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

let battleKey = 0;
let battleDone: (() => void) | null = null;

export function showBattle(battle: Omit<BattleAnnouncement, 'key'>): Promise<void> {
  battleDone?.();
  return new Promise((resolve) => {
    battleDone = resolve;
    useStageStore.setState({ battle: { ...battle, key: ++battleKey } });
  });
}

/** Releases the pre-battle LP hold so the losing player's HUD inflicts the damage now. */
export function inflictBattleDamage() {
  useStageStore.setState({ lpOverrides: null });
}

export function finishBattle(key?: number) {
  const cur = useStageStore.getState().battle;
  if (key != null && cur && cur.key !== key) return;
  useStageStore.setState({ battle: null, lpOverrides: null });
  const done = battleDone;
  battleDone = null;
  done?.();
}
