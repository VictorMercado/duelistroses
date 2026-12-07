import { useEffect, useMemo, useRef, useState } from "react";
import { useFrame } from "@react-three/fiber";
import {
  AdditiveBlending, CanvasTexture, DoubleSide, Mesh, MeshBasicMaterial,
  PlaneGeometry, RingGeometry, SRGBColorSpace,
} from "three";
import { catalogCard } from "@/game/catalog";
import { isDestruction, registerStrikes, type Strike } from "@/game/destruction";
import { playSfxAlone } from "@/game/sfx";
import { holdFlash } from "@/stores/activationStore";
import { useGameStore } from "@/stores/gameStore";
import type { GameEvent } from "@/net/protocol";

/*
 * Heavy Storm (#701, op: "destroySpells"):
 * A dark slate/cyan tempest cloud wash rolls over the entire field while a
 * cyclone funnel gathers on the cast square, then sweeping wind rings and
 * diagonal cyclone streaks radiate across all rings of the board. Every spell
 * and trap on the field stands until the storm wave reaches it, then blasts
 * and tears apart in radial wave order via registerStrikes("heavyStorm", ...).
 */

const PLANE = new PlaneGeometry(1, 1);
const WAVE_RING = new RingGeometry(0.84, 1.0, 56);
const HIT_RING = new RingGeometry(0.32, 0.48, 40);

// Timeline in seconds (synced with SpellCasts lifting #701 and heavyStorm.wav).
const GATHER = 0.36;    // storm clouds darken & heavyStorm.wav wind intake starts
const ERUPT = 0.50;     // radial cyclone waves & diagonal gusts burst across all rings
const SPREAD = 0.085;   // seconds per unit radial distance outward from the caster
const LINGER = 0.62;

const clamp01 = (t: number) => Math.min(1, Math.max(0, t));
const easeOut = (t: number) => 1 - Math.pow(1 - t, 3);
const reducedMotion = () =>
  typeof window !== "undefined" && window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;

interface HitSquare {
  x: number;
  y: number;
  at: number;
}

interface Tempest {
  key: string;
  spellId: number | undefined;
  origin: { x: number; y: number };
  maxReach: number;
  hits: HitSquare[];
  end: number;
}

// --- procedural textures (cached once) ------------------------------------------------

let cachedCyclone: CanvasTexture | null = null;
/** Swirling slate-cyan spiral cyclone ring texture. */
function cycloneTexture(): CanvasTexture {
  if (cachedCyclone) return cachedCyclone;
  const c = document.createElement("canvas");
  c.width = 256;
  c.height = 256;
  const ctx = c.getContext("2d")!;
  ctx.clearRect(0, 0, 256, 256);

  ctx.save();
  ctx.translate(128, 128);
  for (let arm = 0; arm < 6; arm++) {
    const base = (arm * Math.PI * 2) / 6;
    ctx.beginPath();
    for (let s = 0; s <= 44; s++) {
      const k = s / 44;
      const r = 18 + k * 98;
      const a = base + k * 2.35;
      const x = Math.cos(a) * r;
      const y = Math.sin(a) * r;
      if (s === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    }
    ctx.strokeStyle = arm % 2 === 0 ? "rgba(125, 238, 255, 0.72)" : "rgba(215, 250, 255, 0.55)";
    ctx.lineWidth = arm % 2 === 0 ? 8 : 4.5;
    ctx.lineCap = "round";
    ctx.stroke();
  }
  ctx.restore();

  const mask = ctx.createRadialGradient(128, 128, 14, 128, 128, 124);
  mask.addColorStop(0, "rgba(0,0,0,1)");
  mask.addColorStop(0.75, "rgba(0,0,0,0.85)");
  mask.addColorStop(1, "rgba(0,0,0,0)");
  ctx.globalCompositeOperation = "destination-in";
  ctx.fillStyle = mask;
  ctx.fillRect(0, 0, 256, 256);
  ctx.globalCompositeOperation = "source-over";

  const tex = new CanvasTexture(c);
  tex.colorSpace = SRGBColorSpace;
  cachedCyclone = tex;
  return tex;
}

let cachedStreak: CanvasTexture | null = null;
/** Sharp diagonal gale wind-streak texture. */
function streakTexture(): CanvasTexture {
  if (cachedStreak) return cachedStreak;
  const c = document.createElement("canvas");
  c.width = 256;
  c.height = 64;
  const ctx = c.getContext("2d")!;
  ctx.clearRect(0, 0, 256, 64);

  const hGrad = ctx.createLinearGradient(0, 0, 256, 0);
  hGrad.addColorStop(0, "rgba(95, 215, 255, 0)");
  hGrad.addColorStop(0.25, "rgba(120, 230, 255, 0.55)");
  hGrad.addColorStop(0.72, "rgba(235, 252, 255, 0.95)");
  hGrad.addColorStop(1, "rgba(255, 255, 255, 0)");

  for (const [y, h, a] of [[32, 18, 0.85], [16, 8, 0.48], [48, 8, 0.48]] as const) {
    ctx.save();
    ctx.globalAlpha = a;
    ctx.fillStyle = hGrad;
    ctx.beginPath();
    ctx.ellipse(128, y, 122, h * 0.5, 0, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
  }

  const tex = new CanvasTexture(c);
  tex.colorSpace = SRGBColorSpace;
  cachedStreak = tex;
  return tex;
}

// --- event parser ---------------------------------------------------------------------

function stormOf(events: GameEvent[], size: number, key: string): Tempest | null {
  const spell = events.find((e) => e.type === "spell" && catalogCard(e.num ?? -1)?.effect?.op === "destroySpells");
  if (!spell) return null;
  if (events.some((e) => e.type === "destroyed" && e.text === "negated" && e.cardId === spell.cardId)) return null;

  const half = Math.floor(size / 2);
  const spread = reducedMotion() ? 0 : SPREAD;

  let maxReach = 2.5;
  for (const cx of [-half, half]) {
    for (const cy of [-half, half]) {
      maxReach = Math.max(maxReach, Math.hypot(cx - spell.x, cy - spell.y));
    }
  }

  const hits: HitSquare[] = events
    .filter((e) => isDestruction(e) && e.cardId !== spell.cardId)
    .map((e) => {
      const dist = Math.hypot(e.x - spell.x, e.y - spell.y);
      return { x: e.x, y: e.y, at: ERUPT + dist * spread };
    });

  const waveEnd = ERUPT + maxReach * spread + 0.45;
  const lastHit = hits.length ? Math.max(...hits.map((h) => h.at)) : ERUPT + 0.35;
  return {
    key,
    spellId: spell.cardId,
    origin: { x: spell.x, y: spell.y },
    maxReach,
    hits,
    end: Math.max(waveEnd, lastHit + LINGER),
  };
}

// Each spell or trap destroyed by Heavy Storm tears apart as the radial storm front reaches it.
registerStrikes("heavyStorm", (events, view) => {
  const storm = stormOf(events, view.size, "");
  const strikes = new Map<number, Strike>();
  if (!storm) return strikes;
  const spread = reducedMotion() ? 0 : SPREAD;
  for (const e of events) {
    if (!isDestruction(e) || e.cardId == null || e.cardId === storm.spellId) continue;
    const dist = Math.hypot(e.x - storm.origin.x, e.y - storm.origin.y);
    strikes.set(e.cardId, { at: ERUPT + dist * spread });
  }
  return strikes;
});

// --- 3D sub-components ----------------------------------------------------------------

interface GustStreakSpec {
  delay: number;
  dur: number;
  startX: number;
  startY: number;
  travel: number;
  z: number;
  len: number;
  width: number;
  tint: string;
}

const GUST_ANGLE = -Math.PI * 0.23; // sweeping diagonal cyclone slant across the board
const GUST_COS = Math.cos(GUST_ANGLE);
const GUST_SIN = Math.sin(GUST_ANGLE);

function makeStreaks(size: number, count: number): GustStreakSpec[] {
  const span = size * 0.72;
  const tints = ["#8ceeff", "#dffaff", "#64c7ff", "#b8f4ff"];
  const out: GustStreakSpec[] = [];
  for (let i = 0; i < count; i++) {
    const h1 = Math.sin(i * 41.17 + 7.3) * 43758.5453;
    const r1 = h1 - Math.floor(h1);
    const h2 = Math.sin(i * 93.71 + 19.1) * 27183.31;
    const r2 = h2 - Math.floor(h2);
    const perp = (r1 - 0.5) * span * 1.85;
    const back = -span * (0.85 + r2 * 0.55);
    out.push({
      delay: (i / count) * 0.48 + r1 * 0.05,
      dur: 0.36 + r2 * 0.2,
      startX: GUST_COS * back - GUST_SIN * perp,
      startY: GUST_SIN * back + GUST_COS * perp,
      travel: span * (2.0 + r2 * 0.65),
      z: 0.28 + r1 * 0.95,
      len: 1.8 + r2 * 1.7,
      width: 0.28 + r1 * 0.22,
      tint: tints[i % tints.length],
    });
  }
  return out;
}

/** Cyan-white gale burst on each destroyed spell/trap square when the storm front hits it. */
function SpellBlast({ hit, lift, clock }: { hit: HitSquare; lift: number; clock: { current: number } }) {
  const glow = useRef<Mesh>(null);
  const ring = useRef<Mesh>(null);
  const swirl = useRef<Mesh>(null);
  const cycTex = useMemo(() => cycloneTexture(), []);

  useFrame(() => {
    const t = clock.current - hit.at;
    const k = clamp01(t / 0.46);
    const on = t >= 0 && k < 1;

    if (glow.current) {
      glow.current.visible = on;
      (glow.current.material as MeshBasicMaterial).opacity = 0.85 * (1 - k);
    }
    if (ring.current) {
      ring.current.visible = on;
      ring.current.scale.setScalar(0.35 + 1.7 * easeOut(k));
      (ring.current.material as MeshBasicMaterial).opacity = 0.92 * (1 - k);
    }
    if (swirl.current) {
      swirl.current.visible = on;
      swirl.current.rotation.z = -t * 11;
      swirl.current.scale.setScalar(0.65 + 1.15 * easeOut(k));
      (swirl.current.material as MeshBasicMaterial).opacity = 0.78 * (1 - k);
    }
  });

  return (
    <group position={[hit.x, hit.y, lift + 0.16]}>
      <mesh ref={glow} geometry={PLANE} scale={[0.96, 0.96, 1]} visible={false} raycast={() => null} renderOrder={9}>
        <meshBasicMaterial color="#b5f4ff" transparent opacity={0} depthWrite={false} blending={AdditiveBlending} toneMapped={false} />
      </mesh>
      <mesh ref={swirl} geometry={PLANE} position={[0, 0, 0.02]} visible={false} raycast={() => null} renderOrder={10}>
        <meshBasicMaterial map={cycTex} color="#79e8ff" transparent opacity={0} depthWrite={false} blending={AdditiveBlending} side={DoubleSide} toneMapped={false} />
      </mesh>
      <mesh ref={ring} geometry={HIT_RING} position={[0, 0, 0.04]} visible={false} raycast={() => null} renderOrder={11}>
        <meshBasicMaterial color="#ebfcff" transparent opacity={0} depthWrite={false} blending={AdditiveBlending} side={DoubleSide} toneMapped={false} />
      </mesh>
    </group>
  );
}

function StormEffect({ storm, size, liftAt, onDone }: {
  storm: Tempest; size: number; liftAt: (x: number, y: number) => number; onDone: () => void;
}) {
  const clock = useRef(0);
  const done = useRef(false);
  const soundPlayed = useRef(false);

  const slateWash = useRef<Mesh>(null);
  const cyanFlash = useRef<Mesh>(null);
  const eyeVortex = useRef<Mesh>(null);
  const waveRings = useRef<(Mesh | null)[]>([]);
  const cycloneWaves = useRef<(Mesh | null)[]>([]);
  const streakRefs = useRef<(Mesh | null)[]>([]);

  const cycTex = useMemo(() => cycloneTexture(), []);
  const strTex = useMemo(() => streakTexture(), []);
  const streaks = useMemo(() => makeStreaks(size, 18), [size]);
  const originLift = liftAt(storm.origin.x, storm.origin.y);
  const fast = reducedMotion();

  useFrame((state, delta) => {
    if (done.current) return;
    clock.current += Math.min(delta, 0.05);
    const t = clock.current;

    if (!soundPlayed.current && t >= GATHER) {
      soundPlayed.current = true;
      playSfxAlone("heavyStorm", 0.58);
    }

    // Dark slate tempest cloud wash across the whole board + brief lightning-cyan shimmer
    if (slateWash.current) {
      const inK = clamp01((t - GATHER) / 0.2);
      const outK = clamp01((t - (storm.end - 0.48)) / 0.48);
      (slateWash.current.material as MeshBasicMaterial).opacity = 0.42 * inK * (1 - outK);
    }
    if (cyanFlash.current) {
      const et = t - ERUPT;
      const flash = et < 0 ? 0 : et < 0.09 ? et / 0.09 : et < 0.22 ? 0.55 + 0.45 * Math.sin(et * 55) : Math.max(0, 1 - (et - 0.22) / 0.55);
      (cyanFlash.current.material as MeshBasicMaterial).opacity = 0.18 * flash;
    }

    // Eye of the storm spinning over the cast tile
    if (eyeVortex.current) {
      const k = clamp01((t - GATHER) / 0.95);
      eyeVortex.current.visible = t >= GATHER && k < 1;
      eyeVortex.current.rotation.z = -t * 9.5;
      eyeVortex.current.scale.setScalar(0.85 + 2.5 * easeOut(k));
      (eyeVortex.current.material as MeshBasicMaterial).opacity = 0.85 * Math.sin(Math.PI * k);
    }

    // Three staggered concentric wind rings & cyclone spirals sweeping across all rings
    const waveDur = fast ? 0.3 : storm.maxReach * SPREAD + 0.22;
    for (let w = 0; w < 3; w++) {
      const wt = t - (ERUPT + w * 0.13);
      const wk = clamp01(wt / waveDur);
      const on = wt >= 0 && wk < 1;
      const radius = 0.45 + wk * (storm.maxReach + 0.9);
      const fade = wk < 0.12 ? wk / 0.12 : 1 - clamp01((wk - 0.62) / 0.38);

      const rMesh = waveRings.current[w];
      if (rMesh) {
        rMesh.visible = on;
        rMesh.scale.setScalar(radius);
        (rMesh.material as MeshBasicMaterial).opacity = (w === 0 ? 0.85 : 0.55) * fade;
      }
      const cMesh = cycloneWaves.current[w];
      if (cMesh) {
        cMesh.visible = on && !fast;
        cMesh.rotation.z = -t * (6.5 - w * 1.4) + w;
        cMesh.scale.setScalar(radius * 1.95);
        (cMesh.material as MeshBasicMaterial).opacity = (w === 0 ? 0.48 : 0.32) * fade;
      }
    }

    // Diagonal cyclone wind streaks whipping across the entire field
    if (!fast) {
      streaks.forEach((s, i) => {
        const mesh = streakRefs.current[i];
        if (!mesh) return;
        const st = t - (ERUPT + s.delay);
        const sk = clamp01(st / s.dur);
        const on = st >= 0 && sk < 1;
        mesh.visible = on;
        if (!on) return;
        const d = sk * s.travel;
        mesh.position.set(s.startX + GUST_COS * d, s.startY + GUST_SIN * d, s.z);
        mesh.scale.set(s.len * (0.75 + 0.35 * Math.sin(Math.PI * sk)), s.width, 1);
        (mesh.material as MeshBasicMaterial).opacity = 0.82 * Math.sin(Math.PI * sk);
      });
    }

    if (t >= storm.end) {
      done.current = true;
      onDone();
      return;
    }
    state.invalidate();
  });

  return (
    <>
      {/* Dark slate storm shadow + electric cyan sky shimmer */}
      <mesh ref={slateWash} geometry={PLANE} scale={[44, 44, 1]} position={[0, 0, 0.55]} raycast={() => null} renderOrder={7}>
        <meshBasicMaterial color="#0b1f2a" transparent opacity={0} depthWrite={false} toneMapped={false} />
      </mesh>
      <mesh ref={cyanFlash} geometry={PLANE} scale={[44, 44, 1]} position={[0, 0, 0.62]} raycast={() => null} renderOrder={8}>
        <meshBasicMaterial color="#6ce6ff" transparent opacity={0} depthWrite={false} blending={AdditiveBlending} toneMapped={false} />
      </mesh>

      {/* Gathering cyclone funnel on the cast tile */}
      <mesh
        ref={eyeVortex}
        geometry={PLANE}
        position={[storm.origin.x, storm.origin.y, originLift + 0.24]}
        visible={false}
        raycast={() => null}
        renderOrder={11}
      >
        <meshBasicMaterial map={cycTex} color="#9cf2ff" transparent opacity={0} depthWrite={false} blending={AdditiveBlending} side={DoubleSide} toneMapped={false} />
      </mesh>

      {/* Expanding storm rings across every ring of the board */}
      {[0, 1, 2].map((w) => (
        <group key={w} position={[storm.origin.x, storm.origin.y, originLift + 0.2 + w * 0.02]}>
          <mesh ref={(m) => { waveRings.current[w] = m; }} geometry={WAVE_RING} visible={false} raycast={() => null} renderOrder={12}>
            <meshBasicMaterial color={w === 0 ? "#d9fbff" : "#6fdfff"} transparent opacity={0} depthWrite={false} blending={AdditiveBlending} side={DoubleSide} toneMapped={false} />
          </mesh>
          <mesh ref={(m) => { cycloneWaves.current[w] = m; }} geometry={PLANE} visible={false} raycast={() => null} renderOrder={10}>
            <meshBasicMaterial map={cycTex} color="#58d5ff" transparent opacity={0} depthWrite={false} blending={AdditiveBlending} side={DoubleSide} toneMapped={false} />
          </mesh>
        </group>
      ))}

      {/* Diagonal cyclone streaks across the field */}
      {streaks.map((s, i) => (
        <mesh
          key={i}
          ref={(m) => { streakRefs.current[i] = m; }}
          geometry={PLANE}
          rotation={[0, 0, GUST_ANGLE]}
          visible={false}
          raycast={() => null}
          renderOrder={14}
        >
          <meshBasicMaterial map={strTex} color={s.tint} transparent opacity={0} depthWrite={false} blending={AdditiveBlending} side={DoubleSide} toneMapped={false} />
        </mesh>
      ))}

      {/* Individual spell/trap blast flashes */}
      {storm.hits.map((h, i) => (
        <SpellBlast key={`${h.x},${h.y}:${i}`} hit={h} lift={liftAt(h.x, h.y)} clock={clock} />
      ))}
    </>
  );
}

/** Board-wide cyclone tempest whenever Heavy Storm resolves. */
export default function HeavyStorm({ size, liftAt }: { size: number; liftAt: (x: number, y: number) => number }) {
  const [storms, setStorms] = useState<Tempest[]>([]);
  const holds = useRef(new Map<string, () => void>());

  useEffect(() => {
    const live = holds.current;
    const stop = useGameStore.subscribe((state, previous) => {
      if (state.eventSeq === previous.eventSeq || !state.view) return;
      const storm = stormOf(state.lastEvents, state.view.size, `${state.eventSeq}`);
      if (!storm) return;
      live.set(storm.key, holdFlash());
      setStorms((current) => [...current, storm]);
    });
    return () => {
      stop();
      live.forEach((release) => release());
      live.clear();
    };
  }, []);

  const finish = (key: string) => {
    holds.current.get(key)?.();
    holds.current.delete(key);
    setStorms((current) => current.filter((s) => s.key !== key));
  };

  return (
    <>
      {storms.map((storm) => (
        <StormEffect key={storm.key} storm={storm} size={size} liftAt={liftAt} onDone={() => finish(storm.key)} />
      ))}
    </>
  );
}
