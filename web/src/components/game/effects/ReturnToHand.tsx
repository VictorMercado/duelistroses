import { Suspense, useMemo, useRef } from "react";
import { useFrame } from "@react-three/fiber";
import {
  AdditiveBlending, Group, Mesh, MeshBasicMaterial, RingGeometry, SphereGeometry, Vector3,
} from "three";
import YugiohCard from "../YugiohCard";
import { previewRenderCard } from "@/game/catalog";
import { playSfx } from "@/game/sfx";
import type { GameEvent, GameView } from "@/net/protocol";
import { clamp01, easeIn, easeOut, leaderAt, useEffectQueue } from "../effectQueue";
import type { EffectProps } from "./types";

/*
 * Return to hand / deck (Wall of Illusion, Wicked Worm Beast, Hane-Hane):
 * the card lifts off its square in a sky-blue recall ring, spins through a
 * high arc, and dives back to its owner's deck leader with a trailing ribbon
 * of sparks.
 */

const RING = new RingGeometry(0.36, 0.44, 40);
const ORB = new SphereGeometry(1, 8, 6);

const TRAIL_ORBS = 10;
const LIFT_DUR = 0.34;
const FLY_AT = 0.26;
const FLY_DUR = 0.86;
const ARRIVE_AT = FLY_AT + FLY_DUR - 0.14;
const ARRIVE_DUR = 0.38;
const END = ARRIVE_AT + ARRIVE_DUR + 0.06;
const REDUCED_END = 0.55;
const ARC_HEIGHT = 1.35;

const reducedMotion = () => window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;

interface Pt { x: number; y: number; }
interface ReturnedCard {
  num: number;
  seat: number;
  faceDown: boolean;
  from: Pt;
  to: Pt;
}
interface ReturnBatch {
  key: string;
  cards: ReturnedCard[];
  reduced: boolean;
  end: number;
}

function make(events: GameEvent[], view: GameView, prior: GameView | null, key: string): ReturnBatch | null {
  const returned = events.filter((e) => e.type === "destroyed" && e.text === "returned");
  if (!returned.length) return null;
  const cards: ReturnedCard[] = [];
  for (const e of returned) {
    const dest = leaderAt(e.seat, view, prior) ?? { x: e.x, y: e.y };
    const prev = e.cardId != null ? prior?.cards.find((c) => c.id === e.cardId) : undefined;
    const num = e.num ?? prev?.num ?? -1;
    const faceDown = num < 0 || !!prev?.faceDown;
    cards.push({
      num,
      seat: e.seat,
      faceDown,
      from: { x: e.x, y: e.y },
      to: dest,
    });
  }
  const reduced = !!reducedMotion();
  return { key, cards, reduced, end: reduced ? REDUCED_END : END };
}

function FlyingCard({ item, liftAt, facingFor, clock, reduced }: {
  item: ReturnedCard;
  liftAt: (x: number, y: number) => number;
  facingFor: (seat: number) => number;
  clock: { current: number; };
  reduced: boolean;
}) {
  const cardGroup = useRef<Group>(null);
  const startRing = useRef<Mesh>(null);
  const endRing = useRef<Mesh>(null);
  const trail = useRef<(Mesh | null)[]>([]);

  const card = useMemo(() => ({
    ...previewRenderCard(item.num),
    isFaceDown: item.faceDown,
    position: new Vector3(0, 0, 0),
  }), [item.num, item.faceDown]);

  const baseFacing = facingFor(item.seat);
  const liftFrom = liftAt(item.from.x, item.from.y) + 0.12;
  const liftTo = liftAt(item.to.x, item.to.y) + 0.22;
  const dx = item.to.x - item.from.x;
  const dy = item.to.y - item.from.y;

  const samplePos = (k: number) => {
    const f = easeIn(k) * 0.35 + easeOut(k) * 0.65;
    return {
      x: item.from.x + dx * f,
      y: item.from.y + dy * f,
      z: liftFrom + 0.55 * (1 - k) + (liftTo - liftFrom) * f + ARC_HEIGHT * 4 * k * (1 - k),
    };
  };

  useFrame(() => {
    const t = clock.current;

    if (reduced) {
      const k = clamp01(t / REDUCED_END);
      const a = Math.sin(k * Math.PI);
      if (cardGroup.current) {
        cardGroup.current.visible = k < 0.7;
        cardGroup.current.position.set(item.from.x, item.from.y, liftFrom + 0.15 * k);
        cardGroup.current.rotation.set(0, 0, baseFacing);
        cardGroup.current.scale.setScalar(1 - 0.35 * k);
      }
      if (startRing.current) {
        startRing.current.visible = a > 0.01;
        startRing.current.scale.setScalar(1.05);
        (startRing.current.material as MeshBasicMaterial).opacity = 0.75 * a;
      }
      if (endRing.current) {
        endRing.current.visible = a > 0.01;
        endRing.current.scale.setScalar(1.05);
        (endRing.current.material as MeshBasicMaterial).opacity = 0.75 * a;
      }
      return;
    }

    // Departure recall ring
    const kl = clamp01(t / (LIFT_DUR + 0.2));
    if (startRing.current) {
      startRing.current.visible = kl < 1;
      startRing.current.scale.setScalar(0.5 + 1.05 * easeOut(kl));
      (startRing.current.material as MeshBasicMaterial).opacity = 0.9 * (1 - easeIn(kl));
    }

    // Card lift, spin, and arc to leader
    const kf = clamp01((t - FLY_AT) / FLY_DUR);
    if (cardGroup.current) {
      const visible = t < FLY_AT + FLY_DUR;
      cardGroup.current.visible = visible;
      if (t < FLY_AT) {
        const up = easeOut(clamp01(t / LIFT_DUR));
        cardGroup.current.position.set(item.from.x, item.from.y, liftFrom + 0.55 * up);
        cardGroup.current.rotation.set(0.18 * up, 0, baseFacing + up * Math.PI * 0.75);
        cardGroup.current.scale.setScalar(1 + 0.08 * up);
      } else if (visible) {
        const p = samplePos(kf);
        cardGroup.current.position.set(p.x, p.y, p.z);
        cardGroup.current.rotation.set(
          0.22 * Math.sin(kf * Math.PI),
          0.25 * Math.sin(kf * Math.PI * 2),
          baseFacing + Math.PI * 0.75 + kf * Math.PI * 4.2,
        );
        const shrink = 1.08 * (1 - 0.78 * easeIn(kf));
        cardGroup.current.scale.setScalar(Math.max(0.15, shrink));
      }
    }

    // Sparkle ribbon trailing behind the card in flight
    trail.current.forEach((orb, i) => {
      if (!orb) return;
      const lag = (i + 1) * 0.042;
      const ok = (t - FLY_AT - lag) / FLY_DUR;
      const on = ok > 0 && ok < 1;
      orb.visible = on;
      if (on) {
        const p = samplePos(ok);
        orb.position.set(p.x, p.y, p.z);
        const fade = (1 - i / TRAIL_ORBS) * Math.sin(ok * Math.PI);
        orb.scale.setScalar(0.065 * fade);
        (orb.material as MeshBasicMaterial).opacity = 0.9 * fade;
      }
    });

    // Arrival ring at the owner's leader
    const ka = clamp01((t - ARRIVE_AT) / ARRIVE_DUR);
    if (endRing.current) {
      endRing.current.visible = t >= ARRIVE_AT && ka < 1;
      endRing.current.scale.setScalar(1.35 - 0.85 * easeOut(ka));
      (endRing.current.material as MeshBasicMaterial).opacity = 0.9 * Math.sin(ka * Math.PI);
    }
  });

  return (
    <>
      <group ref={cardGroup} visible={false}>
        <Suspense fallback={null}>
          <YugiohCard card={card} isPreview />
        </Suspense>
      </group>
      <mesh ref={startRing} geometry={RING} position={[item.from.x, item.from.y, liftFrom + 0.02]} visible={false} raycast={() => null} renderOrder={11}>
        <meshBasicMaterial color="#78dcff" transparent opacity={0} depthWrite={false} blending={AdditiveBlending} toneMapped={false} />
      </mesh>
      <mesh ref={endRing} geometry={RING} position={[item.to.x, item.to.y, liftTo + 0.02]} visible={false} raycast={() => null} renderOrder={11}>
        <meshBasicMaterial color="#b5efff" transparent opacity={0} depthWrite={false} blending={AdditiveBlending} toneMapped={false} />
      </mesh>
      {Array.from({ length: TRAIL_ORBS }, (_, i) => (
        <mesh key={i} ref={(m) => { trail.current[i] = m; }} geometry={ORB} visible={false} raycast={() => null} renderOrder={12}>
          <meshBasicMaterial color={i % 2 === 0 ? "#e3f9ff" : "#5ccbff"} transparent opacity={0} depthWrite={false} blending={AdditiveBlending} toneMapped={false} />
        </mesh>
      ))}
    </>
  );
}

function ReturnBatchVisual({ batch, liftAt, facingFor, onDone }: {
  batch: ReturnBatch;
  liftAt: (x: number, y: number) => number;
  facingFor: (seat: number) => number;
  onDone: () => void;
}) {
  const clock = useRef(0);
  const done = useRef(false);
  const played = useRef(false);

  useFrame((state, delta) => {
    if (done.current) return;
    if (!played.current) {
      played.current = true;
      playSfx("cardIn", 0.75);
    }
    clock.current += Math.min(delta, 0.05);
    if (clock.current >= batch.end) {
      done.current = true;
      onDone();
      return;
    }
    state.invalidate();
  });

  return (
    <>
      {batch.cards.map((c, i) => (
        <FlyingCard key={i} item={c} liftAt={liftAt} facingFor={facingFor} clock={clock} reduced={batch.reduced} />
      ))}
    </>
  );
}

/** Shared return-to-hand animation for returnFoe and returnSelf monster abilities. */
export default function ReturnToHand({ liftAt, facingFor }: EffectProps) {
  const [batches, finish] = useEffectQueue(make);
  return <>{batches.map((b) => <ReturnBatchVisual key={b.key} batch={b} liftAt={liftAt} facingFor={facingFor} onDone={() => finish(b.key)} />)}</>;
}
