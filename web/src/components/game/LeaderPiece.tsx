import { Component, Suspense, type ReactNode } from "react";
import { useTexture } from "@react-three/drei";
import { Path, PlaneGeometry, Shape, ShapeGeometry, SRGBColorSpace, Vector2 } from "three";
import { SEAT_COLORS } from "@/const";
import { ROSE_EMBLEM, teamRose } from "@/game/rose";
import { useGameStore } from "@/stores/gameStore";
import type { RoseTeam } from "@/net/api";
import { cardArt, catalogCard } from "@/game/catalog";

/*
 * A deck leader's piece as it lies on the board: its team's rose emblem on a
 * coloured square, framed in its seat's colour, with the leader's artwork
 * small in its bottom-left corner. Shared by the board's leaders and the animations that take one (the
 * shadow realm swallowing a beaten duelist's).
 */

const SQUARE = new PlaneGeometry(1, 1);
// A square outline one unit across, its band LEADER_FRAME wide: the seat-coloured frame round a deck leader.
const LEADER_FRAME = 0.06;
const FRAME = (() => {
  const h = 0.5, i = 0.5 - LEADER_FRAME;
  const outer = new Shape([new Vector2(-h, -h), new Vector2(h, -h), new Vector2(h, h), new Vector2(-h, h)]);
  outer.holes.push(new Path([new Vector2(-i, -i), new Vector2(-i, i), new Vector2(i, i), new Vector2(i, -i)]));
  return new ShapeGeometry(outer);
})();
const noRaycast = () => null;

// The leader's artwork sits small in the piece's bottom-left corner (as it faces), so the rose
// stays clear to read. Card art is a little taller than wide (it fills 65 x 70 of a 68 x 98 card).
const CORNER_ART = { w: 0.22, h: 0.24 };
const ART_INSET = 0.5 - LEADER_FRAME - 0.03; // inside the seat frame, past the art's own dark border
const CORNER_AT: [number, number] = [-(ART_INSET - CORNER_ART.w / 2), -(ART_INSET - CORNER_ART.h / 2)];
// Alone (the menu's board), the art stands centred at its full size.
const FULL_ART = { w: 0.5, h: 0.54 };

/** The deck leader's artwork (just the picture, not the whole card); `corner` tucks it small into the piece's bottom-left. */
export function LeaderArt({ num, facing, corner = false }: { num: number; facing: number; corner?: boolean; }) {
  const LEADER_ART = corner ? CORNER_ART : FULL_ART;
  const ART_AT = corner ? CORNER_AT : [0, 0];
  // Artwork is sRGB; set as it loads so it is drawn exactly as painted.
  const texture = useTexture(cardArt(num).art, (t) => { (Array.isArray(t) ? t : [t]).forEach((x) => { x.colorSpace = SRGBColorSpace; }); });
  return (
    <group position={[0, 0, 0.02]} rotation={[0, 0, facing]}>
      {/* A thin dark frame keeps the picture readable against the rose. */}
      <mesh geometry={SQUARE} scale={[LEADER_ART.w + 0.04, LEADER_ART.h + 0.04, 1]} position={[ART_AT[0], ART_AT[1], 0]}>
        <meshBasicMaterial color="#120c08" />
      </mesh>
      <mesh geometry={SQUARE} scale={[LEADER_ART.w, LEADER_ART.h, 1]} position={[ART_AT[0], ART_AT[1], 0.002]}>
        <meshBasicMaterial map={texture} toneMapped={false} />
      </mesh>
    </group>
  );
}

/** Art that failed to load is left out rather than taking the board down; it is tried again later. */
class ArtGuard extends Component<{ children: ReactNode; }, { failed: boolean; }> {
  state = { failed: false };
  static getDerivedStateFromError() { return { failed: true }; }
  render() { return this.state.failed ? null : this.props.children; }
}

/**
 * The piece itself. `back` is the square under the emblem (the board lights
 * the turn player's, tints an enemy's); it defaults to the seat's colour.
 * `guard` wraps the artwork (the board's own guard retries failed art).
 */
export function LeaderPiece({ seat, team, num, facing, back, backOpacity = 0.55, guard }: {
  seat: number; team: number; num: number; facing: number;
  back?: string; backOpacity?: number;
  guard?: (art: ReactNode) => ReactNode;
}) {
  // The seat's rose (team is the fallback for an older server or replay, see roseOf).
  const rose = useGameStore((s) => (s.room?.seats[seat]?.rose as RoseTeam | undefined) ?? teamRose(team));
  const texture = useTexture(ROSE_EMBLEM[rose]);
  const art = catalogCard(num) ? <Suspense fallback={null}><LeaderArt num={num} facing={facing} corner /></Suspense> : null;
  return (
    <>
      <mesh geometry={SQUARE} position={[0, 0, -0.01]}>
        <meshBasicMaterial color={back ?? SEAT_COLORS[seat] ?? "#ffffff"} transparent opacity={backOpacity} />
      </mesh>
      {/* The rose turns with its leader, upright to the duelist it faces like the artwork. */}
      <mesh geometry={SQUARE} rotation={[0, 0, facing]}>
        <meshBasicMaterial map={texture} transparent alphaTest={0.1} />
      </mesh>
      {/* Framed in its seat's colour, like the badge on its cards. */}
      <mesh geometry={FRAME} position={[0, 0, 0.005]} raycast={noRaycast}>
        <meshBasicMaterial color={SEAT_COLORS[seat] ?? "#ffffff"} toneMapped={false} />
      </mesh>
      {art && (guard ? guard(art) : <ArtGuard>{art}</ArtGuard>)}
    </>
  );
}
