import type { GameEvent, GameView } from '@/net/protocol';
import { playSfxAlone } from '@/game/sfx';

/*
 * The destruction layer. Every card the server marks destroyed (a `destroyed`
 * event with a reason in DESTROYING) goes through here and nowhere else: it
 * is torn apart on the board (components/game/Destructions), and heard in
 * step with it: hurt.wav as the blow lands, then, the moment it ends, the
 * destroyed animation and destroyed.wav start together. Nothing else draws
 * or sounds a card being destroyed.
 *
 * A board effect that strikes cards (Raigeki's bolts, Mirror Force's blades)
 * does not draw the cards itself. It registers a StrikeTimer that says when
 * its blow lands on each card; until then the card stands where it was, and
 * from then it is destroyed like any other.
 *
 * The one exception is an effect whose animation is itself how the cards are
 * destroyed (Dark Hole swallows them): its strikes are marked `own`. The
 * layer then draws nothing for those cards, but still hears each one go at
 * its time and holds the popups until then.
 */

/** Reasons that mean a card was destroyed (by battle, an effect, being trampled or eaten); the rest just went to the graveyard. */
export const DESTROYING = new Set(['battle', 'spell', 'trap', 'ability', 'blast', 'crushed', 'negated', 'trampled', 'eaten', 'shield', 'overflow']);

/** A card the server marked destroyed. */
export const isDestruction = (e: GameEvent) => e.type === 'destroyed' && DESTROYING.has(e.text ?? '');

/** Seconds from the start of a card's destroyed spin-up until pixels begin ripping off while it keeps spinning. */
export const TEAR_AT = 0.55;
/** How long hurt.wav plays (the blow) before the destroyed animation and destroyed.wav start together. */
export const HURT_LEAD = 0.45;

/** When, in seconds from the step, a blow lands on a card; `own`: the effect draws the card's end itself. */
export interface Strike { at: number; own?: boolean; }
/** A board effect's strikes on the cards it destroyed, by card id. */
export type StrikeTimer = (events: GameEvent[], view: GameView) => Map<number, Strike>;
const strikers = new Map<string, StrikeTimer>();

/** A board effect says when it strikes the cards it destroys (see the top of this file). Keyed, so a hot reload replaces it. */
export function registerStrikes(name: string, timer: StrikeTimer) {
  strikers.set(name, timer);
}

/** One card being destroyed. `from`: a monster crushed by the terrain it walked onto finishes its step from the square it left. */
export interface Destruction {
  key: string; cardId?: number; num?: number; x: number; y: number; seat: number;
  from?: { x: number; y: number; };
  /** Seconds it stands on its square before its animation starts (a blow on its way). */
  delay: number;
  /** An effect draws its end (see the top of this file): nothing is drawn here, it is only heard at `delay`. */
  own: boolean;
}

/** The cards one step destroys, and when each starts going. */
export function destructionsOf(events: GameEvent[], view: GameView, prior: GameView | null, key: string): Destruction[] {
  const monsterBattle = events.some((e) => e.type === 'attack' && e.target != null && e.target !== -1);
  const gone = events.filter((e) => isDestruction(e) && !(monsterBattle && (e.text === 'battle' || e.text === 'banished')));
  if (!gone.length) return [];
  const strikes = new Map<number, Strike>();
  for (const timer of strikers.values()) {
    for (const [id, strike] of timer(events, view)) {
      const had = strikes.get(id);
      if (!had || strike.own || (!had.own && strike.at > had.at)) strikes.set(id, strike);
    }
  }
  return gone.map((e, i) => {
    const was = e.text === 'crushed' && e.cardId != null ? prior?.cards.find((c) => c.id === e.cardId) : undefined;
    const from = was && (was.x !== e.x || was.y !== e.y) ? { x: was.x, y: was.y } : undefined;
    const strike = e.cardId != null ? strikes.get(e.cardId) : undefined;
    return { key: `${key}:${i}`, cardId: e.cardId, num: e.num, x: e.x, y: e.y, seat: e.seat, from, delay: strike?.at ?? 0, own: !!strike?.own };
  });
}

const lastHeard = { hurt: 0, destroyed: 0 };
/** Plays one of a destruction's two sounds now, on the frame its moment comes. Cards going together are heard once. */
function hear(name: 'hurt' | 'destroyed') {
  const now = performance.now();
  if (now - lastHeard[name] < 100) return;
  lastHeard[name] = now;
  playSfxAlone(name);
}
/** The blow lands on a card: hurt.wav. */
export const hearBlow = () => hear('hurt');
/** The destroyed animation starts: destroyed.wav, at the same moment. */
export const hearDestroyed = () => hear('destroyed');
