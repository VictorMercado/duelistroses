/*
 * Which steps' spells and traps are heard from their animation on the board
 * (components/game/SpellCasts), in step with it, rather than with the rest of
 * the step's sounds. The director marks a step just before it goes out to the
 * board (net/session): only when it is watched (not hurrying), the cast is
 * not covered by a louder sound of its own (a heal, a burn), and the effect
 * is not heard only through what it does (Mirror Force).
 */
const heard = new WeakSet<object>();

/** The director: this step's casts are heard from the board. */
export function hearCastsOnBoard(step: object) { heard.add(step); }

/** The board: whether to play this step's casts' sounds. */
export const castsHeardOnBoard = (step: object) => heard.has(step);
