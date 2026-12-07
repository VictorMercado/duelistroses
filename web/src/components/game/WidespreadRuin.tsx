import { Suspense, useEffect, useMemo, useRef, useState } from "react";
import { useFrame } from "@react-three/fiber";
import {
  AdditiveBlending, CanvasTexture, DoubleSide, Mesh, MeshBasicMaterial,
  PlaneGeometry, RingGeometry, ShaderMaterial, SRGBColorSpace,
} from "three";
import { ASSET_URL } from "@/const";
import { catalogCard } from "@/game/catalog";
import { loadCardTexture, useColorTexture } from "@/game/cardTextures";
import { isDestruction, registerStrikes, type Strike } from "@/game/destruction";
import { playSfxAlone } from "@/game/sfx";
import { holdFlash } from "@/stores/activationStore";
import { useGameStore } from "@/stores/gameStore";
import type { GameEvent } from "@/net/protocol";

/*
 * Widespread Ruin (#812, op: "trapRuin"):
 * When an enemy monster steps into or attacks inside the trap's 3×3 zone, a
 * red/amber warning rune perimeter flashes across the 3×3 danger area, then
 * detonates in a booming crimson shockwave with erupting PS2 flame plumes
 * (ps2_fire_sheet.png) across all 9 tiles. Caught cards stand until the blast
 * hits their square via registerStrikes("widespreadRuin", ...).
 */

const FIRE_SHEET_URL = `${ASSET_URL}/textures/ps2_fire_sheet.png`;
if (typeof window !== "undefined") void loadCardTexture(FIRE_SHEET_URL);

const PLANE = new PlaneGeometry(1, 1);
const SHOCK_RING = new RingGeometry(0.72, 0.98, 48);
const TILE_RING = new RingGeometry(0.32, 0.46, 36);

// Timeline in seconds (SpellCasts plays trap.wav at t = 0 while lifting #812).
const WARN_START = 0.06;   // 3×3 warning perimeter flashes amber/crimson
const DETONATE = 0.48;     // booming explosion + widespreadRuin.wav + PS2 flames erupt
const RING_DELAY = 0.065;  // radial step delay from center tile to cardinal/corner tiles
const PLUME_DUR = 0.92;    // how long each PS2 fire plume burns and rises
const AFTERGLOW = 0.36;

const clamp01 = (t: number) => Math.min(1, Math.max(0, t));
const easeOut = (t: number) => 1 - Math.pow(1 - t, 3);
const reducedMotion = () =>
  typeof window !== "undefined" && window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;

interface ZoneTile {
  x: number;
  y: number;
  at: number; // when the blast wave & fire plume erupt on this tile
  seed: number;
}

interface RuinBlast {
  key: string;
  trapId: number | undefined;
  origin: { x: number; y: number };
  bounds: { cx: number; cy: number; w: number; h: number };
  tiles: ZoneTile[];
  end: number;
}

// --- PS2 sprite-sheet flame shader (5 cols × 2 rows = 10 frames) ---------------------

const FIRE_VERT = /* glsl */ `
  varying vec2 vUv;
  void main() {
    vUv = uv;
    gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  }
`;

const FIRE_FRAG = /* glsl */ `
  uniform sampler2D uSheet;
  uniform float uFrame;
  uniform float uOpacity;
  uniform float uGlow;
  varying vec2 vUv;

  void main() {
    float f = clamp(floor(uFrame), 0.0, 9.0);
    float col = mod(f, 5.0);
    float row = floor(f / 5.0);
    // Texture has flipY = true: top row (row 0) sits in v = [0.5, 1.0], bottom row in [0.0, 0.5].
    vec2 cellUv = vec2((col + vUv.x) / 5.0, ((1.0 - row) + vUv.y) * 0.5);
    vec4 tex = texture2D(uSheet, cellUv);
    // Boost fiery core warmth while preserving dark smoke silhouette
    vec3 fireCol = tex.rgb * vec3(1.18, 0.98, 0.78) + vec3(1.0, 0.42, 0.08) * (tex.r * tex.r * uGlow * 0.45);
    float alpha = tex.a * uOpacity;
    if (alpha < 0.02) discard;
    gl_FragColor = vec4(fireCol, alpha);
    #include <tonemapping_fragment>
    #include <colorspace_fragment>
  }
`;

// --- procedural warning rune texture (cached once) -----------------------------------

let cachedPerimeter: CanvasTexture | null = null;
/** Red/amber hazard rune border drawn around the 3×3 blast zone. */
function perimeterTexture(): CanvasTexture {
  if (cachedPerimeter) return cachedPerimeter;
  const c = document.createElement("canvas");
  c.width = 256;
  c.height = 256;
  const ctx = c.getContext("2d")!;
  ctx.clearRect(0, 0, 256, 256);

  // Subtle crimson interior fill
  const fill = ctx.createRadialGradient(128, 128, 16, 128, 128, 145);
  fill.addColorStop(0, "rgba(255, 95, 25, 0.24)");
  fill.addColorStop(0.75, "rgba(255, 38, 18, 0.18)");
  fill.addColorStop(1, "rgba(255, 20, 10, 0.34)");
  ctx.fillStyle = fill;
  ctx.fillRect(8, 8, 240, 240);

  // Outer crimson-amber double border
  ctx.strokeStyle = "rgba(255, 72, 24, 0.95)";
  ctx.lineWidth = 7;
  ctx.strokeRect(8, 8, 240, 240);

  ctx.strokeStyle = "rgba(255, 210, 92, 0.9)";
  ctx.lineWidth = 3;
  ctx.strokeRect(18, 18, 220, 220);

  // Corner target brackets
  ctx.strokeStyle = "#fff2b2";
  ctx.lineWidth = 5;
  const L = 38;
  for (const [cx, cy, sx, sy] of [
    [6, 6, 1, 1],
    [250, 6, -1, 1],
    [6, 250, 1, -1],
    [250, 250, -1, -1],
  ] as const) {
    ctx.beginPath();
    ctx.moveTo(cx, cy + sy * L);
    ctx.lineTo(cx, cy);
    ctx.lineTo(cx + sx * L, cy);
    ctx.stroke();
  }

  // Center warning crosshair diamond
  ctx.strokeStyle = "rgba(255, 175, 65, 0.75)";
  ctx.lineWidth = 3;
  ctx.beginPath();
  ctx.moveTo(128, 52);
  ctx.lineTo(204, 128);
  ctx.lineTo(128, 204);
  ctx.lineTo(52, 128);
  ctx.closePath();
  ctx.stroke();

  const tex = new CanvasTexture(c);
  tex.colorSpace = SRGBColorSpace;
  cachedPerimeter = tex;
  return tex;
}

// --- event parser --------------------------------------------------------------------

function ruinOf(events: GameEvent[], size: number, key: string): RuinBlast | null {
  const trap = events.find((e) => e.type === "trap" && catalogCard(e.num ?? -1)?.effect?.op === "trapRuin");
  if (!trap) return null;
  if (events.some((e) => e.type === "destroyed" && e.text === "negated" && e.cardId === trap.cardId)) return null;
  // If Royal Decree exposed and spellbound Widespread Ruin before it could fire, fireMoveTrap never ran.
  if (!events.some((e) => e.type === "destroyed")) return null;

  const half = Math.floor(size / 2);
  const fast = reducedMotion();
  const minX = Math.max(-half, trap.x - 1);
  const maxX = Math.min(half, trap.x + 1);
  const minY = Math.max(-half, trap.y - 1);
  const maxY = Math.min(half, trap.y + 1);

  const tiles: ZoneTile[] = [];
  let idx = 0;
  for (let x = minX; x <= maxX; x++) {
    for (let y = minY; y <= maxY; y++) {
      const dist = Math.hypot(x - trap.x, y - trap.y);
      tiles.push({
        x,
        y,
        at: DETONATE + (fast ? 0 : dist * RING_DELAY),
        seed: idx++,
      });
    }
  }

  const lastAt = Math.max(...tiles.map((t) => t.at));
  return {
    key,
    trapId: trap.cardId,
    origin: { x: trap.x, y: trap.y },
    bounds: {
      cx: (minX + maxX) * 0.5,
      cy: (minY + maxY) * 0.5,
      w: maxX - minX + 1,
      h: maxY - minY + 1,
    },
    tiles,
    end: lastAt + PLUME_DUR + AFTERGLOW,
  };
}

// Caught cards in the 3×3 zone tear apart right as the crimson blast & PS2 flames erupt on their square.
registerStrikes("widespreadRuin", (events, view) => {
  const ruin = ruinOf(events, view.size, "");
  const strikes = new Map<number, Strike>();
  if (!ruin) return strikes;
  for (const e of events) {
    if (!isDestruction(e) || e.cardId == null || e.cardId === ruin.trapId) continue;
    const tile = ruin.tiles.find((t) => t.x === e.x && t.y === e.y);
    strikes.set(e.cardId, { at: tile ? tile.at : DETONATE });
  }
  return strikes;
});

// --- 3D sub-components ---------------------------------------------------------------

/** Animated PS2 flame plume + scorched ground flash on a single square of the 3×3 zone. */
function FirePlumeTile({ tile, lift, clock }: { tile: ZoneTile; lift: number; clock: { current: number } }) {
  const sheet = useColorTexture(FIRE_SHEET_URL);
  const plumeGroup = useRef<Mesh>(null);
  const plumeCross = useRef<Mesh>(null);
  const scorch = useRef<Mesh>(null);
  const ring = useRef<Mesh>(null);
  const warnTile = useRef<Mesh>(null);

  const matA = useMemo(
    () =>
      new ShaderMaterial({
        vertexShader: FIRE_VERT,
        fragmentShader: FIRE_FRAG,
        transparent: true,
        depthWrite: false,
        side: DoubleSide,
        uniforms: {
          uSheet: { value: sheet },
          uFrame: { value: 0 },
          uOpacity: { value: 0 },
          uGlow: { value: 1 },
        },
      }),
    [sheet],
  );
  const matB = useMemo(() => matA.clone(), [matA]);
  useEffect(() => () => { matA.dispose(); matB.dispose(); }, [matA, matB]);

  useFrame(() => {
    const now = clock.current;

    // Pre-detonation pulsing danger tile highlight
    if (warnTile.current) {
      const wt = now - WARN_START;
      const wOn = wt >= 0 && now < tile.at + 0.06;
      warnTile.current.visible = wOn;
      if (wOn) {
        const blink = 0.55 + 0.45 * Math.sin(wt * 28 + tile.seed * 0.7);
        (warnTile.current.material as MeshBasicMaterial).opacity = 0.42 * blink;
      }
    }

    // Erupting PS2 flame plume once tile.at is reached
    const t = now - tile.at;
    const k = clamp01(t / PLUME_DUR);
    const on = t >= 0 && k < 1;

    if (plumeGroup.current && plumeCross.current) {
      plumeGroup.current.visible = on;
      plumeCross.current.visible = on;
      if (on) {
        // Cycle through the 10 PS2 fire frames (~15 fps with slight per-tile offset)
        const frame = ((t * 15 + tile.seed * 1.7) % 10);
        const rise = easeOut(clamp01(k * 2.4));
        const fade = k < 0.12 ? k / 0.12 : 1 - clamp01((k - 0.58) / 0.42);
        const h = 1.45 * (0.55 + 0.6 * rise);
        const w = 1.05 * (0.75 + 0.35 * Math.sin(Math.PI * k));

        plumeGroup.current.position.z = h * 0.44 + k * 0.22;
        plumeGroup.current.scale.set(w, h, 1);
        plumeCross.current.position.z = h * 0.42 + k * 0.18;
        plumeCross.current.scale.set(w * 0.94, h * 0.92, 1);

        for (const m of [matA, matB]) {
          m.uniforms.uSheet.value = sheet;
          m.uniforms.uFrame.value = frame;
          m.uniforms.uOpacity.value = 0.96 * fade;
          m.uniforms.uGlow.value = 1.2 * (1 - k * 0.6);
        }
      }
    }

    if (scorch.current) {
      const sk = clamp01(t / (PLUME_DUR + AFTERGLOW));
      scorch.current.visible = t >= 0 && sk < 1;
      (scorch.current.material as MeshBasicMaterial).opacity = 0.82 * (1 - sk);
    }

    if (ring.current) {
      const rk = clamp01(t / 0.42);
      ring.current.visible = t >= 0 && rk < 1;
      ring.current.scale.setScalar(0.35 + 1.35 * easeOut(rk));
      (ring.current.material as MeshBasicMaterial).opacity = 0.88 * (1 - rk);
    }
  });

  return (
    <group position={[tile.x, tile.y, lift + 0.12]}>
      <mesh ref={warnTile} geometry={PLANE} scale={[0.92, 0.92, 1]} visible={false} raycast={() => null} renderOrder={8}>
        <meshBasicMaterial color="#ff3b1f" transparent opacity={0} depthWrite={false} blending={AdditiveBlending} toneMapped={false} />
      </mesh>
      <mesh ref={scorch} geometry={PLANE} scale={[0.96, 0.96, 1]} visible={false} raycast={() => null} renderOrder={9}>
        <meshBasicMaterial color="#ff6b1a" transparent opacity={0} depthWrite={false} blending={AdditiveBlending} toneMapped={false} />
      </mesh>
      <mesh ref={ring} geometry={TILE_RING} position={[0, 0, 0.02]} visible={false} raycast={() => null} renderOrder={10}>
        <meshBasicMaterial color="#ffd269" transparent opacity={0} depthWrite={false} blending={AdditiveBlending} side={DoubleSide} toneMapped={false} />
      </mesh>
      {/* Crossed upright PS2 fire billboards so flames have full volume from any board rotation */}
      <mesh
        ref={plumeGroup}
        geometry={PLANE}
        material={matA}
        rotation={[Math.PI * 0.44, 0, 0.28]}
        visible={false}
        raycast={() => null}
        renderOrder={14}
      />
      <mesh
        ref={plumeCross}
        geometry={PLANE}
        material={matB}
        rotation={[Math.PI * 0.44, Math.PI * 0.5, -0.28]}
        visible={false}
        raycast={() => null}
        renderOrder={14}
      />
    </group>
  );
}

function RuinEffect({ ruin, liftAt, onDone }: {
  ruin: RuinBlast; liftAt: (x: number, y: number) => number; onDone: () => void;
}) {
  const clock = useRef(0);
  const done = useRef(false);
  const soundPlayed = useRef(false);

  const sky = useRef<Mesh>(null);
  const perimeter = useRef<Mesh>(null);
  const shockMain = useRef<Mesh>(null);
  const shockInner = useRef<Mesh>(null);
  const coreFlash = useRef<Mesh>(null);

  const perimTex = useMemo(() => perimeterTexture(), []);
  const originLift = liftAt(ruin.origin.x, ruin.origin.y);

  useFrame((state, delta) => {
    if (done.current) return;
    clock.current += Math.min(delta, 0.05);
    const t = clock.current;

    if (!soundPlayed.current && t >= DETONATE) {
      soundPlayed.current = true;
      playSfxAlone("widespreadRuin", 0.62);
    }

    // 3×3 warning rune perimeter flashing urgently before detonation, then flaring out
    if (perimeter.current) {
      const wt = t - WARN_START;
      const on = wt >= 0 && t < DETONATE + 0.3;
      perimeter.current.visible = on;
      if (on) {
        if (t < DETONATE) {
          const pulse = 0.65 + 0.35 * Math.sin(wt * 32);
          const popIn = easeOut(clamp01(wt / 0.14));
          perimeter.current.scale.set(ruin.bounds.w * (0.94 + 0.06 * popIn), ruin.bounds.h * (0.94 + 0.06 * popIn), 1);
          (perimeter.current.material as MeshBasicMaterial).opacity = 0.95 * popIn * pulse;
        } else {
          const out = clamp01((t - DETONATE) / 0.3);
          perimeter.current.scale.set(ruin.bounds.w * (1 + 0.18 * out), ruin.bounds.h * (1 + 0.18 * out), 1);
          (perimeter.current.material as MeshBasicMaterial).opacity = 0.95 * (1 - out);
        }
      }
    }

    // Booming crimson-amber shockwave rings expanding from the trap square
    const dt = t - DETONATE;
    if (shockMain.current) {
      const k = clamp01(dt / 0.52);
      shockMain.current.visible = dt >= 0 && k < 1;
      shockMain.current.scale.setScalar(0.45 + 2.85 * easeOut(k));
      (shockMain.current.material as MeshBasicMaterial).opacity = 0.95 * (1 - k);
    }
    if (shockInner.current) {
      const k = clamp01((dt - 0.06) / 0.46);
      shockInner.current.visible = dt >= 0.06 && k < 1;
      shockInner.current.scale.setScalar(0.35 + 2.25 * easeOut(k));
      (shockInner.current.material as MeshBasicMaterial).opacity = 0.8 * (1 - k);
    }
    if (coreFlash.current) {
      const k = clamp01(dt / 0.28);
      coreFlash.current.visible = dt >= 0 && k < 1;
      coreFlash.current.scale.set(ruin.bounds.w * (0.7 + 0.45 * easeOut(k)), ruin.bounds.h * (0.7 + 0.45 * easeOut(k)), 1);
      (coreFlash.current.material as MeshBasicMaterial).opacity = 0.85 * (1 - k);
    }

    if (sky.current) {
      const k = dt < 0 ? 0 : dt < 0.08 ? dt / 0.08 : Math.max(0, 1 - (dt - 0.08) / 0.85);
      (sky.current.material as MeshBasicMaterial).opacity = 0.2 * k;
    }

    if (t >= ruin.end) {
      done.current = true;
      onDone();
      return;
    }
    state.invalidate();
  });

  return (
    <>
      <mesh ref={sky} geometry={PLANE} scale={[44, 44, 1]} position={[0, 0, 0.6]} raycast={() => null}>
        <meshBasicMaterial color="#ff4a24" transparent opacity={0} depthWrite={false} blending={AdditiveBlending} toneMapped={false} />
      </mesh>

      {/* Red/amber warning rune perimeter around the 3×3 zone */}
      <mesh
        ref={perimeter}
        geometry={PLANE}
        position={[ruin.bounds.cx, ruin.bounds.cy, originLift + 0.15]}
        visible={false}
        raycast={() => null}
        renderOrder={10}
      >
        <meshBasicMaterial map={perimTex} transparent opacity={0} depthWrite={false} blending={AdditiveBlending} side={DoubleSide} toneMapped={false} />
      </mesh>

      {/* Detonation flash & crimson shockwaves */}
      <mesh
        ref={coreFlash}
        geometry={PLANE}
        position={[ruin.bounds.cx, ruin.bounds.cy, originLift + 0.19]}
        visible={false}
        raycast={() => null}
        renderOrder={12}
      >
        <meshBasicMaterial color="#ffd782" transparent opacity={0} depthWrite={false} blending={AdditiveBlending} toneMapped={false} />
      </mesh>
      <mesh
        ref={shockMain}
        geometry={SHOCK_RING}
        position={[ruin.origin.x, ruin.origin.y, originLift + 0.22]}
        visible={false}
        raycast={() => null}
        renderOrder={13}
      >
        <meshBasicMaterial color="#ff3b1d" transparent opacity={0} depthWrite={false} blending={AdditiveBlending} side={DoubleSide} toneMapped={false} />
      </mesh>
      <mesh
        ref={shockInner}
        geometry={SHOCK_RING}
        position={[ruin.origin.x, ruin.origin.y, originLift + 0.24]}
        visible={false}
        raycast={() => null}
        renderOrder={13}
      >
        <meshBasicMaterial color="#ffca57" transparent opacity={0} depthWrite={false} blending={AdditiveBlending} side={DoubleSide} toneMapped={false} />
      </mesh>

      <Suspense fallback={null}>
        {ruin.tiles.map((tile) => (
          <FirePlumeTile
            key={`${tile.x},${tile.y}`}
            tile={tile}
            lift={liftAt(tile.x, tile.y)}
            clock={clock}
          />
        ))}
      </Suspense>
    </>
  );
}

/** 3×3 warning perimeter, crimson shockwave, and PS2 fire plumes whenever Widespread Ruin triggers. */
export default function WidespreadRuin({ liftAt }: { liftAt: (x: number, y: number) => number }) {
  const [ruins, setRuins] = useState<RuinBlast[]>([]);
  const holds = useRef(new Map<string, () => void>());

  useEffect(() => {
    const live = holds.current;
    const stop = useGameStore.subscribe((state, previous) => {
      if (state.eventSeq === previous.eventSeq || !state.view) return;
      const ruin = ruinOf(state.lastEvents, state.view.size, `${state.eventSeq}`);
      if (!ruin) return;
      live.set(ruin.key, holdFlash());
      setRuins((current) => [...current, ruin]);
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
    setRuins((current) => current.filter((r) => r.key !== key));
  };

  return (
    <>
      {ruins.map((ruin) => (
        <RuinEffect key={ruin.key} ruin={ruin} liftAt={liftAt} onDone={() => finish(ruin.key)} />
      ))}
    </>
  );
}
