import type { AnimationPreview, PreviewKit } from './kit';

/**
 * The sandbox animation tester's entries for traps effects (see game/animationPreview).
 * One entry per new animation; build boards and events with the kit's helpers.
 */
export function trapsPreviews(kit: PreviewKit): AnimationPreview[] {
  void kit;
  return [
  ];
}

/** Trap effect ops that now have their own animation: the tester's generic "Trap sprung" never picks these. */
export const ANIMATED_TRAP_OPS: string[] = [];
