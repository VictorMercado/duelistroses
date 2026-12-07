import { useEffect, useMemo, useRef, useState } from "react";
import { useFrame } from "@react-three/fiber";
import {
  AdditiveBlending, CanvasTexture, DoubleSide, Group, Mesh, MeshBasicMaterial,
  PlaneGeometry, RingGeometry, SRGBColorSpace,
} from "three";
import { catalogCard } from "@/game/catalog";
import { playSfxAlone } from "@/game/sfx";
import { holdFlash } from "@/stores/activationStore";
import { useGameStore } from "@/stores/gameStore";
import type { GameEvent } from "@/net/protocol";

/*
 * Swords of Revealing Light (#715, op: "swords"):
 * As enemy cards flip face-up, radiant golden-white light swords descend
 * vertically from the heavens onto every enemy monster's square (forming the
 * iconic trio of sealing blades around each monster), locking into glowing
 * hilt rings and vertical shafts of light that pulse and fade out while
 * holding popups with holdFlash().
 */

const PLANE = new PlaneGeometry(1, 1);
const HILT_RING = new RingGeometry(0.32, 0.44, 40);
const INNER_RING = new RingGeometry(0.16, 0.23, 6);

// Timeline in seconds (synced with SpellCasts lifting #715 and swordsLight.wav).
const FIRST = 0.38;       // swordsLight.wav starts; first trio begins descending
const TILE_STAGGER = 0.1; // delay between one monster tile and the next
const BLADE_GAP = 0.055;  // stagger among the 3 swords of a single tile's cage
const FALL = 0.24;        // vertical drop time from sky to tile lock
const HOLD = 0.85;        // pulsing radiant seal after locking
const FADE = 0.48;        // graceful dissolve
const SKY_Z = 4.1;        // starting height of descending blades
const SWORD_H = 1.62;
const SWORD_W = 0.42;

const clamp01 = (t: number) => Math.min(1, Math.max(0, t));
const easeOut = (t: number) => 1 - Math.pow(1 - t, 3);
const easeInQuad = (t: number) => t * t;
const reducedMotion = () =>
  typeof window !== "undefined" && window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;

interface TargetTile {
  x: number;
  y: number;
  start: number; // when the first sword on this tile begins descending
  lock: number;  // when the first sword locks into the ground
}

interface SwordsShow {
  key: string;
  origin: { x: number; y: number };
  targets: TargetTile[];
  end: number;
}

// --- procedural textures (cached once) ------------------------------------------------

let cachedSword: CanvasTexture | null = null;
/** Vertical radiant sword silhouette: tip at bottom (v=0) so it pierces downward into the tile. */
function swordTexture(): CanvasTexture {
  if (cachedSword) return cachedSword;
  const c = document.createElement("canvas");
  c.width = 128;
  c.height = 512;
  const ctx = c.getContext("2d")!;
  ctx.clearRect(0, 0, c.width, c.height);

  // Outer golden-white aura along the blade
  const aura = ctx.createRadialGradient(64, 250, 6, 64, 250, 230);
  aura.addColorStop(0, "rgba(255, 250, 210, 0.52)");
  aura.addColorStop(0.45, "rgba(255, 218, 105, 0.22)");
  aura.addColorStop(1, "rgba(255, 200, 70, 0)");
  ctx.fillStyle = aura;
  ctx.fillRect(0, 0, c.width, c.height);

  // Pommel (top: y = 26..56)
  ctx.fillStyle = "#fff8d6";
  ctx.beginPath();
  ctx.moveTo(64, 18);
  ctx.lineTo(78, 38);
  ctx.lineTo(64, 54);
  ctx.lineTo(50, 38);
  ctx.closePath();
  ctx.fill();

  // Grip (y = 50..118)
  const gripGrad = ctx.createLinearGradient(54, 50, 74, 118);
  gripGrad.addColorStop(0, "#ffe484");
  gripGrad.addColorStop(0.5, "#ffffff");
  gripGrad.addColorStop(1, "#ffd25a");
  ctx.fillStyle = gripGrad;
  ctx.fillRect(57, 50, 14, 68);

  // Ornate winged crossguard (y = 112..142)
  const guardGrad = ctx.createLinearGradient(14, 124, 114, 124);
  guardGrad.addColorStop(0, "rgba(255, 215, 90, 0.2)");
  guardGrad.addColorStop(0.2, "#ffd86b");
  guardGrad.addColorStop(0.5, "#ffffff");
  guardGrad.addColorStop(0.8, "#ffd86b");
  guardGrad.addColorStop(1, "rgba(255, 215, 90, 0.2)");
  ctx.fillStyle = guardGrad;
  ctx.beginPath();
  ctx.moveTo(64, 108);
  ctx.lineTo(116, 118);
  ctx.lineTo(102, 134);
  ctx.lineTo(64, 142);
  ctx.lineTo(26, 134);
  ctx.lineTo(12, 118);
  ctx.closePath();
  ctx.fill();

  // Tapered radiant blade (y = 136..498, sharp point at bottom y = 500)
  const bladeGrad = ctx.createLinearGradient(0, 136, 0, 500);
  bladeGrad.addColorStop(0, "#fffdf2");
  bladeGrad.addColorStop(0.55, "#fff6c4");
  bladeGrad.addColorStop(0.88, "#ffe07d");
  bladeGrad.addColorStop(1, "#ffffff");
  ctx.fillStyle = bladeGrad;
  ctx.beginPath();
  ctx.moveTo(47, 136);
  ctx.lineTo(81, 136);
  ctx.lineTo(74, 415);
  ctx.lineTo(64, 500);
  ctx.lineTo(54, 415);
  ctx.closePath();
  ctx.fill();

  // Pure white central fuller core
  ctx.strokeStyle = "#ffffff";
  ctx.lineWidth = 5;
  ctx.beginPath();
  ctx.moveTo(64, 130);
  ctx.lineTo(64, 492);
  ctx.stroke();

  const tex = new CanvasTexture(c);
  tex.colorSpace = SRGBColorSpace;
  cachedSword = tex;
  return tex;
}

let cachedShaft: CanvasTexture | null = null;
/** Vertical light shaft fading softly at the sides and top. */
function shaftTexture(): CanvasTexture {
  if (cachedShaft) return cachedShaft;
  const c = document.createElement("canvas");
  c.width = 128;
  c.height = 256;
  const ctx = c.getContext("2d")!;
  ctx.clearRect(0, 0, c.width, c.height);

  for (let y = 0; y < 256; y++) {
    const vy = y / 255; // 0 = top, 1 = ground base
    const vAlpha = Math.pow(vy, 1.35) * (vy > 0.92 ? (1 - vy) / 0.08 : 1);
    const g = ctx.createLinearGradient(0, y, 128, y);
    g.addColorStop(0, "rgba(255, 225, 120, 0)");
    g.addColorStop(0.28, `rgba(255, 232, 138, ${(0.38 * vAlpha).toFixed(3)})`);
    g.addColorStop(0.5, `rgba(255, 252, 230, ${(0.85 * vAlpha).toFixed(3)})`);
    g.addColorStop(0.72, `rgba(255, 232, 138, ${(0.38 * vAlpha).toFixed(3)})`);
    g.addColorStop(1, "rgba(255, 225, 120, 0)");
    ctx.fillStyle = g;
    ctx.fillRect(0, y, 128, 1);
  }

  const tex = new CanvasTexture(c);
  tex.colorSpace = SRGBColorSpace;
  cachedShaft = tex;
  return tex;
}

let cachedSeal: CanvasTexture | null = null;
/** Golden triangular / 6-point light seal under the locked swords. */
function sealTexture(): CanvasTexture {
  if (cachedSeal) return cachedSeal;
  const c = document.createElement("canvas");
  c.width = 256;
  c.height = 256;
  const ctx = c.getContext("2d")!;
  ctx.clearRect(0, 0, 256, 256);

  const glow = ctx.createRadialGradient(128, 128, 14, 128, 128, 122);
  glow.addColorStop(0, "rgba(255, 252, 220, 0.55)");
  glow.addColorStop(0.6, "rgba(255, 214, 96, 0.28)");
  glow.addColorStop(1, "rgba(255, 195, 60, 0)");
  ctx.fillStyle = glow;
  ctx.fillRect(0, 0, 256, 256);

  ctx.save();
  ctx.translate(128, 128);
  ctx.strokeStyle = "rgba(255, 248, 200, 0.92)";
  ctx.lineWidth = 4;
  ctx.beginPath();
  ctx.arc(0, 0, 96, 0, Math.PI * 2);
  ctx.stroke();

  ctx.strokeStyle = "rgba(255, 224, 120, 0.85)";
  ctx.lineWidth = 3;
  for (let rot = 0; rot < 2; rot++) {
    ctx.beginPath();
    for (let i = 0; i < 3; i++) {
      const a = rot * Math.PI + (i * Math.PI * 2) / 3 - Math.PI / 2;
      const x = Math.cos(a) * 92;
      const y = Math.sin(a) * 92;
      if (i === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    }
    ctx.closePath();
    ctx.stroke();
  }
  ctx.restore();

  const tex = new CanvasTexture(c);
  tex.colorSpace = SRGBColorSpace;
  cachedSeal = tex;
  return tex;
}

// --- event parser ---------------------------------------------------------------------

function swordsOf(events: GameEvent[], size: number, key: string): SwordsShow | null {
  const spell = events.find((e) => e.type === "spell" && catalogCard(e.num ?? -1)?.effect?.op === "swords");
  if (!spell) return null;
  if (events.some((e) => e.type === "destroyed" && e.text === "negated" && e.cardId === spell.cardId)) return null;

  const fast = reducedMotion();
  const seen = new Set<string>();
  const coords: { x: number; y: number }[] = [];
  const pushUnique = (x: number, y: number) => {
    const k = `${x},${y}`;
    if (seen.has(k)) return;
    seen.add(k);
    coords.push({ x, y });
  };

  for (const e of events) {
    if (e.type === "spellbound") pushUnique(e.x, e.y);
  }
  if (!coords.length) {
    for (const e of events) {
      if (e.type === "reveal") pushUnique(e.x, e.y);
    }
  }
  if (!coords.length) {
    // Even if the enemy had only spells or an empty field, form a sanctuary triangle near centre.
    const half = Math.floor(size / 2);
    const clampB = (v: number) => Math.max(-half, Math.min(half, v));
    pushUnique(clampB(0), clampB(1));
    pushUnique(clampB(-1), clampB(-1));
    pushUnique(clampB(1), clampB(-1));
  }

  coords.sort(
    (a, b) => Math.hypot(a.x - spell.x, a.y - spell.y) - Math.hypot(b.x - spell.x, b.y - spell.y),
  );

  const targets: TargetTile[] = coords.map((p, i) => {
    const start = FIRST + (fast ? 0 : i * TILE_STAGGER);
    return { x: p.x, y: p.y, start, lock: start + (fast ? 0.08 : FALL) };
  });

  const lastLock = targets[targets.length - 1].lock + (fast ? 0 : BLADE_GAP * 2);
  return {
    key,
    origin: { x: spell.x, y: spell.y },
    targets,
    end: lastLock + HOLD + FADE + 0.08,
  };
}

// --- 3D sub-components ----------------------------------------------------------------

const CAGE_BLADES = [
  { angle: Math.PI / 2, r: 0.31, tilt: -0.11 },
  { angle: Math.PI / 2 + (Math.PI * 2) / 3, r: 0.33, tilt: -0.11 },
  { angle: Math.PI / 2 + (Math.PI * 4) / 3, r: 0.33, tilt: -0.11 },
];

/** Three radiant swords + hilt lock rings + vertical light shaft on one monster square. */
function SwordTile({ tile, lift, clock }: { tile: TargetTile; lift: number; clock: { current: number } }) {
  const bladeGroups = useRef<(Group | null)[]>([]);
  const bladeMatsA = useRef<(MeshBasicMaterial | null)[]>([]);
  const bladeMatsB = useRef<(MeshBasicMaterial | null)[]>([]);
  const hiltRings = useRef<(Mesh | null)[]>([]);
  const sealRef = useRef<Mesh>(null);
  const pulseRingRef = useRef<Mesh>(null);
  const shaftA = useRef<Mesh>(null);
  const shaftB = useRef<Mesh>(null);

  const swordTex = useMemo(() => swordTexture(), []);
  const shaftTex = useMemo(() => shaftTexture(), []);
  const sealTex = useMemo(() => sealTexture(), []);
  const fast = reducedMotion();

  useFrame(() => {
    const now = clock.current;
    const fallDur = fast ? 0.08 : FALL;
    const gap = fast ? 0 : BLADE_GAP;

    CAGE_BLADES.forEach((b, i) => {
      const grp = bladeGroups.current[i];
      const mA = bladeMatsA.current[i];
      const mB = bladeMatsB.current[i];
      const hRing = hiltRings.current[i];
      const bt = now - (tile.start + i * gap);
      const active = bt >= 0 && bt < fallDur + HOLD + FADE;
      if (grp) grp.visible = active;
      if (!active || !grp) {
        if (hRing) hRing.visible = false;
        return;
      }

      const dropK = clamp01(bt / fallDur);
      const zTip = (1 - easeInQuad(dropK)) * SKY_Z;
      // Slight lock jolt when the tip pierces the tile
      const afterLock = Math.max(0, bt - fallDur);
      const settle = afterLock > 0 && afterLock < 0.12 ? Math.sin(afterLock * 75) * 0.035 * (1 - afterLock / 0.12) : 0;
      grp.position.set(
        Math.cos(b.angle) * b.r,
        Math.sin(b.angle) * b.r,
        SWORD_H * 0.46 + zTip + settle,
      );

      const pulse = 0.88 + 0.12 * Math.sin(afterLock * 10 + i * 1.7);
      const fadeOut = 1 - clamp01((afterLock - HOLD) / FADE);
      const op = clamp01(bt / 0.07) * pulse * fadeOut;
      if (mA) mA.opacity = 0.96 * op;
      if (mB) mB.opacity = 0.88 * op;

      if (hRing) {
        const rk = clamp01(afterLock / 0.42);
        hRing.visible = afterLock >= 0 && rk < 1;
        hRing.scale.setScalar(0.32 + 0.95 * easeOut(rk));
        (hRing.material as MeshBasicMaterial).opacity = 0.9 * (1 - rk);
      }
    });

    // Tile-wide hexagonal seal + vertical light shaft once the first sword locks
    const lt = now - tile.lock;
    const sealTotal = HOLD + FADE + gap * 2;
    const sealOn = lt >= 0 && lt < sealTotal;
    const fadeSeal = 1 - clamp01((lt - (HOLD + gap * 2)) / FADE);
    const pulse = 0.82 + 0.18 * Math.sin(lt * 9);

    if (sealRef.current) {
      sealRef.current.visible = sealOn;
      if (sealOn) {
        const inK = easeOut(clamp01(lt / 0.22));
        sealRef.current.rotation.z = lt * 0.55;
        sealRef.current.scale.setScalar(0.75 + 0.38 * inK);
        (sealRef.current.material as MeshBasicMaterial).opacity = 0.85 * inK * pulse * fadeSeal;
      }
    }

    if (pulseRingRef.current) {
      const pk = clamp01(lt / 0.52);
      pulseRingRef.current.visible = lt >= 0 && pk < 1;
      pulseRingRef.current.scale.setScalar(0.45 + 1.65 * easeOut(pk));
      (pulseRingRef.current.material as MeshBasicMaterial).opacity = 0.88 * (1 - pk);
    }

    for (const shaft of [shaftA.current, shaftB.current]) {
      if (!shaft) continue;
      shaft.visible = sealOn;
      if (sealOn) {
        const inK = easeOut(clamp01(lt / 0.18));
        shaft.scale.set(0.92, 2.35 * (0.65 + 0.35 * inK), 1);
        (shaft.material as MeshBasicMaterial).opacity = 0.52 * inK * pulse * fadeSeal;
      }
    }
  });

  return (
    <group position={[tile.x, tile.y, lift + 0.14]}>
      {/* Ground light seal */}
      <mesh ref={sealRef} geometry={PLANE} visible={false} raycast={() => null} renderOrder={9}>
        <meshBasicMaterial map={sealTex} color="#ffe999" transparent opacity={0} depthWrite={false} blending={AdditiveBlending} side={DoubleSide} toneMapped={false} />
      </mesh>
      <mesh ref={pulseRingRef} geometry={HILT_RING} position={[0, 0, 0.02]} visible={false} raycast={() => null} renderOrder={10}>
        <meshBasicMaterial color="#fff7cc" transparent opacity={0} depthWrite={false} blending={AdditiveBlending} side={DoubleSide} toneMapped={false} />
      </mesh>

      {/* Crossed vertical light shafts rising from the tile */}
      <mesh ref={shaftA} geometry={PLANE} position={[0, 0, 1.1]} rotation={[Math.PI / 2, 0, 0]} visible={false} raycast={() => null} renderOrder={11}>
        <meshBasicMaterial map={shaftTex} color="#ffefad" transparent opacity={0} depthWrite={false} blending={AdditiveBlending} side={DoubleSide} toneMapped={false} />
      </mesh>
      <mesh ref={shaftB} geometry={PLANE} position={[0, 0, 1.1]} rotation={[Math.PI / 2, Math.PI / 2, 0]} visible={false} raycast={() => null} renderOrder={11}>
        <meshBasicMaterial map={shaftTex} color="#ffefad" transparent opacity={0} depthWrite={false} blending={AdditiveBlending} side={DoubleSide} toneMapped={false} />
      </mesh>

      {/* Trio of radiant light swords */}
      {CAGE_BLADES.map((b, i) => (
        <group key={i}>
          <mesh
            ref={(m) => { hiltRings.current[i] = m; }}
            geometry={INNER_RING}
            position={[Math.cos(b.angle) * b.r, Math.sin(b.angle) * b.r, 0.03]}
            visible={false}
            raycast={() => null}
            renderOrder={12}
          >
            <meshBasicMaterial color="#fffbe0" transparent opacity={0} depthWrite={false} blending={AdditiveBlending} side={DoubleSide} toneMapped={false} />
          </mesh>
          <group
            ref={(g) => { bladeGroups.current[i] = g; }}
            rotation={[0, 0, b.angle]}
            visible={false}
          >
            <group rotation={[Math.PI / 2, 0, 0]}>
              <group rotation={[0, 0, b.tilt]}>
                <mesh geometry={PLANE} scale={[SWORD_W, SWORD_H, 1]} raycast={() => null} renderOrder={14}>
                  <meshBasicMaterial
                    ref={(m) => { bladeMatsA.current[i] = m; }}
                    map={swordTex}
                    color="#fffdf0"
                    transparent
                    opacity={0}
                    depthWrite={false}
                    blending={AdditiveBlending}
                    side={DoubleSide}
                    toneMapped={false}
                  />
                </mesh>
                <mesh geometry={PLANE} scale={[SWORD_W, SWORD_H, 1]} rotation={[0, Math.PI / 2, 0]} raycast={() => null} renderOrder={14}>
                  <meshBasicMaterial
                    ref={(m) => { bladeMatsB.current[i] = m; }}
                    map={swordTex}
                    color="#ffe694"
                    transparent
                    opacity={0}
                    depthWrite={false}
                    blending={AdditiveBlending}
                    side={DoubleSide}
                    toneMapped={false}
                  />
                </mesh>
              </group>
            </group>
          </group>
        </group>
      ))}
    </group>
  );
}

function SwordsEffect({ show, liftAt, onDone }: {
  show: SwordsShow; liftAt: (x: number, y: number) => number; onDone: () => void;
}) {
  const clock = useRef(0);
  const done = useRef(false);
  const soundPlayed = useRef(false);
  const sky = useRef<Mesh>(null);
  const castRing = useRef<Mesh>(null);
  const originLift = liftAt(show.origin.x, show.origin.y);

  useFrame((state, delta) => {
    if (done.current) return;
    clock.current += Math.min(delta, 0.05);
    const t = clock.current;

    if (!soundPlayed.current && t >= FIRST) {
      soundPlayed.current = true;
      playSfxAlone("swordsLight", 0.58);
    }

    if (castRing.current) {
      const k = clamp01((t - FIRST) / 0.55);
      castRing.current.visible = t >= FIRST && k < 1;
      castRing.current.scale.setScalar(0.5 + 3.8 * easeOut(k));
      (castRing.current.material as MeshBasicMaterial).opacity = 0.78 * (1 - k);
    }

    if (sky.current) {
      const rise = clamp01((t - FIRST) / 0.22);
      const fall = clamp01((t - (show.end - FADE - 0.15)) / (FADE + 0.15));
      (sky.current.material as MeshBasicMaterial).opacity = 0.16 * rise * (1 - fall);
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
      <mesh ref={sky} geometry={PLANE} scale={[40, 40, 1]} position={[0, 0, 0.6]} raycast={() => null}>
        <meshBasicMaterial color="#ffe99e" transparent opacity={0} depthWrite={false} blending={AdditiveBlending} toneMapped={false} />
      </mesh>
      <mesh
        ref={castRing}
        geometry={HILT_RING}
        position={[show.origin.x, show.origin.y, originLift + 0.2]}
        visible={false}
        raycast={() => null}
        renderOrder={11}
      >
        <meshBasicMaterial color="#fff4bd" transparent opacity={0} depthWrite={false} blending={AdditiveBlending} side={DoubleSide} toneMapped={false} />
      </mesh>
      {show.targets.map((tile) => (
        <SwordTile
          key={`${tile.x},${tile.y}`}
          tile={tile}
          lift={liftAt(tile.x, tile.y)}
          clock={clock}
        />
      ))}
    </>
  );
}

/** Radiant light swords descending onto every enemy monster when Swords of Revealing Light resolves. */
export default function SwordsOfRevealingLight({ liftAt }: { liftAt: (x: number, y: number) => number }) {
  const [shows, setShows] = useState<SwordsShow[]>([]);
  const holds = useRef(new Map<string, () => void>());

  useEffect(() => {
    const live = holds.current;
    const stop = useGameStore.subscribe((state, previous) => {
      if (state.eventSeq === previous.eventSeq || !state.view) return;
      const show = swordsOf(state.lastEvents, state.view.size, `${state.eventSeq}`);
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
        <SwordsEffect key={show.key} show={show} liftAt={liftAt} onDone={() => finish(show.key)} />
      ))}
    </>
  );
}
