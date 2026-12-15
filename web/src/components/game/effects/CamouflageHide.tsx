import { useEffect, useMemo, useRef } from "react";
import { useFrame } from "@react-three/fiber";
import {
  AdditiveBlending,
  CanvasTexture,
  Mesh,
  MeshBasicMaterial,
  PlaneGeometry,
  RingGeometry,
} from "three";
import { playSfx } from "@/game/sfx";
import type { GameEvent, GameView } from "@/net/protocol";
import { clamp01, easeIn, easeOut, useEffectQueue } from "../effectQueue";
import type { EffectProps } from "./types";

/*
 * Camouflage hide (Mechaleon, Water Element, Prisman): a shimmering
 * refractive camouflage ripple sweeps across every card turning face down,
 * with concentric optical-cloak rings fading into stealth.
 */

const PLANE = new PlaneGeometry(1, 1);
const RING = new RingGeometry(0.4, 0.48, 44);

const DURATION = 1.3;
const REDUCED_DURATION = 0.8;

const reducedMotion = () => window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;

let cachedCamo: CanvasTexture | null = null;
function camoRippleTexture(): CanvasTexture {
  if (cachedCamo) return cachedCamo;
  const canvas = document.createElement("canvas");
  canvas.width = 256;
  canvas.height = 256;
  const ctx = canvas.getContext("2d");
  if (ctx) {
    const cx = 128;
    const cy = 128;

    // Soft refractive aqua-silver cloak field.
    const bg = ctx.createRadialGradient(cx, cy, 10, cx, cy, 126);
    bg.addColorStop(0, "rgba(185, 255, 245, 0.78)");
    bg.addColorStop(0.42, "rgba(104, 232, 214, 0.52)");
    bg.addColorStop(0.75, "rgba(160, 192, 255, 0.34)");
    bg.addColorStop(1, "rgba(110, 220, 210, 0)");
    ctx.fillStyle = bg;
    ctx.fillRect(0, 0, 256, 256);

    // Subtle horizontal shimmer waves like optical camouflage distortion.
    for (let y = 22; y < 236; y += 22) {
      ctx.beginPath();
      for (let x = 16; x <= 240; x += 12) {
        const wy = y + Math.sin(x * 0.08 + y * 0.05) * 4.5;
        if (x === 16) ctx.moveTo(x, wy);
        else ctx.lineTo(x, wy);
      }
      ctx.strokeStyle = y % 44 === 0 ? "rgba(235, 255, 252, 0.55)" : "rgba(140, 242, 232, 0.4)";
      ctx.lineWidth = 2.5;
      ctx.stroke();
    }
  }
  cachedCamo = new CanvasTexture(canvas);
  return cachedCamo;
}

interface Pt { x: number; y: number; }
interface HideBatch {
  key: string;
  targets: Pt[];
  end: number;
  reduced: boolean;
}

function make(events: GameEvent[], view: GameView, prior: GameView | null, key: string): HideBatch | null {
  const hideEvents = events.filter((e) => e.type === "ability" && e.op === "hide");
  if (!hideEvents.length) return null;

  const targets: Pt[] = [];
  const seen = new Set<string>();
  const add = (x: number, y: number) => {
    const k = `${x},${y}`;
    if (!seen.has(k)) {
      seen.add(k);
      targets.push({ x, y });
    }
  };

  if (prior) {
    const wasFaceUp = new Set(prior.cards.filter((c) => !c.faceDown).map((c) => c.id));
    for (const c of view.cards) {
      if (c.faceDown && wasFaceUp.has(c.id)) add(c.x, c.y);
    }
  }
  if (!targets.length) {
    for (const e of hideEvents) add(e.x, e.y);
  }

  const reduced = Boolean(reducedMotion());
  return { key, targets, end: reduced ? REDUCED_DURATION : DURATION, reduced };
}

function CamoCard({ at, lift, clock, reduced }: {
  at: Pt;
  lift: number;
  clock: { current: number };
  reduced: boolean;
}) {
  const tex = useMemo(() => camoRippleTexture(), []);
  const veil = useRef<Mesh>(null);
  const scan = useRef<Mesh>(null);
  const rings = useRef<(Mesh | null)[]>([]);

  useFrame(() => {
    const t = clock.current;

    if (reduced) {
      const k = clamp01(t / REDUCED_DURATION);
      const env = Math.sin(k * Math.PI);
      if (veil.current) {
        veil.current.visible = env > 0.01;
        veil.current.scale.set(0.76, 1.06, 1);
        (veil.current.material as MeshBasicMaterial).opacity = 0.65 * env;
      }
      if (rings.current[0]) {
        rings.current[0].visible = env > 0.01;
        rings.current[0].scale.setScalar(0.9);
        (rings.current[0].material as MeshBasicMaterial).opacity = 0.5 * env;
      }
      return;
    }

    const k = clamp01(t / DURATION);

    // Translucent camouflage shimmer veil pulsing over the card.
    if (veil.current) {
      veil.current.visible = k < 1;
      const shimmer = 0.8 + 0.2 * Math.sin(t * 24);
      const sx = 0.76 * (1 + 0.06 * Math.sin(t * 16));
      const sy = 1.06 * (1 + 0.05 * Math.cos(t * 13));
      veil.current.scale.set(sx, sy, 1);
      (veil.current.material as MeshBasicMaterial).opacity = 0.78 * Math.sin(k * Math.PI) * shimmer;
    }

    // Scanning refraction gleam wiping top-to-bottom across the card.
    if (scan.current) {
      const sk = clamp01(t / 0.72);
      scan.current.visible = sk < 1;
      scan.current.position.y = 0.5 - sk * 1.0;
      scan.current.scale.set(0.78, 0.16, 1);
      (scan.current.material as MeshBasicMaterial).opacity = 0.75 * Math.sin(sk * Math.PI);
    }

    // Three staggered camouflage ripple rings.
    rings.current.forEach((ring, i) => {
      if (!ring) return;
      const rk = clamp01((t - i * 0.16) / 0.78);
      ring.visible = t >= i * 0.16 && rk < 1;
      ring.scale.setScalar(0.32 + 1.05 * easeOut(rk));
      (ring.material as MeshBasicMaterial).opacity = 0.75 * (1 - easeIn(rk));
    });
  });

  return (
    <group position={[at.x, at.y, lift + 0.14]}>
      <mesh ref={veil} geometry={PLANE} position={[0, 0, 0.02]} visible={false} raycast={() => null} renderOrder={11}>
        <meshBasicMaterial map={tex} color="#a8fff2" transparent opacity={0} depthWrite={false} blending={AdditiveBlending} toneMapped={false} />
      </mesh>
      <mesh ref={scan} geometry={PLANE} position={[0, 0.5, 0.04]} visible={false} raycast={() => null} renderOrder={13}>
        <meshBasicMaterial color="#e0fffb" transparent opacity={0} depthWrite={false} blending={AdditiveBlending} toneMapped={false} />
      </mesh>
      {[0, 1, 2].map((i) => (
        <mesh
          key={i}
          ref={(m) => { rings.current[i] = m; }}
          geometry={RING}
          position={[0, 0, 0.01 + i * 0.015]}
          visible={false}
          raycast={() => null}
          renderOrder={12}
        >
          <meshBasicMaterial
            color={i === 1 ? "#b8cfff" : "#7af7e4"}
            transparent
            opacity={0}
            depthWrite={false}
            blending={AdditiveBlending}
            toneMapped={false}
          />
        </mesh>
      ))}
    </group>
  );
}

function HideBatchEffect({ batch, liftAt, onDone }: {
  batch: HideBatch;
  liftAt: (x: number, y: number) => number;
  onDone: () => void;
}) {
  const clock = useRef(0);
  const done = useRef(false);

  useEffect(() => {
    playSfx("flip", 0.55);
  }, []);

  useFrame((state, delta) => {
    if (done.current) return;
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
      {batch.targets.map((pt, i) => (
        <CamoCard key={i} at={pt} lift={liftAt(pt.x, pt.y)} clock={clock} reduced={batch.reduced} />
      ))}
    </>
  );
}

/** Shimmering camouflage ripple as cards go face down. */
export default function CamouflageHide({ liftAt }: EffectProps) {
  const [batches, finish] = useEffectQueue(make);
  return (
    <>
      {batches.map((b) => (
        <HideBatchEffect key={b.key} batch={b} liftAt={liftAt} onDone={() => finish(b.key)} />
      ))}
    </>
  );
}
