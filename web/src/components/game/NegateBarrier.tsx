import { useRef } from "react";
import { useFrame } from "@react-three/fiber";
import { AdditiveBlending, DoubleSide, Group, Mesh, MeshBasicMaterial, PlaneGeometry, RingGeometry, SphereGeometry } from "three";
import type { GameEvent } from "@/net/protocol";
import { clamp01, easeOut, useEffectQueue } from "./effectQueue";

/*
 * An attack stopped dead (Negate Attack): a dome of hexagonal light snaps
 * shut over the attacking monster, rings with the blow it was about to
 * strike, ripples, and breaks apart into shards that fade.
 */

// The upper half of a sphere, faceted, for a dome.
const DOME = new SphereGeometry(0.62, 10, 5, 0, Math.PI * 2, 0, Math.PI / 2);
const HEX = new RingGeometry(0.52, 0.62, 6);
const RIPPLE = new RingGeometry(0.46, 0.52, 48);
const SHARD = new PlaneGeometry(1, 1);

// Timeline, in seconds from the step. It waits for the trap's card to flip up (see SpellCasts).
const CLOSE_AT = 0.45;
const CLOSE = 0.16; // the dome slams down
const RING_FOR = 0.6; // it rings, rippling
const BREAK = 0.45; // and breaks into shards
const SHARDS = 12;

interface Stop { key: string; x: number; y: number; end: number; }

function stopOf(events: GameEvent[], _view: unknown, _prior: unknown, key: string): Stop | null {
  const stop = events.find((e) => e.type === "negate");
  return stop ? { key, x: stop.x, y: stop.y, end: CLOSE_AT + CLOSE + RING_FOR + BREAK + 0.1 } : null;
}

function StopEffect({ stop, liftAt, onDone }: { stop: Stop; liftAt: (x: number, y: number) => number; onDone: () => void; }) {
  const clock = useRef(0);
  const done = useRef(false);
  const dome = useRef<Mesh>(null);
  const wire = useRef<Mesh>(null);
  const hex = useRef<Mesh>(null);
  const ripples = useRef<(Mesh | null)[]>([]);
  const shards = useRef<Group>(null);
  const lift = liftAt(stop.x, stop.y);

  useFrame((state, delta) => {
    if (done.current) return;
    clock.current += Math.min(delta, 0.05);
    const t = clock.current - CLOSE_AT;
    const close = easeOut(t / CLOSE);
    const ring = t - CLOSE;
    const broken = t - CLOSE - RING_FOR;
    const whole = t >= 0 && broken < 0;
    // It drops from above and lands with a jolt; flares as it rings.
    const flare = ring >= 0 ? Math.exp(-ring * 6) : 0;
    for (const [mesh, peak] of [[dome.current, 0.28], [wire.current, 0.8]] as const) {
      if (!mesh) continue;
      mesh.visible = whole;
      mesh.position.y = 0.8 * (1 - close); // up the board, in the dome's turned frame
      mesh.scale.setScalar(1 + 0.12 * flare);
      (mesh.material as MeshBasicMaterial).opacity = peak * close * (0.75 + 0.25 * Math.sin(t * 30)) + 0.4 * flare;
    }
    if (hex.current) {
      hex.current.visible = t >= 0 && broken < 0.2;
      hex.current.rotation.z = t * 0.8;
      (hex.current.material as MeshBasicMaterial).opacity = 0.9 * close * (1 - clamp01(broken / 0.2));
    }
    ripples.current.forEach((ripple, i) => {
      if (!ripple) return;
      const k = clamp01((ring - i * 0.12) / 0.5);
      ripple.visible = ring - i * 0.12 >= 0 && k < 1;
      ripple.scale.setScalar(1 + 1.4 * easeOut(k));
      (ripple.material as MeshBasicMaterial).opacity = 0.85 * (1 - k);
    });
    if (shards.current) {
      const k = clamp01(broken / BREAK);
      shards.current.visible = broken >= 0 && k < 1;
      shards.current.children.forEach((child, i) => {
        const a = (i / SHARDS) * Math.PI * 2;
        const tilt = (i % 3) * 0.35 + 0.3;
        const r = 0.55 + 0.6 * easeOut(k);
        child.position.set(Math.cos(a) * r * Math.cos(tilt), Math.sin(a) * r * Math.cos(tilt), 0.6 * Math.sin(tilt) + 0.4 * k - 0.9 * k * k);
        child.rotation.set(k * 6 + i, k * 4, a);
        ((child as Mesh).material as MeshBasicMaterial).opacity = 0.85 * (1 - k);
      });
    }
    if (clock.current >= stop.end) { done.current = true; onDone(); return; }
    state.invalidate(); // the board renders on demand: keep frames coming
  });

  return (
    <group position={[stop.x, stop.y, lift + 0.1]}>
      {/* The dome's pole points up the board's z. */}
      <group rotation={[Math.PI / 2, 0, 0]}>
        <mesh ref={dome} geometry={DOME} visible={false} raycast={() => null} renderOrder={10}>
          <meshBasicMaterial color="#59d8ff" transparent opacity={0} depthWrite={false} blending={AdditiveBlending} side={DoubleSide} toneMapped={false} />
        </mesh>
        <mesh ref={wire} geometry={DOME} visible={false} raycast={() => null} renderOrder={11}>
          <meshBasicMaterial color="#d6f6ff" wireframe transparent opacity={0} depthWrite={false} blending={AdditiveBlending} toneMapped={false} />
        </mesh>
      </group>
      <mesh ref={hex} geometry={HEX} visible={false} raycast={() => null} position={[0, 0, 0.02]}>
        <meshBasicMaterial color="#9feaff" transparent opacity={0} depthWrite={false} blending={AdditiveBlending} toneMapped={false} />
      </mesh>
      {[0, 1, 2].map((i) => (
        <mesh key={i} ref={(m) => { ripples.current[i] = m; }} geometry={RIPPLE} visible={false} raycast={() => null} position={[0, 0, 0.03]}>
          <meshBasicMaterial color="#e8fbff" transparent opacity={0} depthWrite={false} blending={AdditiveBlending} toneMapped={false} />
        </mesh>
      ))}
      <group ref={shards} visible={false}>
        {Array.from({ length: SHARDS }, (_, i) => (
          <mesh key={i} geometry={SHARD} scale={[0.14, 0.09, 1]} raycast={() => null} renderOrder={12}>
            <meshBasicMaterial color={i % 2 ? "#bdf0ff" : "#59d8ff"} transparent opacity={0} depthWrite={false} blending={AdditiveBlending} side={DoubleSide} toneMapped={false} />
          </mesh>
        ))}
      </group>
    </group>
  );
}

/** A barrier over every attacker a trap stops dead. */
export default function NegateBarrier({ liftAt }: { liftAt: (x: number, y: number) => number; }) {
  const [stops, finish] = useEffectQueue(stopOf);
  return <>{stops.map((s) => <StopEffect key={s.key} stop={s} liftAt={liftAt} onDone={() => finish(s.key)} />)}</>;
}
