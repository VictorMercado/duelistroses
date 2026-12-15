import { Suspense, useMemo, useRef } from "react";
import { useFrame } from "@react-three/fiber";
import { AdditiveBlending, Group, Mesh, MeshBasicMaterial, PlaneGeometry, RingGeometry, SphereGeometry, Vector3 } from "three";
import { catalogCard, previewRenderCard } from "@/game/catalog";
import { playSfx } from "@/game/sfx";
import type { GameEvent, GameView } from "@/net/protocol";
import YugiohCard from "../YugiohCard";
import { castOf, clamp01, easeIn, easeOut, leaderAt, useEffectQueue } from "../effectQueue";
import type { EffectProps } from "./types";

/*
 * Monster Recovery: each of the caster's monsters glows white, dissolves into
 * a ball of light, and the light arcs back into its deck leader (the deck it
 * is shuffled into). Not a destruction: the server marks each card
 * destroyed/"returned", which the destruction layer leaves alone, so the
 * card is drawn here until it dissolves.
 */

const OPS = new Set(["recall"]);
const opOf = (num: number) => catalogCard(num)?.effect?.op;

const PLANE = new PlaneGeometry(1, 1);
const RING = new RingGeometry(0.4, 0.5, 48);
const ORB = new SphereGeometry(1, 12, 8);
const TRAIL = 5;

const AFTER_CAST = 0.5;
const GLOW = 0.4; // the card whitens
const MELT = 0.3; // and shrinks into the orb
const FLIGHT = 0.75;
const LAND = 0.4;
const STAGGER = 0.1; // between one monster and the next

/** A point on a hop from a to b, `height` up at its middle (board space, z up). */
function arcAt(a: { x: number; y: number; }, b: { x: number; y: number; }, height: number, t: number) {
  return { x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t, z: 4 * height * t * (1 - t) };
}

interface Returning {
  id: number; num?: number; faceDown: boolean; defense: boolean; owner: number;
  from: { x: number; y: number; }; to: { x: number; y: number; }; delay: number;
}
interface Recovery { key: string; cards: Returning[]; end: number; }

function make(events: GameEvent[], view: GameView, prior: GameView | null, key: string): Recovery | null {
  const cast = castOf(events, "spell", OPS, opOf);
  if (!cast) return null;
  const back = events.filter((e) => e.type === "destroyed" && e.text === "returned");
  const cards = back.flatMap((e, i) => {
    const was = prior?.cards.find((c) => c.id === e.cardId);
    const to = leaderAt(e.seat, view, prior) ?? leaderAt(cast.seat, view, prior);
    if (!to) return [];
    const num = e.num ?? (was && was.num >= 0 ? was.num : undefined);
    return [{
      id: e.cardId ?? i, num, faceDown: num == null || !!was?.faceDown, defense: !!was?.defense, owner: was?.owner ?? cast.seat,
      from: { x: e.x, y: e.y }, to, delay: i * STAGGER,
    }];
  });
  if (!cards.length) return null;
  const last = cards[cards.length - 1].delay;
  return { key, cards, end: AFTER_CAST + last + GLOW + MELT + FLIGHT + LAND + 0.05 };
}

function Homecoming({ card, liftAt, facing, isEnemy, clock }: {
  card: Returning; liftAt: EffectProps["liftAt"]; facing: number; isEnemy: boolean; clock: { current: number; };
}) {
  const stand = useRef<Group>(null);
  const veil = useRef<Mesh>(null);
  const orb = useRef<Mesh>(null);
  const halo = useRef<Mesh>(null);
  const trail = useRef<(Mesh | null)[]>([]);
  const ring = useRef<Mesh>(null);
  const render = useMemo(() => ({ ...previewRenderCard(card.num ?? -1), isFaceDown: card.faceDown, position: new Vector3(0, 0, 0) }), [card.num, card.faceDown]);
  const fromLift = liftAt(card.from.x, card.from.y);
  const toLift = liftAt(card.to.x, card.to.y);
  const height = 0.9 + Math.hypot(card.to.x - card.from.x, card.to.y - card.from.y) * 0.15;
  const at = (k: number) => {
    const p = arcAt(card.from, card.to, height, k);
    return [p.x, p.y, p.z + 0.35 + fromLift + (toLift - fromLift) * k] as const;
  };

  useFrame(() => {
    const t = clock.current - AFTER_CAST - card.delay;
    const glow = clamp01(t / GLOW);
    const melt = clamp01((t - GLOW) / MELT);
    const fly = clamp01((t - GLOW - MELT) / FLIGHT);
    const land = clamp01((t - GLOW - MELT - FLIGHT) / LAND);
    if (stand.current) {
      // The real card is already gone from the board: this one stands in until it melts.
      stand.current.visible = melt < 1;
      const s = 1 - easeIn(melt);
      stand.current.scale.set(s, s, 1);
      stand.current.position.z = 0.11 + 0.2 * melt;
    }
    if (veil.current) {
      veil.current.visible = t >= 0 && melt < 1;
      const s = 1 - 0.85 * easeIn(melt);
      veil.current.scale.set(0.72 * s, 1.02 * s, 1);
      veil.current.position.z = 0.13 + 0.2 * melt;
      (veil.current.material as MeshBasicMaterial).opacity = 0.9 * glow;
    }
    const flying = t >= GLOW + MELT * 0.6 && fly < 1;
    const [ox, oy, oz] = at(easeOut(fly) * 0.15 + fly * 0.85);
    if (orb.current) {
      orb.current.visible = flying;
      orb.current.position.set(ox, oy, oz);
      orb.current.scale.setScalar(0.07 + 0.04 * Math.sin(t * 18));
    }
    if (halo.current) {
      halo.current.visible = flying;
      halo.current.position.set(ox, oy, oz);
            halo.current.scale.setScalar(0.3 + 0.05 * Math.sin(t * 12));
    }
    trail.current.forEach((m, i) => {
      if (!m) return;
      const k = fly - (i + 1) * 0.05;
      m.visible = flying && k > 0;
      if (!m.visible) return;
      m.position.set(...at(easeOut(k) * 0.15 + k * 0.85));
      m.scale.setScalar(0.05 * (1 - i / TRAIL));
      (m.material as MeshBasicMaterial).opacity = 0.7 * (1 - i / TRAIL);
    });
    if (ring.current) {
      ring.current.visible = fly >= 1 && land < 1;
      ring.current.scale.setScalar(0.3 + 1.4 * easeOut(land));
      (ring.current.material as MeshBasicMaterial).opacity = 0.85 * (1 - land);
    }
  });

  return (
    <>
      <group position={[card.from.x, card.from.y, fromLift]}>
        <group ref={stand} position={[0, 0, 0.11]}>
          <group rotation={[0, 0, card.defense ? Math.PI / 2 : 0]}>
            <Suspense fallback={null}>
              <YugiohCard card={render} facing={facing} isEnemy={isEnemy} />
            </Suspense>
          </group>
        </group>
        <group rotation={[0, 0, facing + (card.defense ? Math.PI / 2 : 0)]}>
          <mesh ref={veil} geometry={PLANE} visible={false} raycast={() => null} renderOrder={12}>
            <meshBasicMaterial color="#e6f2ff" transparent opacity={0} depthWrite={false} blending={AdditiveBlending} toneMapped={false} />
          </mesh>
        </group>
      </group>
      <mesh ref={orb} geometry={ORB} visible={false} raycast={() => null} renderOrder={13}>
        <meshBasicMaterial color="#f4fbff" transparent opacity={1} depthWrite={false} blending={AdditiveBlending} toneMapped={false} />
      </mesh>
      <mesh ref={halo} geometry={RING} visible={false} raycast={() => null} renderOrder={12}>
        <meshBasicMaterial color="#9fd2ff" transparent opacity={0.8} depthWrite={false} blending={AdditiveBlending} toneMapped={false} />
      </mesh>
      {Array.from({ length: TRAIL }, (_, i) => (
        <mesh key={i} ref={(m) => { trail.current[i] = m; }} geometry={ORB} visible={false} raycast={() => null} renderOrder={12}>
          <meshBasicMaterial color="#9fd2ff" transparent opacity={0} depthWrite={false} blending={AdditiveBlending} toneMapped={false} />
        </mesh>
      ))}
      <mesh ref={ring} geometry={RING} visible={false} position={[card.to.x, card.to.y, toLift + 0.14]} raycast={() => null} renderOrder={11}>
        <meshBasicMaterial color="#cfe8ff" transparent opacity={0} depthWrite={false} blending={AdditiveBlending} toneMapped={false} />
      </mesh>
    </>
  );
}

function RecoveryEffect({ recovery, liftAt, facingFor, isEnemy, onDone }: {
  recovery: Recovery; liftAt: EffectProps["liftAt"]; facingFor: EffectProps["facingFor"]; isEnemy: EffectProps["isEnemy"]; onDone: () => void;
}) {
  const clock = useRef(0);
  const done = useRef(false);
  const heard = useRef(false);
  useFrame((state, delta) => {
    if (done.current) return;
    clock.current += Math.min(delta, 0.05);
    if (clock.current >= recovery.end) { done.current = true; onDone(); return; }
    if (!heard.current && clock.current >= AFTER_CAST + GLOW + MELT) { heard.current = true; playSfx("cardIn", 0.45); }
    state.invalidate();
  });
  return <>{recovery.cards.map((c) => <Homecoming key={c.id} card={c} liftAt={liftAt} facing={facingFor(c.owner)} isEnemy={isEnemy(c.owner)} clock={clock} />)}</>;
}

/** The caster's monsters dissolving into light that flies home to their deck (Monster Recovery). */
export default function MonsterRecovery({ liftAt, facingFor, isEnemy }: EffectProps) {
  const [recoveries, finish] = useEffectQueue(make);
  return <>{recoveries.map((r) => <RecoveryEffect key={r.key} recovery={r} liftAt={liftAt} facingFor={facingFor} isEnemy={isEnemy} onDone={() => finish(r.key)} />)}</>;
}
