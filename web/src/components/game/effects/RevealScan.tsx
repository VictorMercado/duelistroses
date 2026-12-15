import { useEffect, useRef } from "react";
import { useFrame } from "@react-three/fiber";
import { AdditiveBlending, CanvasTexture, Mesh, MeshBasicMaterial, PlaneGeometry, RingGeometry } from "three";
import { playSfx } from "@/game/sfx";
import type { GameEvent, GameView } from "@/net/protocol";
import { clamp01, easeOut, leaderAt, useEffectQueue } from "../effectQueue";
import type { EffectProps } from "./types";

/*
 * Scanning reveal abilities:
 * - reveal (Stern Mystic, Droll Bird, Patrol Robo): cyan beams scan from the
 *   monster across every face-down card it uncovers.
 * - revealLast (Monster Eye): emerald scan beam reaches the enemy graveyard
 *   area (and any revealed card).
 * - identify (Hiro's Shadow Scout): amber tactical beam sweeps to the enemy
 *   hand area.
 */

const OPS = new Set(["reveal", "revealLast", "identify"]);
const PLANE = new PlaneGeometry(1, 1);
const EMITTER_RING = new RingGeometry(0.32, 0.39, 32);
const LOCK_OUTER = new RingGeometry(0.42, 0.48, 24);
const LOCK_INNER = new RingGeometry(0.26, 0.3, 4);

const EXTEND = 0.38;
const SCAN = 0.72;
const FADE = 0.4;
const TOTAL = EXTEND + SCAN + FADE + 0.05;
const REDUCED_TOTAL = 0.85;

const reducedMotion = () =>
  typeof window !== "undefined" && window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;

let beamTex: CanvasTexture | null = null;
function beamTexture(): CanvasTexture {
  if (beamTex) return beamTex;
  const c = document.createElement("canvas");
  c.width = 256;
  c.height = 64;
  const g = c.getContext("2d")!;
  const grad = g.createLinearGradient(0, 0, 0, 64);
  grad.addColorStop(0, "rgba(255,255,255,0)");
  grad.addColorStop(0.28, "rgba(255,255,255,0.4)");
  grad.addColorStop(0.5, "rgba(255,255,255,1)");
  grad.addColorStop(0.72, "rgba(255,255,255,0.4)");
  grad.addColorStop(1, "rgba(255,255,255,0)");
  g.fillStyle = grad;
  g.fillRect(0, 0, 256, 64);
  // Taper ends slightly so the beam joins cleanly at origin and target.
  g.globalCompositeOperation = "destination-in";
  const h = g.createLinearGradient(0, 0, 256, 0);
  h.addColorStop(0, "rgba(255,255,255,0.2)");
  h.addColorStop(0.1, "rgba(255,255,255,1)");
  h.addColorStop(0.9, "rgba(255,255,255,1)");
  h.addColorStop(1, "rgba(255,255,255,0.2)");
  g.fillStyle = h;
  g.fillRect(0, 0, 256, 64);
  beamTex = new CanvasTexture(c);
  return beamTex;
}

let glowTex: CanvasTexture | null = null;
function glowTexture(): CanvasTexture {
  if (glowTex) return glowTex;
  const c = document.createElement("canvas");
  c.width = 128;
  c.height = 128;
  const g = c.getContext("2d")!;
  const grad = g.createRadialGradient(64, 64, 4, 64, 64, 62);
  grad.addColorStop(0, "rgba(255,255,255,0.95)");
  grad.addColorStop(0.45, "rgba(255,255,255,0.35)");
  grad.addColorStop(1, "rgba(255,255,255,0)");
  g.fillStyle = grad;
  g.fillRect(0, 0, 128, 128);
  glowTex = new CanvasTexture(c);
  return glowTex;
}

interface Target { x: number; y: number; }
interface ScanEffectData {
  key: string;
  op: string;
  from: Target;
  targets: Target[];
  color: string;
  coreColor: string;
  end: number;
  reduced: boolean;
}

function edgeTarget(leader: Target, size: number, lateral: number, outward: number): Target {
  const half = size / 2;
  const len = Math.hypot(leader.x, leader.y) || 1;
  const ox = leader.x / len;
  const oy = leader.y / len;
  // Perpendicular to outward vector for graveyard corner offset.
  const px = -oy;
  const py = ox;
  const x = Math.max(-half - 0.55, Math.min(half + 0.55, leader.x + ox * outward + px * lateral));
  const y = Math.max(-half - 0.55, Math.min(half + 0.55, leader.y + oy * outward + py * lateral));
  return { x, y };
}

function scanOf(events: GameEvent[], view: GameView, prior: GameView | null, key: string): ScanEffectData | null {
  const ability = events.find((e) => e.type === "ability" && e.op && OPS.has(e.op));
  if (!ability || !ability.op) return null;
  const op = ability.op;
  const from = { x: ability.x, y: ability.y };
  const targets: Target[] = [];
  const seen = new Set<string>();
  const push = (t: Target) => {
    const k = `${t.x.toFixed(2)},${t.y.toFixed(2)}`;
    if (seen.has(k)) return;
    seen.add(k);
    targets.push(t);
  };

  if (op === "reveal" || op === "revealLast") {
    for (const e of events) {
      if (e.type !== "reveal") continue;
      if (e.cardId === ability.cardId || (e.x === from.x && e.y === from.y)) continue;
      push({ x: e.x, y: e.y });
    }
  }

  const myTeam = view.seats.find((s) => s.index === ability.seat)?.team;
  const enemies = view.seats.filter((s) => s.alive && s.team !== myTeam);

  if (op === "revealLast") {
    for (const s of enemies) {
      const pos = leaderAt(s.index, view, prior);
      if (pos) push(edgeTarget(pos, view.size, 1.35, 0.55));
    }
  } else if (op === "identify") {
    for (const s of enemies) {
      const pos = leaderAt(s.index, view, prior);
      if (pos) push(edgeTarget(pos, view.size, 0, 0.85));
    }
  }

  const palette =
    op === "revealLast"
      ? { color: "#4dff9b", coreColor: "#d6ffe8" }
      : op === "identify"
        ? { color: "#ffd15c", coreColor: "#fff4cc" }
        : { color: "#4de8ff", coreColor: "#d6faff" };

  const reduced = reducedMotion();
  return {
    key,
    op,
    from,
    targets,
    ...palette,
    end: reduced ? REDUCED_TOTAL : TOTAL,
    reduced,
  };
}

function BeamToTarget({
  from,
  to,
  color,
  coreColor,
  liftAt,
  clock,
  reduced,
}: {
  from: Target;
  to: Target;
  color: string;
  coreColor: string;
  liftAt: (x: number, y: number) => number;
  clock: { current: number };
  reduced: boolean;
}) {
  const beam = useRef<Mesh>(null);
  const lockOuter = useRef<Mesh>(null);
  const lockInner = useRef<Mesh>(null);
  const scanBar = useRef<Mesh>(null);
  const targetGlow = useRef<Mesh>(null);

  const dx = to.x - from.x;
  const dy = to.y - from.y;
  const dist = Math.hypot(dx, dy) || 0.001;
  const angle = Math.atan2(dy, dx);
  const zFrom = liftAt(from.x, from.y) + 0.24;
  const zTo = liftAt(to.x, to.y) + 0.22;
  const zMid = Math.max(zFrom, zTo) + 0.08;

  useFrame(() => {
    const t = clock.current;
    if (reduced) {
      const fade = Math.sin(clamp01(t / REDUCED_TOTAL) * Math.PI);
      if (beam.current) {
        beam.current.visible = fade > 0;
        beam.current.position.set(from.x + dx * 0.5, from.y + dy * 0.5, zMid);
        beam.current.scale.set(dist, 0.22, 1);
        (beam.current.material as MeshBasicMaterial).opacity = 0.7 * fade;
      }
      if (targetGlow.current) {
        targetGlow.current.visible = fade > 0;
        (targetGlow.current.material as MeshBasicMaterial).opacity = 0.65 * fade;
      }
      return;
    }

    const ext = easeOut(t / EXTEND);
    const fade = 1 - clamp01((t - EXTEND - SCAN) / FADE);
    const pulse = 0.82 + 0.18 * Math.sin(t * 28);

    if (beam.current) {
      const curLen = Math.max(0.001, dist * ext);
      beam.current.visible = ext > 0 && fade > 0;
      beam.current.position.set(from.x + dx * ext * 0.5, from.y + dy * ext * 0.5, zMid);
      beam.current.scale.set(curLen, 0.24 * (0.85 + 0.15 * pulse), 1);
      (beam.current.material as MeshBasicMaterial).opacity = 0.85 * fade * pulse;
    }

    const arrived = t >= EXTEND * 0.85;
    const scanK = clamp01((t - EXTEND * 0.85) / SCAN);
    if (lockOuter.current && lockInner.current) {
      const open = easeOut((t - EXTEND * 0.85) / 0.22);
      lockOuter.current.visible = lockInner.current.visible = arrived && fade > 0;
      lockOuter.current.scale.setScalar(1.35 - 0.35 * open);
      lockOuter.current.rotation.z = t * 1.8;
      (lockOuter.current.material as MeshBasicMaterial).opacity = 0.9 * open * fade;

      lockInner.current.scale.setScalar(0.5 + 0.55 * open);
      lockInner.current.rotation.z = -t * 2.6 + Math.PI / 4;
      (lockInner.current.material as MeshBasicMaterial).opacity = 0.8 * open * fade;
    }

    if (scanBar.current) {
      scanBar.current.visible = arrived && scanK < 1 && fade > 0;
      // Sweep back and forth across the target card.
      const sweep = Math.sin(scanK * Math.PI * 2) * 0.38;
      scanBar.current.position.set(to.x, to.y + sweep, zTo + 0.04);
      (scanBar.current.material as MeshBasicMaterial).opacity = 0.95 * Math.sin(scanK * Math.PI) * fade;
    }

    if (targetGlow.current) {
      targetGlow.current.visible = arrived && fade > 0;
      (targetGlow.current.material as MeshBasicMaterial).opacity = 0.45 * fade * pulse;
    }
  });

  return (
    <>
      <mesh ref={beam} geometry={PLANE} rotation={[0, 0, angle]} visible={false} raycast={() => null} renderOrder={12}>
        <meshBasicMaterial map={beamTexture()} color={color} transparent opacity={0} depthWrite={false} blending={AdditiveBlending} toneMapped={false} />
      </mesh>
      <mesh ref={targetGlow} geometry={PLANE} position={[to.x, to.y, zTo]} scale={[0.95, 1.15, 1]} visible={false} raycast={() => null} renderOrder={10}>
        <meshBasicMaterial map={glowTexture()} color={color} transparent opacity={0} depthWrite={false} blending={AdditiveBlending} toneMapped={false} />
      </mesh>
      <mesh ref={lockOuter} geometry={LOCK_OUTER} position={[to.x, to.y, zTo + 0.02]} visible={false} raycast={() => null} renderOrder={11}>
        <meshBasicMaterial color={color} transparent opacity={0} depthWrite={false} blending={AdditiveBlending} toneMapped={false} />
      </mesh>
      <mesh ref={lockInner} geometry={LOCK_INNER} position={[to.x, to.y, zTo + 0.03]} visible={false} raycast={() => null} renderOrder={11}>
        <meshBasicMaterial color={coreColor} transparent opacity={0} depthWrite={false} blending={AdditiveBlending} toneMapped={false} />
      </mesh>
      <mesh ref={scanBar} geometry={PLANE} scale={[0.85, 0.14, 1]} visible={false} raycast={() => null} renderOrder={13}>
        <meshBasicMaterial map={beamTexture()} color={coreColor} transparent opacity={0} depthWrite={false} blending={AdditiveBlending} toneMapped={false} />
      </mesh>
    </>
  );
}

function ScanVisual({
  data,
  liftAt,
  onDone,
}: {
  data: ScanEffectData;
  liftAt: (x: number, y: number) => number;
  onDone: () => void;
}) {
  const clock = useRef(0);
  const done = useRef(false);
  const originRing = useRef<Mesh>(null);
  const originGlow = useRef<Mesh>(null);
  const zOrigin = liftAt(data.from.x, data.from.y) + 0.22;

  useEffect(() => {
    playSfx("infoUp", 0.5);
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

    const fade = data.reduced
      ? Math.sin(clamp01(t / REDUCED_TOTAL) * Math.PI)
      : 1 - clamp01((t - EXTEND - SCAN) / FADE);
    const open = easeOut(t / 0.25);

    if (originRing.current) {
      originRing.current.visible = fade > 0;
      const expand = data.targets.length === 0 ? 0.5 + 1.8 * easeOut(t / data.end) : 0.4 + 0.75 * open;
      originRing.current.scale.setScalar(expand);
      if (!data.reduced) originRing.current.rotation.z = t * 2.2;
      (originRing.current.material as MeshBasicMaterial).opacity = 0.9 * fade;
    }
    if (originGlow.current) {
      originGlow.current.visible = fade > 0;
      originGlow.current.scale.setScalar(0.85 + 0.2 * Math.sin(t * 18));
      (originGlow.current.material as MeshBasicMaterial).opacity = 0.6 * fade;
    }
    state.invalidate();
  });

  return (
    <>
      <group position={[data.from.x, data.from.y, zOrigin]}>
        <mesh ref={originGlow} geometry={PLANE} visible={false} raycast={() => null} renderOrder={10}>
          <meshBasicMaterial map={glowTexture()} color={data.color} transparent opacity={0} depthWrite={false} blending={AdditiveBlending} toneMapped={false} />
        </mesh>
        <mesh ref={originRing} geometry={EMITTER_RING} visible={false} raycast={() => null} renderOrder={11}>
          <meshBasicMaterial color={data.coreColor} transparent opacity={0} depthWrite={false} blending={AdditiveBlending} toneMapped={false} />
        </mesh>
      </group>
      {data.targets.map((to, i) => (
        <BeamToTarget
          key={i}
          from={data.from}
          to={to}
          color={data.color}
          coreColor={data.coreColor}
          liftAt={liftAt}
          clock={clock}
          reduced={data.reduced}
        />
      ))}
    </>
  );
}

/** Scanning beams for reveal, revealLast (Monster Eye), and identify (Hiro's Shadow Scout). */
export default function RevealScan({ liftAt }: EffectProps) {
  const [items, finish] = useEffectQueue(scanOf);
  return (
    <>
      {items.map((item) => (
        <ScanVisual key={item.key} data={item} liftAt={liftAt} onDone={() => finish(item.key)} />
      ))}
    </>
  );
}
