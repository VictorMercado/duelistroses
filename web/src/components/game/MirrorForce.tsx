import { Suspense, useEffect, useMemo, useRef, useState } from "react";
import { useFrame } from "@react-three/fiber";
import { AdditiveBlending, BufferGeometry, DoubleSide, Float32BufferAttribute, Group, Mesh, MeshBasicMaterial, PlaneGeometry, RingGeometry, Vector3 } from "three";
import YugiohCard from "./YugiohCard";
import { catalogCard, previewRenderCard } from "@/game/catalog";
import { playSfx } from "@/game/sfx";
import { useGameStore } from "@/stores/gameStore";
import { holdFlash } from "@/stores/activationStore";
import type { GameEvent } from "@/net/protocol";

/*
 * Mirror Force: the trap is announced and its card lights up where it was
 * set (see SpellCasts), then its square flashes like a mirror catching the
 * light, and a curved blade of wind flies off it at each of the attacker's
 * monsters in attack position, nearest first. Each blade cuts a cross
 * through its monster, which shudders and breaks apart in the wind. The
 * director waits for it all (holdFlash) before the cards are heard and shown
 * destroyed (see net/session playStep).
 */

const PLANE = new PlaneGeometry(1, 1);
const RING = new RingGeometry(0.34, 0.44, 40);
const HEX = new RingGeometry(0.2, 0.62, 6);

// Timeline, in seconds. The mirror waits for the trap's card to light up.
const MIRROR = 0.45; // the trap's square flashes
const FIRST = 0.7; // the first blade leaves
const STAGGER = 0.14; // between one blade and the next
const FLY = 0.34; // a blade's flight
const CUT = 0.32; // the cross cut through the card
const BREAK = 0.55; // the card coming apart, after the cut
const HEIGHT = 0.32; // how high above the board the blades fly

const clamp01 = (t: number) => Math.min(1, Math.max(0, t));
const easeOut = (t: number) => 1 - Math.pow(1 - t, 3);
const easeIn = (t: number) => t * t;

interface Victim { key: string; num: number; x: number; y: number; seat: number; launch: number; hit: number; }
interface Force { key: string; x: number; y: number; victims: Victim[]; end: number; }

/**
 * A crescent: an arc whose ends taper to points, its bulge facing +x, lying
 * in the xy plane. `spread` is the half angle of the arc.
 */
function crescentGeometry(radius: number, width: number, spread: number): BufferGeometry {
  const SEGMENTS = 28;
  const positions: number[] = [];
  const edge = (k: number) => {
    const a = -spread + 2 * spread * k;
    const w = width * Math.pow(Math.sin(Math.PI * k), 0.7);
    const outer = [Math.cos(a) * radius - radius, Math.sin(a) * radius];
    const inner = [Math.cos(a) * (radius - w) - radius, Math.sin(a) * (radius - w)];
    return { outer, inner };
  };
  for (let i = 0; i < SEGMENTS; i++) {
    const a = edge(i / SEGMENTS), b = edge((i + 1) / SEGMENTS);
    positions.push(a.outer[0], a.outer[1], 0, b.outer[0], b.outer[1], 0, b.inner[0], b.inner[1], 0);
    positions.push(a.outer[0], a.outer[1], 0, b.inner[0], b.inner[1], 0, a.inner[0], a.inner[1], 0);
  }
  const geometry = new BufferGeometry();
  geometry.setAttribute("position", new Float32BufferAttribute(positions, 3));
  return geometry;
}

// Shared by every blade: a bright core in a wider pale-green glow.
const BLADE_CORE = crescentGeometry(0.42, 0.06, 1.05);
const BLADE_GLOW = crescentGeometry(0.46, 0.16, 1.15);
const CUT_CORE = crescentGeometry(0.7, 0.05, 0.75);
const CUT_GLOW = crescentGeometry(0.74, 0.14, 0.8);

function Blend({ color, opacity = 0 }: { color: string; opacity?: number; }) {
  return <meshBasicMaterial color={color} transparent opacity={opacity} depthWrite={false} blending={AdditiveBlending} side={DoubleSide} toneMapped={false} />;
}

/** The trap's square catching the light: a hexagonal flash and a ring running out. */
function Mirror({ x, y, lift, clock }: { x: number; y: number; lift: number; clock: { current: number; }; }) {
  const hex = useRef<Mesh>(null);
  const ring = useRef<Mesh>(null);
  const pane = useRef<Mesh>(null);
  useFrame(() => {
    const t = clock.current - MIRROR;
    const k = clamp01(t / 0.6);
    const on = t >= 0 && k < 1;
    if (hex.current) {
      hex.current.visible = on;
      hex.current.rotation.z = 0.6 * k;
      hex.current.scale.setScalar(0.6 + 0.9 * easeOut(k));
      (hex.current.material as MeshBasicMaterial).opacity = 0.85 * (1 - k);
    }
    if (ring.current) {
      ring.current.visible = on;
      ring.current.scale.setScalar(0.5 + 2.6 * easeOut(k));
      (ring.current.material as MeshBasicMaterial).opacity = 0.7 * (1 - k);
    }
    if (pane.current) {
      // A glint: bright at once, then gone.
      pane.current.visible = on;
      (pane.current.material as MeshBasicMaterial).opacity = t < 0.06 ? 0.9 : 0.9 * Math.max(0, 1 - (t - 0.06) / 0.3);
    }
  });
  return (
    <group position={[x, y, lift + 0.14]}>
      <mesh ref={pane} geometry={PLANE} visible={false} raycast={() => null}><Blend color="#e9fff6" /></mesh>
      <mesh ref={hex} geometry={HEX} visible={false} raycast={() => null} position={[0, 0, 0.01]}><Blend color="#a9ffe0" /></mesh>
      <mesh ref={ring} geometry={RING} visible={false} raycast={() => null} position={[0, 0, 0.02]}><Blend color="#d6fff2" /></mesh>
    </group>
  );
}

/** One blade of wind, from the trap to its monster, bulge first. */
function Blade({ from, victim, lift, clock }: { from: { x: number; y: number; }; victim: Victim; lift: number; clock: { current: number; }; }) {
  const group = useRef<Group>(null);
  const core = useRef<Mesh>(null);
  const glow = useRef<Mesh>(null);
  const trail = useRef<Mesh>(null);
  const heading = Math.atan2(victim.y - from.y, victim.x - from.x);
  const distance = Math.hypot(victim.x - from.x, victim.y - from.y);
  const launched = useRef(false);
  useFrame(() => {
    const t = clock.current - victim.launch;
    const k = clamp01(t / FLY);
    const on = t >= 0 && k < 1;
    if (t >= 0 && !launched.current) { launched.current = true; playSfx("whoosh", 0.45); }
    if (group.current) {
      group.current.visible = on;
      const e = easeIn(k) * 0.55 + k * 0.45; // speeds up as it goes
      // Curves a little to one side on the way, and dips onto the card.
      const side = Math.sin(Math.PI * e) * 0.18 * Math.min(1, distance / 2);
      group.current.position.set(
        from.x + (victim.x - from.x) * e - Math.sin(heading) * side,
        from.y + (victim.y - from.y) * e + Math.cos(heading) * side,
        lift + 0.12 + HEIGHT * Math.sin(Math.PI * Math.min(1, e * 1.4)) * 0.6 + 0.08,
      );
      group.current.rotation.z = heading + Math.sin(Math.PI * e) * 0.25;
      // Stretched along its flight as it speeds up.
      group.current.scale.set(0.9 + 0.5 * k, 1 + 0.25 * Math.sin(Math.PI * k), 1);
    }
    const fade = k < 0.12 ? k / 0.12 : 1;
    if (core.current) (core.current.material as MeshBasicMaterial).opacity = 0.95 * fade;
    if (glow.current) (glow.current.material as MeshBasicMaterial).opacity = 0.5 * fade;
    if (trail.current) (trail.current.material as MeshBasicMaterial).opacity = 0.3 * fade;
  });
  return (
    <group ref={group} visible={false}>
      <mesh ref={glow} geometry={BLADE_GLOW} raycast={() => null} renderOrder={10}><Blend color="#7dffcf" /></mesh>
      <mesh ref={core} geometry={BLADE_CORE} raycast={() => null} renderOrder={11}><Blend color="#f4fffb" /></mesh>
      {/* The wind behind it. */}
      <mesh ref={trail} geometry={PLANE} raycast={() => null} position={[-0.5, 0, -0.01]} scale={[0.9, 0.5, 1]} renderOrder={9}><Blend color="#5fe0b0" /></mesh>
    </group>
  );
}

/** A monster the blade reached: cut in a cross, shaken, then torn apart by the wind. */
function Target({ victim, heading, lift, facing, isEnemy, clock }: {
  victim: Victim; heading: number; lift: number; facing: number; isEnemy: boolean; clock: { current: number; };
}) {
  const card = useMemo(() => ({ ...previewRenderCard(victim.num), isFaceDown: false, position: new Vector3(0, 0, 0) }), [victim.num]);
  const group = useRef<Group>(null);
  const cardGroup = useRef<Group>(null);
  const cover = useRef<Mesh>(null);
  const cuts = useRef<(Group | null)[]>([]);
  const shards = useRef<(Mesh | null)[]>([]);
  const struck = useRef(false);
  // Pieces of the card blown away along the blade's flight.
  const pieces = useMemo(() => Array.from({ length: 7 }, (_, i) => ({
    spread: (i / 6 - 0.5) * 1.4, speed: 0.9 + ((i * 37) % 10) / 12, spin: ((i * 53) % 7) - 3, size: 0.12 + ((i * 29) % 5) / 40,
  })), []);

  useFrame(() => {
    const t = clock.current - victim.hit;
    if (t >= 0 && !struck.current) { struck.current = true; playSfx("slash", 0.55); }
    const broken = clamp01((t - CUT * 0.5) / BREAK);
    if (group.current) {
      group.current.visible = broken < 1;
      const shake = t > 0 && t < CUT ? 0.035 * Math.sin(t * 140) * (1 - t / CUT) : 0;
      group.current.position.set(victim.x + Math.cos(heading) * shake, victim.y + Math.sin(heading) * shake, lift + 0.11);
    }
    if (cardGroup.current) {
      cardGroup.current.visible = broken < 0.45;
      // Pushed back a little along the blade's flight as it is cut.
      const push = t > 0 ? 0.08 * easeOut(clamp01(t / CUT)) : 0;
      cardGroup.current.position.set(Math.cos(heading) * push, Math.sin(heading) * push, 0);
    }
    if (cover.current) {
      cover.current.visible = t >= 0;
      (cover.current.material as MeshBasicMaterial).opacity = t < 0 ? 0 : broken < 0.45 ? 0.15 + broken * 1.6 : Math.max(0, 0.87 - (broken - 0.45) * 1.6);
    }
    // The cross: two crescents swept across the card, one after the other.
    cuts.current.forEach((cut, i) => {
      if (!cut) return;
      const k = clamp01((t - i * 0.07) / CUT);
      cut.visible = t - i * 0.07 >= 0 && k < 1;
      const base = heading + (i === 0 ? 0.8 : -0.8);
      cut.rotation.z = base + (i === 0 ? -1 : 1) * (0.9 * easeOut(k) - 0.45);
      cut.scale.setScalar(0.75 + 0.35 * easeOut(k));
      cut.children.forEach((child, j) => {
        ((child as Mesh).material as MeshBasicMaterial).opacity = (j === 0 ? 0.55 : 1) * (k < 0.15 ? k / 0.15 : 1 - (k - 0.15) / 0.85);
      });
    });
    shards.current.forEach((shard, i) => {
      if (!shard) return;
      const p = pieces[i];
      const k = clamp01((t - CUT * 0.5) / BREAK);
      shard.visible = k > 0 && k < 1;
      const d = easeOut(k) * p.speed;
      const a = heading + p.spread;
      shard.position.set(Math.cos(a) * d, Math.sin(a) * d, 0.05 + 0.25 * Math.sin(Math.PI * k));
      shard.rotation.z = p.spin * k * 3;
      shard.scale.setScalar(p.size * (1 - 0.6 * k));
      (shard.material as MeshBasicMaterial).opacity = 0.8 * (1 - k);
    });
  });
  return (
    <group ref={group} position={[victim.x, victim.y, lift + 0.11]}>
      <group ref={cardGroup}>
        <Suspense fallback={null}>
          <YugiohCard card={card} facing={facing} isEnemy={isEnemy} />
        </Suspense>
      </group>
      <group rotation={[0, 0, facing]}>
        <mesh ref={cover} geometry={PLANE} scale={[0.68, 0.98, 1]} position={[0, 0, 0.03]} visible={false} raycast={() => null}>
          <meshBasicMaterial color="#e8fff6" transparent opacity={0} depthWrite={false} toneMapped={false} />
        </mesh>
      </group>
      {[0, 1].map((i) => (
        <group key={i} ref={(g) => { cuts.current[i] = g; }} position={[0.32, 0, 0.1]} visible={false}>
          <mesh geometry={CUT_GLOW} raycast={() => null} position={[0, 0, 0]} renderOrder={12}><Blend color="#7dffcf" /></mesh>
          <mesh geometry={CUT_CORE} raycast={() => null} position={[0, 0, 0.005]} renderOrder={13}><Blend color="#ffffff" /></mesh>
        </group>
      ))}
      {pieces.map((_, i) => (
        <mesh key={i} ref={(m) => { shards.current[i] = m; }} geometry={PLANE} visible={false} raycast={() => null} renderOrder={12}><Blend color="#c9ffe9" /></mesh>
      ))}
    </group>
  );
}

function ForceEffect({ force, liftAt, facingFor, isEnemy, onDone }: {
  force: Force; liftAt: (x: number, y: number) => number; facingFor: (seat: number) => number; isEnemy: (seat: number) => boolean; onDone: () => void;
}) {
  const clock = useRef(0);
  const done = useRef(false);
  const sky = useRef<Mesh>(null);
  useFrame((state, delta) => {
    if (done.current) return;
    clock.current += Math.min(delta, 0.05);
    // The board takes a cold green tint as the mirror flashes, then clears.
    if (sky.current) {
      const t = clock.current - MIRROR;
      const k = t < 0 ? 0 : t < 0.1 ? t / 0.1 : Math.max(0, 1 - (t - 0.1) / 0.9);
      (sky.current.material as MeshBasicMaterial).opacity = 0.14 * k;
    }
    if (clock.current >= force.end) { done.current = true; onDone(); return; }
    state.invalidate(); // the board renders on demand: keep frames coming
  });
  return (
    <>
      <mesh ref={sky} geometry={PLANE} scale={[40, 40, 1]} position={[0, 0, 0.6]} raycast={() => null}><Blend color="#8affd2" /></mesh>
      <Mirror x={force.x} y={force.y} lift={liftAt(force.x, force.y)} clock={clock} />
      {force.victims.map((v) => {
        const heading = Math.atan2(v.y - force.y, v.x - force.x);
        return (
          <group key={v.key}>
            <Target victim={v} heading={heading} lift={liftAt(v.x, v.y)} facing={facingFor(v.seat)} isEnemy={isEnemy(v.seat)} clock={clock} />
            <Blade from={force} victim={v} lift={liftAt(v.x, v.y)} clock={clock} />
          </group>
        );
      })}
    </>
  );
}

/** Works out a Mirror Force from one step's events: where the trap was, and the monsters it destroyed, nearest first. */
function forceOf(events: GameEvent[], key: string): Force | null {
  const trap = events.find((e) => e.type === "trap" && catalogCard(e.num ?? -1)?.effect?.op === "trapMirrorForce");
  if (!trap) return null;
  const hit = events
    .filter((e) => e.type === "destroyed" && e.text === "trap" && e.cardId !== trap.cardId && e.num != null && e.num >= 0)
    .sort((a, b) => Math.hypot(a.x - trap.x, a.y - trap.y) - Math.hypot(b.x - trap.x, b.y - trap.y));
  const victims: Victim[] = hit.map((e, i) => {
    const launch = FIRST + i * STAGGER;
    return { key: `${key}:${i}`, num: e.num!, x: e.x, y: e.y, seat: e.seat, launch, hit: launch + FLY };
  });
  const last = victims.length ? victims[victims.length - 1].hit + CUT * 0.5 + BREAK : MIRROR + 0.6;
  return { key, x: trap.x, y: trap.y, victims, end: last + 0.1 };
}

/** Mirror Force on the board: blades of wind from the trap through the attacker's monsters. */
export default function MirrorForce({ liftAt, facingFor, isEnemy }: {
  liftAt: (x: number, y: number) => number; facingFor: (seat: number) => number; isEnemy: (seat: number) => boolean;
}) {
  const [forces, setForces] = useState<Force[]>([]);
  // The popup waits for each one (see holdFlash): taken as it starts, before the popup is queued.
  const holds = useRef(new Map<string, () => void>());
  useEffect(() => {
    const live = holds.current;
    const stop = useGameStore.subscribe((state, previous) => {
      if (state.eventSeq === previous.eventSeq || !state.view) return;
      const force = forceOf(state.lastEvents, `${state.eventSeq}`);
      if (!force) return;
      live.set(force.key, holdFlash());
      setForces((current) => [...current, force]);
    });
    return () => { stop(); live.forEach((release) => release()); live.clear(); };
  }, []);
  const finish = (key: string) => {
    holds.current.get(key)?.();
    holds.current.delete(key);
    setForces((current) => current.filter((f) => f.key !== key));
  };
  return (
    <>
      {forces.map((force) => (
        <ForceEffect key={force.key} force={force} liftAt={liftAt} facingFor={facingFor} isEnemy={isEnemy} onDone={() => finish(force.key)} />
      ))}
    </>
  );
}
