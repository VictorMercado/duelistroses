import { useEffect, useMemo, useRef } from "react";
import { useFrame } from "@react-three/fiber";
import {
  AdditiveBlending,
  CanvasTexture,
  Group,
  Mesh,
  MeshBasicMaterial,
  PlaneGeometry,
  RingGeometry,
  SphereGeometry,
} from "three";
import { catalogCard } from "@/game/catalog";
import { playSfx } from "@/game/sfx";
import type { GameEvent, GameView } from "@/net/protocol";
import { clamp01, easeIn, easeOut, useEffectQueue } from "../effectQueue";
import type { EffectProps } from "./types";

/*
 * Transformations and evolutions:
 * - transform (Time Wizard): an ornate golden clock face spins over the card,
 *   its hour and minute hands whirl forward rapidly, then a bright temporal
 *   flash sweeps over the transformed form.
 * - evolve (Yamatano Dragon Scroll, Embryonic Beast, Larva of Moth, Pupa of
 *   Moth): the card glows with rising emerald-gold energy and swells larger,
 *   then flashes brightly as the evolved form takes over.
 */

const PLANE = new PlaneGeometry(1, 1);
const RING = new RingGeometry(0.42, 0.49, 48);
const OUTER_RING = new RingGeometry(0.54, 0.58, 12);
const MOTE = new SphereGeometry(1, 8, 6);

// Time Wizard clock timeline (seconds).
const CLOCK_IN = 0.28;
const CLOCK_WHIRL = 0.88;
const CLOCK_FLASH = 0.62;
const CLOCK_END = CLOCK_IN + CLOCK_WHIRL + CLOCK_FLASH;
const CLOCK_REDUCED_END = 0.95;

// Evolve timeline (seconds).
const EVOLVE_GROW = 0.92;
const EVOLVE_FLASH = 0.72;
const EVOLVE_END = EVOLVE_GROW + EVOLVE_FLASH;
const EVOLVE_REDUCED_END = 0.9;
const MOTES = 10;

const opOf = (num: number) => catalogCard(num)?.effect?.op;
const reducedMotion = () => window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;

let cachedClockFace: CanvasTexture | null = null;
function clockFaceTexture(): CanvasTexture {
  if (cachedClockFace) return cachedClockFace;
  const canvas = document.createElement("canvas");
  canvas.width = 256;
  canvas.height = 256;
  const ctx = canvas.getContext("2d");
  if (ctx) {
    const cx = 128;
    const cy = 128;

    // Soft golden backing glow.
    const bg = ctx.createRadialGradient(cx, cy, 12, cx, cy, 122);
    bg.addColorStop(0, "rgba(255, 246, 198, 0.42)");
    bg.addColorStop(0.62, "rgba(255, 206, 86, 0.25)");
    bg.addColorStop(0.88, "rgba(255, 178, 48, 0.52)");
    bg.addColorStop(1, "rgba(255, 178, 48, 0)");
    ctx.fillStyle = bg;
    ctx.fillRect(0, 0, 256, 256);

    // Outer & inner golden bezels.
    ctx.strokeStyle = "rgba(255, 232, 148, 0.95)";
    ctx.lineWidth = 6;
    ctx.beginPath();
    ctx.arc(cx, cy, 108, 0, Math.PI * 2);
    ctx.stroke();

    ctx.strokeStyle = "rgba(255, 210, 102, 0.75)";
    ctx.lineWidth = 2.5;
    ctx.beginPath();
    ctx.arc(cx, cy, 94, 0, Math.PI * 2);
    ctx.stroke();

    ctx.beginPath();
    ctx.arc(cx, cy, 34, 0, Math.PI * 2);
    ctx.stroke();

    // 12 hour markers around the dial.
    for (let i = 0; i < 12; i++) {
      const a = (i / 12) * Math.PI * 2 - Math.PI / 2;
      const major = i % 3 === 0;
      const r0 = major ? 76 : 84;
      const r1 = 94;
      ctx.strokeStyle = major ? "rgba(255, 252, 224, 0.98)" : "rgba(255, 224, 134, 0.82)";
      ctx.lineWidth = major ? 5 : 2.5;
      ctx.beginPath();
      ctx.moveTo(cx + Math.cos(a) * r0, cy + Math.sin(a) * r0);
      ctx.lineTo(cx + Math.cos(a) * r1, cy + Math.sin(a) * r1);
      ctx.stroke();
    }

    // Center hub pin.
    ctx.fillStyle = "rgba(255, 250, 220, 0.98)";
    ctx.beginPath();
    ctx.arc(cx, cy, 8, 0, Math.PI * 2);
    ctx.fill();
  }
  cachedClockFace = new CanvasTexture(canvas);
  return cachedClockFace;
}

let cachedAura: CanvasTexture | null = null;
function evolveAuraTexture(): CanvasTexture {
  if (cachedAura) return cachedAura;
  const canvas = document.createElement("canvas");
  canvas.width = 256;
  canvas.height = 256;
  const ctx = canvas.getContext("2d");
  if (ctx) {
    const cx = 128;
    const cy = 128;
    const grad = ctx.createRadialGradient(cx, cy, 10, cx, cy, 126);
    grad.addColorStop(0, "rgba(255, 255, 235, 0.95)");
    grad.addColorStop(0.35, "rgba(204, 255, 138, 0.72)");
    grad.addColorStop(0.68, "rgba(116, 240, 148, 0.38)");
    grad.addColorStop(1, "rgba(80, 220, 140, 0)");
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, 256, 256);
  }
  cachedAura = new CanvasTexture(canvas);
  return cachedAura;
}

interface Pt { x: number; y: number; }
interface TransformItem { kind: "clock" | "evolve"; at: Pt; }
interface Batch {
  key: string;
  items: TransformItem[];
  end: number;
  reduced: boolean;
}

function make(events: GameEvent[], _view: GameView, prior: GameView | null, key: string): Batch | null {
  const imitateIds = new Set<number>();
  for (const e of events) {
    if (e.type === "ability" && e.op === "imitate" && e.cardId !== undefined) {
      imitateIds.add(e.cardId);
    }
  }

  const hasTimeWizard = events.some((e) => e.type === "ability" && e.op === "transform");
  const hasEvolveAbility = events.some((e) => e.type === "ability" && e.op === "evolve");
  const hasSpell = events.some((e) => e.type === "spell");

  const items: TransformItem[] = [];
  const seen = new Set<string>();
  const add = (kind: "clock" | "evolve", x: number, y: number) => {
    const k = `${kind}:${x},${y}`;
    if (!seen.has(k)) {
      seen.add(k);
      items.push({ kind, at: { x, y } });
    }
  };

  // Match transform events (skipping imitate eggs handled by Mimicry).
  for (const e of events) {
    if (e.type !== "transform") continue;
    if (e.cardId !== undefined && imitateIds.has(e.cardId)) continue;
    const prev = prior?.cards.find((c) => c.id === e.cardId);
    if (prev && opOf(prev.num) === "imitate") continue;

    if (hasEvolveAbility || (prev && opOf(prev.num) === "evolve")) {
      add("evolve", e.x, e.y);
    } else if (hasTimeWizard || !hasSpell) {
      add("clock", e.x, e.y);
    }
  }

  // If an explicit transform/evolve ability fired without a separate transform event, still play on its square.
  if (!items.length) {
    for (const e of events) {
      if (e.type === "ability" && e.op === "transform") add("clock", e.x, e.y);
      if (e.type === "ability" && e.op === "evolve") add("evolve", e.x, e.y);
    }
  }

  if (!items.length) return null;
  const reduced = Boolean(reducedMotion());
  const hasClock = items.some((x) => x.kind === "clock");
  const hasEvolve = items.some((x) => x.kind === "evolve");
  const end = reduced
    ? Math.max(hasClock ? CLOCK_REDUCED_END : 0, hasEvolve ? EVOLVE_REDUCED_END : 0)
    : Math.max(hasClock ? CLOCK_END : 0, hasEvolve ? EVOLVE_END : 0);

  return { key, items, end, reduced };
}

function ClockVisual({ at, lift, clock, reduced }: {
  at: Pt;
  lift: number;
  clock: { current: number };
  reduced: boolean;
}) {
  const dialTex = useMemo(() => clockFaceTexture(), []);
  const face = useRef<Mesh>(null);
  const outer = useRef<Mesh>(null);
  const minuteGroup = useRef<Group>(null);
  const hourGroup = useRef<Group>(null);
  const minuteMat = useRef<MeshBasicMaterial>(null);
  const hourMat = useRef<MeshBasicMaterial>(null);
  const flash = useRef<Mesh>(null);
  const shockRing = useRef<Mesh>(null);

  useFrame(() => {
    const t = clock.current;

    if (reduced) {
      const k = clamp01(t / CLOCK_REDUCED_END);
      const env = Math.sin(k * Math.PI);
      if (face.current) {
        face.current.visible = env > 0.01;
        face.current.scale.setScalar(1.05);
        (face.current.material as MeshBasicMaterial).opacity = 0.85 * env;
      }
      if (minuteGroup.current && hourGroup.current) {
        minuteGroup.current.visible = hourGroup.current.visible = env > 0.01;
        minuteGroup.current.rotation.z = -0.6 * k;
        hourGroup.current.rotation.z = -0.2 * k;
      }
      if (minuteMat.current) minuteMat.current.opacity = 0.9 * env;
      if (hourMat.current) hourMat.current.opacity = 0.9 * env;
      if (flash.current) {
        const fk = clamp01((t - 0.42) / 0.45);
        flash.current.visible = t >= 0.42 && fk < 1;
        (flash.current.material as MeshBasicMaterial).opacity = 0.65 * Math.sin(fk * Math.PI);
      }
      return;
    }

    const fadeIn = easeOut(t / CLOCK_IN);
    const flashAt = CLOCK_IN + CLOCK_WHIRL;
    const fadeOut = 1 - clamp01((t - flashAt) / 0.25);
    const clockVisible = fadeOut > 0.01;

    // Hands whirl clockwise faster and faster as time accelerates.
    const whirlT = Math.max(0, t - CLOCK_IN * 0.4);
    const spin = whirlT * 3.5 + whirlT * whirlT * 14;

    if (face.current) {
      face.current.visible = clockVisible;
      const s = 0.4 + 0.78 * fadeIn;
      face.current.scale.setScalar(s);
      face.current.rotation.z = t * 1.15;
      (face.current.material as MeshBasicMaterial).opacity = 0.92 * fadeIn * fadeOut;
    }

    if (outer.current) {
      outer.current.visible = clockVisible;
      outer.current.scale.setScalar(0.55 + 0.72 * fadeIn);
      outer.current.rotation.z = -t * 2.2;
      (outer.current.material as MeshBasicMaterial).opacity = 0.75 * fadeIn * fadeOut;
    }

    if (minuteGroup.current && hourGroup.current) {
      minuteGroup.current.visible = hourGroup.current.visible = clockVisible;
      const handScale = 0.4 + 0.78 * fadeIn;
      minuteGroup.current.scale.setScalar(handScale);
      hourGroup.current.scale.setScalar(handScale);
      minuteGroup.current.rotation.z = -spin;
      hourGroup.current.rotation.z = -spin * 0.22;
    }
    if (minuteMat.current) minuteMat.current.opacity = 0.96 * fadeIn * fadeOut;
    if (hourMat.current) hourMat.current.opacity = 0.96 * fadeIn * fadeOut;

    // Temporal flash + shockwave ring as the transformation lands.
    const ft = t - flashAt;
    if (flash.current) {
      const fk = clamp01(ft / CLOCK_FLASH);
      flash.current.visible = ft >= 0 && fk < 1;
      const s = 0.8 + 0.95 * easeOut(fk);
      flash.current.scale.set(s, s * 1.1, 1);
      (flash.current.material as MeshBasicMaterial).opacity = 0.95 * (1 - easeIn(fk));
    }
    if (shockRing.current) {
      const rk = clamp01(ft / CLOCK_FLASH);
      shockRing.current.visible = ft >= 0 && rk < 1;
      shockRing.current.scale.setScalar(0.35 + 1.45 * easeOut(rk));
      (shockRing.current.material as MeshBasicMaterial).opacity = 0.9 * (1 - easeIn(rk));
    }
  });

  return (
    <group position={[at.x, at.y, lift + 0.24]}>
      <mesh ref={face} geometry={PLANE} visible={false} raycast={() => null} renderOrder={12}>
        <meshBasicMaterial map={dialTex} color="#ffe494" transparent opacity={0} depthWrite={false} blending={AdditiveBlending} toneMapped={false} />
      </mesh>
      <mesh ref={outer} geometry={OUTER_RING} position={[0, 0, -0.02]} visible={false} raycast={() => null} renderOrder={11}>
        <meshBasicMaterial color="#ffc95c" transparent opacity={0} depthWrite={false} blending={AdditiveBlending} toneMapped={false} />
      </mesh>
      <group ref={minuteGroup} position={[0, 0, 0.02]} visible={false}>
        <mesh geometry={PLANE} position={[0, 0.17, 0]} scale={[0.04, 0.36, 1]} raycast={() => null} renderOrder={13}>
          <meshBasicMaterial ref={minuteMat} color="#fffbe6" transparent opacity={0} depthWrite={false} blending={AdditiveBlending} toneMapped={false} />
        </mesh>
      </group>
      <group ref={hourGroup} position={[0, 0, 0.025]} visible={false}>
        <mesh geometry={PLANE} position={[0, 0.11, 0]} scale={[0.055, 0.24, 1]} raycast={() => null} renderOrder={13}>
          <meshBasicMaterial ref={hourMat} color="#ffd86b" transparent opacity={0} depthWrite={false} blending={AdditiveBlending} toneMapped={false} />
        </mesh>
      </group>
      <mesh ref={flash} geometry={PLANE} position={[0, 0, 0.05]} visible={false} raycast={() => null} renderOrder={14}>
        <meshBasicMaterial color="#fff8d6" transparent opacity={0} depthWrite={false} blending={AdditiveBlending} toneMapped={false} />
      </mesh>
      <mesh ref={shockRing} geometry={RING} position={[0, 0, 0.03]} visible={false} raycast={() => null} renderOrder={13}>
        <meshBasicMaterial color="#ffe184" transparent opacity={0} depthWrite={false} blending={AdditiveBlending} toneMapped={false} />
      </mesh>
    </group>
  );
}

function EvolveVisual({ at, lift, clock, reduced }: {
  at: Pt;
  lift: number;
  clock: { current: number };
  reduced: boolean;
}) {
  const auraTex = useMemo(() => evolveAuraTexture(), []);
  const aura = useRef<Mesh>(null);
  const cardGlow = useRef<Mesh>(null);
  const flash = useRef<Mesh>(null);
  const rings = useRef<(Mesh | null)[]>([]);
  const motes = useRef<(Mesh | null)[]>([]);

  const motePaths = useMemo(
    () =>
      Array.from({ length: MOTES }, (_, i) => ({
        angle: (i / MOTES) * Math.PI * 2,
        start: (i / MOTES) * 0.45,
        radius: 0.36 + (i % 3) * 0.08,
      })),
    [],
  );

  useFrame(() => {
    const t = clock.current;

    if (reduced) {
      const k = clamp01(t / EVOLVE_REDUCED_END);
      const env = Math.sin(k * Math.PI);
      if (aura.current) {
        aura.current.visible = env > 0.01;
        aura.current.scale.set(0.95 + 0.2 * k, 1.2 + 0.2 * k, 1);
        (aura.current.material as MeshBasicMaterial).opacity = 0.78 * env;
      }
      if (flash.current) {
        const fk = clamp01((t - 0.4) / 0.45);
        flash.current.visible = t >= 0.4 && fk < 1;
        (flash.current.material as MeshBasicMaterial).opacity = 0.65 * Math.sin(fk * Math.PI);
      }
      return;
    }

    // Phase 1: card glows and grows with a rhythmic swell.
    const gk = clamp01(t / EVOLVE_GROW);
    const ft = t - EVOLVE_GROW;
    const fadeAfter = 1 - clamp01(ft / 0.35);

    if (aura.current) {
      aura.current.visible = fadeAfter > 0.01;
      const pulse = 1 + 0.07 * Math.sin(t * 16);
      const swell = (0.85 + 0.62 * easeOut(gk)) * pulse;
      aura.current.scale.set(0.88 * swell, 1.18 * swell, 1);
      (aura.current.material as MeshBasicMaterial).opacity = 0.85 * easeOut(gk * 1.4) * fadeAfter;
    }

    if (cardGlow.current) {
      cardGlow.current.visible = fadeAfter > 0.01;
      const grow = 1 + 0.36 * easeOut(gk);
      cardGlow.current.scale.set(0.72 * grow, 1.02 * grow, 1);
      (cardGlow.current.material as MeshBasicMaterial).opacity = 0.55 * easeOut(gk) * fadeAfter;
    }

    // Rising evolution rings and spiraling motes.
    rings.current.forEach((ring, i) => {
      if (!ring) return;
      if (i < 2) {
        const k = clamp01((t - i * 0.28) / 0.75);
        ring.visible = t >= i * 0.28 && k < 1;
        ring.scale.setScalar(0.55 + 0.75 * easeOut(k));
        ring.position.z = 0.04 + 0.55 * easeOut(k);
        (ring.material as MeshBasicMaterial).opacity = 0.8 * Math.sin(k * Math.PI);
      } else {
        // Burst ring on takeover flash.
        const k = clamp01(ft / EVOLVE_FLASH);
        ring.visible = ft >= 0 && k < 1;
        ring.scale.setScalar(0.35 + 1.4 * easeOut(k));
        ring.position.z = 0.05;
        (ring.material as MeshBasicMaterial).opacity = 0.9 * (1 - easeIn(k));
      }
    });

    motes.current.forEach((mote, i) => {
      if (!mote) return;
      const p = motePaths[i];
      const k = clamp01((t - p.start) / 0.95);
      mote.visible = t >= p.start && k < 1;
      const a = p.angle + k * Math.PI * 1.8;
      const r = p.radius * (1 - k * 0.35);
      mote.position.set(Math.cos(a) * r, Math.sin(a) * r, 0.08 + 1.05 * easeOut(k));
      mote.scale.setScalar(0.055 * (1 - k * 0.4));
      (mote.material as MeshBasicMaterial).opacity = 0.9 * Math.sin(k * Math.PI);
    });

    // Phase 2: takeover flash.
    if (flash.current) {
      const fk = clamp01(ft / EVOLVE_FLASH);
      flash.current.visible = ft >= 0 && fk < 1;
      const s = 0.85 + 0.9 * easeOut(fk);
      flash.current.scale.set(s, s * 1.2, 1);
      (flash.current.material as MeshBasicMaterial).opacity = 0.95 * (1 - easeIn(fk));
    }
  });

  return (
    <group position={[at.x, at.y, lift + 0.13]}>
      <mesh ref={aura} geometry={PLANE} position={[0, 0, 0.01]} visible={false} raycast={() => null} renderOrder={10}>
        <meshBasicMaterial map={auraTex} color="#d4ff9e" transparent opacity={0} depthWrite={false} blending={AdditiveBlending} toneMapped={false} />
      </mesh>
      <mesh ref={cardGlow} geometry={PLANE} position={[0, 0, 0.03]} visible={false} raycast={() => null} renderOrder={11}>
        <meshBasicMaterial color="#e8ffb8" transparent opacity={0} depthWrite={false} blending={AdditiveBlending} toneMapped={false} />
      </mesh>
      {[0, 1, 2].map((i) => (
        <mesh
          key={i}
          ref={(m) => { rings.current[i] = m; }}
          geometry={RING}
          visible={false}
          raycast={() => null}
          renderOrder={12}
        >
          <meshBasicMaterial
            color={i === 2 ? "#fff9c4" : "#9dff8c"}
            transparent
            opacity={0}
            depthWrite={false}
            blending={AdditiveBlending}
            toneMapped={false}
          />
        </mesh>
      ))}
      {motePaths.map((_, i) => (
        <mesh
          key={i}
          ref={(m) => { motes.current[i] = m; }}
          geometry={MOTE}
          visible={false}
          raycast={() => null}
          renderOrder={13}
        >
          <meshBasicMaterial
            color={i % 2 === 0 ? "#f4ffcc" : "#8cff9e"}
            transparent
            opacity={0}
            depthWrite={false}
            blending={AdditiveBlending}
            toneMapped={false}
          />
        </mesh>
      ))}
      <mesh ref={flash} geometry={PLANE} position={[0, 0, 0.06]} visible={false} raycast={() => null} renderOrder={14}>
        <meshBasicMaterial color="#ffffff" transparent opacity={0} depthWrite={false} blending={AdditiveBlending} toneMapped={false} />
      </mesh>
    </group>
  );
}

function TransformEvolveBatch({ batch, liftAt, onDone }: {
  batch: Batch;
  liftAt: (x: number, y: number) => number;
  onDone: () => void;
}) {
  const clock = useRef(0);
  const done = useRef(false);
  const flashPlayed = useRef(false);
  const hasClock = useMemo(() => batch.items.some((x) => x.kind === "clock"), [batch.items]);
  const hasEvolve = useMemo(() => batch.items.some((x) => x.kind === "evolve"), [batch.items]);

  useEffect(() => {
    if (hasClock) playSfx("effect", 0.55);
    if (hasEvolve) playSfx("powerup", 0.6);
  }, [hasClock, hasEvolve]);

  useFrame((state, delta) => {
    if (done.current) return;
    clock.current += Math.min(delta, 0.05);

    const flashTrigger = batch.reduced
      ? 0.4
      : hasClock
        ? CLOCK_IN + CLOCK_WHIRL
        : EVOLVE_GROW;
    if (!flashPlayed.current && clock.current >= flashTrigger) {
      flashPlayed.current = true;
      playSfx(hasClock ? "powerup" : "fusion", 0.52);
    }

    if (clock.current >= batch.end) {
      done.current = true;
      onDone();
      return;
    }
    state.invalidate();
  });

  return (
    <>
      {batch.items.map((item, i) =>
        item.kind === "clock" ? (
          <ClockVisual key={i} at={item.at} lift={liftAt(item.at.x, item.at.y)} clock={clock} reduced={batch.reduced} />
        ) : (
          <EvolveVisual key={i} at={item.at} lift={liftAt(item.at.x, item.at.y)} clock={clock} reduced={batch.reduced} />
        ),
      )}
    </>
  );
}

/** Time Wizard's whirling clock face and Evolve's glowing growth-and-flash. */
export default function TransformEvolve({ liftAt }: EffectProps) {
  const [batches, finish] = useEffectQueue(make);
  return (
    <>
      {batches.map((b) => (
        <TransformEvolveBatch key={b.key} batch={b} liftAt={liftAt} onDone={() => finish(b.key)} />
      ))}
    </>
  );
}
