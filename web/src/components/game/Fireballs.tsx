import { useRef } from "react";
import { useFrame } from "@react-three/fiber";
import { AdditiveBlending, Group, Mesh, MeshBasicMaterial, PlaneGeometry, RingGeometry, SphereGeometry } from "three";
import type { GameEvent, GameView } from "@/net/protocol";
import { castOf, clamp01, easeOut, leaderAt, useEffectQueue } from "./effectQueue";
import { BURNS, FIRST, FLY, opOf } from "./fireballTiming";

/*
 * Burn spells (Sparks, Hinotama, Final Flame, Ookazi, Just Desserts): the
 * spell's card lights up, then a fireball for every leader it burns leaps
 * from it in an arc, trailing embers, and bursts on the leader. The leader's
 * flash, reel and the LP it lost wait for the burst (see fireballTiming).
 */

const SPHERE = new SphereGeometry(1, 16, 12);
const PLANE = new PlaneGeometry(1, 1);
const RING = new RingGeometry(0.36, 0.5, 40);

// Timeline, in seconds from the step (FIRST and FLY: see fireballTiming).
const BURST = 0.6;
const ARC = 1.5; // how high the fireball climbs, in squares
const TRAIL = 9; // embers behind it


interface Shot { from: { x: number; y: number; }; to: { x: number; y: number; }; }
interface Volley { key: string; shots: Shot[]; end: number; }

function volleyOf(events: GameEvent[], view: GameView, prior: GameView | null, key: string): Volley | null {
  const cast = castOf(events, "spell", BURNS, opOf);
  if (!cast) return null;
  const shots: Shot[] = [];
  for (const e of events) {
    if (e.type !== "damage" || e.text !== cast.text) continue;
    const to = leaderAt(e.seat, view, prior) ?? { x: e.x, y: e.y };
    shots.push({ from: { x: cast.x, y: cast.y }, to });
  }
  return shots.length ? { key, shots, end: FIRST + FLY + BURST + 0.1 } : null;
}

/** Where a fireball is, k of the way along its arc. */
function along(shot: Shot, k: number, liftFrom: number, liftTo: number) {
  return {
    x: shot.from.x + (shot.to.x - shot.from.x) * k,
    y: shot.from.y + (shot.to.y - shot.from.y) * k,
    z: liftFrom + (liftTo - liftFrom) * k + 0.35 + ARC * 4 * k * (1 - k),
  };
}

function Fireball({ shot, clock, liftAt }: { shot: Shot; clock: { current: number; }; liftAt: (x: number, y: number) => number; }) {
  const head = useRef<Group>(null);
  const embers = useRef<(Mesh | null)[]>([]);
  const flash = useRef<Mesh>(null);
  const ring = useRef<Mesh>(null);
  const scorch = useRef<Mesh>(null);
  const liftFrom = liftAt(shot.from.x, shot.from.y);
  const liftTo = liftAt(shot.to.x, shot.to.y);

  useFrame((state) => {
    const t = clock.current - FIRST;
    const k = clamp01(t / FLY);
    const flying = t >= 0 && t < FLY;
    if (head.current) {
      head.current.visible = flying;
      const p = along(shot, k, liftFrom, liftTo);
      head.current.position.set(p.x, p.y, p.z);
      // It flickers as it burns, and swells as it falls.
      head.current.scale.setScalar(0.85 + 0.35 * k + 0.08 * Math.sin(state.clock.elapsedTime * 50));
    }
    embers.current.forEach((ember, i) => {
      if (!ember) return;
      const lag = (i + 1) * 0.035;
      const ke = clamp01((t - lag) / FLY);
      ember.visible = flying && t > lag;
      const p = along(shot, ke, liftFrom, liftTo);
      ember.position.set(p.x, p.y, p.z);
      ember.scale.setScalar(0.12 * (1 - i / TRAIL));
      (ember.material as MeshBasicMaterial).opacity = 0.7 * (1 - i / TRAIL);
    });
    // The burst on the leader: a flash, a ring of fire running out, a scorch that fades.
    const b = t - FLY;
    const kb = clamp01(b / BURST);
    if (flash.current) {
      flash.current.visible = b >= 0 && kb < 1;
      flash.current.scale.setScalar(0.3 + 0.55 * easeOut(kb / 0.5));
      (flash.current.material as MeshBasicMaterial).opacity = 0.95 * (1 - kb);
    }
    if (ring.current) {
      ring.current.visible = b >= 0 && kb < 1;
      ring.current.scale.setScalar(0.5 + 1.8 * easeOut(kb));
      (ring.current.material as MeshBasicMaterial).opacity = 0.9 * (1 - kb);
    }
    if (scorch.current) {
      scorch.current.visible = b >= 0 && kb < 1;
      (scorch.current.material as MeshBasicMaterial).opacity = 0.75 * (1 - kb);
    }
  });

  return (
    <>
      <group ref={head} visible={false}>
        {/* A white-hot core in orange fire. */}
        <mesh geometry={SPHERE} scale={0.09} raycast={() => null} renderOrder={12}>
          <meshBasicMaterial color="#fff6d0" transparent depthWrite={false} blending={AdditiveBlending} toneMapped={false} />
        </mesh>
        <mesh geometry={SPHERE} scale={0.17} raycast={() => null} renderOrder={11}>
          <meshBasicMaterial color="#ff8a1f" transparent opacity={0.75} depthWrite={false} blending={AdditiveBlending} toneMapped={false} />
        </mesh>
        <mesh geometry={SPHERE} scale={0.28} raycast={() => null} renderOrder={10}>
          <meshBasicMaterial color="#ff3a0a" transparent opacity={0.35} depthWrite={false} blending={AdditiveBlending} toneMapped={false} />
        </mesh>
      </group>
      {Array.from({ length: TRAIL }, (_, i) => (
        <mesh key={i} ref={(m) => { embers.current[i] = m; }} geometry={SPHERE} visible={false} raycast={() => null} renderOrder={9}>
          <meshBasicMaterial color={i < 3 ? "#ffb347" : "#ff4d1a"} transparent opacity={0} depthWrite={false} blending={AdditiveBlending} toneMapped={false} />
        </mesh>
      ))}
      <group position={[shot.to.x, shot.to.y, liftTo + 0.45]}>
        <mesh ref={flash} geometry={SPHERE} visible={false} raycast={() => null} renderOrder={12}>
          <meshBasicMaterial color="#ffc46b" transparent opacity={0} depthWrite={false} blending={AdditiveBlending} toneMapped={false} />
        </mesh>
      </group>
      <group position={[shot.to.x, shot.to.y, liftTo + 0.16]}>
        <mesh ref={ring} geometry={RING} visible={false} raycast={() => null}>
          <meshBasicMaterial color="#ff6a1a" transparent opacity={0} depthWrite={false} blending={AdditiveBlending} toneMapped={false} />
        </mesh>
        <mesh ref={scorch} geometry={PLANE} position={[0, 0, -0.01]} visible={false} raycast={() => null}>
          <meshBasicMaterial color="#ff2a00" transparent opacity={0} depthWrite={false} blending={AdditiveBlending} toneMapped={false} />
        </mesh>
      </group>
    </>
  );
}

function VolleyEffect({ volley, liftAt, onDone }: { volley: Volley; liftAt: (x: number, y: number) => number; onDone: () => void; }) {
  const clock = useRef(0);
  const done = useRef(false);
  useFrame((state, delta) => {
    if (done.current) return;
    clock.current += Math.min(delta, 0.05);
    if (clock.current >= volley.end) { done.current = true; onDone(); return; }
    state.invalidate(); // the board renders on demand: keep frames coming
  });
  return <>{volley.shots.map((shot, i) => <Fireball key={i} shot={shot} clock={clock} liftAt={liftAt} />)}</>;
}

/** A fireball from every burn spell to each leader it burns. */
export default function Fireballs({ liftAt }: { liftAt: (x: number, y: number) => number; }) {
  const [volleys, finish] = useEffectQueue(volleyOf);
  return <>{volleys.map((v) => <VolleyEffect key={v.key} volley={v} liftAt={liftAt} onDone={() => finish(v.key)} />)}</>;
}
