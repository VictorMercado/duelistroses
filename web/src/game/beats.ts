import type { CardView, GameEvent, GameView } from '@/net/protocol';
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
export function initialStage(prior: GameView | null, next: GameView, events: GameEvent[]): { withheld: number[]; ghosts: CardView[]; } {
  if (!prior || !events.length) return { withheld: [], ghosts: [] };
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
  return { withheld: [...withheld], ghosts: [...ghosts.values()] };
}

/**
 * What one step changes on the staged board: the cards it summons are put
 * down, the cards it destroys are taken off (their own effects, if any, draw
 * them going), and a card it summons that a later step destroys (a fusion
 * crushed as it lands) is shown standing until then.
 */
export function stageStep(step: GameEvent[], prior: GameView | null, next: GameView): { reveal: number[]; drop: number[]; add: CardView[]; flip: { id: number; num: number; }[]; } {
  const before = new Set(prior?.cards.map((c) => c.id));
  const after = new Set(next.cards.map((c) => c.id));
  const reveal: number[] = [];
  const drop: number[] = [];
  const add: CardView[] = [];
  const flip: { id: number; num: number; }[] = [];
  for (const e of step) {
    if (e.cardId == null) continue;
    if ((e.type === 'reveal' || e.type === 'trap') && e.num != null && e.num >= 0) flip.push({ id: e.cardId, num: e.num });
    if (e.type === 'summon') {
      reveal.push(e.cardId);
      if (!after.has(e.cardId) && !before.has(e.cardId)) add.push(passing(e));
    }
    if (e.type === 'destroyed') drop.push(e.cardId);
  }
  return { reveal, drop, add, flip };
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
