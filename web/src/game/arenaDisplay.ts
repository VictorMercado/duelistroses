import { session } from '@/net/session';
import { useGameStore } from '@/stores/gameStore';
import { useSessionStore } from '@/stores/sessionStore';
import { useUIStore } from '@/stores/uiStore';

// Switching a screen to and from being the room's arena display (see
// components/ui/ArenaDisplay.tsx).

/**
 * Whether this screen shows the board as the arena display does: it is the
 * display, or an administrator is trying the display out in a sandbox.
 */
export const arenaView = (display: boolean, sandbox: boolean, arenaTest: boolean) => display || (sandbox && arenaTest);

/** arenaView for the current screen, kept up to date. */
export function useArenaView(): boolean {
  const display = useGameStore((s) => s.display);
  const sandbox = useGameStore((s) => !!s.sandbox);
  const arenaTest = useUIStore((s) => s.arenaTest);
  return arenaView(display, sandbox, arenaTest);
}

/** The room link, with ?display=1 on the display's own so a reload comes back as the display. */
export const roomLink = (room: string, display = false) => `${window.location.origin}/?room=${encodeURIComponent(room)}${display ? '&display=1' : ''}`;

function setUrl(room: string, display: boolean) {
  window.history.replaceState(null, '', `/?room=${encodeURIComponent(room)}${display ? '&display=1' : ''}`);
}

export function becomeDisplay(room: string) {
  setUrl(room, true);
  if (session.roomId !== room || !session.becomeDisplay()) session.connect(room, 'display');
}

/** Back to playing on this screen: the seat this user holds is taken back. */
export function stopDisplay(room: string) {
  setUrl(room, false);
  session.connect(room);
}

/** Whether this screen may become the room's arena display: the host's, or a seated player's (Room.mayDisplay). */
export function useMayDisplay(): boolean {
  const room = useGameStore((s) => s.room);
  const display = useGameStore((s) => s.display);
  const userId = useSessionStore((s) => s.user?.id);
  if (!room || display || !userId) return false;
  return room.hostId === userId || room.seats.some((s) => s.kind === 'human' && s.userId === userId);
}


/**
 * Keeps the room told how this display has turned the board, so the phones'
 * d-pads match it: on joining as the display, and whenever it is changed.
 * Call once.
 */
let syncing = false;

export function startDisplaySync() {
  if (syncing) return;
  syncing = true;
  let sent = '';
  const sync = () => {
    const game = useGameStore.getState();
    const { arenaTurn, arenaSeatControls, arenaFlat, arenaTest } = useUIStore.getState();
    if (!arenaView(game.display, !!game.sandbox, arenaTest) || !game.room) { sent = ''; return; }
    const key = `${game.room.id}:${arenaTurn}:${arenaSeatControls}:${arenaFlat}`;
    // The room is the judge: tell it again if it ever disagrees (a reconnect, a new room).
    // It only keeps seat controls for a flat display.
    if (key === sent && game.room.displayTurn === arenaTurn && game.room.seatControls === (arenaSeatControls && arenaFlat)) return;
    sent = key;
    session.orient(arenaTurn, arenaSeatControls, arenaFlat);
  };
  useGameStore.subscribe(sync);
  useUIStore.subscribe(sync);
}
