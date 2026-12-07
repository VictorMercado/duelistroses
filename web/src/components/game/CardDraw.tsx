import { Suspense, useRef } from "react";
import { useFrame } from "@react-three/fiber";
import { AdditiveBlending, DoubleSide, Group, Mesh, MeshBasicMaterial, PlaneGeometry, RingGeometry } from "three";
import { catalogCard } from "@/game/catalog";
import { MYSTERY_CARD, useColorTexture } from "@/game/cardTextures";
import type { GameEvent, GameView } from "@/net/protocol";
import { castOf, clamp01, easeIn, easeOut, leaderAt, useEffectQueue } from "./effectQueue";

/*
 * Spells that draw cards (Pot of Greed): a golden burst on the spell's square,
 * and one card for every draw springs up out of it, spinning, hangs in the
 * air a moment, then flies to its player's deck leader and is gone into the
 * hand in a flash.
 */

const DRAWS = new Set(["draw"]);
const PLANE = new PlaneGeometry(1, 1);
const RING = new RingGeometry(0.38, 0.5, 40);
const CARD_W = 0.42;
const CARD_H = 0.6;

// Timeline, in seconds from the step. It waits for the spell's card to light up (see SpellCasts).
const START = 0.5;
const STAGGER = 0.22; // between one card and the next
const UP = 0.4; // springing up, spinning
const HANG = 0.25;
const FLY = 0.4; // to the leader
const POP = 0.3;
const HIGH = 1.3;

const opOf = (num: number) => catalogCard(num)?.effect?.op;

interface Drawn { at: number; to: { x: number; y: number; }; }
interface Haul { key: string; from: { x: number; y: number; }; cards: Drawn[]; end: number; }

function haulOf(events: GameEvent[], view: GameView, prior: GameView | null, key: string): Haul | null {
  const cast = castOf(events, "spell", DRAWS, opOf);
  if (!cast) return null;
  const cards = events.filter((e) => e.type === "draw").map((e, i) => ({ at: START + i * STAGGER, to: leaderAt(e.seat, view, prior) ?? { x: e.x, y: e.y } }));
  if (!cards.length) return null;
  const last = cards[cards.length - 1].at;
  return { key, from: { x: cast.x, y: cast.y }, cards, end: last + UP + HANG + FLY + POP + 0.1 };
}

function FlyingCard({ card, from, liftAt, clock, index }: { card: Drawn; from: { x: number; y: number; }; liftAt: (x: number, y: number) => number; clock: { current: number; }; index: number; }) {
  const back = useColorTexture(MYSTERY_CARD);
  const group = useRef<Group>(null);
  const halo = useRef<Mesh>(null);
  const pop = useRef<Mesh>(null);
  const liftFrom = liftAt(from.x, from.y) + 0.2;
  const liftTo = liftAt(card.to.x, card.to.y) + 0.4;
  // Each card hangs at its own spot above the spell, fanned out.
  const fan = (index - 0.5) * 0.45;

  useFrame(() => {
    const t = clock.current - card.at;
    const g = group.current;
    if (!g) return;
    g.visible = t >= 0 && t < UP + HANG + FLY;
    const up = easeOut(t / UP);
    const fly = easeIn((t - UP - HANG) / FLY);
    const hangX = from.x + fan;
    const hangZ = liftFrom + HIGH;
    const x = t < UP + HANG ? from.x + fan * up : hangX + (card.to.x - hangX) * fly;
    const y = t < UP + HANG ? from.y : from.y + (card.to.y - from.y) * fly;
    const z = t < UP + HANG ? liftFrom + HIGH * up + 0.04 * Math.sin(t * 8) : hangZ + (liftTo - hangZ) * fly;
    g.position.set(x, y, z);
    // Spins up on its long axis, stands to face the camera's way, then shrinks into the hand.
    g.rotation.set(-0.9 * up, Math.PI * 4 * up, 0);
    g.scale.setScalar(t < UP + HANG ? 0.5 + 0.5 * up : 1 - 0.65 * fly);
    if (halo.current) (halo.current.material as MeshBasicMaterial).opacity = 0.6 * (0.7 + 0.3 * Math.sin(t * 16));
    if (pop.current) {
      const k = clamp01((t - UP - HANG - FLY) / POP);
      pop.current.visible = t >= UP + HANG + FLY && k < 1;
      pop.current.scale.setScalar(0.3 + 1.2 * easeOut(k));
      (pop.current.material as MeshBasicMaterial).opacity = 0.95 * (1 - k);
    }
  });

  return (
    <>
      <group ref={group} visible={false}>
        <mesh ref={halo} geometry={PLANE} scale={[CARD_W + 0.12, CARD_H + 0.12, 1]} position={[0, 0, -0.005]} raycast={() => null} renderOrder={11}>
          <meshBasicMaterial color="#ffd54a" transparent opacity={0} depthWrite={false} blending={AdditiveBlending} side={DoubleSide} toneMapped={false} />
        </mesh>
        <mesh geometry={PLANE} scale={[CARD_W, CARD_H, 1]} raycast={() => null} renderOrder={12}>
          <meshBasicMaterial map={back} side={DoubleSide} toneMapped={false} />
        </mesh>
      </group>
      <mesh ref={pop} geometry={RING} position={[card.to.x, card.to.y, liftTo]} visible={false} raycast={() => null} renderOrder={12}>
        <meshBasicMaterial color="#fff0a8" transparent opacity={0} depthWrite={false} blending={AdditiveBlending} toneMapped={false} />
      </mesh>
    </>
  );
}

function HaulEffect({ haul, liftAt, onDone }: { haul: Haul; liftAt: (x: number, y: number) => number; onDone: () => void; }) {
  const clock = useRef(0);
  const done = useRef(false);
  const burst = useRef<Mesh>(null);
  const glow = useRef<Mesh>(null);
  useFrame((state, delta) => {
    if (done.current) return;
    clock.current += Math.min(delta, 0.05);
    const k = clamp01((clock.current - START + 0.1) / 0.55);
    if (burst.current) {
      burst.current.visible = clock.current >= START - 0.1 && k < 1;
      burst.current.scale.setScalar(0.4 + 1.4 * easeOut(k));
      (burst.current.material as MeshBasicMaterial).opacity = 0.9 * (1 - k);
    }
    if (glow.current) {
      glow.current.visible = clock.current >= START - 0.1 && k < 1;
      (glow.current.material as MeshBasicMaterial).opacity = 0.6 * (1 - k);
    }
    if (clock.current >= haul.end) { done.current = true; onDone(); return; }
    state.invalidate(); // the board renders on demand: keep frames coming
  });
  const lift = liftAt(haul.from.x, haul.from.y);
  return (
    <>
      <mesh ref={burst} geometry={RING} position={[haul.from.x, haul.from.y, lift + 0.14]} visible={false} raycast={() => null}>
        <meshBasicMaterial color="#ffd54a" transparent opacity={0} depthWrite={false} blending={AdditiveBlending} toneMapped={false} />
      </mesh>
      <mesh ref={glow} geometry={PLANE} position={[haul.from.x, haul.from.y, lift + 0.13]} visible={false} raycast={() => null}>
        <meshBasicMaterial color="#ffb300" transparent opacity={0} depthWrite={false} blending={AdditiveBlending} toneMapped={false} />
      </mesh>
      <Suspense fallback={null}>
        {haul.cards.map((c, i) => <FlyingCard key={i} card={c} from={haul.from} liftAt={liftAt} clock={clock} index={i} />)}
      </Suspense>
    </>
  );
}

/** Cards springing out of every spell that draws, into the player's hand. */
export default function CardDraw({ liftAt }: { liftAt: (x: number, y: number) => number; }) {
  const [hauls, finish] = useEffectQueue(haulOf);
  return <>{hauls.map((h) => <HaulEffect key={h.key} haul={h} liftAt={liftAt} onDone={() => finish(h.key)} />)}</>;
}
