import { useRef } from "react";
import { useFrame } from "@react-three/fiber";
import { AdditiveBlending, Mesh, MeshBasicMaterial, PlaneGeometry, RingGeometry, SphereGeometry } from "three";
import type { GameEvent, GameView } from "@/net/protocol";
import { clamp01, easeOut, leaderAt, useEffectQueue } from "./effectQueue";

/*
 * A monster changing sides (Change of Heart, Brain Control, a controlling
 * ability): a stream of rose-pink light flows in an arc from the new
 * controller's deck leader to the monster, coils round it in rings that
 * tighten, and the monster pulses as it is claimed. A spell's stream waits
 * for its card to light up.
 */

const ORB = new SphereGeometry(1, 10, 8);
const RING = new RingGeometry(0.44, 0.5, 48);
const PLANE = new PlaneGeometry(1, 1);

const AFTER_CAST = 0.5;
const STREAM = 0.75; // the stream flowing out, head to tail
const TRAVEL = 0.4; // one orb's trip from the leader to the monster
const CLAIM = 0.7; // the rings tighten and the monster pulses
const ORBS = 16;
const ARC = 0.9;

interface Link { from: { x: number; y: number; }; to: { x: number; y: number; }; }
interface Claim { key: string; at: number; links: Link[]; end: number; }

function claimOf(events: GameEvent[], view: GameView, prior: GameView | null, key: string): Claim | null {
  const links: Link[] = [];
  for (const e of events) {
    if (e.type !== "control") continue;
    const from = leaderAt(e.seat, view, prior);
    if (from) links.push({ from, to: { x: e.x, y: e.y } });
  }
  if (!links.length) return null;
  const at = events.some((e) => e.type === "spell") ? AFTER_CAST : 0;
  return { key, at, links, end: at + STREAM + TRAVEL + CLAIM + 0.1 };
}

function Tether({ link, at, liftAt, clock }: { link: Link; at: number; liftAt: (x: number, y: number) => number; clock: { current: number; }; }) {
  const orbs = useRef<(Mesh | null)[]>([]);
  const rings = useRef<(Mesh | null)[]>([]);
  const glow = useRef<Mesh>(null);
  const liftFrom = liftAt(link.from.x, link.from.y) + 0.45;
  const liftTo = liftAt(link.to.x, link.to.y) + 0.2;
  const dx = link.to.x - link.from.x;
  const dy = link.to.y - link.from.y;
  const length = Math.hypot(dx, dy) || 1;
  // Square to the line, for the stream's sway.
  const nx = -dy / length, ny = dx / length;

  useFrame(() => {
    const t = clock.current - at;
    orbs.current.forEach((orb, i) => {
      if (!orb) return;
      const start = (i / ORBS) * STREAM;
      const k = clamp01((t - start) / TRAVEL);
      orb.visible = t >= start && k < 1;
      const sway = 0.12 * Math.sin(k * Math.PI * 2 + i * 0.9) * Math.sin(k * Math.PI);
      orb.position.set(
        link.from.x + dx * k + nx * sway,
        link.from.y + dy * k + ny * sway,
        liftFrom + (liftTo - liftFrom) * k + ARC * 4 * k * (1 - k),
      );
      orb.scale.setScalar((i % 3 === 0 ? 0.085 : 0.055) * (0.7 + 0.6 * Math.sin(k * Math.PI)));
      (orb.material as MeshBasicMaterial).opacity = 0.95 * Math.min(1, (1 - k) * 4);
    });
    // The claim: rings coil in round the monster, one after another.
    const c = t - TRAVEL;
    rings.current.forEach((ring, i) => {
      if (!ring) return;
      const k = clamp01((c - i * 0.15) / 0.55);
      ring.visible = c - i * 0.15 >= 0 && k < 1;
      ring.scale.setScalar(1.6 - 1.05 * easeOut(k));
      ring.position.z = liftTo + 0.05 + 0.5 * (1 - easeOut(k)) + i * 0.04;
      (ring.material as MeshBasicMaterial).opacity = 0.9 * Math.sin(k * Math.PI);
    });
    if (glow.current) {
      const end = STREAM + CLAIM;
      const k = clamp01(c / end);
      glow.current.visible = c >= 0 && k < 1;
      (glow.current.material as MeshBasicMaterial).opacity = 0.55 * Math.sin(k * Math.PI) * (0.7 + 0.3 * Math.sin(c * 22));
    }
  });

  return (
    <>
      {Array.from({ length: ORBS }, (_, i) => (
        <mesh key={i} ref={(m) => { orbs.current[i] = m; }} geometry={ORB} visible={false} raycast={() => null} renderOrder={12}>
          <meshBasicMaterial color={i % 3 === 0 ? "#ffe0f0" : "#ff4fa3"} transparent opacity={0} depthWrite={false} blending={AdditiveBlending} toneMapped={false} />
        </mesh>
      ))}
      {[0, 1, 2].map((i) => (
        <mesh key={i} ref={(m) => { rings.current[i] = m; }} geometry={RING} position={[link.to.x, link.to.y, liftTo]} visible={false} raycast={() => null} renderOrder={11}>
          <meshBasicMaterial color={i === 1 ? "#ffd1ea" : "#ff5cb0"} transparent opacity={0} depthWrite={false} blending={AdditiveBlending} toneMapped={false} />
        </mesh>
      ))}
      <mesh ref={glow} geometry={PLANE} scale={[0.8, 1.05, 1]} position={[link.to.x, link.to.y, liftTo + 0.02]} visible={false} raycast={() => null} renderOrder={10}>
        <meshBasicMaterial color="#ff3d9a" transparent opacity={0} depthWrite={false} blending={AdditiveBlending} toneMapped={false} />
      </mesh>
    </>
  );
}

function ClaimEffect({ claim, liftAt, onDone }: { claim: Claim; liftAt: (x: number, y: number) => number; onDone: () => void; }) {
  const clock = useRef(0);
  const done = useRef(false);
  useFrame((state, delta) => {
    if (done.current) return;
    clock.current += Math.min(delta, 0.05);
    if (clock.current >= claim.end) { done.current = true; onDone(); return; }
    state.invalidate(); // the board renders on demand: keep frames coming
  });
  return <>{claim.links.map((l, i) => <Tether key={i} link={l} at={claim.at} liftAt={liftAt} clock={clock} />)}</>;
}

/** A stream of light from a deck leader to every monster it takes control of. */
export default function MindControl({ liftAt }: { liftAt: (x: number, y: number) => number; }) {
  const [claims, finish] = useEffectQueue(claimOf);
  return <>{claims.map((c) => <ClaimEffect key={c.key} claim={c} liftAt={liftAt} onDone={() => finish(c.key)} />)}</>;
}
