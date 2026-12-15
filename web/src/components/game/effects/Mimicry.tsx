import { useEffect, useMemo, useRef } from "react";
import { useFrame } from "@react-three/fiber";
import {
  AdditiveBlending,
  CanvasTexture,
  CircleGeometry,
  Mesh,
  MeshBasicMaterial,
  PlaneGeometry,
  RingGeometry,
  SphereGeometry,
} from "three";
import { catalogCard } from "@/game/catalog";
import { playSfx } from "@/game/sfx";
import type { GameEvent, GameView } from "@/net/protocol";
import { clamp01, easeIn, easeOut, leaderAt, useEffectQueue } from "../effectQueue";
import type { EffectProps } from "./types";

/*
 * Mimics and eggs:
 * - copyFoe (Change Slime), copyStrongest (Greenkappa, Eyearmor), and
 *   shapesnatch (Shapesnatch): a silver-iridescent mirror-shimmer beam streams
 *   from the copied monster (or leader) to the copier, and the copier's surface
 *   ripples like liquid mercury as it takes on the new stats.
 * - imitate (Ryu-Ran, Monster Egg, Gorgon Egg, Wing Egg Elf): glowing fractures
 *   crack across the egg card, then it bursts open in a flash and tumbling
 *   shell shards.
 */

const MIMIC_OPS = new Set(["copyFoe", "copyStrongest", "shapesnatch"]);

const PLANE = new PlaneGeometry(1, 1);
const RING = new RingGeometry(0.4, 0.49, 44);
const BEAD = new SphereGeometry(1, 10, 8);
const SHARD = new CircleGeometry(0.11, 3);

// Mimic timeline (seconds).
const STREAM = 0.55;
const TRAVEL = 0.36;
const RIPPLE_HOLD = 0.72;
const BEADS = 14;
const ARC = 0.78;
const MIMIC_END = STREAM + TRAVEL + RIPPLE_HOLD;
const MIMIC_REDUCED_END = 0.85;

// Hatch timeline (seconds).
const CRACK_DUR = 0.55;
const BURST_DUR = 0.92;
const SHARDS = 12;
const HATCH_END = CRACK_DUR + BURST_DUR + 0.08;
const HATCH_REDUCED_END = 0.85;

const opOf = (num: number) => catalogCard(num)?.effect?.op;
const reducedMotion = () => window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;

let cachedLiquid: CanvasTexture | null = null;
function liquidTexture(): CanvasTexture {
  if (cachedLiquid) return cachedLiquid;
  const canvas = document.createElement("canvas");
  canvas.width = 256;
  canvas.height = 256;
  const ctx = canvas.getContext("2d");
  if (ctx) {
    const cx = 128;
    const cy = 128;
    const bg = ctx.createRadialGradient(cx, cy, 8, cx, cy, 126);
    bg.addColorStop(0, "rgba(255, 255, 255, 0.92)");
    bg.addColorStop(0.28, "rgba(175, 240, 255, 0.78)");
    bg.addColorStop(0.55, "rgba(180, 160, 255, 0.5)");
    bg.addColorStop(0.82, "rgba(120, 232, 255, 0.28)");
    bg.addColorStop(1, "rgba(120, 232, 255, 0)");
    ctx.fillStyle = bg;
    ctx.fillRect(0, 0, 256, 256);

    // Concentric liquid-mirror ripple bands.
    for (let i = 0; i < 4; i++) {
      ctx.beginPath();
      ctx.arc(cx, cy, 26 + i * 24, 0, Math.PI * 2);
      ctx.strokeStyle = i % 2 === 0 ? "rgba(255, 255, 255, 0.75)" : "rgba(165, 238, 255, 0.55)";
      ctx.lineWidth = 4 - i * 0.6;
      ctx.stroke();
    }
  }
  cachedLiquid = new CanvasTexture(canvas);
  return cachedLiquid;
}

let cachedCrack: CanvasTexture | null = null;
function crackTexture(): CanvasTexture {
  if (cachedCrack) return cachedCrack;
  const canvas = document.createElement("canvas");
  canvas.width = 256;
  canvas.height = 256;
  const ctx = canvas.getContext("2d");
  if (ctx) {
    const cx = 128;
    const cy = 128;
    const glow = ctx.createRadialGradient(cx, cy, 6, cx, cy, 118);
    glow.addColorStop(0, "rgba(255, 252, 224, 0.95)");
    glow.addColorStop(0.35, "rgba(255, 218, 110, 0.5)");
    glow.addColorStop(1, "rgba(255, 196, 70, 0)");
    ctx.fillStyle = glow;
    ctx.fillRect(0, 0, 256, 256);

    // Jagged fracture lines radiating from the center of the egg.
    const branches: [number, number][][] = [
      [[0, 0], [18, -26], [34, -22], [68, -66], [96, -82]],
      [[0, 0], [-22, -18], [-44, -48], [-38, -74], [-74, -102]],
      [[0, 0], [28, 12], [58, 24], [82, 54], [104, 62]],
      [[0, 0], [-16, 28], [-48, 38], [-76, 72], [-96, 94]],
      [[0, 0], [6, -34], [-10, -72], [12, -108]],
      [[0, 0], [-30, 4], [-68, -8], [-104, 14]],
      [[0, 0], [12, 34], [26, 74], [8, 108]],
    ];
    ctx.lineCap = "round";
    ctx.lineJoin = "round";

    // Soft golden halo around cracks.
    ctx.strokeStyle = "rgba(255, 200, 72, 0.8)";
    ctx.lineWidth = 8;
    for (const pts of branches) {
      ctx.beginPath();
      pts.forEach(([px, py], idx) => (idx === 0 ? ctx.moveTo(cx + px, cy + py) : ctx.lineTo(cx + px, cy + py)));
      ctx.stroke();
    }
    // Crisp white-hot core cracks.
    ctx.strokeStyle = "rgba(255, 255, 245, 0.98)";
    ctx.lineWidth = 3;
    for (const pts of branches) {
      ctx.beginPath();
      pts.forEach(([px, py], idx) => (idx === 0 ? ctx.moveTo(cx + px, cy + py) : ctx.lineTo(cx + px, cy + py)));
      ctx.stroke();
    }
  }
  cachedCrack = new CanvasTexture(canvas);
  return cachedCrack;
}

interface Pt { x: number; y: number; }
interface MimicItem { kind: "mimic"; from: Pt | null; to: Pt; }
interface HatchItem { kind: "hatch"; at: Pt; }
type Entry = MimicItem | HatchItem;

interface Batch {
  key: string;
  entries: Entry[];
  end: number;
  reduced: boolean;
}

function cardAt(cardId: number | undefined, view: GameView, prior: GameView | null): Pt | null {
  if (cardId === undefined) return null;
  const found = prior?.cards.find((c) => c.id === cardId) ?? view.cards.find((c) => c.id === cardId);
  return found ? { x: found.x, y: found.y } : null;
}

function enemyLeaderOf(seat: number, view: GameView, prior: GameView | null): Pt | null {
  const ref = prior ?? view;
  const me = ref.seats.find((s) => s.index === seat);
  const foe = ref.seats.find((s) => s.alive && (me ? s.team !== me.team : s.index !== seat))
    ?? ref.seats.find((s) => s.index !== seat);
  return foe ? leaderAt(foe.index, view, prior) : null;
}

function make(events: GameEvent[], view: GameView, prior: GameView | null, key: string): Batch | null {
  const entries: Entry[] = [];
  const hatchedIds = new Set<number>();
  let hasShapesnatchAbility = false;

  // 1. Explicit imitate abilities, plus fallback on transform events from an imitate egg.
  for (const e of events) {
    if (e.type === "ability" && e.op === "imitate") {
      if (e.cardId !== undefined) hatchedIds.add(e.cardId);
      entries.push({ kind: "hatch", at: { x: e.x, y: e.y } });
    }
  }
  for (const e of events) {
    if (e.type !== "transform" || (e.cardId !== undefined && hatchedIds.has(e.cardId))) continue;
    const prev = prior?.cards.find((c) => c.id === e.cardId);
    if (prev && opOf(prev.num) === "imitate") {
      if (e.cardId !== undefined) hatchedIds.add(e.cardId);
      entries.push({ kind: "hatch", at: { x: e.x, y: e.y } });
    }
  }

  // 2. Explicit mimic abilities (copyFoe, copyStrongest, shapesnatch).
  for (const e of events) {
    if (e.type !== "ability" || !e.op || !MIMIC_OPS.has(e.op)) continue;
    if (e.op === "shapesnatch") hasShapesnatchAbility = true;

    let from: Pt | null = cardAt(e.target, view, prior);
    if (!from && e.op === "shapesnatch") {
      from = enemyLeaderOf(e.seat, view, prior) ?? leaderAt(e.seat, view, prior);
    }
    if (!from && e.op === "copyStrongest") {
      const pool = (prior ?? view).cards.filter((c) => c.id !== e.cardId && !c.faceDown && c.num >= 0);
      let best = pool[0];
      for (const c of pool) {
        if (c.atk > best.atk) best = c;
      }
      if (best) from = { x: best.x, y: best.y };
    }
    if (!from && e.op === "copyFoe") {
      const atk = events.find((ev) => ev.type === "attack" && (ev.cardId === e.cardId || ev.target === e.cardId));
      if (atk) {
        const otherId = atk.cardId === e.cardId ? atk.target : atk.cardId;
        from = cardAt(otherId, view, prior);
      }
    }
    entries.push({ kind: "mimic", from, to: { x: e.x, y: e.y } });
  }

  // 3. Shapesnatch in live combat (copies enemy leader ATK on attack, own leader DEF on defense).
  if (!hasShapesnatchAbility) {
    for (const e of events) {
      if (e.type !== "attack") continue;
      if (opOf(e.num ?? -1) === "shapesnatch") {
        const to = cardAt(e.cardId, view, prior);
        if (to) {
          const foeCard = (prior ?? view).cards.find((c) => c.id === e.target);
          const from = foeCard ? leaderAt(foeCard.owner, view, prior) : enemyLeaderOf(e.seat, view, prior);
          entries.push({ kind: "mimic", from, to });
        }
      }
      if (opOf(e.targetNum ?? -1) === "shapesnatch") {
        const defCard = (prior ?? view).cards.find((c) => c.id === e.target);
        const to = defCard ? { x: defCard.x, y: defCard.y } : { x: e.x, y: e.y };
        const from = defCard ? leaderAt(defCard.owner, view, prior) : null;
        entries.push({ kind: "mimic", from, to });
      }
    }
  }

  if (!entries.length) return null;
  const reduced = Boolean(reducedMotion());
  const hasMimic = entries.some((x) => x.kind === "mimic");
  const hasHatch = entries.some((x) => x.kind === "hatch");
  const end = reduced
    ? Math.max(hasMimic ? MIMIC_REDUCED_END : 0, hasHatch ? HATCH_REDUCED_END : 0)
    : Math.max(hasMimic ? MIMIC_END : 0, hasHatch ? HATCH_END : 0);

  return { key, entries, end, reduced };
}

function MimicVisual({ item, liftAt, clock, reduced }: {
  item: MimicItem;
  liftAt: (x: number, y: number) => number;
  clock: { current: number };
  reduced: boolean;
}) {
  const tex = useMemo(() => liquidTexture(), []);
  const srcRing = useRef<Mesh>(null);
  const beamLine = useRef<Mesh>(null);
  const beads = useRef<(Mesh | null)[]>([]);
  const sheen = useRef<Mesh>(null);
  const flash = useRef<Mesh>(null);
  const rings = useRef<(Mesh | null)[]>([]);

  const hasBeam = Boolean(item.from && (item.from.x !== item.to.x || item.from.y !== item.to.y));
  const from = item.from ?? item.to;
  const liftFrom = liftAt(from.x, from.y) + 0.2;
  const liftTo = liftAt(item.to.x, item.to.y) + 0.14;

  const dx = item.to.x - from.x;
  const dy = item.to.y - from.y;
  const length = Math.hypot(dx, dy) || 1;
  const angle = Math.atan2(dy, dx);
  const nx = -dy / length;
  const ny = dx / length;

  useFrame(() => {
    const t = clock.current;

    if (reduced) {
      const k = clamp01(t / MIMIC_REDUCED_END);
      const env = Math.sin(k * Math.PI);
      if (beamLine.current) {
        beamLine.current.visible = hasBeam && env > 0.01;
        (beamLine.current.material as MeshBasicMaterial).opacity = 0.55 * env;
      }
      if (sheen.current) {
        sheen.current.visible = env > 0.01;
        sheen.current.scale.set(0.76, 1.06, 1);
        (sheen.current.material as MeshBasicMaterial).opacity = 0.72 * env;
      }
      return;
    }

    // Source shimmer ring as the reflection is drawn off the copied card.
    if (srcRing.current) {
      const sk = clamp01(t / 0.5);
      srcRing.current.visible = hasBeam && sk < 1;
      srcRing.current.scale.setScalar(0.55 + 0.7 * easeOut(sk));
      (srcRing.current.material as MeshBasicMaterial).opacity = 0.75 * Math.sin(sk * Math.PI);
    }

    // Soft silver-cyan beam ribbon linking source and copier.
    if (beamLine.current) {
      const bk = clamp01(t / (STREAM + TRAVEL));
      beamLine.current.visible = hasBeam && bk < 1;
      const pulse = 0.82 + 0.18 * Math.sin(t * 28);
      beamLine.current.scale.set(length, 0.14 * Math.sin(bk * Math.PI) * pulse, 1);
      (beamLine.current.material as MeshBasicMaterial).opacity = 0.45 * Math.sin(bk * Math.PI);
    }

    // Mirror-shimmer beads arcing from copied monster to copier.
    beads.current.forEach((bead, i) => {
      if (!bead) return;
      if (!hasBeam) {
        bead.visible = false;
        return;
      }
      const start = (i / BEADS) * STREAM;
      const k = clamp01((t - start) / TRAVEL);
      bead.visible = t >= start && k < 1;
      const sway = 0.1 * Math.sin(k * Math.PI * 2 + i * 0.85) * Math.sin(k * Math.PI);
      bead.position.set(
        from.x + dx * k + nx * sway,
        from.y + dy * k + ny * sway,
        liftFrom + (liftTo - liftFrom) * k + ARC * 4 * k * (1 - k),
      );
      const r = (i % 3 === 0 ? 0.08 : 0.052) * (0.75 + 0.55 * Math.sin(k * Math.PI));
      bead.scale.setScalar(r);
      (bead.material as MeshBasicMaterial).opacity = 0.92 * Math.min(1, (1 - k) * 4);
    });

    // Liquid ripple over the copier's surface once the first shimmer lands.
    const rippleAt = hasBeam ? TRAVEL * 0.8 : 0;
    const rt = t - rippleAt;
    const rippleDur = STREAM + RIPPLE_HOLD;
    const rk = clamp01(rt / rippleDur);

    if (sheen.current) {
      sheen.current.visible = rt >= 0 && rk < 1;
      const waveX = 1 + 0.08 * Math.sin(rt * 20);
      const waveY = 1 + 0.08 * Math.cos(rt * 17);
      sheen.current.scale.set(0.78 * waveX, 1.08 * waveY, 1);
      sheen.current.rotation.z = Math.sin(rt * 7) * 0.06;
      (sheen.current.material as MeshBasicMaterial).opacity = 0.82 * Math.sin(rk * Math.PI);
    }

    if (flash.current) {
      const fk = clamp01((rt - 0.12) / 0.42);
      flash.current.visible = rt >= 0.12 && fk < 1;
      flash.current.scale.set(0.84 + 0.3 * easeOut(fk), 1.14 + 0.3 * easeOut(fk), 1);
      (flash.current.material as MeshBasicMaterial).opacity = 0.65 * Math.sin(fk * Math.PI);
    }

    rings.current.forEach((ring, i) => {
      if (!ring) return;
      const k = clamp01((rt - i * 0.17) / 0.58);
      ring.visible = rt >= i * 0.17 && k < 1;
      ring.scale.setScalar(0.32 + 1.12 * easeOut(k));
      (ring.material as MeshBasicMaterial).opacity = 0.85 * (1 - easeIn(k));
    });
  });

  return (
    <>
      {hasBeam && (
        <>
          <mesh
            ref={srcRing}
            geometry={RING}
            position={[from.x, from.y, liftFrom]}
            visible={false}
            raycast={() => null}
            renderOrder={11}
          >
            <meshBasicMaterial color="#b8f4ff" transparent opacity={0} depthWrite={false} blending={AdditiveBlending} toneMapped={false} />
          </mesh>
          <mesh
            ref={beamLine}
            geometry={PLANE}
            position={[(from.x + item.to.x) / 2, (from.y + item.to.y) / 2, (liftFrom + liftTo) / 2 + 0.18]}
            rotation={[0, 0, angle]}
            scale={[length, 0.12, 1]}
            visible={false}
            raycast={() => null}
            renderOrder={11}
          >
            <meshBasicMaterial color="#8ae8ff" transparent opacity={0} depthWrite={false} blending={AdditiveBlending} toneMapped={false} />
          </mesh>
          {Array.from({ length: BEADS }, (_, i) => (
            <mesh
              key={i}
              ref={(m) => { beads.current[i] = m; }}
              geometry={BEAD}
              visible={false}
              raycast={() => null}
              renderOrder={13}
            >
              <meshBasicMaterial
                color={i % 3 === 0 ? "#ffffff" : i % 3 === 1 ? "#8cf0ff" : "#c5b3ff"}
                transparent
                opacity={0}
                depthWrite={false}
                blending={AdditiveBlending}
                toneMapped={false}
              />
            </mesh>
          ))}
        </>
      )}

      <group position={[item.to.x, item.to.y, liftTo]}>
        <mesh ref={sheen} geometry={PLANE} position={[0, 0, 0.03]} visible={false} raycast={() => null} renderOrder={12}>
          <meshBasicMaterial map={tex} color="#dff8ff" transparent opacity={0} depthWrite={false} blending={AdditiveBlending} toneMapped={false} />
        </mesh>
        <mesh ref={flash} geometry={PLANE} position={[0, 0, 0.05]} visible={false} raycast={() => null} renderOrder={13}>
          <meshBasicMaterial color="#ffffff" transparent opacity={0} depthWrite={false} blending={AdditiveBlending} toneMapped={false} />
        </mesh>
        {[0, 1, 2].map((i) => (
          <mesh
            key={i}
            ref={(m) => { rings.current[i] = m; }}
            geometry={RING}
            position={[0, 0, 0.02 + i * 0.015]}
            visible={false}
            raycast={() => null}
            renderOrder={11}
          >
            <meshBasicMaterial
              color={i === 1 ? "#d4bfff" : "#96f2ff"}
              transparent
              opacity={0}
              depthWrite={false}
              blending={AdditiveBlending}
              toneMapped={false}
            />
          </mesh>
        ))}
      </group>
    </>
  );
}

function HatchVisual({ item, lift, clock, reduced }: {
  item: HatchItem;
  lift: number;
  clock: { current: number };
  reduced: boolean;
}) {
  const tex = useMemo(() => crackTexture(), []);
  const crack = useRef<Mesh>(null);
  const flash = useRef<Mesh>(null);
  const rings = useRef<(Mesh | null)[]>([]);
  const shards = useRef<(Mesh | null)[]>([]);

  const shardDirs = useMemo(
    () =>
      Array.from({ length: SHARDS }, (_, i) => {
        const a = (i / SHARDS) * Math.PI * 2 + (i % 2 === 0 ? 0.14 : -0.1);
        const speed = 0.55 + (i % 3) * 0.22;
        const height = 0.45 + (i % 4) * 0.16;
        const spin = (i % 2 === 0 ? 1 : -1) * (5 + (i % 3) * 3);
        return { dx: Math.cos(a) * speed, dy: Math.sin(a) * speed, height, spin, size: 0.75 + (i % 3) * 0.25 };
      }),
    [],
  );

  useFrame(() => {
    const t = clock.current;

    if (reduced) {
      const k = clamp01(t / HATCH_REDUCED_END);
      const env = Math.sin(k * Math.PI);
      if (crack.current) {
        crack.current.visible = env > 0.01;
        crack.current.scale.set(0.8, 1.05, 1);
        (crack.current.material as MeshBasicMaterial).opacity = 0.85 * env;
      }
      if (flash.current) {
        const fk = clamp01((t - 0.28) / 0.45);
        flash.current.visible = t >= 0.28 && fk < 1;
        flash.current.scale.setScalar(0.95);
        (flash.current.material as MeshBasicMaterial).opacity = 0.7 * Math.sin(fk * Math.PI);
      }
      return;
    }

    // Phase 1: jagged cracks spread and glow across the egg.
    if (crack.current) {
      const ck = clamp01(t / CRACK_DUR);
      const fadeOut = 1 - clamp01((t - CRACK_DUR) / 0.18);
      crack.current.visible = fadeOut > 0;
      const shake = ck < 1 ? Math.sin(t * 62) * 0.025 * ck : 0;
      crack.current.position.set(shake, -shake * 0.6, 0.04);
      const grow = 0.65 + 0.38 * easeOut(ck);
      crack.current.scale.set(0.76 * grow, 1.04 * grow, 1);
      (crack.current.material as MeshBasicMaterial).opacity = easeOut(ck) * fadeOut;
    }

    // Phase 2: bright hatch flash, shockwave rings, and flying shell shards.
    const bt = t - CRACK_DUR;
    if (flash.current) {
      const fk = clamp01(bt / 0.45);
      flash.current.visible = bt >= 0 && fk < 1;
      const s = 0.75 + 0.75 * easeOut(fk);
      flash.current.scale.set(s, s * 1.15, 1);
      (flash.current.material as MeshBasicMaterial).opacity = 0.95 * (1 - easeIn(fk));
    }

    rings.current.forEach((ring, i) => {
      if (!ring) return;
      const k = clamp01((bt - i * 0.12) / 0.62);
      ring.visible = bt >= i * 0.12 && k < 1;
      ring.scale.setScalar(0.25 + 1.35 * easeOut(k));
      (ring.material as MeshBasicMaterial).opacity = 0.85 * (1 - easeIn(k));
    });

    shards.current.forEach((shard, i) => {
      if (!shard) return;
      const k = clamp01(bt / BURST_DUR);
      shard.visible = bt >= 0 && k < 1;
      const d = shardDirs[i];
      const spread = easeOut(k);
      shard.position.set(
        d.dx * spread,
        d.dy * spread,
        0.06 + d.height * 4 * k * (1 - k * 0.85),
      );
      shard.rotation.set(k * d.spin * 0.6, k * d.spin * 0.4, k * d.spin);
      shard.scale.setScalar(d.size * (1 - k * 0.45));
      (shard.material as MeshBasicMaterial).opacity = 0.95 * (1 - easeIn(k));
    });
  });

  return (
    <group position={[item.at.x, item.at.y, lift + 0.14]}>
      <mesh ref={crack} geometry={PLANE} visible={false} raycast={() => null} renderOrder={12}>
        <meshBasicMaterial map={tex} color="#fff7d6" transparent opacity={0} depthWrite={false} blending={AdditiveBlending} toneMapped={false} />
      </mesh>
      <mesh ref={flash} geometry={PLANE} position={[0, 0, 0.06]} visible={false} raycast={() => null} renderOrder={13}>
        <meshBasicMaterial color="#fffbe0" transparent opacity={0} depthWrite={false} blending={AdditiveBlending} toneMapped={false} />
      </mesh>
      {[0, 1].map((i) => (
        <mesh
          key={i}
          ref={(m) => { rings.current[i] = m; }}
          geometry={RING}
          position={[0, 0, 0.02 + i * 0.02]}
          visible={false}
          raycast={() => null}
          renderOrder={11}
        >
          <meshBasicMaterial color={i === 0 ? "#ffe394" : "#fff7d6"} transparent opacity={0} depthWrite={false} blending={AdditiveBlending} toneMapped={false} />
        </mesh>
      ))}
      {shardDirs.map((_, i) => (
        <mesh
          key={i}
          ref={(m) => { shards.current[i] = m; }}
          geometry={SHARD}
          visible={false}
          raycast={() => null}
          renderOrder={14}
        >
          <meshBasicMaterial
            color={i % 3 === 0 ? "#fff9e6" : i % 3 === 1 ? "#f7e3b5" : "#ffd57a"}
            transparent
            opacity={0}
            depthWrite={false}
            toneMapped={false}
          />
        </mesh>
      ))}
    </group>
  );
}

function MimicryBatch({ batch, liftAt, onDone }: {
  batch: Batch;
  liftAt: (x: number, y: number) => number;
  onDone: () => void;
}) {
  const clock = useRef(0);
  const done = useRef(false);
  const burstPlayed = useRef(false);
  const hasHatch = useMemo(() => batch.entries.some((e) => e.kind === "hatch"), [batch.entries]);
  const hasMimic = useMemo(() => batch.entries.some((e) => e.kind === "mimic"), [batch.entries]);

  useEffect(() => {
    if (hasMimic) playSfx("effect", 0.55);
    if (hasHatch) playSfx("bonk", 0.42);
  }, [hasMimic, hasHatch]);

  useFrame((state, delta) => {
    if (done.current) return;
    clock.current += Math.min(delta, 0.05);
    if (hasHatch && !burstPlayed.current && clock.current >= (batch.reduced ? 0.28 : CRACK_DUR)) {
      burstPlayed.current = true;
      playSfx("powerup", 0.5);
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
      {batch.entries.map((entry, i) =>
        entry.kind === "mimic" ? (
          <MimicVisual key={i} item={entry} liftAt={liftAt} clock={clock} reduced={batch.reduced} />
        ) : (
          <HatchVisual key={i} item={entry} lift={liftAt(entry.at.x, entry.at.y)} clock={clock} reduced={batch.reduced} />
        ),
      )}
    </>
  );
}

/** Mirror-shimmer mimicry beam & liquid ripple, and egg hatch crack-and-burst. */
export default function Mimicry({ liftAt }: EffectProps) {
  const [batches, finish] = useEffectQueue(make);
  return (
    <>
      {batches.map((b) => (
        <MimicryBatch key={b.key} batch={b} liftAt={liftAt} onDone={() => finish(b.key)} />
      ))}
    </>
  );
}
