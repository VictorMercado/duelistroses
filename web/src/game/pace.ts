/*
 * How fast the duel's animations play: 1×. The director no longer speeds
 * them up when it falls behind (that made duels hard to follow), but every
 * clock still goes through here so a rate can be set again (setAnimRate).
 *
 * Every clock an animation runs on follows it:
 * - the director's waits (pause, a step's cap) are divided by it;
 * - the 3D board's clock (useFrame's delta and elapsed time) is scaled by
 *   it (see paceClock, bound to the canvas once);
 * - CSS animations (popups, banners, the LP glow) get it as playbackRate;
 * - hand-timed DOM animations (the battle overlay) read animNow().
 */

let rate = 1;
// animNow at the last change of rate, and performance.now() then.
let scaledAt = 0;
let realAt = typeof performance !== 'undefined' ? performance.now() : 0;
let cssLoop = 0;

/** The speed animations play at now (1 normally). */
export const animRate = () => rate;

/** Milliseconds on the animations' clock: like performance.now(), but running at animRate. */
export function animNow(): number {
  return scaledAt + (performance.now() - realAt) * rate;
}

/** A wait of `ms` at normal speed, as long as it lasts at the current rate. */
export const paced = (ms: number) => ms / rate;

/** Sets the speed; only the director calls this. */
export function setAnimRate(next: number) {
  if (next === rate) return;
  const now = performance.now();
  scaledAt += (now - realAt) * rate;
  realAt = now;
  rate = next;
  paceCss();
}

/** CSS animations follow the rate: those running now, and (while it is not 1) every one that starts. */
function paceCss() {
  if (typeof document === 'undefined' || !document.getAnimations) return;
  const apply = () => {
    for (const a of document.getAnimations()) if (a.playbackRate !== rate) a.playbackRate = rate;
  };
  apply();
  if (rate !== 1 && !cssLoop) {
    const loop = () => {
      apply();
      cssLoop = rate !== 1 ? requestAnimationFrame(loop) : 0;
    };
    cssLoop = requestAnimationFrame(loop);
  }
}

/**
 * Makes a three.js clock (the canvas's) run at animRate: every useFrame's
 * delta and the elapsed time speed up with it. getElapsedTime goes through
 * getDelta, so both stay in step.
 */
export function paceClock(clock: { getDelta: () => number; elapsedTime: number; }) {
  const getDelta = clock.getDelta.bind(clock);
  clock.getDelta = () => {
    const delta = getDelta();
    if (rate === 1) return delta;
    const extra = delta * (rate - 1);
    clock.elapsedTime += extra;
    return delta + extra;
  };
}
