import { useEffect, useMemo, useRef, useState } from "react";
import { useFrame } from "@react-three/fiber";
import {
  AdditiveBlending, CanvasTexture, DoubleSide, Mesh, MeshBasicMaterial,
  PlaneGeometry, RingGeometry, SRGBColorSpace,
} from "three";
import { catalogCard } from "@/game/catalog";
import { playSfxAlone } from "@/game/sfx";
import { holdFlash } from "@/stores/activationStore";
import { useGameStore } from "@/stores/gameStore";
import type { GameEvent } from "@/net/protocol";

/*
 * Spellbinding Circle (#801) & all spellbind effects (#802 Shadow Spell,
 * #795 Paralyzing Potion, #683 Dragon Capture Jar, #684 Time Seal, Gorgon's Eye,
 * Royal Decree trap seal, Dryad, etc. — excluding #715 Swords of Revealing Light,
 * which has its own radiant swords show):
 * Concentric glowing magenta/violet arcane hexagram rings slam down from above
 * onto each spellbound card while six vertical binding chain-pillars constrict
 * inward around it, playing paralyzepotion.wav + effect.wav on frame lock and
 * pulsing into the tile before releasing holdFlash().
 */

const PLANE = new PlaneGeometry(1, 1);
const COLLAR_RING = new RingGeometry(0.33, 0.42, 36);
const PULSE_RING = new RingGeometry(0.36, 0.48, 42);

const STAGGER = 0.09; // between targets when multiple cards are spellbound at once
const SLAM = 0.24;    // hexagram descent from overhead to lock
const HOLD = 0.72;    // constricting pulse on the bound card
const FADE = 0.36;    // settle into the persistent purple spellbound square

const clamp01 = (t: number) => Math.min(1, Math.max(0, t));
const easeOut = (t: number) => 1 - Math.pow(1 - t, 3);
const easeInQuad = (t: number) => t * t;
const reducedMotion = () =>
  typeof window !== "undefined" && window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;

interface BoundTarget {
  x: number;
  y: number;
  appear: number;
  lock: number;
  permanent: boolean;
}

interface BindingShow {
  key: string;
  targets: BoundTarget[];
  firstLock: number;
  end: number;
}

// --- procedural arcane hexagram & chain textures (cached once) -----------------------

let cachedHexagram: CanvasTexture | null = null;
/** Concentric glowing magenta/violet arcane hexagram seal (inspired by #801 Spellbinding Circle). */
function hexagramTexture(): CanvasTexture {
  if (cachedHexagram) return cachedHexagram;
  const c = document.createElement("canvas");
  c.width = 512;
  c.height = 512;
  const ctx = c.getContext("2d")!;
  ctx.clearRect(0, 0, 512, 512);

  // Soft arcane magenta-violet aura
  const halo = ctx.createRadialGradient(256, 256, 24, 256, 256, 248);
  halo.addColorStop(0, "rgba(195, 90, 255, 0.28)");
  halo.addColorStop(0.68, "rgba(235, 70, 215, 0.34)");
  halo.addColorStop(0.92, "rgba(145, 40, 255, 0.18)");
  halo.addColorStop(1, "rgba(120, 20, 220, 0)");
  ctx.fillStyle = halo;
  ctx.fillRect(0, 0, 512, 512);

  ctx.save();
  ctx.translate(256, 256);

  // Outer double rune ring
  ctx.strokeStyle = "#ffd6ff";
  ctx.lineWidth = 6;
  ctx.beginPath();
  ctx.arc(0, 0, 224, 0, Math.PI * 2);
  ctx.stroke();

  ctx.strokeStyle = "#e066ff";
  ctx.lineWidth = 4;
  ctx.beginPath();
  ctx.arc(0, 0, 198, 0, Math.PI * 2);
  ctx.stroke();

  // 12 radial arcane rune ticks between the outer rings
  ctx.strokeStyle = "#ffb8ff";
  ctx.lineWidth = 3.5;
  for (let i = 0; i < 12; i++) {
    const a = (i * Math.PI * 2) / 12;
    ctx.beginPath();
    ctx.moveTo(Math.cos(a) * 198, Math.sin(a) * 198);
    ctx.lineTo(Math.cos(a) * 224, Math.sin(a) * 224);
    ctx.stroke();
  }

  // Inscribed 6-pointed hexagram (two interlocked equilateral triangles)
  for (let t = 0; t < 2; t++) {
    ctx.strokeStyle = t === 0 ? "#ffffff" : "#f08aff";
    ctx.lineWidth = t === 0 ? 5.5 : 4.5;
    ctx.beginPath();
    for (let i = 0; i < 3; i++) {
      const a = t * Math.PI + (i * Math.PI * 2) / 3 - Math.PI / 2;
      const x = Math.cos(a) * 196;
      const y = Math.sin(a) * 196;
      if (i === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    }
    ctx.closePath();
    ctx.stroke();
  }

  // Vertex sigil nodes on all 6 points
  for (let i = 0; i < 6; i++) {
    const a = (i * Math.PI) / 3 - Math.PI / 2;
    const vx = Math.cos(a) * 196;
    const vy = Math.sin(a) * 196;
    ctx.fillStyle = "#ffffff";
    ctx.beginPath();
    ctx.arc(vx, vy, 9, 0, Math.PI * 2);
    ctx.fill();
  }

  // Inner concentric binding circle
  ctx.strokeStyle = "#d56bff";
  ctx.lineWidth = 4;
  ctx.beginPath();
  ctx.arc(0, 0, 112, 0, Math.PI * 2);
  ctx.stroke();

  ctx.restore();

  const tex = new CanvasTexture(c);
  tex.colorSpace = SRGBColorSpace;
  cachedHexagram = tex;
  return tex;
}

let cachedChain: CanvasTexture | null = null;
/** Vertical glowing arcane chain-pillar texture. */
function chainPillarTexture(): CanvasTexture {
  if (cachedChain) return cachedChain;
  const c = document.createElement("canvas");
  c.width = 64;
  c.height = 256;
  const ctx = c.getContext("2d")!;
  ctx.clearRect(0, 0, 64, 256);

  // Soft vertical beam core
  const beam = ctx.createLinearGradient(0, 0, 64, 0);
  beam.addColorStop(0, "rgba(180, 50, 255, 0)");
  beam.addColorStop(0.5, "rgba(235, 130, 255, 0.52)");
  beam.addColorStop(1, "rgba(180, 50, 255, 0)");
  ctx.fillStyle = beam;
  ctx.fillRect(0, 12, 64, 232);

  // Interlocking glowing chain links down the pillar
  for (let i = 0; i < 8; i++) {
    const cy = 24 + i * 28;
    ctx.strokeStyle = i % 2 === 0 ? "#ffe0ff" : "#df75ff";
    ctx.lineWidth = 4;
    ctx.beginPath();
    ctx.ellipse(32, cy, i % 2 === 0 ? 11 : 6, 15, 0, 0, Math.PI * 2);
    ctx.stroke();
  }

  // Fade top & bottom cleanly
  const mask = ctx.createLinearGradient(0, 0, 0, 256);
  mask.addColorStop(0, "rgba(0,0,0,0)");
  mask.addColorStop(0.15, "rgba(0,0,0,1)");
  mask.addColorStop(0.92, "rgba(0,0,0,1)");
  mask.addColorStop(1, "rgba(0,0,0,0)");
  ctx.globalCompositeOperation = "destination-in";
  ctx.fillStyle = mask;
  ctx.fillRect(0, 0, 64, 256);
  ctx.globalCompositeOperation = "source-over";

  const tex = new CanvasTexture(c);
  tex.colorSpace = SRGBColorSpace;
  cachedChain = tex;
  return tex;
}

// --- event parser --------------------------------------------------------------------

function bindingOf(events: GameEvent[], key: string): BindingShow | null {
  // Swords of Revealing Light (#715) has its own light-swords animation.
  if (events.some((e) => e.type === "spell" && catalogCard(e.num ?? -1)?.effect?.op === "swords")) {
    return null;
  }

  const bound = events.filter((e) => e.type === "spellbound");
  if (!bound.length) return null;

  const hasCast = events.some((e) => e.type === "spell" || e.type === "trap");
  const baseAppear = hasCast ? 0.34 : 0.10;
  const fast = reducedMotion();
  const slamDur = fast ? 0.08 : SLAM;

  const seen = new Set<string>();
  const targets: BoundTarget[] = [];
  for (const e of bound) {
    const coord = `${e.x},${e.y}`;
    if (seen.has(coord)) continue;
    seen.add(coord);
    const appear = baseAppear + (fast ? 0 : targets.length * STAGGER);
    targets.push({
      x: e.x,
      y: e.y,
      appear,
      lock: appear + slamDur,
      permanent: (e.amount ?? 0) < 0,
    });
  }

  const lastLock = targets[targets.length - 1].lock;
  return {
    key,
    targets,
    firstLock: targets[0].lock,
    end: lastLock + HOLD + FADE + 0.06,
  };
}

// --- 3D sub-components ---------------------------------------------------------------

const PILLAR_ANGLES = [0, 1, 2, 3, 4, 5].map((i) => (i * Math.PI) / 3);

function BoundCircleTile({ target, lift, clock }: {
  target: BoundTarget; lift: number; clock: { current: number };
}) {
  const outerHex = useRef<Mesh>(null);
  const upperHex = useRef<Mesh>(null);
  const collar = useRef<Mesh>(null);
  const shock = useRef<Mesh>(null);
  const pillarRefs = useRef<(Mesh | null)[]>([]);

  const hexTex = useMemo(() => hexagramTexture(), []);
  const chainTex = useMemo(() => chainPillarTexture(), []);
  const fast = reducedMotion();

  useFrame(() => {
    const now = clock.current;
    const slamDur = fast ? 0.08 : SLAM;
    const t = now - target.appear;
    const total = slamDur + HOLD + FADE;
    const on = t >= 0 && t < total;

    const afterLock = now - target.lock;
    const fadeOut = 1 - clamp01((afterLock - HOLD) / FADE);
    const pulse = 0.85 + 0.15 * Math.sin(Math.max(0, afterLock) * 14);

    // Primary hexagram slamming down from z = 1.45 onto the card square
    if (outerHex.current) {
      outerHex.current.visible = on;
      if (on) {
        const dropK = clamp01(t / slamDur);
        const z = 0.04 + (1 - easeInQuad(dropK)) * 1.4;
        const constrict = afterLock >= 0 ? 1.18 - 0.14 * easeOut(clamp01(afterLock / 0.28)) : 1.38 - 0.2 * dropK;
        outerHex.current.position.z = z;
        outerHex.current.rotation.z = t * 1.65;
        outerHex.current.scale.setScalar(constrict);
        (outerHex.current.material as MeshBasicMaterial).opacity =
          0.95 * clamp01(t / 0.08) * pulse * fadeOut;
      }
    }

    // Counter-rotating upper arcane ring hovering mid-pillar then settling down
    if (upperHex.current) {
      upperHex.current.visible = on && !fast;
      if (on && !fast) {
        const dropK = clamp01(t / slamDur);
        const settleK = clamp01(Math.max(0, afterLock) / (HOLD + FADE));
        upperHex.current.position.z = 0.36 + (1 - easeInQuad(dropK)) * 1.05 - 0.22 * settleK;
        upperHex.current.rotation.z = -t * 2.3;
        upperHex.current.scale.setScalar(0.86 - 0.12 * settleK);
        (upperHex.current.material as MeshBasicMaterial).opacity =
          0.72 * clamp01(t / 0.1) * pulse * fadeOut;
      }
    }

    // Constricting magenta-violet collar ring locking around the monster
    if (collar.current) {
      const ck = clamp01(afterLock / (HOLD + FADE));
      collar.current.visible = afterLock >= 0 && ck < 1;
      if (afterLock >= 0 && ck < 1) {
        const squeeze = 1.25 - 0.36 * easeOut(clamp01(afterLock / 0.26));
        collar.current.scale.setScalar(squeeze);
        (collar.current.material as MeshBasicMaterial).opacity = 0.9 * pulse * fadeOut;
      }
    }

    // Ground lock shockwave ring
    if (shock.current) {
      const sk = clamp01(afterLock / 0.44);
      shock.current.visible = afterLock >= 0 && sk < 1;
      shock.current.scale.setScalar(0.42 + 1.55 * easeOut(sk));
      (shock.current.material as MeshBasicMaterial).opacity = 0.92 * (1 - sk);
    }

    // 6 vertical arcane chain pillars constricting radially inward around the card
    PILLAR_ANGLES.forEach((a, i) => {
      const mesh = pillarRefs.current[i];
      if (!mesh) return;
      mesh.visible = on;
      if (!on) return;
      const squeezeK = afterLock >= 0 ? easeOut(clamp01(afterLock / 0.3)) : 0;
      const radius = 0.56 - 0.2 * squeezeK;
      const h = 1.28 * easeOut(clamp01(t / (slamDur * 0.9)));
      mesh.position.set(Math.cos(a) * radius, Math.sin(a) * radius, h * 0.46);
      mesh.scale.set(0.22, h, 1);
      (mesh.material as MeshBasicMaterial).opacity = 0.88 * clamp01(t / 0.08) * pulse * fadeOut;
    });
  });

  const tintPrimary = target.permanent ? "#c96bff" : "#f06eff";
  const tintChain = target.permanent ? "#b57aff" : "#ff94f8";

  return (
    <group position={[target.x, target.y, lift + 0.14]}>
      <mesh ref={outerHex} geometry={PLANE} visible={false} raycast={() => null} renderOrder={11}>
        <meshBasicMaterial map={hexTex} color={tintPrimary} transparent opacity={0} depthWrite={false} blending={AdditiveBlending} side={DoubleSide} toneMapped={false} />
      </mesh>
      <mesh ref={upperHex} geometry={PLANE} visible={false} raycast={() => null} renderOrder={12}>
        <meshBasicMaterial map={hexTex} color="#ffd1ff" transparent opacity={0} depthWrite={false} blending={AdditiveBlending} side={DoubleSide} toneMapped={false} />
      </mesh>
      <mesh ref={collar} geometry={COLLAR_RING} position={[0, 0, 0.22]} visible={false} raycast={() => null} renderOrder={13}>
        <meshBasicMaterial color="#ffe3ff" transparent opacity={0} depthWrite={false} blending={AdditiveBlending} side={DoubleSide} toneMapped={false} />
      </mesh>
      <mesh ref={shock} geometry={PULSE_RING} position={[0, 0, 0.02]} visible={false} raycast={() => null} renderOrder={10}>
        <meshBasicMaterial color={tintPrimary} transparent opacity={0} depthWrite={false} blending={AdditiveBlending} side={DoubleSide} toneMapped={false} />
      </mesh>

      {PILLAR_ANGLES.map((a, i) => (
        <mesh
          key={i}
          ref={(m) => { pillarRefs.current[i] = m; }}
          geometry={PLANE}
          rotation={[Math.PI / 2, a + Math.PI / 2, 0]}
          visible={false}
          raycast={() => null}
          renderOrder={13}
        >
          <meshBasicMaterial map={chainTex} color={tintChain} transparent opacity={0} depthWrite={false} blending={AdditiveBlending} side={DoubleSide} toneMapped={false} />
        </mesh>
      ))}
    </group>
  );
}

function BindingEffect({ show, liftAt, onDone }: {
  show: BindingShow; liftAt: (x: number, y: number) => number; onDone: () => void;
}) {
  const clock = useRef(0);
  const done = useRef(false);
  const soundPlayed = useRef(false);
  const sky = useRef<Mesh>(null);

  useFrame((state, delta) => {
    if (done.current) return;
    clock.current += Math.min(delta, 0.05);
    const t = clock.current;

    // Frame-synced paralyzepotion.wav + effect.wav right as the arcane circle slams & locks
    if (!soundPlayed.current && t >= show.firstLock) {
      soundPlayed.current = true;
      playSfxAlone("bind", 0.55);
      playSfxAlone("effect", 0.36);
    }

    if (sky.current) {
      const lt = t - show.firstLock;
      const k = lt < 0 ? 0 : lt < 0.1 ? lt / 0.1 : Math.max(0, 1 - (lt - 0.1) / 0.75);
      (sky.current.material as MeshBasicMaterial).opacity = 0.14 * k;
    }

    if (t >= show.end) {
      done.current = true;
      onDone();
      return;
    }
    state.invalidate();
  });

  return (
    <>
      <mesh ref={sky} geometry={PLANE} scale={[44, 44, 1]} position={[0, 0, 0.6]} raycast={() => null}>
        <meshBasicMaterial color="#d25cff" transparent opacity={0} depthWrite={false} blending={AdditiveBlending} toneMapped={false} />
      </mesh>
      {show.targets.map((target) => (
        <BoundCircleTile
          key={`${target.x},${target.y}`}
          target={target}
          lift={liftAt(target.x, target.y)}
          clock={clock}
        />
      ))}
    </>
  );
}

/** Arcane hexagram rings and constricting chain pillars whenever Spellbinding Circle (or another bind effect) resolves. */
export default function Spellbinding({ liftAt }: { liftAt: (x: number, y: number) => number }) {
  const [shows, setShows] = useState<BindingShow[]>([]);
  const holds = useRef(new Map<string, () => void>());

  useEffect(() => {
    const live = holds.current;
    const stop = useGameStore.subscribe((state, previous) => {
      if (state.eventSeq === previous.eventSeq || !state.view) return;
      const show = bindingOf(state.lastEvents, `${state.eventSeq}`);
      if (!show) return;
      live.set(show.key, holdFlash());
      setShows((current) => [...current, show]);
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
    setShows((current) => current.filter((s) => s.key !== key));
  };

  return (
    <>
      {shows.map((show) => (
        <BindingEffect key={show.key} show={show} liftAt={liftAt} onDone={() => finish(show.key)} />
      ))}
    </>
  );
}
