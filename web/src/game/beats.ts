import type { CardView, GameEvent, GameView, SeatView } from '@/net/protocol';
import type { TerrainArea } from '@/stores/stageStore';
import { catalogCard } from './catalog';

/*
 * How one server update is split into the steps it is shown in (see
 * game/director). The server numbers each event's step (GameEvent.beat): a
 * fusion chain and the materials it used up are one step, the card it made
 * landing is the next, that card crushed by its terrain the one after. An
 * update from an older server has no numbers and is one step.
 *
 * The board is staged to match: the update is applied at once, but the cards
 * it brings in are withheld until their step, and the cards it takes away are
 * kept on the board (as ghosts) until theirs (see stores/stageStore).
 */

/** The update's events in steps, in order. Consecutive events with the same beat make one step. */
export function splitBeats(events: GameEvent[]): GameEvent[][] {
  const steps: GameEvent[][] = [];
  let current: GameEvent[] = [];
  let beat: number | undefined;
  for (const e of events) {
    if (current.length && e.beat !== beat) {
      steps.push(current);
      current = [];
    }
    beat = e.beat;
    current.push(e);
  }
  if (current.length) steps.push(current);
  return steps;
}

/**
 * The board as it should look before the first step: what the update brings
 * in is withheld, what it takes away is still there. `prior` is what the board
 * showed before the update (a card we predicted playing included, so it is
 * not hidden again).
 */
export function initialStage(prior: GameView | null, next: GameView, events: GameEvent[]): { withheld: number[]; ghosts: CardView[]; staged: CardView[]; terrain: string[] | null; fallen: SeatView[]; } {
  if (!prior || !events.length) return { withheld: [], ghosts: [], staged: [], terrain: null, fallen: [] };
  // The ground the update reshapes keeps its old terrain until the step that changes it.
  const reshaped = events.some((e) => e.type === 'terrain') && prior.tiles.length === next.tiles.length && prior.tiles.some((t, i) => t !== next.tiles[i]);
  const before = new Map(prior.cards.map((c) => [c.id, c]));
  const after = new Set(next.cards.map((c) => c.id));
  const withheld = new Set<number>();
  const ghosts = new Map<number, CardView>();
  for (const e of events) {
    if (e.cardId == null) continue;
    if (e.type === 'summon' && after.has(e.cardId) && !before.has(e.cardId)) withheld.add(e.cardId);
    const was = before.get(e.cardId);
    if (e.type === 'destroyed' && was && !after.has(e.cardId)) ghosts.set(e.cardId, was);
  }
  // A duelist knocked out keeps their deck leader, and the cards that leave
  // with them, on the board until the step that knocks them out (see ShadowRealm).
  const fallen = fallenSeats(events, prior);
  for (const c of leavingWith(fallen, prior, next)) if (!ghosts.has(c.id)) ghosts.set(c.id, c);
  const staged: CardView[] = [];
  for (const c of next.cards) {
    const was = before.get(c.id);
    if (!was) continue;
    if (was.x !== c.x || was.y !== c.y || was.defense !== c.defense || was.faceDown !== c.faceDown) {
      staged.push({ ...was });
    }
  }
  return { withheld: [...withheld], ghosts: [...ghosts.values()], staged, terrain: reshaped ? [...prior.tiles] : null, fallen };
}

/** The seats an update's events knock out, as they stood before it. */
function fallenSeats(events: GameEvent[], prior: GameView | null): SeatView[] {
  if (!prior) return [];
  const out = new Set(events.filter((e) => e.type === 'eliminated').map((e) => e.seat));
  return prior.seats.filter((s) => s.alive && out.has(s.index));
}

/** The cards of knocked-out seats that the update takes off the board without a word (see engine's eliminate). */
function leavingWith(fallen: SeatView[], prior: GameView, next: GameView): CardView[] {
  if (!fallen.length) return [];
  const seats = new Set(fallen.map((s) => s.index));
  const after = new Set(next.cards.map((c) => c.id));
  return prior.cards.filter((c) => seats.has(c.owner) && !after.has(c.id));
}

/**
 * What one step changes on the staged board: the cards it summons are put
 * down, the cards it destroys are taken off (the destruction layer, game/destruction,
 * draws them going), and a card it summons that a later step destroys (a fusion
 * crushed as it lands) is shown standing until then.
 */
export function stageStep(step: GameEvent[], prior: GameView | null, next: GameView): {
  reveal: number[]; drop: number[]; add: CardView[];
  flip: { id: number; num: number; }[];
  moves: { id: number; x: number; y: number; final?: CardView; }[];
  positions: { id: number; defense: boolean; }[];
  land?: { tiles: string[]; areas: TerrainArea[]; };
  out: number[];
} {
  const before = new Set(prior?.cards.map((c) => c.id));
  const afterMap = new Map(next.cards.map((c) => [c.id, c]));
  const reveal: number[] = [];
  const drop: number[] = [];
  const add: CardView[] = [];
  const flip: { id: number; num: number; }[] = [];
  const moves: { id: number; x: number; y: number; final?: CardView; }[] = [];
  const positions: { id: number; defense: boolean; }[] = [];
  for (const e of step) {
    if (e.cardId == null) continue;
    if ((e.type === 'reveal' || e.type === 'trap') && e.num != null && e.num >= 0) flip.push({ id: e.cardId, num: e.num });
    if (e.type === 'move') moves.push({ id: e.cardId, x: e.x, y: e.y, final: afterMap.get(e.cardId) });
    if (e.type === 'position') positions.push({ id: e.cardId, defense: afterMap.get(e.cardId)?.defense ?? false });
    if (e.type === 'summon') {
      reveal.push(e.cardId);
      if (!afterMap.has(e.cardId) && !before.has(e.cardId)) add.push(passing(e));
    }
    if (e.type === 'destroyed') drop.push(e.cardId);
  }
  // A step that reshapes the ground (a field spell): its squares change now.
  // An area as wide as the event's radius (a shuffle, everywhere).
  const areas: TerrainArea[] = step.filter((e) => e.type === 'terrain')
    .map((e) => ({ x: e.x, y: e.y, radius: e.text === 'shuffle' ? null : e.amount ?? 0 }));
  // A duelist knocked out: their leader goes (into the shadow realm), and their cards with it.
  const fallen = fallenSeats(step, prior);
  if (prior) for (const c of leavingWith(fallen, prior, next)) drop.push(c.id);
  return { reveal, drop, add, flip, moves, positions, land: areas.length ? { tiles: next.tiles, areas } : undefined, out: fallen.map((s) => s.index) };
}

/** A card that comes and goes within one update, drawn from the event that put it down. */
function passing(e: GameEvent): CardView {
  const known = e.num != null && e.num >= 0;
  const def = known ? catalogCard(e.num!) : undefined;
  return {
    id: e.cardId!, num: known ? e.num! : -1, owner: e.seat, x: e.x, y: e.y,
    faceDown: !known, hidden: !known, defense: false, acted: true,
    atk: def?.atk ?? 0, def: def?.def ?? 0,
  };
}
