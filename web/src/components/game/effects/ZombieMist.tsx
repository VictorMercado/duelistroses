import { useMemo, useRef } from "react";
import { useFrame } from "@react-three/fiber";
import {
  AdditiveBlending, CanvasTexture, DoubleSide, Mesh, MeshBasicMaterial,
  PlaneGeometry, RingGeometry, SphereGeometry, SRGBColorSpace,
} from "three";
import { catalogCard } from "@/game/catalog";
import { playSfx } from "@/game/sfx";
import type { GameEvent, GameView } from "@/net/protocol";
import { clamp01, easeIn, easeOut, useEffectQueue } from "../effectQueue";
import type { EffectProps } from "./types";

/*
 * Zombie Mist (convert / convertFoe: Tao the Chanter #90, Graveyard and the
 * Hand of Invitation #109, Blue-Eyed Silver Zombie #112, Mech Mole Zombie #116):
 * Green necrotic mist coils around each converted monster as it flashes
 * zombie-green and rising necrotic wisps drift away.
 *
 * Exports ZombieMistVisual (and ZOMBIE_MIST_DURATION) so Call of the Haunted
 * can reuse the same necrotic mist look.
 */

const CONVERT_OPS = new Set(["convert", "convertFoe"]);

const PLANE = new PlaneGeometry(1, 1);
const CARD_FLASH = new PlaneGeometry(0.72, 1.02);
const RING = new RingGeometry(0.36, 0.48, 44);
const WISP = new SphereGeometry(1, 8, 6);

export const ZOMBIE_MIST_DURATION = 1.65;
const OPEN = 0.34;
const HOLD = 0.72;
const FADE = ZOMBIE_MIST_DURATION - OPEN - HOLD;
const STAGGER = 0.07;
const WISPS = 8;

const reducedMotion = () =>
  typeof window !== "undefined" && window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;

let cachedMist: CanvasTexture | null = null;
/** Swirling toxic-green necrotic mist texture, painted once and cached. */
function mistTexture(): CanvasTexture {
  if (cachedMist) return cachedMist;
  const c = document.createElement("canvas");
  c.width = 256;
  c.height = 256;
  const ctx = c.getContext("2d")!;
  ctx.clearRect(0, 0, 256, 256);

  // Outer emerald cloud body
  const base = ctx.createRadialGradient(128, 128, 14, 128, 128, 122);
  base.addColorStop(0, "rgba(130, 255, 140, 0.78)");
  base.addColorStop(0.42, "rgba(42, 214, 92, 0.56)");
  base.addColorStop(0.76, "rgba(18, 122, 54, 0.28)");
  base.addColorStop(1, "rgba(8, 52, 24, 0)");
  ctx.fillStyle = base;
  ctx.fillRect(0, 0, 256, 256);

  // Coiling mist tendrils around the perimeter so rotation reads clearly
  for (let i = 0; i < 6; i++) {
    const a = (i / 6) * Math.PI * 2;
    const cx = 128 + Math.cos(a) * 56;
    const cy = 128 + Math.sin(a) * 56;
    const puff = ctx.createRadialGradient(cx, cy, 4, cx, cy, 52);
    puff.addColorStop(0, "rgba(170, 255, 152, 0.55)");
    puff.addColorStop(0.6, "rgba(38, 196, 86, 0.25)");
    puff.addColorStop(1, "rgba(16, 90, 42, 0)");
    ctx.fillStyle = puff;
    ctx.beginPath();
    ctx.arc(cx, cy, 52, 0, Math.PI * 2);
    ctx.fill();
  }

  const tex = new CanvasTexture(c);
  tex.colorSpace = SRGBColorSpace;
  cachedMist = tex;
  return tex;
}

export interface ZombieMistTarget {
  x: number;
  y: number;
  /** Optional start delay in seconds (defaults to 0). */
  at?: number;
}

export interface ZombieMistVisualProps {
  /** Board square to wrap in green necrotic mist. */
  target: ZombieMistTarget;
  /** Ground height at this square (`liftAt(x, y)`). */
  lift: number;
  /** Shared elapsed clock ref in seconds. */
  clock: { current: number };
}

/**
 * Reusable single-square necrotic mist + zombie-green card flash.
 * Plays for `ZOMBIE_MIST_DURATION` seconds starting at `target.at ?? 0`.
 */
export function ZombieMistVisual({ target, lift, clock }: ZombieMistVisualProps) {
  const shadow = useRef<Mesh>(null);
  const ring = useRef<Mesh>(null);
  const mistLow = useRef<Mesh>(null);
  const mistMid = useRef<Mesh>(null);
  const mistHigh = useRef<Mesh>(null);
  const cardFlash = useRef<Mesh>(null);
  const wisps = useRef<(Mesh | null)[]>([]);

  const mistTex = useMemo(() => mistTexture(), []);
  const fast = useMemo(() => reducedMotion(), []);
  const paths = useMemo(
    () =>
      Array.from({ length: WISPS }, (_, i) => ({
        angle: (i / WISPS) * Math.PI * 2,
        start: 0.14 + i * 0.075,
        radius: 0.24 + (i % 3) * 0.09,
        sway: 0.06 + (i % 2) * 0.04,
      })),
    [],
  );

  useFrame(() => {
    const t = clock.current - (target.at ?? 0);
    const open = easeOut(t / OPEN);
    const fade = 1 - easeIn((t - OPEN - HOLD) / FADE);
    const on = t >= 0 && fade > 0;

    // Dark necrotic ground shadow + glowing emerald ring
    if (shadow.current) {
      shadow.current.visible = on;
      if (on) {
        shadow.current.scale.setScalar(0.5 + 0.72 * open);
        (shadow.current.material as MeshBasicMaterial).opacity = 0.52 * open * fade;
      }
    }
    if (ring.current) {
      ring.current.visible = on;
      if (on) {
        ring.current.scale.setScalar(0.3 + 0.92 * open);
        ring.current.rotation.z = fast ? 0 : t * 1.4;
        (ring.current.material as MeshBasicMaterial).opacity = 0.85 * open * fade;
      }
    }

    // Three counter-rotating layers of necrotic mist coiling around the card
    const layers = [
      { mesh: mistLow.current, speed: 1.6, baseZ: 0.04, liftZ: 0.14, scale: 1.38, op: 0.78 },
      { mesh: mistMid.current, speed: -2.2, baseZ: 0.12, liftZ: 0.26, scale: 1.18, op: 0.68 },
      { mesh: mistHigh.current, speed: 2.7, baseZ: 0.2, liftZ: 0.38, scale: 0.95, op: 0.52 },
    ];
    for (const l of layers) {
      if (!l.mesh) continue;
      l.mesh.visible = on;
      if (on) {
        const k = clamp01(t / ZOMBIE_MIST_DURATION);
        l.mesh.position.z = l.baseZ + (fast ? 0.05 : l.liftZ * easeOut(k));
        l.mesh.scale.setScalar(l.scale * (0.45 + 0.62 * open) * (1 + 0.12 * k));
        l.mesh.rotation.z = fast ? 0 : t * l.speed;
        (l.mesh.material as MeshBasicMaterial).opacity = l.op * open * fade;
      }
    }

    // Sharp double zombie-green flash across the card surface
    if (cardFlash.current) {
      const p1 = Math.max(0, 1 - Math.abs(t - 0.38) / 0.18);
      const p2 = Math.max(0, 1 - Math.abs(t - 0.68) / 0.22) * 0.72;
      const intensity = Math.max(p1, p2);
      cardFlash.current.visible = intensity > 0.01;
      if (cardFlash.current.visible) {
        cardFlash.current.scale.setScalar(1 + 0.08 * intensity);
        (cardFlash.current.material as MeshBasicMaterial).opacity = 0.88 * intensity;
      }
    }

    // Rising necrotic spore wisps
    wisps.current.forEach((wisp, i) => {
      if (!wisp) return;
      const p = paths[i];
      const wk = clamp01((t - p.start) / 1.05);
      wisp.visible = !fast && t >= p.start && wk < 1;
      if (!wisp.visible) return;
      const a = p.angle + wk * 3.4;
      const r = p.radius * (1 - wk * 0.35);
      wisp.position.set(
        Math.cos(a) * r + Math.sin(wk * 10 + i) * p.sway,
        Math.sin(a) * r,
        0.08 + 1.15 * easeOut(wk),
      );
      wisp.scale.set(0.045, 0.045, 0.075 * (1 - wk * 0.4));
      (wisp.material as MeshBasicMaterial).opacity = Math.sin(wk * Math.PI) * 0.92;
    });
  });

  return (
    <group position={[target.x, target.y, lift + 0.12]}>
      <mesh ref={shadow} geometry={PLANE} position={[0, 0, -0.01]} visible={false} raycast={() => null} renderOrder={10}>
        <meshBasicMaterial color="#072812" transparent opacity={0} depthWrite={false} toneMapped={false} />
      </mesh>
      <mesh ref={ring} geometry={RING} position={[0, 0, 0.01]} visible={false} raycast={() => null} renderOrder={11}>
        <meshBasicMaterial color="#4dff79" transparent opacity={0} depthWrite={false} blending={AdditiveBlending} side={DoubleSide} toneMapped={false} />
      </mesh>
      <mesh ref={mistLow} geometry={PLANE} visible={false} raycast={() => null} renderOrder={11}>
        <meshBasicMaterial map={mistTex} color="#2ee866" transparent opacity={0} depthWrite={false} blending={AdditiveBlending} toneMapped={false} />
      </mesh>
      <mesh ref={mistMid} geometry={PLANE} visible={false} raycast={() => null} renderOrder={12}>
        <meshBasicMaterial map={mistTex} color="#7dff8c" transparent opacity={0} depthWrite={false} blending={AdditiveBlending} toneMapped={false} />
      </mesh>
      <mesh ref={mistHigh} geometry={PLANE} visible={false} raycast={() => null} renderOrder={12}>
        <meshBasicMaterial map={mistTex} color="#1ec454" transparent opacity={0} depthWrite={false} blending={AdditiveBlending} toneMapped={false} />
      </mesh>
      <mesh ref={cardFlash} geometry={CARD_FLASH} position={[0, 0, 0.06]} visible={false} raycast={() => null} renderOrder={13}>
        <meshBasicMaterial color="#b2ff7a" transparent opacity={0} depthWrite={false} blending={AdditiveBlending} toneMapped={false} />
      </mesh>
      {paths.map((_, i) => (
        <mesh key={i} ref={(m) => { wisps.current[i] = m; }} geometry={WISP} visible={false} raycast={() => null} renderOrder={14}>
          <meshBasicMaterial color={i % 2 ? "#c2ff9e" : "#42ff74"} transparent opacity={0} depthWrite={false} blending={AdditiveBlending} toneMapped={false} />
        </mesh>
      ))}
    </group>
  );
}

interface Conversion {
  key: string;
  targets: ZombieMistTarget[];
  end: number;
}

function makeConversion(events: GameEvent[], _view: GameView, _prior: GameView | null, key: string): Conversion | null {
  const trigger = events.find(
    (e) =>
      e.type === "ability" &&
      catalogCard(e.num ?? -1)?.kind !== "spell" && // Call Of The Haunted has its own effect
      CONVERT_OPS.has(e.op ?? catalogCard(e.num ?? -1)?.effect?.op ?? ""),
  );
  if (!trigger) return null;

  const retyped = events.filter((e) => e.type === "retype");
  if (!retyped.length) return null;

  const fast = reducedMotion();
  const targets: ZombieMistTarget[] = retyped.map((e, i) => ({
    x: e.x,
    y: e.y,
    at: fast ? 0 : i * STAGGER,
  }));
  const lastAt = targets[targets.length - 1].at ?? 0;
  return { key, targets, end: lastAt + ZOMBIE_MIST_DURATION + 0.1 };
}

function ConversionEffect({ conversion, liftAt, onDone }: {
  conversion: Conversion; liftAt: (x: number, y: number) => number; onDone: () => void;
}) {
  const clock = useRef(0);
  const done = useRef(false);
  const soundPlayed = useRef(false);

  useFrame((state, delta) => {
    if (done.current) return;
    clock.current += Math.min(delta, 0.05);
    if (!soundPlayed.current) {
      soundPlayed.current = true;
      playSfx("effect", 0.55);
    }
    if (clock.current >= conversion.end) {
      done.current = true;
      onDone();
      return;
    }
    state.invalidate();
  });

  return (
    <>
      {conversion.targets.map((t, i) => (
        <ZombieMistVisual key={i} target={t} lift={liftAt(t.x, t.y)} clock={clock} />
      ))}
    </>
  );
}

/** Green necrotic mist and zombie-green flash on monsters converted by convert / convertFoe abilities. */
export default function ZombieMist({ liftAt }: EffectProps) {
  const [conversions, finish] = useEffectQueue(makeConversion);
  return (
    <>
      {conversions.map((c) => (
        <ConversionEffect key={c.key} conversion={c} liftAt={liftAt} onDone={() => finish(c.key)} />
      ))}
    </>
  );
}
