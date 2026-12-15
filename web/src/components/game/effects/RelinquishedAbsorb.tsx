import { Suspense, useMemo, useRef } from "react";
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
  Vector3,
} from "three";
import { previewRenderCard } from "@/game/catalog";
import { playSfx } from "@/game/sfx";
import type { GameEvent, GameView } from "@/net/protocol";
import YugiohCard from "../YugiohCard";
import { clamp01, easeIn, easeOut, useEffectQueue } from "../effectQueue";
import type { EffectProps } from "./types";

/*
 * Relinquished (absorb): a dark eye opens over Relinquished, drawing the
 * absorbed monster off its square and into the eye; the absorbed monster's
 * dark silhouette then overlays Relinquished before melting into it.
 */

const PLANE = new PlaneGeometry(1, 1);
const CARD_PLANE = new PlaneGeometry(0.72, 1.02);
const RING = new RingGeometry(0.36, 0.44, 36);
const MOTE = new SphereGeometry(1, 6, 5);

const EYE_OPEN = 0.4;
const DRAW_START = 0.28;
const DRAW_END = 1.18;
const OVERLAY_END = 1.88;
const END = 2.18;
const MOTES = 12;

const reducedMotion = () => window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;

let cachedEye: CanvasTexture | null = null;
function darkEyeTexture(): CanvasTexture {
  if (cachedEye) return cachedEye;
  const c = document.createElement("canvas");
  c.width = c.height = 256;
  const g = c.getContext("2d")!;
  g.clearRect(0, 0, 256, 256);

  // Smoky dark shadow aura
  const aura = g.createRadialGradient(128, 128, 22, 128, 128, 122);
  aura.addColorStop(0, "rgba(24, 4, 42, 0.96)");
  aura.addColorStop(0.55, "rgba(42, 8, 68, 0.7)");
  aura.addColorStop(0.85, "rgba(120, 20, 175, 0.22)");
  aura.addColorStop(1, "rgba(20, 0, 40, 0)");
  g.fillStyle = aura;
  g.fillRect(0, 0, 256, 256);

  // Almond eye outline (sclera)
  g.save();
  g.beginPath();
  g.moveTo(22, 128);
  g.quadraticCurveTo(128, 42, 234, 128);
  g.quadraticCurveTo(128, 214, 22, 128);
  g.closePath();
  g.fillStyle = "#2b0c46";
  g.fill();
  g.lineWidth = 5;
  g.strokeStyle = "#d96bff";
  g.stroke();
  g.clip();

  // Glowing magenta-gold iris
  const iris = g.createRadialGradient(128, 128, 10, 128, 128, 52);
  iris.addColorStop(0, "#ffd88a");
  iris.addColorStop(0.45, "#e048b8");
  iris.addColorStop(0.85, "#6b138c");
  iris.addColorStop(1, "#240638");
  g.fillStyle = iris;
  g.beginPath();
  g.arc(128, 128, 52, 0, Math.PI * 2);
  g.fill();

  // Sharp vertical slit pupil
  g.beginPath();
  g.moveTo(128, 80);
  g.quadraticCurveTo(143, 128, 128, 176);
  g.quadraticCurveTo(113, 128, 128, 80);
  g.closePath();
  g.fillStyle = "#08000e";
  g.fill();
  g.restore();

  cachedEye = new CanvasTexture(c);
  return cachedEye;
}

let cachedShroud: CanvasTexture | null = null;
function shroudTexture(): CanvasTexture {
  if (cachedShroud) return cachedShroud;
  const c = document.createElement("canvas");
  c.width = c.height = 256;
  const g = c.getContext("2d")!;
  g.clearRect(0, 0, 256, 256);

  // Dark spectral card silhouette with glowing violet-crimson rim
  g.fillStyle = "rgba(22, 4, 38, 0.72)";
  g.fillRect(18, 14, 220, 228);

  g.strokeStyle = "rgba(218, 110, 255, 0.95)";
  g.lineWidth = 10;
  g.strokeRect(20, 16, 216, 224);

  g.strokeStyle = "rgba(255, 195, 255, 0.85)";
  g.lineWidth = 3;
  g.strokeRect(28, 24, 200, 208);

  cachedShroud = new CanvasTexture(c);
  return cachedShroud;
}

interface AbsorbItem {
  key: string;
  x: number;
  y: number;
  seat: number;
  victim?: { x: number; y: number; seat: number; num: number };
}

function make(events: GameEvent[], _view: GameView, _prior: GameView | null, key: string): AbsorbItem | null {
  const ab = events.find((e) => e.type === "ability" && e.op === "absorb");
  if (!ab) return null;
  const v = events.find((e) => e.type === "destroyed" && e.text === "absorbed");
  return {
    key,
    x: ab.x,
    y: ab.y,
    seat: ab.seat,
    victim: v ? { x: v.x, y: v.y, seat: v.seat, num: v.num ?? -1 } : undefined,
  };
}

function AbsorbVisual({
  item,
  liftAt,
  facingFor,
  isEnemy,
  upright,
  onDone,
}: {
  item: AbsorbItem;
  liftAt: (x: number, y: number) => number;
  facingFor: (seat: number) => number;
  isEnemy: (seat: number) => boolean;
  upright: number;
  onDone: () => void;
}) {
  const clock = useRef(0);
  const done = useRef(false);
  const heardOpen = useRef(false);
  const heardClaim = useRef(false);
  const reduced = useMemo(() => reducedMotion(), []);

  const eyeRef = useRef<Mesh>(null);
  const auraRef = useRef<Mesh>(null);
  const tetherRef = useRef<Mesh>(null);
  const ringRef = useRef<Mesh>(null);
  const shroudRef = useRef<Mesh>(null);
  const cardGroup = useRef<Group>(null);
  const motes = useRef<(Mesh | null)[]>([]);

  const eyeTex = useMemo(() => darkEyeTexture(), []);
  const shroudTex = useMemo(() => shroudTexture(), []);

  const srcLift = liftAt(item.x, item.y);
  const dstLift = item.victim ? liftAt(item.victim.x, item.victim.y) : srcLift;
  const dx = item.victim ? item.victim.x - item.x : 0;
  const dy = item.victim ? item.victim.y - item.y : 0;
  const dist = Math.hypot(dx, dy);
  const angle = Math.atan2(dy, dx);

  const victimCard = useMemo(
    () => (item.victim ? { ...previewRenderCard(item.victim.num), isFaceDown: false, position: new Vector3(0, 0, 0) } : null),
    [item.victim],
  );

  const moteSeeds = useMemo(
    () => Array.from({ length: MOTES }, (_, i) => ({
      delay: (i / MOTES) * 0.55,
      sway: ((i % 2 ? 1 : -1) * (0.12 + (i % 3) * 0.08)),
      height: 0.25 + (i % 4) * 0.12,
    })),
    [],
  );

  useFrame((state, delta) => {
    if (done.current) return;
    clock.current += Math.min(delta, 0.05);
    const t = clock.current;
    const total = reduced ? 0.78 : END;

    if (!heardOpen.current) {
      heardOpen.current = true;
      playSfx("effect", 0.55);
    }
    if (t >= total) {
      done.current = true;
      onDone();
      return;
    }

    if (reduced) {
      const k = clamp01(t / total);
      const a = Math.sin(k * Math.PI);
      if (eyeRef.current) {
        eyeRef.current.visible = true;
        eyeRef.current.scale.set(0.95, 0.72, 1);
        (eyeRef.current.material as MeshBasicMaterial).opacity = a;
      }
      if (shroudRef.current) {
        shroudRef.current.visible = true;
        (shroudRef.current.material as MeshBasicMaterial).opacity = a * 0.75;
      }
      state.invalidate();
      return;
    }

    if (!heardClaim.current && t >= DRAW_END) {
      heardClaim.current = true;
      playSfx("powerup", 0.5);
    }

    // 1. Dark eye opening, pulsing, and blinking shut on Relinquished
    const open = easeOut(t / EYE_OPEN);
    const close = easeIn((t - OVERLAY_END) / (END - OVERLAY_END));
    const eyeOpen = open * (1 - close);

    if (eyeRef.current) {
      eyeRef.current.visible = eyeOpen > 0.005;
      const flare = t >= DRAW_END && t < OVERLAY_END ? 1 + 0.18 * Math.sin(((t - DRAW_END) / (OVERLAY_END - DRAW_END)) * Math.PI) : 1;
      eyeRef.current.scale.set(0.95 * flare, Math.max(0.02, 0.76 * eyeOpen * flare), 1);
      (eyeRef.current.material as MeshBasicMaterial).opacity = Math.min(1, eyeOpen * 1.25);
    }
    if (auraRef.current) {
      auraRef.current.visible = eyeOpen > 0.005;
      auraRef.current.scale.setScalar(1.25 * (0.6 + 0.4 * eyeOpen));
      (auraRef.current.material as MeshBasicMaterial).opacity = 0.58 * eyeOpen;
    }

    // 2. Violet siphon tether between Relinquished and victim
    if (tetherRef.current) {
      const showTether = !!item.victim && dist > 0.05 && t >= DRAW_START * 0.5 && t < DRAW_END + 0.1;
      tetherRef.current.visible = showTether;
      if (showTether) {
        const u = clamp01((t - DRAW_START * 0.5) / (DRAW_END - DRAW_START * 0.5));
        const a = Math.sin(u * Math.PI);
        tetherRef.current.scale.set(dist, 0.14 + 0.1 * Math.sin(t * 24), 1);
        (tetherRef.current.material as MeshBasicMaterial).opacity = a * 0.65;
      }
    }

    // 3. Absorbed monster drawn into the eye, then overlaying Relinquished
    if (cardGroup.current && item.victim) {
      const showCard = t >= 0 && t < OVERLAY_END;
      cardGroup.current.visible = showCard;
      if (showCard) {
        if (t < DRAW_START) {
          const u = easeOut(t / DRAW_START);
          cardGroup.current.position.set(dx, dy, dstLift - srcLift + 0.04 + u * 0.22);
          cardGroup.current.scale.setScalar(1);
          cardGroup.current.rotation.set(0, 0, 0);
        } else if (t < DRAW_END) {
          const u = clamp01((t - DRAW_START) / (DRAW_END - DRAW_START));
          const p = easeIn(u);
          const x = dx * (1 - p);
          const y = dy * (1 - p);
          const zBase = (dstLift - srcLift) * (1 - p);
          const arc = Math.sin(u * Math.PI) * 0.55;
          cardGroup.current.position.set(x, y, zBase + 0.26 + arc);
          const s = 1 - p * 0.78;
          cardGroup.current.scale.setScalar(s);
          cardGroup.current.rotation.set(p * 0.35, 0, p * Math.PI * 1.5);
        } else {
          // Silhouette overlay phase directly over Relinquished
          const u = clamp01((t - DRAW_END) / (OVERLAY_END - DRAW_END));
          const pop = u < 0.25 ? easeOut(u / 0.25) : 1 - easeIn((u - 0.25) / 0.75) * 0.15;
          const s = 0.25 + 0.8 * pop;
          cardGroup.current.position.set(0, 0, 0.1 + (1 - u) * 0.08);
          cardGroup.current.scale.setScalar(s);
          cardGroup.current.rotation.set(0, 0, facingFor(item.seat) - facingFor(item.victim.seat));
        }
      }
    }

    // 4. Spectral silhouette shroud & pulse ring over Relinquished
    if (shroudRef.current) {
      const showShroud = t >= DRAW_END && t < OVERLAY_END + 0.15;
      shroudRef.current.visible = showShroud;
      if (showShroud) {
        const u = clamp01((t - DRAW_END) / (OVERLAY_END + 0.15 - DRAW_END));
        const a = Math.sin(u * Math.PI);
        const s = 0.85 + 0.22 * easeOut(Math.min(1, u * 2.2));
        shroudRef.current.scale.setScalar(s);
        (shroudRef.current.material as MeshBasicMaterial).opacity = a * 0.88;
      }
    }

    if (ringRef.current) {
      const showRing = t >= DRAW_END && t < OVERLAY_END;
      ringRef.current.visible = showRing;
      if (showRing) {
        const u = clamp01((t - DRAW_END) / (OVERLAY_END - DRAW_END));
        ringRef.current.scale.setScalar(0.45 + easeOut(u) * 1.15);
        ringRef.current.rotation.z = u * 2.5;
        (ringRef.current.material as MeshBasicMaterial).opacity = (1 - u) * 0.9;
      }
    }

    // 5. Siphon motes streaming from victim into the dark eye
    motes.current.forEach((m, i) => {
      if (!m) return;
      const ms = moteSeeds[i];
      const u = clamp01((t - DRAW_START * 0.7 - ms.delay) / 0.65);
      const show = !!item.victim && t >= DRAW_START * 0.7 + ms.delay && u < 1;
      m.visible = show;
      if (!show) return;
      const p = easeIn(u);
      const perpX = dist > 0.01 ? -dy / dist : 0;
      const perpY = dist > 0.01 ? dx / dist : 1;
      const sway = Math.sin(u * Math.PI) * ms.sway;
      m.position.set(
        dx * (1 - p) + perpX * sway,
        dy * (1 - p) + perpY * sway,
        (dstLift - srcLift) * (1 - p) + 0.16 + Math.sin(u * Math.PI) * ms.height,
      );
      m.scale.setScalar(0.045 * Math.sin(u * Math.PI));
      (m.material as MeshBasicMaterial).opacity = Math.sin(u * Math.PI) * 0.95;
    });

    state.invalidate();
  });

  return (
    <group position={[item.x, item.y, srcLift + 0.12]}>
      <mesh ref={auraRef} geometry={PLANE} visible={false} raycast={() => null} renderOrder={10}>
        <meshBasicMaterial color="#1a042b" transparent opacity={0} depthWrite={false} toneMapped={false} />
      </mesh>
      <mesh
        ref={tetherRef}
        geometry={PLANE}
        visible={false}
        raycast={() => null}
        renderOrder={11}
        position={[dx / 2, dy / 2, 0.18]}
        rotation={[0, 0, angle]}
      >
        <meshBasicMaterial color="#c95cff" transparent opacity={0} depthWrite={false} blending={AdditiveBlending} toneMapped={false} />
      </mesh>
      {victimCard && item.victim && (
        <group ref={cardGroup} visible={false}>
          <Suspense fallback={null}>
            <YugiohCard card={victimCard} facing={facingFor(item.victim.seat)} isEnemy={isEnemy(item.victim.seat)} isPreview />
          </Suspense>
        </group>
      )}
      <mesh
        ref={shroudRef}
        geometry={CARD_PLANE}
        visible={false}
        raycast={() => null}
        renderOrder={12}
        position={[0, 0, 0.16]}
        rotation={[0, 0, facingFor(item.seat)]}
      >
        <meshBasicMaterial map={shroudTex} transparent opacity={0} depthWrite={false} toneMapped={false} />
      </mesh>
      <mesh ref={ringRef} geometry={RING} visible={false} raycast={() => null} renderOrder={12} position={[0, 0, 0.12]}>
        <meshBasicMaterial color="#e07bff" transparent opacity={0} depthWrite={false} blending={AdditiveBlending} toneMapped={false} />
      </mesh>
      <mesh
        ref={eyeRef}
        geometry={PLANE}
        visible={false}
        raycast={() => null}
        renderOrder={13}
        position={[0, 0, 0.28]}
        rotation={[0, 0, upright]}
      >
        <meshBasicMaterial map={eyeTex} transparent opacity={0} depthWrite={false} toneMapped={false} />
      </mesh>
      {moteSeeds.map((_, i) => (
        <mesh key={i} ref={(m) => { motes.current[i] = m; }} geometry={MOTE} visible={false} raycast={() => null} renderOrder={12}>
          <meshBasicMaterial color={i % 2 ? "#f0a6ff" : "#a838e8"} transparent opacity={0} depthWrite={false} blending={AdditiveBlending} toneMapped={false} />
        </mesh>
      ))}
    </group>
  );
}

/** Dark eye and silhouette overlay for Relinquished's absorb ability. */
export default function RelinquishedAbsorb({ liftAt, facingFor, isEnemy, upright }: EffectProps) {
  const [items, finish] = useEffectQueue(make);
  return (
    <>
      {items.map((item) => (
        <AbsorbVisual
          key={item.key}
          item={item}
          liftAt={liftAt}
          facingFor={facingFor}
          isEnemy={isEnemy}
          upright={upright}
          onDone={() => finish(item.key)}
        />
      ))}
    </>
  );
}
