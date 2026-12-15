/** What the board hands every effect hub (see GameBoard): enough to place anything on any square. */
export interface EffectProps {
  /** Squares across the board. */
  size: number;
  /** How high a square's ground stands (mountains, labyrinth walls): add it to every z on that square. */
  liftAt: (x: number, y: number) => number;
  /** Which way a seat's cards face on the board, in radians about z. */
  facingFor: (seat: number) => number;
  /** Whether a seat is on the other team from the one watching. */
  isEnemy: (seat: number) => boolean;
  /** Turn a group by this about z to stand text upright for the viewer. */
  upright: number;
}
