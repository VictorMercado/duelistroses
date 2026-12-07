import { useEffect, useRef, useState } from "react";
import { useFrame } from "@react-three/fiber";
import { Mesh, MeshBasicMaterial, PlaneGeometry, RingGeometry } from "three";
import { catalogCard } from "@/game/catalog";
import { registerStrikes } from "@/game/destruction";
import { playSfx } from "@/game/sfx";
import { showAtkDrop } from "@/stores/atkDropStore";
import { Blade, Blend, Cut } from "./WindSlash";
import { useGameStore } from "@/stores/gameStore";
import { holdFlash } from "@/stores/activationStore";
import type { GameEvent } from "@/net/protocol";

/*
 * Mirror Force & Mirror Wall: the trap is announced and its card lights up
 * where it was set (see SpellCasts), then its square flashes like a mirror
 * catching the light, and a curved blade of wind flies off it at each target
 * monster. Each blade cuts a cross through its monster:
 * - Mirror Force: hits each enemy monster in attack position, nearest first,
 *   destroying it as the blade lands (game/destruction).
 * - Mirror Wall: hits the attacking monster, plays hurt.wav as the blade lands,
 *   and floats the ATK decrease in red without a screen aura.
 * The director waits for it all (holdFlash).
 */

const PLANE = new PlaneGeometry(1, 1);
const RING = new RingGeometry(0.34, 0.44, 40);
const HEX = new RingGeometry(0.2, 0.62, 6);

// Timeline, in seconds. The mirror waits for the trap's card to light up.
const MIRROR = 0.45; // the trap's square flashes
const FIRST = 0.7; // the first blade leaves
const STAGGER = 0.14; // between one blade and the next
const FLY = 0.34; // a blade's flight
const CUT = 0.32; // the cross cut through the card (see WindSlash)

const clamp01 = (t: number) => Math.min(1, Math.max(0, t));
const easeOut = (t: number) => 1 - Math.pow(1 - t, 3);

interface Victim { key: string; cardId?: number; x: number; y: number; seat: number; launch: number; hit: number; weaken?: boolean; amount?: number; }
interface Force { key: string; x: number; y: number; victims: Victim[]; end: number; weaken: boolean; }

/** Works out a Mirror Force or Mirror Wall from one step's events. */
function forceOf(events: GameEvent[], key: string): Force | null {
  const trap = events.find((e) => {
    if (e.type !== "trap") return false;
    const op = catalogCard(e.num ?? -1)?.effect?.op;
    return op === "trapMirrorForce" || op === "trapWeaken";
  });
  if (!trap) return null;
  const weaken = catalogCard(trap.num ?? -1)?.effect?.op === "trapWeaken";
  const hit = weaken
    ? events.filter((e) => e.type === "weaken")
    : events
        .filter((e) => e.type === "destroyed" && e.text === "trap" && e.cardId !== trap.cardId)
        .sort((a, b) => Math.hypot(a.x - trap.x, a.y - trap.y) - Math.hypot(b.x - trap.x, b.y - trap.y));
  const victims: Victim[] = hit.map((e, i) => {
    const launch = FIRST + i * STAGGER;
    return { key: `${key}:${i}`, cardId: e.cardId, x: e.x, y: e.y, seat: e.seat, launch, hit: launch + FLY, weaken, amount: e.amount };
  });
  const last = victims.length
    ? victims[victims.length - 1].hit + (weaken ? 0.95 : CUT + 0.05)
    : MIRROR + 0.6;
  return { key, x: trap.x, y: trap.y, victims, end: last + 0.1, weaken };
}

// Each monster destroyed by Mirror Force goes as its blade lands.
registerStrikes("mirrorForce", (events) => {
  const force = forceOf(events, "");
  if (!force || force.weaken) return new Map();
  return new Map(force.victims.filter((v) => v.cardId != null).map((v) => [v.cardId!, { at: v.hit }]));
});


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

function ForceEffect({ force, liftAt, facingFor, onDone }: {
  force: Force; liftAt: (x: number, y: number) => number; facingFor: (seat: number) => number; onDone: () => void;
}) {
  const clock = useRef(0);
  const done = useRef(false);
  const sky = useRef<Mesh>(null);
  const landed = useRef(new Set<string>());
  useFrame((state, delta) => {
    if (done.current) return;
    clock.current += Math.min(delta, 0.05);
    // For Mirror Wall, play hurt.wav and float the ATK decrease as the blade lands.
    for (const v of force.victims) {
      if (v.weaken && clock.current >= v.hit && !landed.current.has(v.key)) {
        landed.current.add(v.key);
        playSfx("hurt");
        if (v.amount && v.amount > 0) showAtkDrop(v.amount);
      }
    }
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
            <Cut mark={v} heading={heading} lift={liftAt(v.x, v.y)} facing={facingFor(v.seat)} clock={clock} />
            <Blade from={force} mark={v} lift={liftAt(v.x, v.y)} clock={clock} />
          </group>
        );
      })}
    </>
  );
}

/** Mirror Force & Mirror Wall on the board: blades of wind from the trap through the target monster(s). */
export default function MirrorForce({ liftAt, facingFor }: {
  liftAt: (x: number, y: number) => number; facingFor: (seat: number) => number;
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
        <ForceEffect key={force.key} force={force} liftAt={liftAt} facingFor={facingFor} onDone={() => finish(force.key)} />
      ))}
    </>
  );
}
