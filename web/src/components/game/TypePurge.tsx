import { useRef } from "react";
import { useFrame } from "@react-three/fiber";
import { AdditiveBlending, CylinderGeometry, DoubleSide, Mesh, MeshBasicMaterial, RingGeometry } from "three";
import { catalogCard } from "@/game/catalog";
import { registerStrikes, type Strike } from "@/game/destruction";
import type { GameEvent } from "@/net/protocol";
import { castOf, clamp01, easeIn, easeOut, useEffectQueue } from "./effectQueue";

/*
 * Spells that wipe out one type of monster (Warrior Elimination, Eternal
 * Rest, Eradicating Aerosol...): a seal of violet runes turns on the spell's
 * square, then a beam of judgement drives down on every monster of that
 * type, nearest first, each in its own rune circle. A monster stands until
 * its beam lands, then the destruction layer (game/destruction) destroys it.
 */

const PURGES = new Set(["destroyType"]);
const BEAM = new CylinderGeometry(0.2, 0.32, 1, 24, 1, true);
const SEAL_OUTER = new RingGeometry(0.62, 0.68, 6); // a hexagon
const SEAL_INNER = new RingGeometry(0.4, 0.46, 3); // a triangle
const CIRCLE = new RingGeometry(0.42, 0.5, 48);

// Timeline, in seconds from the step. The seal waits for the spell's card to light up (see SpellCasts).
const SEAL = 0.5;
const FIRST = 0.85; // the first beam lands
const STAGGER = 0.14; // between one target and the next
const DROP = 0.18; // a beam's fall from the sky
const GLOW = 0.55; // it burns on after landing
const SKY = 3.2;

const opOf = (num: number) => catalogCard(num)?.effect?.op;

interface Target { x: number; y: number; cardId: number; at: number; }
interface Purge { key: string; seal: { x: number; y: number; }; targets: Target[]; end: number; }

function purgeOf(events: GameEvent[], _view: unknown, _prior: unknown, key: string): Purge | null {
  const cast = castOf(events, "spell", PURGES, opOf);
  if (!cast) return null;
  const doomed = events
    .filter((e) => e.type === "destroyed" && e.text === "spell" && e.cardId != null)
    .sort((a, b) => Math.hypot(a.x - cast.x, a.y - cast.y) - Math.hypot(b.x - cast.x, b.y - cast.y));
  const targets = doomed.map((e, i) => ({ x: e.x, y: e.y, cardId: e.cardId!, at: FIRST + i * STAGGER }));
  const last = targets.length ? targets[targets.length - 1].at : FIRST;
  return { key, seal: { x: cast.x, y: cast.y }, targets, end: last + GLOW + 0.15 };
}

// A monster of the type is destroyed as its beam lands.
registerStrikes("typePurge", (events) => {
  const strikes = new Map<number, Strike>();
  for (const t of purgeOf(events, null, null, "")?.targets ?? []) strikes.set(t.cardId, { at: t.at });
  return strikes;
});

function Beam({ target, lift, clock }: { target: Target; lift: number; clock: { current: number; }; }) {
  const beam = useRef<Mesh>(null);
  const core = useRef<Mesh>(null);
  const circle = useRef<Mesh>(null);
  const runes = useRef<Mesh>(null);
  const shock = useRef<Mesh>(null);
  useFrame(() => {
    const t = clock.current - (target.at - DROP);
    // The circle draws itself first, then the beam falls into it.
    if (circle.current && runes.current) {
      const k = clamp01((t + 0.3) / 0.3);
      const fade = 1 - clamp01((t - DROP - GLOW * 0.6) / (GLOW * 0.4));
      circle.current.visible = runes.current.visible = t > -0.3 && fade > 0;
      circle.current.scale.setScalar(easeOut(k));
      runes.current.scale.setScalar(easeOut(k) * 1.1);
      runes.current.rotation.z = t * 2.4;
      (circle.current.material as MeshBasicMaterial).opacity = 0.9 * fade;
      (runes.current.material as MeshBasicMaterial).opacity = 0.75 * fade;
    }
    // Falls (its bottom drops from the sky to the card), burns, narrows away.
    const fall = easeIn(t / DROP);
    const burn = clamp01((t - DROP) / GLOW);
    const on = t >= 0 && burn < 1;
    const bottom = SKY * (1 - fall);
    for (const [mesh, peak, width] of [[beam.current, 0.55, 1], [core.current, 0.9, 0.35]] as const) {
      if (!mesh) continue;
      mesh.visible = on;
      const length = SKY - bottom;
      mesh.scale.set(width * (1 - burn * 0.85), Math.max(0.001, length), width * (1 - burn * 0.85));
      mesh.position.y = bottom + length / 2;
      (mesh.material as MeshBasicMaterial).opacity = peak * (1 - burn * burn);
    }
    if (shock.current) {
      const k = clamp01((t - DROP) / 0.4);
      shock.current.visible = t >= DROP && k < 1;
      shock.current.scale.setScalar(0.5 + 1.5 * easeOut(k));
      (shock.current.material as MeshBasicMaterial).opacity = 0.9 * (1 - k);
    }
  });
  return (
    <group position={[target.x, target.y, lift + 0.12]}>
      <group rotation={[Math.PI / 2, 0, 0]}>
        <mesh ref={beam} geometry={BEAM} visible={false} raycast={() => null} renderOrder={10}>
          <meshBasicMaterial color="#a040ff" transparent opacity={0} depthWrite={false} blending={AdditiveBlending} side={DoubleSide} toneMapped={false} />
        </mesh>
        <mesh ref={core} geometry={BEAM} visible={false} raycast={() => null} renderOrder={11}>
          <meshBasicMaterial color="#f3e0ff" transparent opacity={0} depthWrite={false} blending={AdditiveBlending} side={DoubleSide} toneMapped={false} />
        </mesh>
      </group>
      <mesh ref={circle} geometry={CIRCLE} visible={false} raycast={() => null}>
        <meshBasicMaterial color="#c77dff" transparent opacity={0} depthWrite={false} blending={AdditiveBlending} toneMapped={false} />
      </mesh>
      <mesh ref={runes} geometry={SEAL_INNER} visible={false} raycast={() => null}>
        <meshBasicMaterial color="#e2b8ff" transparent opacity={0} depthWrite={false} blending={AdditiveBlending} toneMapped={false} />
      </mesh>
      <mesh ref={shock} geometry={CIRCLE} visible={false} raycast={() => null} position={[0, 0, 0.01]}>
        <meshBasicMaterial color="#ffffff" transparent opacity={0} depthWrite={false} blending={AdditiveBlending} toneMapped={false} />
      </mesh>
    </group>
  );
}

function PurgeEffect({ purge, liftAt, onDone }: { purge: Purge; liftAt: (x: number, y: number) => number; onDone: () => void; }) {
  const clock = useRef(0);
  const done = useRef(false);
  const outer = useRef<Mesh>(null);
  const inner = useRef<Mesh>(null);
  useFrame((state, delta) => {
    if (done.current) return;
    clock.current += Math.min(delta, 0.05);
    const t = clock.current - SEAL;
    const grow = easeOut(t / 0.35);
    const fade = 1 - clamp01((clock.current - (purge.end - 0.5)) / 0.4);
    for (const [mesh, spin, peak] of [[outer.current, 0.9, 0.85], [inner.current, -1.6, 0.7]] as const) {
      if (!mesh) continue;
      mesh.visible = t >= 0 && fade > 0;
      mesh.scale.setScalar(grow);
      mesh.rotation.z = t * spin;
      (mesh.material as MeshBasicMaterial).opacity = peak * fade;
    }
    if (clock.current >= purge.end) { done.current = true; onDone(); return; }
    state.invalidate(); // the board renders on demand: keep frames coming
  });
  const lift = liftAt(purge.seal.x, purge.seal.y);
  return (
    <>
      <group position={[purge.seal.x, purge.seal.y, lift + 0.14]}>
        <mesh ref={outer} geometry={SEAL_OUTER} visible={false} raycast={() => null}>
          <meshBasicMaterial color="#b45cff" transparent opacity={0} depthWrite={false} blending={AdditiveBlending} toneMapped={false} />
        </mesh>
        <mesh ref={inner} geometry={SEAL_INNER} visible={false} raycast={() => null}>
          <meshBasicMaterial color="#e9c8ff" transparent opacity={0} depthWrite={false} blending={AdditiveBlending} toneMapped={false} />
        </mesh>
      </group>
      {purge.targets.map((t) => <Beam key={t.cardId} target={t} lift={liftAt(t.x, t.y)} clock={clock} />)}
    </>
  );
}

/** Beams of judgement for every spell that destroys a type of monster. */
export default function TypePurge({ liftAt }: { liftAt: (x: number, y: number) => number; }) {
  const [purges, finish] = useEffectQueue(purgeOf);
  return <>{purges.map((p) => <PurgeEffect key={p.key} purge={p} liftAt={liftAt} onDone={() => finish(p.key)} />)}</>;
}
