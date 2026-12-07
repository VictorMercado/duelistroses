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
 * Harpie's Feather Duster: the spell lifts, a swirling emerald-and-gold updraft
 * gathers over its square, then four sweeping gales filled with fluttering
 * feathers roar down the caster's row and column. Each spell or trap on those
 * lines stands until the gust reaches its square, then tears into destruction.
 */

const PLANE = new PlaneGeometry(1, 1);
const RING = new RingGeometry(0.32, 0.48, 40);

// Timeline in seconds (synced with SpellCasts lifting the spell card and featherDuster.wav).
const GATHER = 0.44;     // wind swirl & featherDuster.wav begin as SpellCasts peaks
const FIRST = 0.55;      // gale & feathers burst outward along the cross
const SPREAD = 0.085;    // delay per tile outward from the caster
const GUST_TRAVEL = 0.62;
const LINGER = 0.52;

const clamp01 = (t: number) => Math.min(1, Math.max(0, t));
const easeOut = (t: number) => 1 - Math.pow(1 - t, 3);
const easeInOut = (t: number) => (t < 0.5 ? 2 * t * t : 1 - Math.pow(-2 * t + 2, 2) / 2);
const reducedMotion = () => typeof window !== "undefined" && window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;

interface Square { x: number; y: number; dist: number; at: number; hit: boolean; }
interface Arm { dx: number; dy: number; reach: number; angle: number; }
interface Duster {
  key: string;
  spellId: number | undefined;
  origin: { x: number; y: number };
  squares: Square[];
  arms: Arm[];
  end: number;
}

const ARMS: { dx: number; dy: number; angle: number }[] = [
  { dx: 1, dy: 0, angle: 0 },
  { dx: -1, dy: 0, angle: Math.PI },
  { dx: 0, dy: 1, angle: Math.PI / 2 },
  { dx: 0, dy: -1, angle: -Math.PI / 2 },
];

// --- procedural textures (cached once) ------------------------------------------------

let cachedFeather: CanvasTexture | null = null;
function featherTexture(): CanvasTexture {
  if (cachedFeather) return cachedFeather;
  const c = document.createElement("canvas");
  c.width = 256;
  c.height = 128;
  const ctx = c.getContext("2d")!;

  ctx.clearRect(0, 0, c.width, c.height);

  // Soft emerald-gold halo behind the feather
  const halo = ctx.createRadialGradient(132, 64, 8, 132, 64, 118);
  halo.addColorStop(0, "rgba(180, 255, 224, 0.35)");
  halo.addColorStop(0.55, "rgba(255, 224, 128, 0.14)");
  halo.addColorStop(1, "rgba(100, 240, 195, 0)");
  ctx.fillStyle = halo;
  ctx.fillRect(0, 0, c.width, c.height);

  // Vane silhouette with subtle barb notches
  ctx.save();
  ctx.translate(18, 64);

  const grad = ctx.createLinearGradient(0, 0, 220, 0);
  grad.addColorStop(0, "#fffdf0");
  grad.addColorStop(0.32, "#ffe58f");
  grad.addColorStop(0.68, "#8fffe0");
  grad.addColorStop(1, "#e8fff8");

  ctx.beginPath();
  ctx.moveTo(26, 0);
  ctx.bezierCurveTo(65, -34, 135, -36, 214, -6);
  ctx.lineTo(198, -1);
  ctx.lineTo(222, 3);
  ctx.bezierCurveTo(155, 34, 72, 32, 26, 0);
  ctx.closePath();
  ctx.fillStyle = grad;
  ctx.fill();

  // Barb striations along upper and lower vanes
  ctx.strokeStyle = "rgba(40, 120, 95, 0.24)";
  ctx.lineWidth = 1.6;
  for (let x = 42; x <= 194; x += 8) {
    const t = (x - 26) / 190;
    const w = Math.sin(Math.PI * Math.pow(t, 0.72)) * 24;
    ctx.beginPath();
    ctx.moveTo(x, 0);
    ctx.quadraticCurveTo(x + 6, -w * 0.55, x + 12, -w);
    ctx.moveTo(x, 0);
    ctx.quadraticCurveTo(x + 6, w * 0.55, x + 12, w);
    ctx.stroke();
  }

  // Central quill / rachis
  const quill = ctx.createLinearGradient(0, 0, 220, 0);
  quill.addColorStop(0, "#ffffff");
  quill.addColorStop(0.7, "#fff3c4");
  quill.addColorStop(1, "rgba(255,255,255,0.2)");
  ctx.strokeStyle = quill;
  ctx.lineWidth = 3.2;
  ctx.lineCap = "round";
  ctx.beginPath();
  ctx.moveTo(0, 2);
  ctx.quadraticCurveTo(100, -2, 212, 0);
  ctx.stroke();
  ctx.restore();

  const tex = new CanvasTexture(c);
  tex.colorSpace = SRGBColorSpace;
  cachedFeather = tex;
  return tex;
}

let cachedGust: CanvasTexture | null = null;
function gustTexture(): CanvasTexture {
  if (cachedGust) return cachedGust;
  const c = document.createElement("canvas");
  c.width = 256;
  c.height = 128;
  const ctx = c.getContext("2d")!;

  ctx.clearRect(0, 0, c.width, c.height);

  // Horizontal wind-stream ribbons
  const stream = ctx.createLinearGradient(0, 0, 256, 0);
  stream.addColorStop(0, "rgba(110, 255, 215, 0)");
  stream.addColorStop(0.2, "rgba(130, 255, 220, 0.45)");
  stream.addColorStop(0.6, "rgba(255, 240, 170, 0.85)");
  stream.addColorStop(0.88, "rgba(235, 255, 250, 0.95)");
  stream.addColorStop(1, "rgba(255, 255, 255, 0)");

  const rows = [
    { y: 64, h: 36, a: 0.7 },
    { y: 38, h: 14, a: 0.5 },
    { y: 90, h: 14, a: 0.5 },
    { y: 24, h: 8, a: 0.35 },
    { y: 104, h: 8, a: 0.35 },
  ];
  for (const r of rows) {
    const v = ctx.createLinearGradient(0, r.y - r.h, 0, r.y + r.h);
    v.addColorStop(0, "rgba(255,255,255,0)");
    v.addColorStop(0.5, `rgba(255,255,255,${r.a})`);
    v.addColorStop(1, "rgba(255,255,255,0)");
    ctx.save();
    ctx.fillStyle = stream;
    ctx.globalAlpha = r.a;
    ctx.beginPath();
    ctx.ellipse(132, r.y, 120, r.h * 0.55, 0, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
  }

  const tex = new CanvasTexture(c);
  tex.colorSpace = SRGBColorSpace;
  cachedGust = tex;
  return tex;
}

// --- event parser ---------------------------------------------------------------------

function dusterOf(events: GameEvent[], size: number, key: string): Duster | null {
  const spell = events.find((e) => e.type === "spell" && catalogCard(e.num ?? -1)?.effect?.op === "destroySpellsCross");
  if (!spell) return null;
  // Negated by a counter trap: no feather storm.
  if (events.some((e) => e.type === "destroyed" && e.text === "negated" && e.cardId === spell.cardId)) return null;

  const half = Math.floor(size / 2);
  const spread = reducedMotion() ? 0 : SPREAD;
  const hitCoords = new Set(
    events
      .filter((e) => isDestruction(e) && e.cardId !== spell.cardId)
      .map((e) => `${e.x},${e.y}`),
  );

  const squares: Square[] = [];
  for (let x = -half; x <= half; x++) {
    for (let y = -half; y <= half; y++) {
      if (x !== spell.x && y !== spell.y) continue;
      const dist = Math.abs(x - spell.x) + Math.abs(y - spell.y);
      squares.push({
        x,
        y,
        dist,
        at: FIRST + dist * spread,
        hit: hitCoords.has(`${x},${y}`),
      });
    }
  }

  const arms: Arm[] = ARMS.map((a) => {
    const reach = a.dx > 0 ? half - spell.x : a.dx < 0 ? spell.x + half : a.dy > 0 ? half - spell.y : spell.y + half;
    return { ...a, reach };
  }).filter((a) => a.reach > 0);

  const lastAt = squares.length ? Math.max(...squares.map((s) => s.at)) : FIRST;
  return {
    key,
    spellId: spell.cardId,
    origin: { x: spell.x, y: spell.y },
    squares,
    arms,
    end: Math.max(lastAt + LINGER, FIRST + GUST_TRAVEL + 0.35),
  };
}

// --- 3D sub-components ----------------------------------------------------------------

interface FeatherSpec {
  delay: number;
  speedMul: number;
  lateral: number;
  height: number;
  size: number;
  spinRate: number;
  flutterFreq: number;
  phase: number;
  tint: string;
}

function makeFeathers(armIndex: number, count: number): FeatherSpec[] {
  const list: FeatherSpec[] = [];
  const tints = ["#fff7d6", "#a8ffea", "#ffe694", "#e6fff8"];
  for (let i = 0; i < count; i++) {
    const h = Math.sin((armIndex + 1) * 19.31 + i * 73.17) * 43758.5453;
    const r1 = h - Math.floor(h);
    const h2 = Math.sin((armIndex + 3) * 41.7 + i * 29.53) * 29183.19;
    const r2 = h2 - Math.floor(h2);
    list.push({
      delay: (i / count) * 0.24 + r1 * 0.04,
      speedMul: 0.85 + r2 * 0.35,
      lateral: (r1 - 0.5) * 0.72,
      height: 0.22 + r2 * 0.58,
      size: 0.36 + r1 * 0.28,
      spinRate: (r2 > 0.5 ? 1 : -1) * (4.5 + r1 * 5.0),
      flutterFreq: 8 + r2 * 7,
      phase: r1 * Math.PI * 2,
      tint: tints[i % tints.length],
    });
  }
  return list;
}

/** One cardinal arm of the cross: a sweeping gale ribbon plus a flock of fluttering feathers. */
function ArmGust({ arm, armIndex, origin, lift, reachDist, clock }: {
  arm: Arm; armIndex: number; origin: { x: number; y: number }; lift: number; reachDist: number; clock: { current: number };
}) {
  const ribbonMain = useRef<Mesh>(null);
  const ribbonGold = useRef<Mesh>(null);
  const featherRefs = useRef<(Mesh | null)[]>([]);
  const specs = useMemo(() => makeFeathers(armIndex, 9), [armIndex]);
  const featherTex = useMemo(() => featherTexture(), []);
  const gustTex = useMemo(() => gustTexture(), []);
  const fast = reducedMotion();

  useFrame(() => {
    const t = clock.current - FIRST;
    const travel = fast ? 0.25 : Math.max(0.32, arm.reach * SPREAD + 0.18);
    const k = clamp01(t / travel);
    const front = easeOut(k) * (arm.reach + 0.75);
    const tail = easeInOut(clamp01((t - 0.14) / travel)) * (arm.reach + 0.45);
    const span = Math.max(0.2, front - tail);
    const mid = (front + tail) * 0.5;
    const fade = t < 0 ? 0 : k < 0.15 ? k / 0.15 : 1 - clamp01((t - travel * 0.7) / 0.35);

    if (ribbonMain.current) {
      ribbonMain.current.visible = t >= 0 && fade > 0.01;
      ribbonMain.current.position.set(
        origin.x + arm.dx * mid,
        origin.y + arm.dy * mid,
        lift + 0.26,
      );
      ribbonMain.current.scale.set(span, 0.92 + 0.25 * Math.sin(t * 14), 1);
      (ribbonMain.current.material as MeshBasicMaterial).opacity = 0.78 * fade;
    }

    if (ribbonGold.current) {
      const k2 = clamp01((t - 0.05) / travel);
      const fade2 = t < 0.05 ? 0 : k2 < 0.15 ? k2 / 0.15 : 1 - clamp01((t - travel * 0.75) / 0.32);
      ribbonGold.current.visible = t >= 0.05 && fade2 > 0.01;
      ribbonGold.current.position.set(
        origin.x + arm.dx * (mid * 0.96),
        origin.y + arm.dy * (mid * 0.96),
        lift + 0.34,
      );
      ribbonGold.current.scale.set(span * 0.92, 0.68, 1);
      (ribbonGold.current.material as MeshBasicMaterial).opacity = 0.62 * fade2;
    }

    // Individual Harpie feathers carried outward by the gale
    if (fast) return;
    const perpX = -arm.dy;
    const perpY = arm.dx;
    specs.forEach((f, i) => {
      const mesh = featherRefs.current[i];
      if (!mesh) return;
      const ft = t - f.delay;
      const fk = clamp01(ft / (travel * f.speedMul + 0.22));
      const alive = ft >= 0 && fk < 1;
      mesh.visible = alive;
      if (!alive) return;

      const d = easeOut(fk) * (reachDist + 0.85);
      const sway = Math.sin(ft * f.flutterFreq + f.phase) * 0.22;
      const arc = Math.sin(Math.PI * Math.min(1, fk * 1.15)) * f.height;
      mesh.position.set(
        origin.x + arm.dx * d + perpX * (f.lateral + sway),
        origin.y + arm.dy * d + perpY * (f.lateral + sway),
        lift + 0.18 + arc,
      );
      mesh.rotation.set(
        Math.sin(ft * 6 + f.phase) * 0.45,
        Math.cos(ft * 5 + f.phase) * 0.38,
        arm.angle + Math.sin(ft * f.spinRate + f.phase) * 0.65,
      );
      mesh.scale.set(f.size * (0.85 + 0.25 * fk), f.size * 0.5, 1);
      const op = fk < 0.14 ? fk / 0.14 : fk > 0.72 ? (1 - fk) / 0.28 : 1;
      (mesh.material as MeshBasicMaterial).opacity = 0.95 * clamp01(op);
    });
  });

  return (
    <group>
      <mesh ref={ribbonMain} geometry={PLANE} rotation={[0, 0, arm.angle]} visible={false} raycast={() => null} renderOrder={11}>
        <meshBasicMaterial map={gustTex} color="#7affd8" transparent opacity={0} depthWrite={false} blending={AdditiveBlending} side={DoubleSide} toneMapped={false} />
      </mesh>
      <mesh ref={ribbonGold} geometry={PLANE} rotation={[0, 0, arm.angle]} visible={false} raycast={() => null} renderOrder={12}>
        <meshBasicMaterial map={gustTex} color="#ffe38a" transparent opacity={0} depthWrite={false} blending={AdditiveBlending} side={DoubleSide} toneMapped={false} />
      </mesh>
      {specs.map((f, i) => (
        <mesh
          key={i}
          ref={(m) => { featherRefs.current[i] = m; }}
          geometry={PLANE}
          visible={false}
          raycast={() => null}
          renderOrder={14}
        >
          <meshBasicMaterial
            map={featherTex}
            color={f.tint}
            transparent
            opacity={0}
            alphaTest={0.04}
            depthWrite={false}
            side={DoubleSide}
            toneMapped={false}
          />
        </mesh>
      ))}
    </group>
  );
}

/** Wind flash and swirling gust ring as the feather storm sweeps across one square on the cross. */
function SquareSweep({ square, lift, clock }: { square: Square; lift: number; clock: { current: number } }) {
  const glow = useRef<Mesh>(null);
  const ring = useRef<Mesh>(null);

  useFrame(() => {
    const t = clock.current - square.at;
    const dur = square.hit ? 0.44 : 0.28;
    const k = clamp01(t / dur);
    const on = t >= 0 && k < 1;

    if (glow.current) {
      glow.current.visible = on;
      const peak = square.hit ? 0.75 : 0.34;
      (glow.current.material as MeshBasicMaterial).opacity = peak * (1 - k);
    }
    if (ring.current) {
      ring.current.visible = on;
      const expand = square.hit ? 1.55 : 0.95;
      ring.current.scale.setScalar(0.35 + expand * easeOut(k));
      (ring.current.material as MeshBasicMaterial).opacity = (square.hit ? 0.85 : 0.45) * (1 - k);
    }
  });

  return (
    <group position={[square.x, square.y, lift + 0.14]}>
      <mesh ref={glow} geometry={PLANE} scale={[0.88, 0.88, 1]} visible={false} raycast={() => null} renderOrder={9}>
        <meshBasicMaterial color={square.hit ? "#fff0a8" : "#6fffe0"} transparent opacity={0} depthWrite={false} blending={AdditiveBlending} toneMapped={false} />
      </mesh>
      <mesh ref={ring} geometry={RING} position={[0, 0, 0.02]} visible={false} raycast={() => null} renderOrder={10}>
        <meshBasicMaterial color={square.hit ? "#ffd86b" : "#8cffdf"} transparent opacity={0} depthWrite={false} blending={AdditiveBlending} side={DoubleSide} toneMapped={false} />
      </mesh>
    </group>
  );
}

function DusterEffect({ duster, liftAt, onDone }: {
  duster: Duster; liftAt: (x: number, y: number) => number; onDone: () => void;
}) {
  const clock = useRef(0);
  const done = useRef(false);
  const soundPlayed = useRef(false);
  const sky = useRef<Mesh>(null);
  const vortex = useRef<Mesh>(null);
  const burstRing = useRef<Mesh>(null);
  const originLift = liftAt(duster.origin.x, duster.origin.y);
  const gustTex = useMemo(() => gustTexture(), []);

  useFrame((state, delta) => {
    if (done.current) return;
    clock.current += Math.min(delta, 0.05);
    const t = clock.current;

    if (!soundPlayed.current && t >= GATHER) {
      soundPlayed.current = true;
      playSfxAlone("featherDuster", 0.55);
    }

    // Swirl gathering over the caster square right before the cross gale erupts
    if (vortex.current) {
      const k = clamp01((t - GATHER) / 0.42);
      vortex.current.visible = t >= GATHER && k < 1;
      vortex.current.rotation.z = t * 9.5;
      vortex.current.scale.setScalar(0.6 + 1.35 * easeOut(k));
      (vortex.current.material as MeshBasicMaterial).opacity = 0.72 * Math.sin(Math.PI * k);
    }

    if (burstRing.current) {
      const k = clamp01((t - FIRST) / 0.48);
      burstRing.current.visible = t >= FIRST && k < 1;
      burstRing.current.scale.setScalar(0.5 + 2.6 * easeOut(k));
      (burstRing.current.material as MeshBasicMaterial).opacity = 0.85 * (1 - k);
    }

    if (sky.current) {
      const rise = clamp01((t - FIRST) / 0.14);
      const fall = clamp01((t - (FIRST + 0.2)) / 0.65);
      (sky.current.material as MeshBasicMaterial).opacity = 0.14 * rise * (1 - fall);
    }

    if (t >= duster.end) {
      done.current = true;
      onDone();
      return;
    }
    state.invalidate(); // the board renders on demand: keep frames coming
  });

  return (
    <>
      <mesh ref={sky} geometry={PLANE} scale={[40, 40, 1]} position={[0, 0, 0.6]} raycast={() => null}>
        <meshBasicMaterial color="#7affd8" transparent opacity={0} depthWrite={false} blending={AdditiveBlending} toneMapped={false} />
      </mesh>
      <mesh
        ref={vortex}
        geometry={PLANE}
        position={[duster.origin.x, duster.origin.y, originLift + 0.25]}
        visible={false}
        raycast={() => null}
        renderOrder={11}
      >
        <meshBasicMaterial map={gustTex} color="#ffe38a" transparent opacity={0} depthWrite={false} blending={AdditiveBlending} side={DoubleSide} toneMapped={false} />
      </mesh>
      <mesh
        ref={burstRing}
        geometry={RING}
        position={[duster.origin.x, duster.origin.y, originLift + 0.2]}
        visible={false}
        raycast={() => null}
        renderOrder={12}
      >
        <meshBasicMaterial color="#9effe6" transparent opacity={0} depthWrite={false} blending={AdditiveBlending} side={DoubleSide} toneMapped={false} />
      </mesh>
      {duster.squares.map((s) => (
        <SquareSweep key={`${s.x},${s.y}`} square={s} lift={liftAt(s.x, s.y)} clock={clock} />
      ))}
      {duster.arms.map((arm, i) => (
        <ArmGust
          key={`${arm.dx},${arm.dy}`}
          arm={arm}
          armIndex={i}
          origin={duster.origin}
          lift={originLift}
          reachDist={arm.reach}
          clock={clock}
        />
      ))}
    </>
  );
}

// Each destroyed spell or trap stands on its tile until the feather gale reaches it.
registerStrikes("featherDuster", (events, view) => {
  const duster = dusterOf(events, view.size, "");
  const strikes = new Map<number, Strike>();
  if (!duster) return strikes;
  for (const e of events) {
    if (!isDestruction(e) || e.cardId == null || e.cardId === duster.spellId) continue;
    const square = duster.squares.find((s) => s.x === e.x && s.y === e.y);
    if (square) strikes.set(e.cardId, { at: square.at });
  }
  return strikes;
});

/** Sweeping feather storm on the board whenever Harpie's Feather Duster resolves. */
export default function FeatherDuster({ liftAt }: { liftAt: (x: number, y: number) => number }) {
  const [dusters, setDusters] = useState<Duster[]>([]);
  const holds = useRef(new Map<string, () => void>());

  useEffect(() => {
    const live = holds.current;
    const stop = useGameStore.subscribe((state, previous) => {
      if (state.eventSeq === previous.eventSeq || !state.view) return;
      const duster = dusterOf(state.lastEvents, state.view.size, `${state.eventSeq}`);
      if (!duster) return;
      live.set(duster.key, holdFlash());
      setDusters((current) => [...current, duster]);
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
    setDusters((current) => current.filter((d) => d.key !== key));
  };

  return (
    <>
      {dusters.map((duster) => (
        <DusterEffect key={duster.key} duster={duster} liftAt={liftAt} onDone={() => finish(duster.key)} />
      ))}
    </>
  );
}
