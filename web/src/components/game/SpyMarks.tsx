import { paced } from "@/game/pace";
import { Suspense, useEffect, useState } from "react";
import { useThree } from "@react-three/fiber";
import { Text } from "@react-three/drei";
import { PlaneGeometry } from "three";
import { ASSET_URL } from "@/const";
import { selectPerspective, useGameStore } from "@/stores/gameStore";

const FONT_URL = ASSET_URL + "/fonts/UtopiaStd-Subh.otf";
const PLATE = new PlaneGeometry(0.62, 0.17);

/** How long The Inexperienced Spy shows the enemy's cards, in milliseconds. */
export const SPY_SHOW_MS = 5000;

// The label's colour by class of card, like the card frames.
const CLASS_COLOR: Record<string, string> = {
  monster: "#ffd54a",
  ritual: "#7fb2ff",
  spell: "#4ee08a",
  "power-up": "#4ee08a",
  trap: "#ff6fb5",
};

const label = (s: string) => s.split("-").map((w) => w.charAt(0).toUpperCase() + w.slice(1)).join("-");

/**
 * The Inexperienced Spy: for a few seconds after we cast it, every hidden
 * enemy card on the field shows its monster type (or, for a spell or trap,
 * its class) above it. The server sends what each card is for the turn;
 * this decides how long it stays on screen.
 */
export default function SpyMarks({ liftAt, upright }: { liftAt: (x: number, y: number) => number; upright: number; }) {
  const invalidate = useThree((s) => s.invalidate);
  const [showing, setShowing] = useState(false);
  const cards = useGameStore((s) => s.view?.cards);

  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const unsubscribe = useGameStore.subscribe((state, previous) => {
      if (state.eventSeq === previous.eventSeq) return;
      const seat = selectPerspective(state);
      if (!state.lastEvents.some((e) => e.type === "peek" && e.text === "types" && e.seat === seat)) return;
      setShowing(true);
      invalidate();
      clearTimeout(timer);
      timer = setTimeout(() => { setShowing(false); invalidate(); }, paced(SPY_SHOW_MS));
    });
    return () => { unsubscribe(); clearTimeout(timer); };
  }, [invalidate]);

  if (!showing || !cards) return null;
  return (
    <>
      {cards.filter((c) => c.hidden && (c.type || c.class)).map((c) => (
        <group key={c.id} position={[c.x, c.y, 0.45 + liftAt(c.x, c.y)]} rotation={[0, 0, upright]}>
          <mesh geometry={PLATE} raycast={() => null}>
            <meshBasicMaterial color="#000000" transparent opacity={0.7} depthWrite={false} />
          </mesh>
          <Suspense fallback={null}>
            <Text
              font={FONT_URL}
              fontSize={0.1}
              maxWidth={0.58}
              color={CLASS_COLOR[c.class ?? "monster"] ?? "#ffffff"}
              outlineWidth={0.008}
              outlineColor="#000000"
              anchorX="center"
              anchorY="middle"
              position={[0, 0, 0.01]}
              raycast={() => null}
            >
              {label(c.type || c.class || "")}
            </Text>
          </Suspense>
        </group>
      ))}
    </>
  );
}
