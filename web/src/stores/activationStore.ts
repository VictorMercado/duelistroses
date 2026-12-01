import { create } from 'zustand';

/**
 * A card shown in a popup, under the name of the duelist it belongs to.
 * `destroyed` greys it out: it left for the graveyard, and `label` says how
 * ("DESTROYED", "TO GRAVEYARD", "BANISHED").
 */
export interface FlashCard { num: number; seat: number; who: string; destroyed?: boolean; label?: string; }

/**
 * A popup in the middle of the screen (components/ui/ActivationFlash): what
 * one server update set off, shown at once. The cards whose effects went off
 * come first, then every card sent to the graveyard (or banished). A spell
 * or trap is announced in a popup of its own while its effect plays on the
 * board, and the cards it destroyed follow in another (see Session.playStep).
 */
export interface Activation { key: number; cards: FlashCard[]; }

/** More than this many waiting and the oldest are dropped, so the popups never fall far behind the duel. */
const MAX_QUEUED = 4;
/** The most cards one popup shows: past this they would be too small to read, so the rest follow in another. */
export const MAX_PER_POPUP = 8;

export const useActivationStore = create<{ queue: Activation[]; }>(() => ({ queue: [] }));
let key = 0;

/** Called as each popup leaves the screen (or is dropped), by key. */
const shownCallbacks = new Map<number, () => void>();

/**
 * Queues what one step set off as one popup (more, if there are more cards
 * than fit). A card already shown going off is not shown twice in a popup.
 * Resolves once the popups have been shown (see game/director, which waits
 * for them before the next step).
 */
export function showFlash(cards: FlashCard[]): Promise<void> {
  if (holds > 0) return new Promise((resolve) => held.push({ cards, resolve }));
  const unique = cards.filter((card, i) => card.destroyed
    || !cards.slice(0, i).some((c) => !c.destroyed && c.num === card.num && c.seat === card.seat));
  if (!unique.length) return Promise.resolve();
  const popups: Activation[] = [];
  for (let i = 0; i < unique.length; i += MAX_PER_POPUP) popups.push({ key: ++key, cards: unique.slice(i, i + MAX_PER_POPUP) });
  const last = popups[popups.length - 1].key;
  const shown = new Promise<void>((resolve) => shownCallbacks.set(last, resolve));
  useActivationStore.setState(({ queue }) => {
    const next = [...queue, ...popups];
    if (next.length <= MAX_QUEUED) return { queue: next };
    // Keep the one on screen; drop the oldest waiting ones.
    const kept = [next[0], ...next.slice(-(MAX_QUEUED - 1))];
    for (const dropped of next) if (!kept.includes(dropped)) settle(dropped.key);
    return { queue: kept };
  });
  return shown;
}

function settle(popup: number) {
  const done = shownCallbacks.get(popup);
  shownCallbacks.delete(popup);
  done?.();
}

/**
 * Popups wait while an effect plays out on the board (Raigeki's lightning,
 * Dark Hole's vortex): the board shows what happened first, then the popup
 * tells it. Their order is kept.
 */
let holds = 0;
let held: { cards: FlashCard[]; resolve: () => void; }[] = [];
/** Longest a hold may last: a stalled board (a hidden tab draws no frames) never swallows the popups. */
const MAX_HOLD_MS = 6000;

/** Holds the popups until the returned release is called (once is enough; more do nothing). */
export function holdFlash(): () => void {
  holds++;
  let released = false;
  const release = () => {
    if (released) return;
    released = true;
    clearTimeout(timer);
    if (--holds > 0) return;
    const waiting = held;
    held = [];
    const done = unheld;
    unheld = [];
    done.forEach((resolve) => resolve());
    for (const { cards, resolve } of waiting) void showFlash(cards).then(resolve);
  };
  const timer = setTimeout(release, MAX_HOLD_MS);
  return release;
}

/** Whether an effect on the board is holding the popups now. */
export const flashHeld = () => holds > 0;

/** Resolves once no effect holds the popups (at once if none does). */
export function whenUnheld(): Promise<void> {
  if (holds === 0) return Promise.resolve();
  return new Promise((resolve) => unheld.push(resolve));
}
let unheld: (() => void)[] = [];

/** The popup on screen is done: on to the next. */
export function nextActivation() {
  const done = useActivationStore.getState().queue[0];
  useActivationStore.setState(({ queue }) => ({ queue: queue.slice(1) }));
  if (done) settle(done.key);
}

/** Leaving the duel: every popup is dropped, and whatever waited on one goes on. */
export function clearActivations() {
  useActivationStore.setState({ queue: [] });
  for (const popup of [...shownCallbacks.keys()]) settle(popup);
}
