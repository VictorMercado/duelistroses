import { useEffect, useMemo, useRef } from "react";
import { useFrame } from "@react-three/fiber";
import { AdditiveBlending, DoubleSide, Group, Mesh, MeshBasicMaterial, PlaneGeometry, RingGeometry, Shape, ShapeGeometry } from "three";
import { catalogCard } from "@/game/catalog";
import { registerStrikes, type Strike } from "@/game/destruction";
import type { GameEvent } from "@/net/protocol";
import { castOf, clamp01, easeIn, easeOut, useEffectQueue } from "./effectQueue";

/*
 * Traps that catch a monster stepping near them (Bear Trap, Eatgaboon, House
 * of Adhesive Tape, Invisible Wire...): two toothed steel jaws flip up out of
 * the monster's square, hang a moment, and snap shut on it with a flash and a
 * burst of sparks. The monster stands until the jaws bite, then the
 * destruction layer (game/destruction) destroys it.
 */

const CATCHES = new Set(["trapDestroy"]);
const PLANE = new PlaneGeometry(1, 1);
const RING = new RingGeometry(0.3, 0.42, 36);

// Timeline, in seconds from the step. The jaws wait for the trap's card to flip up (see SpellCasts).
const RISE_AT = 0.45;
const RISE = 0.22; // flat on the ground to upright, open
const HANG = 0.16; // poised
const SNAP = 0.07; // shut
const BITE = RISE_AT + RISE + HANG + SNAP;
const AFTER = 0.55; // they hold shut, then sink away

const HINGE = 0.46; // half the gap between the hinges, along y
const JAW_W = 0.86;
const JAW_H = 0.62;
const SHUT = Math.asin(HINGE / JAW_H) + 0.06; // tilt (from upright) where the teeth meet over the middle
const SPARKS = 10;

const opOf = (num: number) => catalogCard(num)?.effect?.op;

interface Catch { key: string; x: number; y: number; cardId: number | null; end: number; }

function catchOf(events: GameEvent[], _view: unknown, _prior: unknown, key: string): Catch | null {
  const trap = castOf(events, "trap", CATCHES, opOf);
  if (!trap) return null;
  const caught = events.find((e) => e.type === "destroyed" && e.text === "trap" && e.cardId !== trap.cardId);
  if (!caught) return null;
  return { key, x: caught.x, y: caught.y, cardId: caught.cardId ?? null, end: BITE + AFTER + 0.1 };
}

// The caught monster is destroyed as the jaws bite.
registerStrikes("trapJaws", (events) => {
  const strikes = new Map<number, Strike>();
  const c = catchOf(events, null, null, "");
  if (c?.cardId != null) strikes.set(c.cardId, { at: BITE });
  return strikes;
});

/** One jaw: a steel plate with a row of teeth along its top edge, its hinge at y = 0. */
function jawGeometry() {
  const s = new Shape();
  const w = JAW_W / 2;
  const base = JAW_H * 0.68;
  s.moveTo(-w, 0);
  s.lineTo(w, 0);
  s.lineTo(w, base);
  const TEETH = 7;
  for (let i = 0; i < TEETH; i++) {
    const x0 = w - (i / TEETH) * JAW_W;
    const x1 = w - ((i + 1) / TEETH) * JAW_W;
    s.lineTo((x0 + x1) / 2, JAW_H);
    s.lineTo(x1, base);
  }
  s.lineTo(-w, 0);
  return new ShapeGeometry(s);
}

/**
 * The tilt of a jaw, from upright, towards the middle: -90° lies flat on the
 * ground outwards, 0 stands up open, SHUT meets the other jaw.
 */
function tiltAt(t: number) {
  if (t < RISE_AT) return -Math.PI / 2;
  if (t < RISE_AT + RISE) return -Math.PI / 2 * (1 - easeOut((t - RISE_AT) / RISE));
  if (t < RISE_AT + RISE + HANG) return -0.12 * Math.sin(((t - RISE_AT - RISE) / HANG) * Math.PI); // a wind-up, leaning back
  if (t < BITE) return SHUT * easeIn((t - RISE_AT - RISE - HANG) / SNAP);
  return SHUT;
}

function CatchEffect({ caught, liftAt, onDone }: { caught: Catch; liftAt: (x: number, y: number) => number; onDone: () => void; }) {
  const geometry = useMemo(() => jawGeometry(), []);
  useEffect(() => () => geometry.dispose(), [geometry]);
  const clock = useRef(0);
  const done = useRef(false);
  const root = useRef<Group>(null);
  const jaws = useRef<(Group | null)[]>([]);
  const steel = useRef<MeshBasicMaterial[]>([]);
  const flash = useRef<Mesh>(null);
  const ring = useRef<Mesh>(null);
  const warn = useRef<Mesh>(null);
  const sparks = useRef<(Mesh | null)[]>([]);
  const lift = liftAt(caught.x, caught.y);

  useFrame((state, delta) => {
    if (done.current) return;
    clock.current += Math.min(delta, 0.05);
    const t = clock.current;
    const tilt = tiltAt(t);
    // side -1 hinges on the south edge and closes north; side 1 the other way.
    jaws.current.forEach((jaw, i) => {
      if (!jaw) return;
      const side = i === 0 ? -1 : 1;
      jaw.rotation.x = side < 0 ? Math.PI / 2 - tilt : Math.PI / 2 + tilt;
    });
    // Shut, they shudder, then sink into the ground and fade.
    const after = t - BITE;
    const sink = clamp01((after - AFTER * 0.45) / (AFTER * 0.55));
    if (root.current) {
      root.current.visible = t >= RISE_AT - 0.05;
      const shake = after >= 0 && after < 0.2 ? Math.sin(after * 120) * 0.025 * (1 - after / 0.2) : 0;
      root.current.position.set(caught.x + shake, caught.y, lift + 0.1 - sink * 0.3);
    }
    steel.current.forEach((m) => { m.opacity = 1 - sink; });
    if (warn.current) {
      const k = clamp01(t / RISE_AT);
      warn.current.visible = t < BITE;
      (warn.current.material as MeshBasicMaterial).opacity = 0.55 * k * (0.6 + 0.4 * Math.sin(t * 40));
    }
    const kb = clamp01(after / 0.35);
    if (flash.current) {
      flash.current.visible = after >= 0 && kb < 1;
      flash.current.scale.setScalar(0.6 + 0.8 * easeOut(kb));
      (flash.current.material as MeshBasicMaterial).opacity = 0.95 * (1 - kb);
    }
    if (ring.current) {
      ring.current.visible = after >= 0 && kb < 1;
      ring.current.scale.setScalar(0.6 + 2 * easeOut(kb));
      (ring.current.material as MeshBasicMaterial).opacity = 0.9 * (1 - kb);
    }
    sparks.current.forEach((spark, i) => {
      if (!spark) return;
      const k = clamp01(after / 0.45);
      spark.visible = after >= 0 && k < 1;
      const a = (i / SPARKS) * Math.PI * 2 + 0.3;
      const reach = 0.15 + 0.55 * easeOut(k);
      spark.position.set(caught.x + Math.cos(a) * reach * 0.7, caught.y + Math.sin(a) * reach * 0.25, lift + 0.1 + 0.5 + 0.35 * Math.sin(k * Math.PI) - 0.3 * k);
      (spark.material as MeshBasicMaterial).opacity = 1 - k;
    });
    if (t >= caught.end) { done.current = true; onDone(); return; }
    state.invalidate(); // the board renders on demand: keep frames coming
  });

  return (
    <>
      {/* A red warning glow on the square as the trap springs. */}
      <mesh ref={warn} geometry={PLANE} position={[caught.x, caught.y, lift + 0.08]} raycast={() => null}>
        <meshBasicMaterial color="#ff2020" transparent opacity={0} depthWrite={false} blending={AdditiveBlending} toneMapped={false} />
      </mesh>
      <group ref={root} visible={false}>
        {[-1, 1].map((side, i) => (
          <group key={side} position={[0, side * HINGE, 0]} ref={(g) => { jaws.current[i] = g; }}>
            {/* Steel, with a darker plate behind so it reads as metal from either side. */}
            <mesh geometry={geometry} raycast={() => null} renderOrder={10}>
              <meshBasicMaterial ref={(m) => { if (m) steel.current[i * 2] = m; }} color="#b9c2cc" side={DoubleSide} transparent toneMapped={false} />
            </mesh>
            <mesh geometry={geometry} raycast={() => null} scale={[0.92, 0.8, 1]} position={[0, 0.02, side * 0.002]} renderOrder={11}>
              <meshBasicMaterial ref={(m) => { if (m) steel.current[i * 2 + 1] = m; }} color="#5d6873" side={DoubleSide} transparent toneMapped={false} />
            </mesh>
          </group>
        ))}
      </group>
      <group position={[caught.x, caught.y, lift + 0.55]}>
        <mesh ref={flash} geometry={PLANE} visible={false} raycast={() => null} renderOrder={12}>
          <meshBasicMaterial color="#fff1c4" transparent opacity={0} depthWrite={false} blending={AdditiveBlending} toneMapped={false} />
        </mesh>
      </group>
      <mesh ref={ring} geometry={RING} position={[caught.x, caught.y, lift + 0.12]} visible={false} raycast={() => null}>
        <meshBasicMaterial color="#ffd27a" transparent opacity={0} depthWrite={false} blending={AdditiveBlending} toneMapped={false} />
      </mesh>
      {Array.from({ length: SPARKS }, (_, i) => (
        <mesh key={i} ref={(m) => { sparks.current[i] = m; }} geometry={PLANE} scale={0.05} visible={false} raycast={() => null} renderOrder={13}>
          <meshBasicMaterial color={i % 2 ? "#ffe08a" : "#ffffff"} transparent opacity={0} depthWrite={false} blending={AdditiveBlending} toneMapped={false} />
        </mesh>
      ))}
    </>
  );
}

/** Steel jaws for every trap that catches a monster stepping in. */
export default function TrapJaws({ liftAt }: { liftAt: (x: number, y: number) => number; }) {
  const [catches, finish] = useEffectQueue(catchOf);
  return <>{catches.map((c) => <CatchEffect key={c.key} caught={c} liftAt={liftAt} onDone={() => finish(c.key)} />)}</>;
}
