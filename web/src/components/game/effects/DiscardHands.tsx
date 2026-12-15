import { useEffect, useRef } from "react";
import { useFrame } from "@react-three/fiber";
import { AdditiveBlending, CanvasTexture, DoubleSide, Mesh, MeshBasicMaterial, PlaneGeometry, RingGeometry, SphereGeometry } from "three";
import { playSfx } from "@/game/sfx";
import type { GameEvent, GameView } from "@/net/protocol";
import { clamp01, easeIn, easeOut, leaderAt, useEffectQueue } from "../effectQueue";
import type { EffectProps } from "./types";

/*
 * Rigras Leever (discardHands): a fiery shockwave pulses from the monster,
 * cards burst out of every deck leader's hand area, ignite in amber-crimson
 * flames, and burn away into rising embers.
 */

const CARD_GEO = new PlaneGeometry(0.36, 0.52);
const FLAME_GEO = new PlaneGeometry(0.68, 0.78);
const PULSE_RING = new RingGeometry(0.32, 0.44, 36);
const EMBER_GEO = new SphereGeometry(1, 6, 5);

const BURST_AT = 0.14;
const RISE = 0.52;
const BURN = 0.58;
const EMBER_LIFE = 0.72;
const TOTAL = BURST_AT + RISE + BURN + 0.45;
const REDUCED_TOTAL = 0.9;
const EMBERS_PER_CARD = 3;

const reducedMotion = () =>
  typeof window !== "undefined" && window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;

let cardBackTex: CanvasTexture | null = null;
function cardBackTexture(): CanvasTexture {
  if (cardBackTex) return cardBackTex;
  const c = document.createElement("canvas");
  c.width = 128;
  c.height = 192;
  const g = c.getContext("2d")!;
  g.fillStyle = "#2b1610";
  g.fillRect(0, 0, 128, 192);
  g.strokeStyle = "#d48842";
  g.lineWidth = 8;
  g.strokeRect(8, 8, 112, 176);
  const ov = g.createRadialGradient(64, 96, 8, 64, 96, 52);
  ov.addColorStop(0, "#140907");
  ov.addColorStop(0.7, "#4d2312");
  ov.addColorStop(1, "#2b1610");
  g.fillStyle = ov;
  g.beginPath();
  g.ellipse(64, 96, 36, 58, 0, 0, Math.PI * 2);
  g.fill();
  cardBackTex = new CanvasTexture(c);
  return cardBackTex;
}

let flameTex: CanvasTexture | null = null;
function flameTexture(): CanvasTexture {
  if (flameTex) return flameTex;
  const c = document.createElement("canvas");
  c.width = 128;
  c.height = 128;
  const g = c.getContext("2d")!;
  const grad = g.createRadialGradient(64, 68, 4, 64, 64, 60);
  grad.addColorStop(0, "rgba(255,250,210,1)");
  grad.addColorStop(0.32, "rgba(255,155,40,0.92)");
  grad.addColorStop(0.68, "rgba(230,52,18,0.48)");
  grad.addColorStop(1, "rgba(180,20,0,0)");
  g.fillStyle = grad;
  g.fillRect(0, 0, 128, 128);
  flameTex = new CanvasTexture(c);
  return flameTex;
}

interface FlyingCard {
  originX: number;
  originY: number;
  spreadX: number;
  spreadY: number;
  peakZ: number;
  delay: number;
  spinX: number;
  spinZ: number;
}

interface DiscardEffectData {
  key: string;
  source: { x: number; y: number };
  cards: FlyingCard[];
  end: number;
  reduced: boolean;
}

function discardOf(events: GameEvent[], view: GameView, prior: GameView | null, key: string): DiscardEffectData | null {
  const ability = events.find((e) => e.type === "ability" && e.op === "discardHands");
  if (!ability) return null;

  const counts = new Map<number, number>();
  let totalDiscarded = 0;
  for (const e of events) {
    if (e.type === "destroyed" && e.text === "discarded") {
      counts.set(e.seat, (counts.get(e.seat) ?? 0) + 1);
      totalDiscarded++;
    }
  }

  const cards: FlyingCard[] = [];
  for (const s of view.seats) {
    if (!s.alive) continue;
    const count = totalDiscarded > 0 ? Math.min(5, counts.get(s.index) ?? 0) : 4;
    if (count <= 0) continue;
    const leader = leaderAt(s.index, view, prior);
    if (!leader) continue;

    // Place the hand area just behind the leader toward the board edge.
    const len = Math.hypot(leader.x, leader.y) || 1;
    const ox = leader.x / len;
    const oy = leader.y / len;
    const px = -oy;
    const py = ox;
    const handX = leader.x + ox * 0.65;
    const handY = leader.y + oy * 0.65;

    for (let i = 0; i < count; i++) {
      const fan = count === 1 ? 0 : (i / (count - 1) - 0.5) * 2;
      cards.push({
        originX: handX + px * fan * 0.35,
        originY: handY + py * fan * 0.35,
        spreadX: px * fan * 0.85 - ox * 0.55,
        spreadY: py * fan * 0.85 - oy * 0.55,
        peakZ: 0.95 + (i % 2) * 0.22,
        delay: BURST_AT + i * 0.055,
        spinX: (i % 2 ? 1 : -1) * 4.2,
        spinZ: fan * 2.4,
      });
    }
  }

  const reduced = reducedMotion();
  return {
    key,
    source: { x: ability.x, y: ability.y },
    cards,
    end: reduced ? REDUCED_TOTAL : TOTAL,
    reduced,
  };
}

function BurningCard({
  card,
  lift,
  clock,
  reduced,
}: {
  card: FlyingCard;
  lift: number;
  clock: { current: number };
  reduced: boolean;
}) {
  const cardMesh = useRef<Mesh>(null);
  const flameMesh = useRef<Mesh>(null);
  const embers = useRef<(Mesh | null)[]>([]);

  useFrame(() => {
    const t = clock.current - card.delay;
    if (t < 0) return;

    if (reduced) {
      const k = clamp01(t / (REDUCED_TOTAL - card.delay));
      const fade = Math.sin(k * Math.PI);
      if (cardMesh.current) {
        cardMesh.current.visible = fade > 0;
        cardMesh.current.position.set(card.originX + card.spreadX * 0.35, card.originY + card.spreadY * 0.35, lift + 0.45);
        (cardMesh.current.material as MeshBasicMaterial).opacity = 0.85 * (1 - k);
      }
      if (flameMesh.current) {
        flameMesh.current.visible = fade > 0;
        flameMesh.current.position.set(card.originX + card.spreadX * 0.35, card.originY + card.spreadY * 0.35, lift + 0.48);
        (flameMesh.current.material as MeshBasicMaterial).opacity = 0.8 * fade;
      }
      return;
    }

    const riseK = easeOut(t / RISE);
    const burnK = clamp01((t - RISE * 0.65) / BURN);
    const x = card.originX + card.spreadX * riseK;
    const y = card.originY + card.spreadY * riseK;
    const z = lift + 0.25 + card.peakZ * Math.sin(clamp01(t / (RISE + BURN * 0.7)) * Math.PI * 0.72);

    if (cardMesh.current) {
      const alive = burnK < 1;
      cardMesh.current.visible = alive;
      cardMesh.current.position.set(x, y, z);
      cardMesh.current.rotation.set(t * card.spinX, t * 1.4, card.spinZ * riseK);
      const shrink = 1 - 0.55 * easeIn(burnK);
      cardMesh.current.scale.setScalar(shrink);
      (cardMesh.current.material as MeshBasicMaterial).opacity = 1 - easeIn(burnK);
    }

    if (flameMesh.current) {
      const fK = clamp01((t - RISE * 0.55) / (BURN + 0.15));
      flameMesh.current.visible = fK > 0 && fK < 1;
      flameMesh.current.position.set(x, y, z + 0.04);
      flameMesh.current.scale.setScalar(0.45 + 1.05 * Math.sin(fK * Math.PI));
      flameMesh.current.rotation.z = t * 2.5;
      (flameMesh.current.material as MeshBasicMaterial).opacity = 0.95 * Math.sin(fK * Math.PI);
    }

    embers.current.forEach((em, idx) => {
      if (!em) return;
      const eStart = RISE * 0.75 + idx * 0.06;
      const eK = clamp01((t - eStart) / EMBER_LIFE);
      em.visible = t >= eStart && eK < 1;
      const ang = idx * 2.1 + card.spinZ;
      const drift = 0.22 * eK;
      em.position.set(
        x + Math.cos(ang) * drift,
        y + Math.sin(ang) * drift,
        z + 0.08 + 0.75 * easeOut(eK),
      );
      em.scale.setScalar(0.042 * (1 - eK * 0.75));
      (em.material as MeshBasicMaterial).opacity = 0.95 * (1 - eK);
    });
  });

  return (
    <>
      <mesh ref={cardMesh} geometry={CARD_GEO} visible={false} raycast={() => null} renderOrder={11}>
        <meshBasicMaterial map={cardBackTexture()} transparent opacity={0} side={DoubleSide} depthWrite={false} toneMapped={false} />
      </mesh>
      <mesh ref={flameMesh} geometry={FLAME_GEO} visible={false} raycast={() => null} renderOrder={13}>
        <meshBasicMaterial map={flameTexture()} color="#ff8a2b" transparent opacity={0} depthWrite={false} blending={AdditiveBlending} toneMapped={false} />
      </mesh>
      {Array.from({ length: EMBERS_PER_CARD }, (_, idx) => (
        <mesh key={idx} ref={(m) => { embers.current[idx] = m; }} geometry={EMBER_GEO} visible={false} raycast={() => null} renderOrder={14}>
          <meshBasicMaterial color={idx % 2 ? "#ffd966" : "#ff5a1f"} transparent opacity={0} depthWrite={false} blending={AdditiveBlending} toneMapped={false} />
        </mesh>
      ))}
    </>
  );
}

function DiscardVisual({
  data,
  liftAt,
  onDone,
}: {
  data: DiscardEffectData;
  liftAt: (x: number, y: number) => number;
  onDone: () => void;
}) {
  const clock = useRef(0);
  const done = useRef(false);
  const pulse = useRef<Mesh>(null);
  const srcLift = liftAt(data.source.x, data.source.y) + 0.16;

  useEffect(() => {
    playSfx("effect", 0.55);
  }, []);

  useFrame((state, delta) => {
    if (done.current) return;
    clock.current += Math.min(delta, 0.05);
    const t = clock.current;
    if (t >= data.end) {
      done.current = true;
      onDone();
      return;
    }

    if (pulse.current) {
      const pK = clamp01(t / 0.45);
      pulse.current.visible = pK < 1;
      pulse.current.scale.setScalar(0.35 + 2.1 * easeOut(pK));
      (pulse.current.material as MeshBasicMaterial).opacity = 0.85 * (1 - pK);
    }
    state.invalidate();
  });

  return (
    <>
      <mesh ref={pulse} geometry={PULSE_RING} position={[data.source.x, data.source.y, srcLift]} visible={false} raycast={() => null} renderOrder={11}>
        <meshBasicMaterial color="#ff6e2b" transparent opacity={0} depthWrite={false} blending={AdditiveBlending} toneMapped={false} />
      </mesh>
      {data.cards.map((c, i) => (
        <BurningCard key={i} card={c} lift={liftAt(c.originX, c.originY)} clock={clock} reduced={data.reduced} />
      ))}
    </>
  );
}

/** Cards bursting from every leader's hand area and burning away (Rigras Leever). */
export default function DiscardHands({ liftAt }: EffectProps) {
  const [items, finish] = useEffectQueue(discardOf);
  return (
    <>
      {items.map((item) => (
        <DiscardVisual key={item.key} data={item} liftAt={liftAt} onDone={() => finish(item.key)} />
      ))}
    </>
  );
}
