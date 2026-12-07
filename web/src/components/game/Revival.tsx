import { useMemo, useRef } from "react";
import { useFrame } from "@react-three/fiber";
import { AdditiveBlending, CylinderGeometry, DoubleSide, Mesh, MeshBasicMaterial, PlaneGeometry, RingGeometry, SphereGeometry } from "three";
import type { GameEvent } from "@/net/protocol";
import { clamp01, easeOut, useEffectQueue } from "./effectQueue";

/*
 * A card brought back from the graveyard (Monster Reborn, Call of the
 * Haunted, Graverobber, a reviving ability): a pale grave-light circle tears
 * open on its square, a spectral column rises out of it, and souls drift up
 * and away as the card returns.
 */

const RING = new RingGeometry(0.4, 0.5, 48);
const RUNE = new RingGeometry(0.56, 0.6, 5); // a pentagon
const PLANE = new PlaneGeometry(1, 1);
const COLUMN = new CylinderGeometry(0.34, 0.42, 1, 28, 1, true);
const SOUL = new SphereGeometry(1, 8, 6);

const OPEN = 0.3; // the circle tears open
const RISE = 0.4; // the column rises
const HOLD = 0.55;
const FADE = 0.4;
const HEIGHT = 2;
const SOULS = 8;

interface Grave { x: number; y: number; }
interface Rising { key: string; graves: Grave[]; end: number; }

function risingOf(events: GameEvent[], _view: unknown, _prior: unknown, key: string): Rising | null {
  const graves = events.filter((e) => e.type === "summon" && e.text === "revived").map((e) => ({ x: e.x, y: e.y }));
  return graves.length ? { key, graves, end: OPEN + RISE + HOLD + FADE + 0.1 } : null;
}

function GraveLight({ grave, lift, clock }: { grave: Grave; lift: number; clock: { current: number; }; }) {
  const ring = useRef<Mesh>(null);
  const rune = useRef<Mesh>(null);
  const pool = useRef<Mesh>(null);
  const column = useRef<Mesh>(null);
  const souls = useRef<(Mesh | null)[]>([]);
  const paths = useMemo(() => Array.from({ length: SOULS }, (_, i) => ({ angle: (i / SOULS) * Math.PI * 2, start: OPEN * 0.6 + i * 0.09, sway: 0.08 + (i % 3) * 0.05 })), []);

  useFrame(() => {
    const t = clock.current;
    const open = easeOut(t / OPEN);
    const fade = 1 - clamp01((t - OPEN - RISE - HOLD) / FADE);
    if (ring.current && rune.current && pool.current) {
      ring.current.visible = rune.current.visible = pool.current.visible = fade > 0;
      ring.current.scale.setScalar(0.2 + 0.9 * open);
      rune.current.scale.setScalar(open);
      rune.current.rotation.z = -t * 1.3;
      (ring.current.material as MeshBasicMaterial).opacity = 0.9 * fade;
      (rune.current.material as MeshBasicMaterial).opacity = 0.7 * fade;
      (pool.current.material as MeshBasicMaterial).opacity = 0.5 * open * fade * (0.8 + 0.2 * Math.sin(t * 14));
    }
    if (column.current) {
      const k = easeOut((t - OPEN) / RISE);
      column.current.visible = t >= OPEN && fade > 0;
      column.current.scale.set(1, Math.max(0.001, HEIGHT * k), 1);
      column.current.position.y = (HEIGHT * k) / 2;
      (column.current.material as MeshBasicMaterial).opacity = 0.35 * fade;
    }
    souls.current.forEach((soul, i) => {
      if (!soul) return;
      const p = paths[i];
      const k = clamp01((t - p.start) / 1.1);
      soul.visible = t >= p.start && k < 1;
      const r = 0.12 + 0.25 * k;
      const a = p.angle + Math.sin(k * Math.PI * 2) * 0.8;
      soul.position.set(Math.cos(a) * r + Math.sin(k * 9 + i) * p.sway, Math.sin(a) * r, 0.1 + 1.8 * easeOut(k));
      soul.scale.set(0.05, 0.05, 0.09 * (1 - k * 0.5));
      (soul.material as MeshBasicMaterial).opacity = Math.sin(k * Math.PI) * 0.9;
    });
  });

  return (
    <group position={[grave.x, grave.y, lift + 0.1]}>
      <mesh ref={pool} geometry={PLANE} visible={false} raycast={() => null} position={[0, 0, -0.01]}>
        <meshBasicMaterial color="#4dffd2" transparent opacity={0} depthWrite={false} blending={AdditiveBlending} toneMapped={false} />
      </mesh>
      <mesh ref={ring} geometry={RING} visible={false} raycast={() => null}>
        <meshBasicMaterial color="#b6fff0" transparent opacity={0} depthWrite={false} blending={AdditiveBlending} toneMapped={false} />
      </mesh>
      <mesh ref={rune} geometry={RUNE} visible={false} raycast={() => null}>
        <meshBasicMaterial color="#7affd9" transparent opacity={0} depthWrite={false} blending={AdditiveBlending} toneMapped={false} />
      </mesh>
      <group rotation={[Math.PI / 2, 0, 0]}>
        <mesh ref={column} geometry={COLUMN} visible={false} raycast={() => null} renderOrder={10}>
          <meshBasicMaterial color="#9ef7ff" transparent opacity={0} depthWrite={false} blending={AdditiveBlending} side={DoubleSide} toneMapped={false} />
        </mesh>
      </group>
      {paths.map((_, i) => (
        <mesh key={i} ref={(m) => { souls.current[i] = m; }} geometry={SOUL} visible={false} raycast={() => null} renderOrder={12}>
          <meshBasicMaterial color={i % 2 ? "#e6fffa" : "#8dffe0"} transparent opacity={0} depthWrite={false} blending={AdditiveBlending} toneMapped={false} />
        </mesh>
      ))}
    </group>
  );
}

function RisingEffect({ rising, liftAt, onDone }: { rising: Rising; liftAt: (x: number, y: number) => number; onDone: () => void; }) {
  const clock = useRef(0);
  const done = useRef(false);
  useFrame((state, delta) => {
    if (done.current) return;
    clock.current += Math.min(delta, 0.05);
    if (clock.current >= rising.end) { done.current = true; onDone(); return; }
    state.invalidate(); // the board renders on demand: keep frames coming
  });
  return <>{rising.graves.map((g, i) => <GraveLight key={i} grave={g} lift={liftAt(g.x, g.y)} clock={clock} />)}</>;
}

/** Grave light on every square a card is revived onto. */
export default function Revival({ liftAt }: { liftAt: (x: number, y: number) => number; }) {
  const [risings, finish] = useEffectQueue(risingOf);
  return <>{risings.map((r) => <RisingEffect key={r.key} rising={r} liftAt={liftAt} onDone={() => finish(r.key)} />)}</>;
}
