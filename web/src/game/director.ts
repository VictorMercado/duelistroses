/**
 * The director plays what the server tells us one thing after another.
 *
 * The server sends where a play ended up, with the events that got it there
 * in order, grouped into steps (GameEvent.beat; see game/beats). Each server
 * update becomes one show: a list of steps, each an animation the director
 * waits for before starting the next. Shows play in the order the updates
 * came, so the board never runs ahead of what the player has been shown: a
 * fusion plays, then its card lands, then the materials go to the graveyard,
 * then the card is crushed by its terrain.
 *
 * Nothing is computed here: steps only decide when to show what the server
 * already said happened.
 *
 * When the shows fall behind (a fast bot, a flurry of plays) they simply queue
 * and play at normal speed, one after another: a sped-up catch-up made the
 * duel hard to follow. Only when nobody can watch (a hidden tab draws no frames, a phone used as a
 * controller has no board) does the director hurry: steps skip their waits and
 * only make their changes. A step can never hold the duel up for longer than its cap.
 */

import { paced } from './pace';

/** One show: the server update applied first, then its steps in order. */
export type Show = (run: ShowRun) => Promise<void>;

export interface ShowRun {
  /** True when nobody can watch (a hidden tab, no board on this screen): skip the waiting, make the changes. */
  readonly hurry: boolean;
  /** False once the director was reset: the show should stop, changing nothing more. */
  readonly live: boolean;
  /** Runs one step of the show, cut short after `capMs` whatever it waits on. */
  step(play: () => Promise<void> | void, capMs?: number): Promise<void>;
}

/** The longest any one step may hold the duel (a stalled animation must never hang it). */
const DEFAULT_CAP_MS = 6000;

const hidden = () => typeof document !== 'undefined' && document.visibilityState === 'hidden';

/** Resolves when the page is hidden (a hidden tab draws no frames, so nothing it waits on would end); stop removes the watch. */
function whenHidden(): { hidden: Promise<void>; stop: () => void; } {
  if (typeof document === 'undefined') return { hidden: new Promise(() => { }), stop: () => { } };
  let stop = () => { };
  const away = new Promise<void>((resolve) => {
    const check = () => { if (hidden()) resolve(); };
    document.addEventListener('visibilitychange', check);
    stop = () => document.removeEventListener('visibilitychange', check);
  });
  return { hidden: away, stop };
}

class Director {
  private chain: Promise<void> = Promise.resolve();
  private waiting = 0;
  /** Bumped by reset: shows from before it stop at their next step. */
  epoch = 0;
  private idle = new Set<() => void>();
  /** Whether anything on this screen shows the steps (a phone used as a controller has no board). */
  private watched: () => boolean = () => true;

  /** Sets what tells whether this screen shows the steps; when it does not, shows only make their changes. */
  setAudience(watched: () => boolean) { this.watched = watched; }

  /** Shows queued or playing. */
  get busy() { return this.waiting > 0; }

  /** Queues a show after those already waiting. Resolves when it has played (or was cut off by reset). */
  enqueue(show: Show): Promise<void> {
    this.waiting++;
    const epoch = this.epoch;
    const hurried = () => this.hurried(epoch);
    const run: ShowRun = {
      get hurry() { return hurried(); },
      get live() { return epoch === director.epoch; },
      step: (play, capMs = DEFAULT_CAP_MS) => this.step(epoch, play, capMs),
    };
    const done = this.chain
      .then(() => (epoch === this.epoch ? show(run) : undefined))
      .catch((error) => console.error('a show failed', error))
      .finally(() => {
        this.waiting--;
        if (!this.waiting) this.idle.forEach((f) => f());
      });
    this.chain = done;
    return done;
  }

  /** Drops whatever is queued (leaving the duel, a replay jumping). What is playing ends at its next step. */
  reset() {
    this.epoch++;
  }

  /** Resolves once nothing is queued or playing. */
  whenIdle(): Promise<void> {
    if (!this.busy) return Promise.resolve();
    return new Promise((resolve) => {
      const done = () => { this.idle.delete(done); resolve(); };
      this.idle.add(done);
    });
  }

  private hurried(epoch: number) {
    return epoch !== this.epoch || hidden() || !this.watched();
  }

  private async step(epoch: number, play: () => Promise<void> | void, capMs: number) {
    if (epoch !== this.epoch) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const cap = new Promise<void>((resolve) => { timer = setTimeout(resolve, paced(capMs)); });
    const away = whenHidden();
    try {
      await Promise.race([Promise.resolve().then(play), cap, away.hidden]);
    } finally {
      clearTimeout(timer);
      away.stop();
    }
  }
}

export const director = new Director();

/** Waits `ms` (shorter while animations play fast), or not at all when hurrying. */
export const pause = (run: ShowRun, ms: number) =>
  run.hurry || ms <= 0 ? Promise.resolve() : new Promise<void>((resolve) => setTimeout(resolve, paced(ms)));
