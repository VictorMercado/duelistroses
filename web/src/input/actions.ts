/**
 * The input layer. Every device - keyboard, gamepad, mouse, touch - is turned
 * into the same small set of actions here, and the game only ever sees those.
 * Adding a device means writing one source that calls emit(); nothing else
 * changes.
 */
export type InputAction =
  | 'UP' | 'DOWN' | 'LEFT' | 'RIGHT'
  | 'CONFIRM' | 'CANCEL'
  | 'HAND' | 'FLIP' | 'POSITION' | 'DETAILS'
  | 'NEXT' | 'PREV' | 'END_TURN' | 'GRAVE'
  /** Pauses or resumes a duel against computer players (see selectCanPause). */
  | 'PAUSE';

export type InputDevice = 'keyboard' | 'gamepad' | 'pointer';

type Handler = (action: InputAction, device: InputDevice) => void;

let handler: Handler = () => { };
/** Sees each action first; returning true keeps it from the board (see uiNav: the menus). */
let filter: ((action: InputAction, device: InputDevice) => boolean) | null = null;

export function setInputHandler(next: Handler) { handler = next; }
export function setInputFilter(next: typeof filter) { filter = next; }
export function emit(action: InputAction, device: InputDevice) {
  if (filter?.(action, device)) return;
  handler(action, device);
}

/** What to print on a button for each action, per device. */
export const GLYPHS: Record<'gamepad', Record<InputAction, string>> = {
  gamepad: {
    UP: '↑', DOWN: '↓', LEFT: '←', RIGHT: '→',
    CONFIRM: 'A', CANCEL: 'B', HAND: 'X', DETAILS: 'Y',
    POSITION: 'LB', FLIP: 'RB', PREV: 'LT', NEXT: 'RT', END_TURN: 'Start', GRAVE: 'Back', PAUSE: 'Xbox',
  },
};
