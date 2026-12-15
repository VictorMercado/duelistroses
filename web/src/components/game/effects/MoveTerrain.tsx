import { useMemo, useRef } from "react";
import { useFrame } from "@react-three/fiber";
import {
  CanvasTexture, Mesh, MeshBasicMaterial, PlaneGeometry, SphereGeometry,
} from "three";
import type { GameEvent, GameView } from "@/net/protocol";
import { clamp01, easeIn, easeOut, useEffectQueue } from "../effectQueue";
import type { EffectProps } from "./types";

/*
 * Dokurorider's wasteland trail (moveTerrain): dark tyre tracks lay down
 * along the move while billowy wasteland dust puffs kick up behind the tyres,
 * complementing the terrain swap that already plays.
 */

const PLANE = new PlaneGeometry(1, 1);
const GRIT = new SphereGeometry(1, 6, 5);

const PUFFS = 10;
const GRITS = 6;
const TRACK_DUR = 1.25;
const END = 1.35;
const REDUCED_END = 0.5;

const reducedMotion = () => window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;

let trackTexCache: CanvasTexture | null = null;
function trackTexture(): CanvasTexture {
  if (trackTexCache) return trackTexCache;
  const c = document.createElement("canvas");
  c.width = 128;
  c.height = 64;
  const ctx = c.getContext("2d");
  if (ctx) {
    ctx.clearRect(0, 0, 128, 64);
    // Two parallel tyre tread bands along X.
    ctx.fillStyle = "rgba(42, 28, 16, 0.85)";
    for (let x = 4; x < 124; x += 12) {
      ctx.fillRect(x, 8, 7, 14);
      ctx.fillRect(x + 3, 42, 7, 14);
    }
  }
  trackTexCache = new CanvasTexture(c);
  return trackTexCache;
}

let dustTexCache: CanvasTexture | null = null;
function dustTexture(): CanvasTexture {
  if (dustTexCache) return dustTexCache;
  const c = document.createElement("canvas");
  c.width = 128;
  c.height = 128;
  const ctx = c.getContext("2d");
  if (ctx) {
    const g = ctx.createRadialGradient(64, 64, 8, 64, 64, 60);
    g.addColorStop(0, "rgba(218, 184, 134, 0.9)");
    g.addColorStop(0.5, "rgba(176, 138, 90, 0.55)");
    g.addColorStop(1, "rgba(140, 102, 62, 0)");
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, 128, 128);
  }
  dustTexCache = new CanvasTexture(c);
  return dustTexCache;
}

interface Pt { x: number; y: number; }
interface MoveTerrainItem {
  key: string;
  from: Pt;
  to: Pt;
  seat: number;
  reduced: boolean;
  end: number;
}

function make(events: GameEvent[], _view: GameView, prior: GameView | null, key: string): MoveTerrainItem | null {
  const ab = events.find((e) => e.type === "ability" && e.op === "moveTerrain");
  if (!ab) return null;
  const moved = events.find((e) => e.type === "move" && (e.cardId === ab.cardId || (e.x === ab.x && e.y === ab.y)));
  const to: Pt = moved ? { x: moved.x, y: moved.y } : { x: ab.x, y: ab.y };
  const was = moved?.cardId != null ? prior?.cards.find((c) => c.id === moved.cardId) : undefined;
  const from: Pt = was && (was.x !== to.x || was.y !== to.y) ? { x: was.x, y: was.y } : { x: to.x, y: to.y };
  const reduced = !!reducedMotion();
  return { key, from, to, seat: ab.seat, reduced, end: reduced ? REDUCED_END : END };
}

function MoveTerrainVisual({ item, liftAt, facingFor, onDone }: {
  item: MoveTerrainItem;
  liftAt: (x: number, y: number) => number;
  facingFor: (seat: number) => number;
  onDone: () => void;
}) {
  const clock = useRef(0);
  const done = useRef(false);
  const tracks = useRef<Mesh>(null);
  const puffs = useRef<(Mesh | null)[]>([]);
  const grits = useRef<(Mesh | null)[]>([]);

  const trackTex = useMemo(() => trackTexture(), []);
  const dustTex = useMemo(() => dustTexture(), []);

  const dx = item.to.x - item.from.x;
  const dy = item.to.y - item.from.y;
  const movedDist = Math.hypot(dx, dy);
  const angle = movedDist > 0.05 ? Math.atan2(dy, dx) : facingFor(item.seat) + Math.PI / 2;
  const ux = Math.cos(angle);
  const uy = Math.sin(angle);
  const nx = -uy;
  const ny = ux;
  const trackLen = Math.max(movedDist, 0.85);
  const startX = movedDist > 0.05 ? item.from.x : item.to.x - ux * 0.45;
  const startY = movedDist > 0.05 ? item.from.y : item.to.y - uy * 0.45;

  const liftFrom = liftAt(item.from.x, item.from.y) + 0.09;
  const liftTo = liftAt(item.to.x, item.to.y) + 0.09;

  useFrame((state, delta) => {
    if (done.current) return;
    clock.current += Math.min(delta, 0.05);
    const t = clock.current;
    if (t >= item.end) {
      done.current = true;
      onDone();
      return;
    }

    if (item.reduced) {
      const a = Math.sin(clamp01(t / REDUCED_END) * Math.PI);
      if (tracks.current) {
        tracks.current.visible = a > 0.01;
        tracks.current.scale.set(trackLen, 0.46, 1);
        (tracks.current.material as MeshBasicMaterial).opacity = 0.65 * a;
      }
      state.invalidate();
      return;
    }

    const kt = clamp01(t / TRACK_DUR);
    if (tracks.current) {
      tracks.current.visible = kt < 1;
      const reveal = easeOut(clamp01(kt * 3.2));
      const fade = 1 - easeIn(clamp01((kt - 0.45) / 0.55));
      tracks.current.scale.set(trackLen * reveal, 0.48, 1);
      tracks.current.position.set(
        startX + ux * (trackLen * reveal * 0.5),
        startY + uy * (trackLen * reveal * 0.5),
        (liftFrom + liftTo) / 2,
      );
      (tracks.current.material as MeshBasicMaterial).opacity = 0.72 * fade;
    }

    // Billowy dust puffs kick up along the track and drift outward & upward.
    puffs.current.forEach((p, i) => {
      if (!p) return;
      const frac = i / Math.max(1, PUFFS - 1);
      const start = frac * 0.3;
      const pk = clamp01((t - start) / 0.85);
      p.visible = t >= start && pk < 1;
      const side = (i % 2 === 0 ? 1 : -1) * (0.14 + 0.24 * easeOut(pk));
      const back = -0.18 * easeOut(pk);
      const px = startX + ux * (trackLen * frac + back) + nx * side;
      const py = startY + uy * (trackLen * frac + back) + ny * side;
      const pz = liftFrom + (liftTo - liftFrom) * frac + 0.06 + 0.34 * easeOut(pk);
      p.position.set(px, py, pz);
      const s = 0.26 + 0.52 * easeOut(pk);
      p.scale.setScalar(s);
      p.rotation.z = i * 1.1 + pk * (i % 2 === 0 ? 0.8 : -0.8);
      (p.material as MeshBasicMaterial).opacity = 0.62 * Math.sin(pk * Math.PI) * (1 - pk * 0.4);
    });

    // Small pebbles/grit kicked backward behind the tyres.
    grits.current.forEach((g, i) => {
      if (!g) return;
      const start = 0.04 + (i / GRITS) * 0.24;
      const gk = clamp01((t - start) / 0.52);
      g.visible = t >= start && gk < 1;
      const side = ((i % 3) - 1) * 0.22;
      const gx = startX + ux * (trackLen * (0.25 + (i % 3) * 0.2) - 0.48 * gk) + nx * side * (1 + gk);
      const gy = startY + uy * (trackLen * (0.25 + (i % 3) * 0.2) - 0.48 * gk) + ny * side * (1 + gk);
      const gz = liftTo + 0.05 + 0.28 * 4 * gk * (1 - gk);
      g.position.set(gx, gy, gz);
      g.scale.setScalar(0.032 * (1 - gk * 0.5));
      (g.material as MeshBasicMaterial).opacity = 0.85 * (1 - easeIn(gk));
    });

    state.invalidate();
  });

  return (
    <>
      <mesh
        ref={tracks}
        geometry={PLANE}
        position={[startX + ux * trackLen * 0.5, startY + uy * trackLen * 0.5, (liftFrom + liftTo) / 2]}
        rotation={[0, 0, angle]}
        visible={false}
        raycast={() => null}
        renderOrder={10}
      >
        <meshBasicMaterial map={trackTex} transparent opacity={0} depthWrite={false} toneMapped={false} />
      </mesh>
      {Array.from({ length: PUFFS }, (_, i) => (
        <mesh key={i} ref={(m) => { puffs.current[i] = m; }} geometry={PLANE} visible={false} raycast={() => null} renderOrder={11}>
          <meshBasicMaterial map={dustTex} color={i % 2 === 0 ? "#e0bc84" : "#b8905c"} transparent opacity={0} depthWrite={false} toneMapped={false} />
        </mesh>
      ))}
      {Array.from({ length: GRITS }, (_, i) => (
        <mesh key={i} ref={(m) => { grits.current[i] = m; }} geometry={GRIT} visible={false} raycast={() => null} renderOrder={12}>
          <meshBasicMaterial color="#755635" transparent opacity={0} depthWrite={false} toneMapped={false} />
        </mesh>
      ))}
    </>
  );
}

/** Tyre-track dust trailing behind a moveTerrain monster (Dokurorider). */
export default function MoveTerrain({ liftAt, facingFor }: EffectProps) {
  const [items, finish] = useEffectQueue(make);
  return <>{items.map((t) => <MoveTerrainVisual key={t.key} item={t} liftAt={liftAt} facingFor={facingFor} onDone={() => finish(t.key)} />)}</>;
}
