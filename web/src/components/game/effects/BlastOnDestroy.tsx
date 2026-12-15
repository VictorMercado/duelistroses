import { Suspense, useEffect, useMemo, useRef } from "react";
import { useFrame } from "@react-three/fiber";
import {
  AdditiveBlending, DoubleSide, Mesh, MeshBasicMaterial,
  PlaneGeometry, RingGeometry, ShaderMaterial,
} from "three";
import { ASSET_URL } from "@/const";
import { loadCardTexture, useColorTexture } from "@/game/cardTextures";
import { isDestruction, registerStrikes, type Strike } from "@/game/destruction";
import { playSfx } from "@/game/sfx";
import type { GameEvent, GameView } from "@/net/protocol";
import { clamp01, easeOut, useEffectQueue } from "../effectQueue";
import type { EffectProps } from "./types";

/*
 * Blast on Destroy (Blast Sphere #506, Blast Juggler):
 * When destroyed in battle, the monster's core overloads in blinding white-hot
 * energy and detonates in a 3×3 orange-white explosion flash with expanding
 * shockwaves and PS2 fire plumes across all 9 squares. Caught cards stand
 * until the blast wave reaches their square via registerStrikes.
 */

const FIRE_SHEET_URL = `${ASSET_URL}/textures/ps2_fire_sheet.png`;
if (typeof window !== "undefined") void loadCardTexture(FIRE_SHEET_URL);

const PLANE = new PlaneGeometry(1, 1);
const SHOCK_RING = new RingGeometry(0.7, 0.98, 48);
const TILE_RING = new RingGeometry(0.32, 0.46, 36);

// Timeline in seconds from the step.
const CHARGE_START = 0.04; // brief white-hot core overload on the center square
const DETONATE = 0.34;     // 3×3 orange-white detonation flash + shockwave
const RING_DELAY = 0.055;  // radial step delay from center to cardinal/corner squares
const PLUME_DUR = 0.86;    // duration of each orange-white fire plume
const AFTERGLOW = 0.32;

const reducedMotion = () =>
  typeof window !== "undefined" && window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;

interface BlastTile {
  x: number;
  y: number;
  at: number;
  seed: number;
}

interface DestroyBlast {
  key: string;
  sourceId: number | undefined;
  origin: { x: number; y: number };
  bounds: { cx: number; cy: number; w: number; h: number };
  tiles: BlastTile[];
  end: number;
}

// --- PS2 sprite-sheet flame shader tuned to hot orange-white (5 cols × 2 rows) -------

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
    vec2 cellUv = vec2((col + vUv.x) / 5.0, ((1.0 - row) + vUv.y) * 0.5);
    vec4 tex = texture2D(uSheet, cellUv);
    // Shift flame palette toward blinding orange-white core
    vec3 fireCol = tex.rgb * vec3(1.28, 1.12, 0.94) + vec3(1.0, 0.78, 0.42) * (tex.r * tex.r * uGlow * 0.58);
    float alpha = tex.a * uOpacity;
    if (alpha < 0.02) discard;
    gl_FragColor = vec4(fireCol, alpha);
    #include <tonemapping_fragment>
    #include <colorspace_fragment>
  }
`;

// --- event parser --------------------------------------------------------------------

function blastOf(events: GameEvent[], size: number, key: string): DestroyBlast | null {
  // Jigen Bakudan (#621) uses its own dimensional implosion effect (JigenBlast).
  const blast = events.find((e) => e.type === "blast" && e.num !== 621);
  if (!blast) return null;

  const half = Math.floor(size / 2);
  const fast = reducedMotion();
  const minX = Math.max(-half, blast.x - 1);
  const maxX = Math.min(half, blast.x + 1);
  const minY = Math.max(-half, blast.y - 1);
  const maxY = Math.min(half, blast.y + 1);

  const tiles: BlastTile[] = [];
  let idx = 0;
  for (let x = minX; x <= maxX; x++) {
    for (let y = minY; y <= maxY; y++) {
      const dist = Math.hypot(x - blast.x, y - blast.y);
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
    sourceId: blast.cardId,
    origin: { x: blast.x, y: blast.y },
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

// Victims in the 3×3 blast zone tear apart right as the explosion flash reaches their square.
registerStrikes("blastOnDestroy", (events, view) => {
  const blast = blastOf(events, view.size, "");
  const strikes = new Map<number, Strike>();
  if (!blast) return strikes;
  for (const e of events) {
    if (!isDestruction(e) || e.cardId == null || e.cardId === blast.sourceId) continue;
    if (e.text !== "blast" && (Math.abs(e.x - blast.origin.x) > 1 || Math.abs(e.y - blast.origin.y) > 1)) continue;
    const tile = blast.tiles.find((t) => t.x === e.x && t.y === e.y);
    strikes.set(e.cardId, { at: tile ? tile.at : DETONATE });
  }
  return strikes;
});

// --- 3D sub-components ---------------------------------------------------------------

/** Orange-white scorch flash, tile ring, and crossed PS2 fire plumes on one square. */
function BlastPlumeTile({ tile, lift, clock }: { tile: BlastTile; lift: number; clock: { current: number } }) {
  const sheet = useColorTexture(FIRE_SHEET_URL);
  const plumeA = useRef<Mesh>(null);
  const plumeB = useRef<Mesh>(null);
  const scorch = useRef<Mesh>(null);
  const ring = useRef<Mesh>(null);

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
    const t = clock.current - tile.at;
    const k = clamp01(t / PLUME_DUR);
    const on = t >= 0 && k < 1;

    if (plumeA.current && plumeB.current) {
      plumeA.current.visible = on;
      plumeB.current.visible = on;
      if (on) {
        const frame = (t * 16 + tile.seed * 1.7) % 10;
        const rise = easeOut(clamp01(k * 2.5));
        const fade = k < 0.1 ? k / 0.1 : 1 - clamp01((k - 0.56) / 0.44);
        const h = 1.42 * (0.55 + 0.58 * rise);
        const w = 1.05 * (0.76 + 0.34 * Math.sin(Math.PI * k));

        plumeA.current.position.z = h * 0.44 + k * 0.2;
        plumeA.current.scale.set(w, h, 1);
        plumeB.current.position.z = h * 0.42 + k * 0.16;
        plumeB.current.scale.set(w * 0.94, h * 0.92, 1);

        for (const m of [matA, matB]) {
          m.uniforms.uSheet.value = sheet;
          m.uniforms.uFrame.value = frame;
          m.uniforms.uOpacity.value = 0.96 * fade;
          m.uniforms.uGlow.value = 1.35 * (1 - k * 0.55);
        }
      }
    }

    if (scorch.current) {
      const sk = clamp01(t / (PLUME_DUR + AFTERGLOW));
      scorch.current.visible = t >= 0 && sk < 1;
      (scorch.current.material as MeshBasicMaterial).opacity = 0.85 * (1 - sk);
    }

    if (ring.current) {
      const rk = clamp01(t / 0.38);
      ring.current.visible = t >= 0 && rk < 1;
      ring.current.scale.setScalar(0.35 + 1.3 * easeOut(rk));
      (ring.current.material as MeshBasicMaterial).opacity = 0.92 * (1 - rk);
    }
  });

  return (
    <group position={[tile.x, tile.y, lift + 0.12]}>
      <mesh ref={scorch} geometry={PLANE} scale={[0.96, 0.96, 1]} visible={false} raycast={() => null} renderOrder={10}>
        <meshBasicMaterial color="#ff9d3b" transparent opacity={0} depthWrite={false} blending={AdditiveBlending} toneMapped={false} />
      </mesh>
      <mesh ref={ring} geometry={TILE_RING} position={[0, 0, 0.02]} visible={false} raycast={() => null} renderOrder={11}>
        <meshBasicMaterial color="#fff1c2" transparent opacity={0} depthWrite={false} blending={AdditiveBlending} side={DoubleSide} toneMapped={false} />
      </mesh>
      <mesh
        ref={plumeA}
        geometry={PLANE}
        material={matA}
        rotation={[Math.PI * 0.44, 0, 0.28]}
        visible={false}
        raycast={() => null}
        renderOrder={14}
      />
      <mesh
        ref={plumeB}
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

function BlastEffect({ blast, liftAt, onDone }: {
  blast: DestroyBlast; liftAt: (x: number, y: number) => number; onDone: () => void;
}) {
  const clock = useRef(0);
  const done = useRef(false);
  const soundPlayed = useRef(false);

  const sky = useRef<Mesh>(null);
  const charge = useRef<Mesh>(null);
  const coreFlash = useRef<Mesh>(null);
  const shockOuter = useRef<Mesh>(null);
  const shockInner = useRef<Mesh>(null);

  const originLift = liftAt(blast.origin.x, blast.origin.y);

  useFrame((state, delta) => {
    if (done.current) return;
    clock.current += Math.min(delta, 0.05);
    const t = clock.current;

    if (!soundPlayed.current && t >= DETONATE) {
      soundPlayed.current = true;
      playSfx("widespreadRuin", 0.58);
    }

    // Brief white-hot overload glow on the destroyed card before detonation
    if (charge.current) {
      const ct = t - CHARGE_START;
      const dur = DETONATE - CHARGE_START;
      const ck = clamp01(ct / dur);
      charge.current.visible = ct >= 0 && t < DETONATE + 0.08;
      if (charge.current.visible) {
        const pulse = 0.72 + 0.28 * Math.sin(ct * 38);
        charge.current.scale.setScalar(0.55 + 0.85 * easeOut(ck));
        (charge.current.material as MeshBasicMaterial).opacity = 0.9 * ck * pulse;
      }
    }

    // Detonation white-orange flash + shockwaves
    const dt = t - DETONATE;
    if (coreFlash.current) {
      const k = clamp01(dt / 0.3);
      coreFlash.current.visible = dt >= 0 && k < 1;
      coreFlash.current.scale.set(blast.bounds.w * (0.72 + 0.45 * easeOut(k)), blast.bounds.h * (0.72 + 0.45 * easeOut(k)), 1);
      (coreFlash.current.material as MeshBasicMaterial).opacity = 0.92 * (1 - k);
    }
    if (shockOuter.current) {
      const k = clamp01(dt / 0.5);
      shockOuter.current.visible = dt >= 0 && k < 1;
      shockOuter.current.scale.setScalar(0.42 + 2.85 * easeOut(k));
      (shockOuter.current.material as MeshBasicMaterial).opacity = 0.95 * (1 - k);
    }
    if (shockInner.current) {
      const k = clamp01((dt - 0.05) / 0.44);
      shockInner.current.visible = dt >= 0.05 && k < 1;
      shockInner.current.scale.setScalar(0.32 + 2.25 * easeOut(k));
      (shockInner.current.material as MeshBasicMaterial).opacity = 0.88 * (1 - k);
    }
    if (sky.current) {
      const k = dt < 0 ? 0 : dt < 0.07 ? dt / 0.07 : Math.max(0, 1 - (dt - 0.07) / 0.72);
      (sky.current.material as MeshBasicMaterial).opacity = 0.22 * k;
    }

    if (t >= blast.end) {
      done.current = true;
      onDone();
      return;
    }
    state.invalidate();
  });

  return (
    <>
      <mesh ref={sky} geometry={PLANE} scale={[44, 44, 1]} position={[0, 0, 0.6]} raycast={() => null} renderOrder={10}>
        <meshBasicMaterial color="#ffb85c" transparent opacity={0} depthWrite={false} blending={AdditiveBlending} toneMapped={false} />
      </mesh>

      <mesh
        ref={charge}
        geometry={PLANE}
        position={[blast.origin.x, blast.origin.y, originLift + 0.16]}
        visible={false}
        raycast={() => null}
        renderOrder={11}
      >
        <meshBasicMaterial color="#fff8e0" transparent opacity={0} depthWrite={false} blending={AdditiveBlending} toneMapped={false} />
      </mesh>

      <mesh
        ref={coreFlash}
        geometry={PLANE}
        position={[blast.bounds.cx, blast.bounds.cy, originLift + 0.19]}
        visible={false}
        raycast={() => null}
        renderOrder={12}
      >
        <meshBasicMaterial color="#fff5d6" transparent opacity={0} depthWrite={false} blending={AdditiveBlending} toneMapped={false} />
      </mesh>

      <mesh
        ref={shockOuter}
        geometry={SHOCK_RING}
        position={[blast.origin.x, blast.origin.y, originLift + 0.22]}
        visible={false}
        raycast={() => null}
        renderOrder={13}
      >
        <meshBasicMaterial color="#ff922b" transparent opacity={0} depthWrite={false} blending={AdditiveBlending} side={DoubleSide} toneMapped={false} />
      </mesh>

      <mesh
        ref={shockInner}
        geometry={SHOCK_RING}
        position={[blast.origin.x, blast.origin.y, originLift + 0.24]}
        visible={false}
        raycast={() => null}
        renderOrder={13}
      >
        <meshBasicMaterial color="#fff6db" transparent opacity={0} depthWrite={false} blending={AdditiveBlending} side={DoubleSide} toneMapped={false} />
      </mesh>

      <Suspense fallback={null}>
        {blast.tiles.map((tile) => (
          <BlastPlumeTile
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

function makeBlast(events: GameEvent[], view: GameView, _prior: GameView | null, key: string): DestroyBlast | null {
  return blastOf(events, view.size, key);
}

/** 3×3 orange-white explosion flash and fire plumes when Blast Sphere or Blast Juggler detonates. */
export default function BlastOnDestroy({ liftAt }: EffectProps) {
  const [blasts, finish] = useEffectQueue(makeBlast);
  return (
    <>
      {blasts.map((b) => (
        <BlastEffect key={b.key} blast={b} liftAt={liftAt} onDone={() => finish(b.key)} />
      ))}
    </>
  );
}
