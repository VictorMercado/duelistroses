import { useRef } from "react";
import { useFrame } from "@react-three/fiber";
import { AdditiveBlending, Mesh, MeshBasicMaterial, PlaneGeometry, RingGeometry } from "three";
import { catalogCard } from "@/game/catalog";
import type { GameEvent, GameView } from "@/net/protocol";
import { castOf, easeIn, easeOut, leaderAt, useEffectQueue } from "./effectQueue";

/*
 * A deck leader teleported (Dimensionhole): a vortex of violet rings swirls
 * open under the leader, swallows it as it glides off, and pinches shut;
 * another opens where the spell was cast and the leader comes out of it.
 */

const TELEPORTS = new Set(["teleportLeader"]);
const RING = new RingGeometry(0.36, 0.44, 40);
const PLANE = new PlaneGeometry(1, 1);
const RINGS = 5;

// Timeline, in seconds from the step. It waits for the spell's card to light up (see SpellCasts).
const OPEN_AT = 0.45;
const OPEN = 0.35;
const SPIN = 0.7;
const SHUT = 0.35;
const ARRIVE_AT = OPEN_AT + 0.3; // the far end opens a little after

const opOf = (num: number) => catalogCard(num)?.effect?.op;

interface Portal { x: number; y: number; at: number; }
interface Jump { key: string; portals: Portal[]; end: number; }

function jumpOf(events: GameEvent[], _view: GameView, prior: GameView | null, key: string): Jump | null {
  const cast = castOf(events, "spell", TELEPORTS, opOf);
  const moved = cast && events.find((e) => e.type === "leader" && e.seat === cast.seat);
  if (!cast || !moved) return null;
  const from = prior ? leaderAt(cast.seat, prior, null) : null;
  const portals: Portal[] = [{ x: moved.x, y: moved.y, at: ARRIVE_AT }];
  if (from && (from.x !== moved.x || from.y !== moved.y)) portals.unshift({ ...from, at: OPEN_AT });
  return { key, portals, end: ARRIVE_AT + OPEN + SPIN + SHUT + 0.1 };
}

function Vortex({ portal, lift, clock }: { portal: Portal; lift: number; clock: { current: number; }; }) {
  const rings = useRef<(Mesh | null)[]>([]);
  const core = useRef<Mesh>(null);
  useFrame(() => {
    const t = clock.current - portal.at;
    const open = easeOut(t / OPEN);
    const shut = easeIn((t - OPEN - SPIN) / SHUT);
    const size = open * (1 - shut);
    const on = t >= 0 && shut < 1;
    rings.current.forEach((ring, i) => {
      if (!ring) return;
      ring.visible = on;
      // Inner rings spin faster and sit deeper, so it reads as a funnel.
      const depth = i / (RINGS - 1);
      ring.scale.setScalar(size * (1.25 - depth * 0.8));
      ring.position.z = -depth * 0.05 + 0.02;
      ring.rotation.z = t * (3 + depth * 7) * (i % 2 ? -1 : 1);
      (ring.material as MeshBasicMaterial).opacity = (0.95 - depth * 0.4) * size;
    });
    if (core.current) {
      core.current.visible = on;
      core.current.scale.setScalar(0.9 * size);
      (core.current.material as MeshBasicMaterial).opacity = 0.65 * size * (0.8 + 0.2 * Math.sin(t * 18));
    }
  });
  return (
    <group position={[portal.x, portal.y, lift + 0.11]}>
      <mesh ref={core} geometry={PLANE} visible={false} raycast={() => null}>
        <meshBasicMaterial color="#3a0a6b" transparent opacity={0} depthWrite={false} toneMapped={false} />
      </mesh>
      {Array.from({ length: RINGS }, (_, i) => (
        <mesh key={i} ref={(m) => { rings.current[i] = m; }} geometry={RING} scale={[1, 0.82, 1]} visible={false} raycast={() => null} renderOrder={11}>
          <meshBasicMaterial color={i % 2 ? "#d79bff" : "#8a3dff"} transparent opacity={0} depthWrite={false} blending={AdditiveBlending} toneMapped={false} />
        </mesh>
      ))}
    </group>
  );
}

function JumpEffect({ jump, liftAt, onDone }: { jump: Jump; liftAt: (x: number, y: number) => number; onDone: () => void; }) {
  const clock = useRef(0);
  const done = useRef(false);
  useFrame((state, delta) => {
    if (done.current) return;
    clock.current += Math.min(delta, 0.05);
    if (clock.current >= jump.end) { done.current = true; onDone(); return; }
    state.invalidate(); // the board renders on demand: keep frames coming
  });
  return <>{jump.portals.map((p, i) => <Vortex key={i} portal={p} lift={liftAt(p.x, p.y)} clock={clock} />)}</>;
}

/** A vortex at both ends of every Dimensionhole jump. */
export default function Dimensionhole({ liftAt }: { liftAt: (x: number, y: number) => number; }) {
  const [jumps, finish] = useEffectQueue(jumpOf);
  return <>{jumps.map((j) => <JumpEffect key={j.key} jump={j} liftAt={liftAt} onDone={() => finish(j.key)} />)}</>;
}
