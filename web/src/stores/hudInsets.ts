import { create } from "zustand";

/**
 * How much of the screen the duel HUD covers, in CSS px, as drawn (after
 * --hud-scale): `top` down to the bottom of the seat panels, `bottom` up to
 * the top of the inspector. 0 until measured. The camera fits the board in
 * between (see fitCamera in App.tsx).
 */
export const useHudInsets = create<{ top: number; bottom: number; }>(() => ({ top: 0, bottom: 0 }));

/**
 * Raises an inset to what was measured. The HUD grows and shrinks a row with
 * what is selected; keeping the tallest stops the camera refitting (and
 * dropping a pinch zoom) as the cursor moves. A new screen size starts over.
 */
export function reportInset(edge: "top" | "bottom", value: number) {
  const v = Math.round(Math.max(0, value));
  if (v > useHudInsets.getState()[edge]) useHudInsets.setState({ [edge]: v });
}
// Registered before any watchBox listener, so they measure again after the reset.
if (typeof window !== "undefined") {
  window.addEventListener("resize", () => useHudInsets.setState({ top: 0, bottom: 0 }));
}

/** Watches an element's on-screen box and reports it with `report`; returns a cleanup. */
export function watchBox(el: Element, report: (rect: DOMRect) => void): () => void {
  const measure = () => report(el.getBoundingClientRect());
  const ro = new ResizeObserver(measure);
  ro.observe(el);
  window.addEventListener("resize", measure);
  measure();
  return () => { ro.disconnect(); window.removeEventListener("resize", measure); };
}
