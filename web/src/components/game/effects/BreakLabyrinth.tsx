import { useMemo, useRef } from "react";
import { useFrame } from "@react-three/fiber";
import {
  AdditiveBlending, BoxGeometry, CanvasTexture, DoubleSide, Mesh,
  MeshBasicMaterial, PlaneGeometry, RingGeometry, SRGBColorSpace,
} from "three";
import { catalogCard } from "@/game/catalog";
import { playSfx } from "@/game/sfx";
import type { GameEvent, GameView } from "@/net/protocol";
import { clamp01, easeOut, useEffectQueue } from "../effectQueue";
import type { EffectProps } from "./types";

/*
 * Break Labyrinth (Cannon Soldier #498, Dharma Cannon, Catapult Turtle, Barrel Rock):
 * When a cannon monster enters a labyrinth wall square, a fiery cannon blast
 * shatters the stone wall in a concussion flash, billowing dust clouds, and
 * tumbling stone rubble before the square shifts to normal terrain.
 */

const PLANE = new PlaneGeometry(1, 1);
const BLAST_RING = new RingGeometry(0.32, 0.52, 40);
const RUBBLE_BOX = new BoxGeometry(1, 1, 1);

const IMPACT_AT = 0.06;
const STAGGER = 0.14; // if a monster clears multiple labyrinth squares in one move
const FLASH_DUR = 0.34;
const RING_DUR = 0.46;
const DUST_DUR = 1.05;
const RUBBLE_DUR = 1.1;
const RUBBLE_COUNT = 14;
const DUST_COUNT = 5;

const STONE_COLORS = ["#c8ba9b", "#a99878", "#8a7b60", "#d6cab0"];

const reducedMotion = () =>
  typeof window !== "undefined" && window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;

let cachedDust: CanvasTexture | null = null;
/** Soft radial dust-cloud puff texture, cached once. */
function dustTexture(): CanvasTexture {
  if (cachedDust) return cachedDust;
  const c = document.createElement("canvas");
  c.width = 128;
  c.height = 128;
  const ctx = c.getContext("2d")!;
  ctx.clearRect(0, 0, 128, 128);
  const g = ctx.createRadialGradient(64, 64, 6, 64, 64, 60);
  g.addColorStop(0, "rgba(235, 224, 200, 0.9)");
  g.addColorStop(0.5, "rgba(182, 165, 138, 0.55)");
  g.addColorStop(1, "rgba(120, 108, 88, 0)");
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, 128, 128);
  const tex = new CanvasTexture(c);
  tex.colorSpace = SRGBColorSpace;
  cachedDust = tex;
  return tex;
}

interface WallBreak {
  x: number;
  y: number;
  at: number;
}

interface LabyrinthClear {
  key: string;
  walls: WallBreak[];
  end: number;
}

function makeClear(events: GameEvent[], _view: GameView, _prior: GameView | null, key: string): LabyrinthClear | null {
  const hits = events.filter(
    (e) =>
      e.type === "ability" &&
      (e.op === "breakLabyrinth" || catalogCard(e.num ?? -1)?.effect?.op === "breakLabyrinth"),
  );
  if (!hits.length) return null;

  const fast = reducedMotion();
  const walls: WallBreak[] = hits.map((e, i) => ({
    x: e.x,
    y: e.y,
    at: IMPACT_AT + (fast ? 0 : i * STAGGER),
  }));
  const lastAt = walls[walls.length - 1].at;
  return { key, walls, end: lastAt + RUBBLE_DUR + 0.15 };
}

interface RubbleChunk {
  vx: number;
  vy: number;
  vz: number;
  sx: number;
  sy: number;
  sz: number;
  rx: number;
  ry: number;
  rz: number;
  color: string;
}

interface DustPuff {
  angle: number;
  radius: number;
  delay: number;
  maxScale: number;
}

function WallBlast({ wall, lift, clock }: { wall: WallBreak; lift: number; clock: { current: number } }) {
  const soundPlayed = useRef(false);
  const flash = useRef<Mesh>(null);
  const core = useRef<Mesh>(null);
  const ring = useRef<Mesh>(null);
  const dusts = useRef<(Mesh | null)[]>([]);
  const chunks = useRef<(Mesh | null)[]>([]);

  const dustTex = useMemo(() => dustTexture(), []);
  const fast = useMemo(() => reducedMotion(), []);

  const rubble = useMemo<RubbleChunk[]>(
    () =>
      Array.from({ length: RUBBLE_COUNT }, (_, i) => {
        const a = (i / RUBBLE_COUNT) * Math.PI * 2 + (i % 3) * 0.27;
        const speed = 0.55 + ((i * 37) % 10) * 0.085;
        return {
          vx: Math.cos(a) * speed,
          vy: Math.sin(a) * speed,
          vz: 1.55 + ((i * 23) % 7) * 0.22,
          sx: 0.09 + (i % 3) * 0.045,
          sy: 0.08 + ((i + 1) % 3) * 0.04,
          sz: 0.07 + ((i + 2) % 3) * 0.035,
          rx: (i % 2 ? 1 : -1) * (5 + (i % 5) * 1.4),
          ry: (i % 3 ? -1 : 1) * (4 + (i % 4) * 1.6),
          rz: (i % 2 ? -1 : 1) * (3.5 + (i % 3) * 1.5),
          color: STONE_COLORS[i % STONE_COLORS.length],
        };
      }),
    [],
  );

  const puffs = useMemo<DustPuff[]>(
    () =>
      Array.from({ length: DUST_COUNT }, (_, i) => ({
        angle: (i / DUST_COUNT) * Math.PI * 2 + 0.4,
        radius: 0.24 + (i % 2) * 0.14,
        delay: 0.04 + i * 0.035,
        maxScale: 0.95 + (i % 3) * 0.22,
      })),
    [],
  );

  useFrame(() => {
    const t = clock.current - wall.at;
    if (t >= 0 && !soundPlayed.current) {
      soundPlayed.current = true;
      playSfx("widespreadRuin", 0.44);
    }

    // Bright orange-gold cannon impact flash
    if (flash.current && core.current) {
      const fk = clamp01(t / FLASH_DUR);
      const on = t >= 0 && fk < 1;
      flash.current.visible = on;
      core.current.visible = on;
      if (on) {
        flash.current.scale.setScalar(0.55 + 1.15 * easeOut(fk));
        (flash.current.material as MeshBasicMaterial).opacity = 0.92 * (1 - fk);
        core.current.scale.setScalar(0.35 + 0.72 * easeOut(fk));
        (core.current.material as MeshBasicMaterial).opacity = 0.95 * (1 - clamp01(fk * 1.4));
      }
    }

    // Expanding blast shockwave ring
    if (ring.current) {
      const rk = clamp01(t / RING_DUR);
      ring.current.visible = t >= 0 && rk < 1;
      if (ring.current.visible) {
        ring.current.scale.setScalar(0.3 + 1.55 * easeOut(rk));
        (ring.current.material as MeshBasicMaterial).opacity = 0.88 * (1 - rk);
      }
    }

    // Billowing stone dust clouds
    dusts.current.forEach((mesh, i) => {
      if (!mesh) return;
      const p = puffs[i];
      const dt = t - p.delay;
      const dk = clamp01(dt / DUST_DUR);
      mesh.visible = dt >= 0 && dk < 1;
      if (!mesh.visible) return;
      const spread = fast ? 0.35 : easeOut(dk);
      mesh.position.set(
        Math.cos(p.angle) * p.radius * spread,
        Math.sin(p.angle) * p.radius * spread,
        0.14 + (fast ? 0.12 : 0.48 * easeOut(dk)),
      );
      mesh.scale.setScalar(0.38 + p.maxScale * easeOut(dk));
      mesh.rotation.z = p.angle + dk * (i % 2 ? 0.8 : -0.8);
      const fade = dk < 0.15 ? dk / 0.15 : 1 - clamp01((dk - 0.35) / 0.65);
      (mesh.material as MeshBasicMaterial).opacity = 0.62 * fade;
    });

    // Flying stone rubble chunks with gravity arc and light bounce
    chunks.current.forEach((mesh, i) => {
      if (!mesh) return;
      const r = rubble[i];
      const rk = clamp01(t / RUBBLE_DUR);
      mesh.visible = !fast && t >= 0 && rk < 1;
      if (!mesh.visible) return;

      const gravity = 4.6;
      let z = 0.24 + r.vz * t - 0.5 * gravity * t * t;
      if (z < 0.05) {
        // Simple ground bounce damping
        const over = 0.05 - z;
        z = 0.05 + over * 0.28 * (1 - rk);
      }
      mesh.position.set(r.vx * t, r.vy * t, z);
      mesh.rotation.set(r.rx * t, r.ry * t, r.rz * t);
      const shrink = rk > 0.7 ? 1 - (rk - 0.7) / 0.3 : 1;
      mesh.scale.set(r.sx * shrink, r.sy * shrink, r.sz * shrink);
      (mesh.material as MeshBasicMaterial).opacity = rk > 0.72 ? 1 - (rk - 0.72) / 0.28 : 1;
    });
  });

  return (
    <group position={[wall.x, wall.y, lift + 0.14]}>
      <mesh ref={flash} geometry={PLANE} position={[0, 0, 0.18]} visible={false} raycast={() => null} renderOrder={12}>
        <meshBasicMaterial color="#ff8424" transparent opacity={0} depthWrite={false} blending={AdditiveBlending} toneMapped={false} />
      </mesh>
      <mesh ref={core} geometry={PLANE} position={[0, 0, 0.2]} visible={false} raycast={() => null} renderOrder={13}>
        <meshBasicMaterial color="#fff3c4" transparent opacity={0} depthWrite={false} blending={AdditiveBlending} toneMapped={false} />
      </mesh>
      <mesh ref={ring} geometry={BLAST_RING} position={[0, 0, 0.12]} visible={false} raycast={() => null} renderOrder={12}>
        <meshBasicMaterial color="#ffcf78" transparent opacity={0} depthWrite={false} blending={AdditiveBlending} side={DoubleSide} toneMapped={false} />
      </mesh>

      {puffs.map((_, i) => (
        <mesh
          key={`d${i}`}
          ref={(m) => { dusts.current[i] = m; }}
          geometry={PLANE}
          visible={false}
          raycast={() => null}
          renderOrder={11}
        >
          <meshBasicMaterial map={dustTex} color="#cfc1a5" transparent opacity={0} depthWrite={false} toneMapped={false} />
        </mesh>
      ))}

      {rubble.map((r, i) => (
        <mesh
          key={`r${i}`}
          ref={(m) => { chunks.current[i] = m; }}
          geometry={RUBBLE_BOX}
          visible={false}
          raycast={() => null}
          renderOrder={14}
        >
          <meshBasicMaterial color={r.color} transparent opacity={1} depthWrite={false} toneMapped={false} />
        </mesh>
      ))}
    </group>
  );
}

function ClearEffect({ clear, liftAt, onDone }: {
  clear: LabyrinthClear; liftAt: (x: number, y: number) => number; onDone: () => void;
}) {
  const clock = useRef(0);
  const done = useRef(false);

  useFrame((state, delta) => {
    if (done.current) return;
    clock.current += Math.min(delta, 0.05);
    if (clock.current >= clear.end) {
      done.current = true;
      onDone();
      return;
    }
    state.invalidate();
  });

  return (
    <>
      {clear.walls.map((w, i) => (
        <WallBlast key={i} wall={w} lift={liftAt(w.x, w.y)} clock={clock} />
      ))}
    </>
  );
}

/** Cannon blast and shattering rubble whenever a monster clears a labyrinth wall. */
export default function BreakLabyrinth({ liftAt }: EffectProps) {
  const [clears, finish] = useEffectQueue(makeClear);
  return (
    <>
      {clears.map((c) => (
        <ClearEffect key={c.key} clear={c} liftAt={liftAt} onDone={() => finish(c.key)} />
      ))}
    </>
  );
}
