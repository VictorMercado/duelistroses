/**
 * Counts frames the 3D scene actually draws. The canvas renders on demand, so
 * nothing is drawn while nothing moves; a requestAnimationFrame counter would
 * only report the display's refresh rate (and keep the page awake to do it).
 */
let frames = 0;
let lastAt = 0;
// Frame rate while animating: frames drawn back to back (under ON_DEMAND_GAP
// apart), smoothed. Gaps longer than that are the scene sitting idle, not slow frames.
const ON_DEMAND_GAP = 250;
let smoothed = 0;

export function countFrame() {
  frames++;
  const now = performance.now();
  const gap = now - lastAt;
  if (lastAt && gap > 0 && gap < ON_DEMAND_GAP) {
    const fps = 1000 / gap;
    smoothed = smoothed ? smoothed * 0.9 + fps * 0.1 : fps;
  }
  lastAt = now;
}

/**
 * Frames drawn since the page loaded. Readers keep their own last value and
 * take the difference, so several counters on screen don't share (and split)
 * one count that each of them resets.
 */
export function totalFrames(): number {
  return frames;
}

/** The frame rate of the latest animation (0 before any), and when the last frame was drawn. */
export function animationRate(): { fps: number; lastAt: number; } {
  return { fps: Math.round(smoothed), lastAt };
}
