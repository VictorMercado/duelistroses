import { emit, type InputAction } from './actions';
import { scrollBy, uiOwnsInput } from './uiNav';

/**
 * Gamepad source. Any controller the browser exposes through the Gamepad API
 * works, wired or Bluetooth (Xbox, DualShock/DualSense, Switch Pro, 8BitDo...):
 * the "standard" mapping puts the same physical buttons at the same indexes
 * whatever the brand.
 */
// Xbox names; on a PlayStation pad A/B/X/Y are ✕/○/□/△, LB/RB are L1/R1, LT/RT are L2/R2,
// Back is Share/Create and Start is Options. Y inspects and X opens the hand, as on the phone controller.
const BUTTONS: Record<number, InputAction> = {
  0: 'CONFIRM', 1: 'CANCEL', 2: 'HAND', 3: 'DETAILS',
  4: 'POSITION', 5: 'FLIP', 6: 'PREV', 7: 'NEXT', 8: 'GRAVE', 9: 'END_TURN',
  12: 'UP', 13: 'DOWN', 14: 'LEFT', 15: 'RIGHT',
  // The Xbox / PS / Home button. Not every browser and system passes it on (Windows
  // often keeps it for the Game Bar); the P key and the clock in the HUD always pause too.
  16: 'PAUSE',
};

const DIRECTIONS = new Set<InputAction>(['UP', 'DOWN', 'LEFT', 'RIGHT']);
const STICK_THRESHOLD = 0.55;
const REPEAT_DELAY = 320; // ms held before a direction starts repeating
const REPEAT_RATE = 110;  // ms between repeats after that
const SCROLL_DEADZONE = 0.2;
const SCROLL_SPEED = 1400; // px per second at full tilt

export function startGamepad(): () => void {
  // When each action was first held, and when it last fired, per pad.
  const held = new Map<string, { since: number; fired: number; }>();
  let frame = 0;
  let running = false;
  let lastPoll = 0;

  const poll = (now: number) => {
    const pads = navigator.getGamepads?.() ?? [];
    let any = false;
    const dt = lastPoll ? Math.min(0.05, (now - lastPoll) / 1000) : 0;
    lastPoll = now;
    const menus = uiOwnsInput();

    for (const pad of pads) {
      if (!pad || !pad.connected) continue;
      any = true;

      const down = new Set<InputAction>();
      pad.buttons.forEach((button, index) => {
        const action = BUTTONS[index];
        if (action && (button.pressed || button.value > 0.5)) down.add(action);
      });
      // Left stick doubles as the d-pad. The dominant axis wins, so a slightly
      // diagonal push does not move the cursor two ways at once.
      const [x = 0, y = 0] = pad.axes;
      if (Math.abs(x) > STICK_THRESHOLD || Math.abs(y) > STICK_THRESHOLD) {
        if (Math.abs(x) > Math.abs(y)) down.add(x > 0 ? 'RIGHT' : 'LEFT');
        else down.add(y > 0 ? 'DOWN' : 'UP');
      }
      // Right stick scrolls long menu lists (card library, decks, replays).
      if (menus && dt > 0) {
        const [, , sx = 0, sy = 0] = pad.axes;
        const curve = (v: number) => (Math.abs(v) < SCROLL_DEADZONE ? 0 : Math.sign(v) * ((Math.abs(v) - SCROLL_DEADZONE) / (1 - SCROLL_DEADZONE)) ** 2);
        const dx = curve(sx) * SCROLL_SPEED * dt, dy = curve(sy) * SCROLL_SPEED * dt;
        if (dx || dy) scrollBy(dx, dy);
      }

      for (const action of Object.values(BUTTONS)) {
        const key = `${pad.index}:${action}`;
        const state = held.get(key);
        if (!down.has(action)) {
          if (state) held.delete(key);
          continue;
        }
        if (!state) {
          held.set(key, { since: now, fired: now });
          emit(action, 'gamepad');
        } else if (DIRECTIONS.has(action) && now - state.since > REPEAT_DELAY && now - state.fired > REPEAT_RATE) {
          state.fired = now;
          emit(action, 'gamepad');
        }
      }
    }

    // Stop polling when the last pad is unplugged; an event restarts it.
    if (any) frame = requestAnimationFrame(poll);
    else { running = false; held.clear(); lastPoll = 0; }
  };

  const start = () => {
    if (running) return;
    running = true;
    frame = requestAnimationFrame(poll);
  };

  window.addEventListener('gamepadconnected', start);
  // A pad that was already connected before the page loaded only shows up
  // after its first button press, which fires the event above.
  if ((navigator.getGamepads?.() ?? []).some((pad) => pad?.connected)) start();

  return () => {
    window.removeEventListener('gamepadconnected', start);
    cancelAnimationFrame(frame);
    running = false;
  };
}
