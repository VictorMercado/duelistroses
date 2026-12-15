import { useMemo, useRef } from "react";
import { useFrame } from "@react-three/fiber";
import {
  AdditiveBlending,
  CanvasTexture,
  Mesh,
  MeshBasicMaterial,
  PlaneGeometry,
  RingGeometry,
  SphereGeometry,
} from "three";
import { playSfx } from "@/game/sfx";
import type { GameEvent, GameView } from "@/net/protocol";
import { clamp01, easeIn, easeOut, useEffectQueue } from "../effectQueue";
import type { EffectProps } from "./types";

/*
 * Souleater: ghostly souls stream out of the graveyard(s) across the board
 * and spiral into Souleater as it drains their power.
 */

const SOUL_SPHERE = new SphereGeometry(1, 8, 6);
const PLANE = new PlaneGeometry(1, 1);
const VORTEX_RING = new RingGeometry(0.36, 0.46, 40);
const GRAVE_RING = new RingGeometry(0.28, 0.36, 28);

const STREAM_TIME = 0.85;
const END = 1.85;
const MIN_SOULS = 6;
const MAX_SOULS = 20;

const reducedMotion = () => window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;

let cachedHalo: CanvasTexture | null = null;
function soulHaloTexture(): CanvasTexture {
  if (cachedHalo) return cachedHalo;
  const c = document.createElement("canvas");
  c.width = c.height = 128;
  const g = c.getContext("2d")!;
  g.clearRect(0, 0, 128, 128);
  const rad = g.createRadialGradient(64, 64, 4, 64, 64, 60);
  rad.addColorStop(0, "rgba(230, 255, 250, 0.95)");
  rad.addColorStop(0.4, "rgba(120, 255, 224, 0.55)");
  rad.addColorStop(0.75, "rgba(165, 110, 255, 0.2)");
  rad.addColorStop(1, "rgba(80, 30, 160, 0)");
  g.fillStyle = rad;
  g.fillRect(0, 0, 128, 128);
  cachedHalo = new CanvasTexture(c);
  return cachedHalo;
}

interface GraveOrigin { x: number; y: number; }
interface SoulPath {
  fromX: number;
  fromY: number;
  delay: number;
  sway: number;
  peakZ: number;
  violet: boolean;
}
interface DrainItem {
  key: string;
  x: number;
  y: number;
  origins: GraveOrigin[];
  souls: SoulPath[];
}

function graveOriginFor(leaderX: number, leaderY: number, seatIndex: number, size: number): GraveOrigin {
  const half = size / 2;
  if (Math.abs(leaderY) >= Math.abs(leaderX)) {
    const side = leaderY === 0 ? (seatIndex === 0 ? -1 : 1) : Math.sign(leaderY);
    const offsetX = Math.max(-half + 0.5, Math.min(half - 0.5, leaderX + (side < 0 ? 1.3 : -1.3)));
    return { x: offsetX, y: side * (half + 0.35) };
  }
  const side = Math.sign(leaderX);
  const offsetY = Math.max(-half + 0.5, Math.min(half - 0.5, leaderY + (side < 0 ? -1.3 : 1.3)));
  return { x: side * (half + 0.35), y: offsetY };
}

function make(events: GameEvent[], view: GameView, prior: GameView | null, key: string): DrainItem | null {
  const ab = events.find((e) => e.type === "ability" && e.op === "souleater");
  if (!ab) return null;

  const sources: { origin: GraveOrigin; weight: number }[] = [];
  for (const s of view.seats) {
    const prev = prior?.seats.find((p) => p.index === s.index);
    const lost = prev ? Math.max(0, prev.graveyard.length - s.graveyard.length) : 0;
    if (lost > 0) {
      sources.push({ origin: graveOriginFor(s.leaderX, s.leaderY, s.index, view.size), weight: lost });
    }
  }
  if (!sources.length) {
    for (const s of view.seats) {
      sources.push({ origin: graveOriginFor(s.leaderX, s.leaderY, s.index, view.size), weight: 1 });
    }
  }

  const totalWeight = sources.reduce((acc, s) => acc + s.weight, 0);
  const count = Math.min(MAX_SOULS, Math.max(MIN_SOULS, totalWeight * 3));
  const souls: SoulPath[] = [];
  for (let i = 0; i < count; i++) {
    const src = sources[i % sources.length];
    souls.push({
      fromX: src.origin.x + ((i % 3) - 1) * 0.25,
      fromY: src.origin.y + ((((i >> 1) % 3) - 1) * 0.2),
      delay: 0.04 + (i / count) * 0.52,
      sway: (i % 2 ? 1 : -1) * (0.28 + (i % 4) * 0.14),
      peakZ: 0.9 + (i % 4) * 0.18,
      violet: i % 3 === 0,
    });
  }

  return {
    key,
    x: ab.x,
    y: ab.y,
    origins: sources.map((s) => s.origin),
    souls,
  };
}

function DrainVisual({ item, liftAt, onDone }: { item: DrainItem; liftAt: (x: number, y: number) => number; onDone: () => void }) {
  const clock = useRef(0);
  const done = useRef(false);
  const heardStart = useRef(false);
  const heardGain = useRef(false);
  const reduced = useMemo(() => reducedMotion(), []);

  const orbs = useRef<(Mesh | null)[]>([]);
  const halos = useRef<(Mesh | null)[]>([]);
  const graveRings = useRef<(Mesh | null)[]>([]);
  const vortex = useRef<Mesh>(null);
  const aura = useRef<Mesh>(null);
  const tex = useMemo(() => soulHaloTexture(), []);
  const targetLift = liftAt(item.x, item.y);

  useFrame((state, delta) => {
    if (done.current) return;
    if (!heardStart.current) {
      heardStart.current = true;
      playSfx("effect", 0.5);
    }

    clock.current += Math.min(delta, 0.05);
    const t = clock.current;
    const total = reduced ? 0.7 : END;
    if (t >= total) {
      done.current = true;
      onDone();
      return;
    }

    if (reduced) {
      const k = clamp01(t / total);
      const a = Math.sin(k * Math.PI);
      if (vortex.current) {
        vortex.current.visible = true;
        vortex.current.scale.setScalar(0.5 + 0.75 * easeOut(k));
        (vortex.current.material as MeshBasicMaterial).opacity = a * 0.85;
      }
      if (aura.current) {
        aura.current.visible = true;
        aura.current.scale.setScalar(1.2);
        (aura.current.material as MeshBasicMaterial).opacity = a * 0.55;
      }
      state.invalidate();
      return;
    }

    if (!heardGain.current && t >= 0.92) {
      heardGain.current = true;
      playSfx("powerup", 0.5);
    }

    // 1. Graveyard portal rings pulsing as souls depart
    graveRings.current.forEach((m) => {
      if (!m) return;
      const u = clamp01(t / 1.05);
      m.visible = u < 1;
      if (u >= 1) return;
      const a = Math.sin(u * Math.PI);
      m.scale.setScalar(0.5 + 0.7 * easeOut(Math.min(1, u * 2.5)));
      m.rotation.z = -t * 2.4;
      (m.material as MeshBasicMaterial).opacity = a * 0.65;
    });

    // 2. Ghostly souls curving from graveyards into Souleater
    item.souls.forEach((s, i) => {
      const orb = orbs.current[i];
      const halo = halos.current[i];
      if (!orb || !halo) return;
      const u = clamp01((t - s.delay) / STREAM_TIME);
      const show = t >= s.delay && u < 1;
      orb.visible = halo.visible = show;
      if (!show) return;

      const p = easeIn(u * 0.65 + u * u * 0.35);
      const dx = item.x - s.fromX;
      const dy = item.y - s.fromY;
      const len = Math.hypot(dx, dy) || 1;
      const perpX = -dy / len;
      const perpY = dx / len;
      const sway = Math.sin(u * Math.PI) * s.sway;

      const x = s.fromX + dx * p + perpX * sway;
      const y = s.fromY + dy * p + perpY * sway;
      const z = targetLift + 0.14 + Math.sin(u * Math.PI) * s.peakZ;

      orb.position.set(x, y, z);
      orb.scale.set(0.065, 0.065, 0.095 * (1 - u * 0.3));
      const alpha = Math.sin(u * Math.PI);
      (orb.material as MeshBasicMaterial).opacity = alpha * 0.95;

      halo.position.set(x, y, z);
      halo.scale.setScalar(0.32 + 0.14 * alpha);
      (halo.material as MeshBasicMaterial).opacity = alpha * 0.75;
    });

    // 3. Convergence vortex and power-intake aura on Souleater
    const intake = clamp01((t - 0.55) / 1.2);
    const intakeAlpha = Math.sin(intake * Math.PI);
    if (vortex.current) {
      vortex.current.visible = t >= 0.55 && intake < 1;
      if (vortex.current.visible) {
        vortex.current.scale.setScalar(0.35 + 1.05 * easeOut(Math.min(1, intake * 1.6)));
        vortex.current.rotation.z = t * 4.5;
        (vortex.current.material as MeshBasicMaterial).opacity = intakeAlpha * 0.9;
      }
    }
    if (aura.current) {
      const surge = clamp01((t - 0.85) / 0.9);
      aura.current.visible = t >= 0.85 && surge < 1;
      if (aura.current.visible) {
        const a = Math.sin(surge * Math.PI);
        aura.current.scale.setScalar(0.9 + easeOut(surge) * 0.95);
        (aura.current.material as MeshBasicMaterial).opacity = a * 0.75;
      }
    }

    state.invalidate();
  });

  return (
    <group>
      {item.origins.map((o, i) => (
        <mesh
          key={`g-${i}`}
          ref={(m) => { graveRings.current[i] = m; }}
          geometry={GRAVE_RING}
          visible={false}
          raycast={() => null}
          renderOrder={10}
          position={[o.x, o.y, 0.14]}
        >
          <meshBasicMaterial color="#7affdc" transparent opacity={0} depthWrite={false} blending={AdditiveBlending} toneMapped={false} />
        </mesh>
      ))}
      {item.souls.map((s, i) => (
        <group key={`s-${i}`}>
          <mesh ref={(m) => { halos.current[i] = m; }} geometry={PLANE} visible={false} raycast={() => null} renderOrder={11}>
            <meshBasicMaterial map={tex} transparent opacity={0} depthWrite={false} blending={AdditiveBlending} toneMapped={false} />
          </mesh>
          <mesh ref={(m) => { orbs.current[i] = m; }} geometry={SOUL_SPHERE} visible={false} raycast={() => null} renderOrder={12}>
            <meshBasicMaterial color={s.violet ? "#d3a6ff" : "#b8fff0"} transparent opacity={0} depthWrite={false} blending={AdditiveBlending} toneMapped={false} />
          </mesh>
        </group>
      ))}
      <group position={[item.x, item.y, targetLift + 0.13]}>
        <mesh ref={vortex} geometry={VORTEX_RING} visible={false} raycast={() => null} renderOrder={11}>
          <meshBasicMaterial color="#78ffd8" transparent opacity={0} depthWrite={false} blending={AdditiveBlending} toneMapped={false} />
        </mesh>
        <mesh ref={aura} geometry={PLANE} visible={false} raycast={() => null} renderOrder={12} position={[0, 0, 0.04]}>
          <meshBasicMaterial map={tex} transparent opacity={0} depthWrite={false} blending={AdditiveBlending} toneMapped={false} />
        </mesh>
      </group>
    </group>
  );
}

/** Ghostly souls streaming from graveyards into Souleater. */
export default function SouleaterDrain({ liftAt }: EffectProps) {
  const [items, finish] = useEffectQueue(make);
  return <>{items.map((item) => <DrainVisual key={item.key} item={item} liftAt={liftAt} onDone={() => finish(item.key)} />)}</>;
}
