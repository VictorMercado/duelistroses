import { useEffect, useMemo, useRef, useState } from "react";
import { useFrame } from "@react-three/fiber";
import { AdditiveBlending, ConeGeometry, Group, IcosahedronGeometry, Mesh, MeshBasicMaterial, PlaneGeometry, Quaternion, RingGeometry, Vector3 } from "three";
import { registerStrikes, type Strike } from "@/game/destruction";
import { playSfx } from "@/game/sfx";
import { useGameStore } from "@/stores/gameStore";
import { holdFlash } from "@/stores/activationStore";
import type { GameEvent } from "@/net/protocol";

/*
 * Fairy Meteor Crush: the spell goes off, then a shower of meteors streaks in
 * at a slant and slams into the squares the server picked (one `meteor` event
 * per square), one after another. A monster on a struck square is the
 * destruction layer's (game/destruction): it stands until its meteor lands,
 * then is destroyed like any other card. Squares with nothing on them still
 * take the hit.
 */

const PLANE = new PlaneGeometry(1, 1);
const RING = new RingGeometry(0.34, 0.46, 40);
const HEAD = new IcosahedronGeometry(0.11, 1);
const HALO = new IcosahedronGeometry(0.24, 1);
// A trail: wide at the head, tapering to a point along +Y (turned to point back the way it came).
const TRAIL_LENGTH = 1.5;
const TRAIL = new ConeGeometry(0.13, TRAIL_LENGTH, 12, 1, true).translate(0, TRAIL_LENGTH / 2, 0);
const UP = new Vector3(0, 1, 0);

// Timeline, in seconds. The first meteor waits for the spell's card to light up (see SpellCasts).
const FIRST = 0.55;
const GAP = 0.14; // between one meteor landing and the next
const JITTER = 0.07; // each landing is nudged a little off the beat
const FALL = 0.42; // from the sky to the ground
const AFTERGLOW = 0.65; // the crater glows on after the hit
const HEIGHT = 5; // how high the meteors start
const SLANT = 0.75; // how far sideways they come per unit fallen

const clamp01 = (t: number) => Math.min(1, Math.max(0, t));
const reducedMotion = () => typeof window !== "undefined" && window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;

interface Square { x: number; y: number; at: number; }
/** A shower: the squares it hits and when each meteor lands; dir: the ground direction they come from. */
interface Shower { key: string; squares: Square[]; dir: [number, number]; end: number; }

/** A steady nudge per square and place in the shower, so the strike timer and the shower agree. */
const nudge = (x: number, y: number, i: number) => {
  const h = Math.sin(x * 12.9898 + y * 78.233 + i * 37.719) * 43758.5453;
  return (h - Math.floor(h) - 0.5) * 2 * JITTER;
};

/** Works out a shower from one update's events: the squares hit, in the server's order, and when. */
function showerOf(events: GameEvent[], key: string): Shower | null {
  const hits = events.filter((e) => e.type === "meteor");
  if (!hits.length) return null;
  const fast = reducedMotion();
  const squares = hits.map((e, i) => ({
    x: e.x, y: e.y,
    at: FIRST + FALL + (fast ? 0 : Math.max(0, i * GAP + (i ? nudge(e.x, e.y, i) : 0))),
  }));
  const angle = Math.random() * Math.PI * 2;
  const last = Math.max(...squares.map((s) => s.at));
  return { key, squares, dir: [Math.cos(angle), Math.sin(angle)], end: last + AFTERGLOW + 0.1 };
}

let lastThud = 0;
/** The meteor lands: a fiery thud, once for meteors landing together. */
function thud() {
  const now = performance.now();
  if (now - lastThud < 80) return;
  lastThud = now;
  playSfx("lifeAttack", 0.3);
}

/** One meteor: a white-hot head in a golden halo with a rose trail, then the flash, the shockwave and a glowing crater. */
function Meteor({ square, dir, lift, clock }: { square: Square; dir: [number, number]; lift: number; clock: { current: number; }; }) {
  const rock = useRef<Group>(null);
  const head = useRef<Mesh>(null);
  const halo = useRef<Mesh>(null);
  const trail = useRef<Mesh>(null);
  const flash = useRef<Mesh>(null);
  const crater = useRef<Mesh>(null);
  const ring = useRef<Mesh>(null);
  const wave = useRef<Mesh>(null);
  const landed = useRef(false);
  // From the sky down to the square, slanting in from dir.
  const from = useMemo(() => new Vector3(dir[0] * SLANT * HEIGHT, dir[1] * SLANT * HEIGHT, HEIGHT), [dir]);
  const turn = useMemo(() => new Quaternion().setFromUnitVectors(UP, from.clone().normalize()), [from]);

  useFrame(() => {
    const t = clock.current - square.at; // < 0 while it falls, 0 as it lands
    const falling = t >= -FALL && t < 0;
    if (rock.current) {
      rock.current.visible = falling;
      if (falling) {
        // It speeds up as it falls.
        const k = 1 - (-t / FALL);
        const eased = k * k;
        rock.current.position.copy(from).multiplyScalar(1 - eased);
        const pulse = 0.85 + 0.15 * Math.sin(clock.current * 60 + square.x * 3);
        if (halo.current) halo.current.scale.setScalar(pulse);
        if (trail.current) trail.current.scale.set(1, 0.4 + 0.6 * clamp01(k * 2), 1);
        if (head.current) (head.current.material as MeshBasicMaterial).opacity = Math.min(1, 0.4 + k);
      }
    }
    if (t >= 0 && !landed.current) { landed.current = true; thud(); }
    const after = clamp01(t / AFTERGLOW);
    if (flash.current) {
      const k = clamp01(t / 0.25);
      flash.current.visible = t >= 0 && k < 1;
      flash.current.scale.setScalar(0.9 + 1.4 * k);
      (flash.current.material as MeshBasicMaterial).opacity = 0.95 * (1 - k);
    }
    if (crater.current) {
      crater.current.visible = t >= 0 && after < 1;
      (crater.current.material as MeshBasicMaterial).opacity = 0.8 * (1 - after);
    }
    if (ring.current) {
      const k = clamp01(t / 0.5);
      ring.current.visible = t >= 0 && k < 1;
      ring.current.scale.setScalar(0.4 + 1.8 * k);
      (ring.current.material as MeshBasicMaterial).opacity = 0.85 * (1 - k);
    }
    if (wave.current) {
      const k = clamp01((t - 0.06) / 0.35);
      wave.current.visible = t >= 0.06 && k < 1;
      wave.current.scale.setScalar(0.3 + 1.1 * k);
      (wave.current.material as MeshBasicMaterial).opacity = 0.6 * (1 - k);
    }
  });

  return (
    <group position={[square.x, square.y, lift + 0.12]}>
      <group ref={rock} visible={false}>
        <mesh ref={trail} geometry={TRAIL} quaternion={turn} raycast={() => null} renderOrder={10}>
          <meshBasicMaterial color="#ff6fa8" transparent opacity={0.55} depthWrite={false} blending={AdditiveBlending} toneMapped={false} />
        </mesh>
        <mesh ref={halo} geometry={HALO} raycast={() => null} renderOrder={11}>
          <meshBasicMaterial color="#ffb347" transparent opacity={0.5} depthWrite={false} blending={AdditiveBlending} toneMapped={false} />
        </mesh>
        <mesh ref={head} geometry={HEAD} raycast={() => null} renderOrder={12}>
          <meshBasicMaterial color="#fff6e0" transparent opacity={1} depthWrite={false} blending={AdditiveBlending} toneMapped={false} />
        </mesh>
      </group>
      <mesh ref={crater} geometry={PLANE} visible={false} raycast={() => null} position={[0, 0, -0.07]}>
        <meshBasicMaterial color="#ff7a2e" transparent opacity={0} depthWrite={false} blending={AdditiveBlending} toneMapped={false} />
      </mesh>
      <mesh ref={flash} geometry={HALO} visible={false} raycast={() => null} renderOrder={12}>
        <meshBasicMaterial color="#fff1c9" transparent opacity={0} depthWrite={false} blending={AdditiveBlending} toneMapped={false} />
      </mesh>
      <mesh ref={ring} geometry={RING} visible={false} raycast={() => null} position={[0, 0, -0.05]}>
        <meshBasicMaterial color="#ffc27a" transparent opacity={0} depthWrite={false} blending={AdditiveBlending} toneMapped={false} />
      </mesh>
      <mesh ref={wave} geometry={RING} visible={false} raycast={() => null} position={[0, 0, -0.04]}>
        <meshBasicMaterial color="#ff8fc4" transparent opacity={0} depthWrite={false} blending={AdditiveBlending} toneMapped={false} />
      </mesh>
    </group>
  );
}

function ShowerEffect({ shower, liftAt, onDone }: {
  shower: Shower; liftAt: (x: number, y: number) => number; onDone: () => void;
}) {
  const clock = useRef(0);
  const done = useRef(false);
  const sky = useRef<Mesh>(null);
  useFrame((state, delta) => {
    if (done.current) return;
    clock.current += Math.min(delta, 0.05);
    // The board warms under the falling fire, then cools back.
    if (sky.current) {
      const t = clock.current - FIRST;
      const rise = clamp01(t / 0.4);
      const fall = clamp01((clock.current - (shower.end - AFTERGLOW)) / AFTERGLOW);
      (sky.current.material as MeshBasicMaterial).opacity = 0.14 * rise * (1 - fall);
    }
    if (clock.current >= shower.end) { done.current = true; onDone(); return; }
    state.invalidate(); // the board renders on demand: keep frames coming
  });
  return (
    <>
      <mesh ref={sky} geometry={PLANE} scale={[40, 40, 1]} position={[0, 0, 0.6]} raycast={() => null}>
        <meshBasicMaterial color="#ff9a5a" transparent opacity={0} depthWrite={false} blending={AdditiveBlending} toneMapped={false} />
      </mesh>
      {shower.squares.map((s) => (
        <Meteor key={`${s.x},${s.y}`} square={s} dir={shower.dir} lift={liftAt(s.x, s.y)} clock={clock} />
      ))}
    </>
  );
}

// A card on a struck square is destroyed as its meteor lands.
registerStrikes("meteors", (events) => {
  const shower = showerOf(events, "");
  const strikes = new Map<number, Strike>();
  if (!shower) return strikes;
  for (const e of events) {
    const square = e.type === "destroyed" && e.cardId != null ? shower.squares.find((s) => s.x === e.x && s.y === e.y) : undefined;
    if (square) strikes.set(e.cardId!, { at: square.at });
  }
  return strikes;
});

/** A meteor shower on the board for every Fairy Meteor Crush. */
export default function Meteors({ liftAt }: { liftAt: (x: number, y: number) => number; }) {
  const [showers, setShowers] = useState<Shower[]>([]);
  // The popup waits for each shower (see holdFlash): taken as the shower starts, before the popup is queued.
  const holds = useRef(new Map<string, () => void>());
  useEffect(() => {
    const live = holds.current;
    const stop = useGameStore.subscribe((state, previous) => {
      if (state.eventSeq === previous.eventSeq || !state.view) return;
      const shower = showerOf(state.lastEvents, `${state.eventSeq}`);
      if (!shower) return;
      live.set(shower.key, holdFlash());
      setShowers((current) => [...current, shower]);
    });
    return () => { stop(); live.forEach((release) => release()); live.clear(); };
  }, []);
  const finish = (key: string) => {
    holds.current.get(key)?.();
    holds.current.delete(key);
    setShowers((current) => current.filter((s) => s.key !== key));
  };
  return (
    <>
      {showers.map((shower) => (
        <ShowerEffect key={shower.key} shower={shower} liftAt={liftAt} onDone={() => finish(shower.key)} />
      ))}
    </>
  );
}
