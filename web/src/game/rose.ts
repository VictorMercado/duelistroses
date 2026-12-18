import type { RoseTeam } from '@/net/api';
import type { GameView, RoomInfo } from '@/net/protocol';
import { ROSE_EMBLEMS } from '@/const';
import { useGameStore } from '@/stores/gameStore';
import crestRoseGreenUrl from '@/assets/ui/crest-rose-green.png';

/**
 * The rose a team fights under when the server names none for its seat (an
 * older server or replay): team 0 the Red Rose, team 1 the White Rose.
 */
export const teamRose = (team: number | undefined): RoseTeam => ((team ?? 0) % 2 === 0 ? 'red' : 'white');

/**
 * The rose a seat fights under in a duel: its player's account rose, or the
 * one the host picked for a computer player (see the server's seatRose). In a
 * duel the HUD and the board wear these, never the viewer's own account rose.
 */
export function roseOf(room: RoomInfo | null | undefined, view: GameView | null | undefined, seat: number): RoseTeam {
  return (room?.seats[seat]?.rose as RoseTeam | undefined) ?? teamRose(view?.seats[seat]?.team ?? seat % 2);
}

/** A seat's rose, kept up to date (see roseOf). */
export const useSeatRose = (seat: number): RoseTeam => useGameStore((s) => roseOf(s.room, s.view, seat));

/** The emblem a seat's deck leader stands on, by rose. */
export const ROSE_EMBLEM: Record<RoseTeam, string> = { red: ROSE_EMBLEMS[0], white: ROSE_EMBLEMS[1], green: crestRoseGreenUrl };
