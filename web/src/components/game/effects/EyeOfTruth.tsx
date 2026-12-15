import { useMemo, useRef } from "react";
import { useFrame } from "@react-three/fiber";
import { AdditiveBlending, CanvasTexture, CylinderGeometry, DoubleSide, Group, Mesh, MeshBasicMaterial, PlaneGeometry, Quaternion, SRGBColorSpace, Vector3 } from "three";
import { catalogCard } from "@/game/catalog";
import { playSfx } from "@/game/sfx";
import type { GameEvent, GameView } from "@/net/protocol";
import { castOf, clamp01, easeOut, leaderAt, useEffectQueue } from "../effectQueue";
import type { EffectProps } from "./types";

/*
 * The Eye of Truth (see the enemy hands): a great eye opens in the air over
 * each enemy deck leader and a beam of light sweeps back and forth across
 * the ground around it, then the eye closes. The hand reveal itself is
 * already shown elsewhere; this is only the cast.
 */

const OPS = new Set(["peekHand"]);
const opOf = (num: number) => catalogCard(num)?.effect?.op;
const reducedMotion = () => window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;

const PLANE = new PlaneGeometry(1, 1);
// A cone with its tip at the origin, pointing down its -y: scaled along y to reach the ground.
const BEAM = new CylinderGeometry(0.015, 0.3, 1, 24, 1, true).translate(0, -0.5, 0);
const DOWN = new Vector3(0, -1, 0);

const AFTER_CAST = 0.5;
const OPEN = 0.35;
const SWEEP = 1.3;
const CLOSE = 0.3;
const END = AFTER_CAST + OPEN + SWEEP + CLOSE + 0.05;
const HEIGHT = 1.15;
const REACH = 0.95; // how far the beam's spot swings either side of the leader

let eyeTex: CanvasTexture | null = null;
/** An almond eye with a violet-gold iris, painted once. */
function eyeTexture() {
  if (eyeTex) return eyeTex;
  const c = document.createElement("canvas");
  c.width = 256; c.height = 128;
  const g = c.getContext("2d")!;
  const almond = () => {
    g.beginPath();
    g.moveTo(8, 64);
    g.quadraticCurveTo(128, -30, 248, 64);
    g.quadraticCurveTo(128, 158, 8, 64);
    g.closePath();
  };
  g.shadowColor = "#ffd36b";
  g.shadowBlur = 14;
  almond();
  g.fillStyle = "#fffaf0";
  g.fill();
  g.shadowBlur = 0;
  g.save();
  almond();
  g.clip();
  const iris = g.createRadialGradient(128, 64, 4, 128, 64, 40);
  iris.addColorStop(0, "#fff2b0");
  iris.addColorStop(0.35, "#e0a423");
  iris.addColorStop(0.8, "#7a2fb8");
  iris.addColorStop(1, "#2a0b45");
  g.fillStyle = iris;
  g.beginPath();
  g.arc(128, 64, 40, 0, Math.PI * 2);
  g.fill();
  g.fillStyle = "#120318";
  g.beginPath();
  g.ellipse(128, 64, 9, 22, 0, 0, Math.PI * 2);
  g.fill();
  g.fillStyle = "rgba(255,255,255,0.9)";
  g.beginPath();
  g.arc(116, 52, 7, 0, Math.PI * 2);
  g.fill();
  g.restore();
  g.lineWidth = 6;
  g.strokeStyle = "#c8962a";
  almond();
  g.stroke();
  eyeTex = new CanvasTexture(c);
  eyeTex.colorSpace = SRGBColorSpace;
  return eyeTex;
}

/** The seats on another team than `seat`, still in the duel. */
function enemySeatsOf(seat: number, view: GameView, prior: GameView | null) {
  const seats = (prior ?? view).seats;
  const team = seats.find((s) => s.index === seat)?.team;
  return seats.filter((s) => s.alive && s.team !== team);
}

interface Watch { key: string; leaders: { x: number; y: number; }[]; }

function make(events: GameEvent[], view: GameView, prior: GameView | null, key: string): Watch | null {
  const cast = castOf(events, "spell", OPS, opOf);
  if (!cast) return null;
  const leaders = enemySeatsOf(cast.seat, view, prior).flatMap((s) => leaderAt(s.index, view, prior) ?? []);
  return leaders.length ? { key, leaders } : null;
}

function Eye({ at, lift, upright, clock, still }: { at: { x: number; y: number; }; lift: number; upright: number; clock: { current: number; }; still: boolean; }) {
  const eye = useRef<Mesh>(null);
  const aura = useRef<Mesh>(null);
  const beam = useRef<Group>(null);
  const spot = useRef<Mesh>(null);
  const tmp = useMemo(() => ({ dir: new Vector3(), q: new Quaternion() }), []);

  useFrame(() => {
    const t = clock.current - AFTER_CAST;
    const open = easeOut(t / OPEN) * (1 - clamp01((t - OPEN - SWEEP) / CLOSE));
    if (eye.current) {
      eye.current.visible = t >= 0 && open > 0;
      // The lids part: the eye opens from a slit.
      eye.current.scale.set(0.95, 0.48 * Math.max(0.04, open), 1);
      (eye.current.material as MeshBasicMaterial).opacity = clamp01(t / 0.15) * Math.min(1, open * 3);
    }
    if (aura.current) {
      aura.current.visible = eye.current?.visible ?? false;
      aura.current.scale.setScalar(1.3 + (still ? 0 : 0.08 * Math.sin(t * 9)));
      (aura.current.material as MeshBasicMaterial).opacity = 0.45 * open;
    }
    // The beam sweeps side to side (in the viewer's left-right), twice.
    const k = clamp01((t - OPEN) / SWEEP);
    const on = t >= OPEN && k < 1;
    const fade = Math.min(1, k * 6, (1 - k) * 6);
    const swing = still ? 0 : Math.sin(k * Math.PI * 4) * REACH;
    const sx = Math.cos(upright) * swing, sy = Math.sin(upright) * swing;
    if (spot.current) {
      spot.current.visible = on;
      spot.current.position.set(sx, sy, -HEIGHT + 0.03);
      (spot.current.material as MeshBasicMaterial).opacity = 0.7 * fade;
    }
    if (beam.current) {
      beam.current.visible = on;
      tmp.dir.set(sx, sy, -HEIGHT);
      const length = tmp.dir.length();
      tmp.q.setFromUnitVectors(DOWN, tmp.dir.normalize());
      beam.current.quaternion.copy(tmp.q);
      beam.current.scale.set(1, length, 1);
      beam.current.children.forEach((m) => { ((m as Mesh).material as MeshBasicMaterial).opacity = (m.userData.peak as number) * fade; });
    }
  });

  return (
    <group position={[at.x, at.y, lift + 0.1 + HEIGHT]}>
      <group ref={beam} visible={false}>
        <mesh geometry={BEAM} raycast={() => null} renderOrder={11} userData={{ peak: 0.3 }}>
          <meshBasicMaterial color="#ffe28a" transparent opacity={0} depthWrite={false} blending={AdditiveBlending} side={DoubleSide} toneMapped={false} />
        </mesh>
        <mesh geometry={BEAM} scale={[0.4, 1, 0.4]} raycast={() => null} renderOrder={12} userData={{ peak: 0.45 }}>
          <meshBasicMaterial color="#fff8dc" transparent opacity={0} depthWrite={false} blending={AdditiveBlending} side={DoubleSide} toneMapped={false} />
        </mesh>
      </group>
      <mesh ref={spot} geometry={PLANE} scale={[0.75, 0.75, 1]} visible={false} raycast={() => null} renderOrder={10}>
        <meshBasicMaterial color="#ffd970" transparent opacity={0} depthWrite={false} blending={AdditiveBlending} toneMapped={false} />
      </mesh>
      <group rotation={[0, 0, upright]}>
        <mesh ref={aura} geometry={PLANE} scale={1.3} visible={false} raycast={() => null} renderOrder={12}>
          <meshBasicMaterial color="#8a3cff" transparent opacity={0} depthWrite={false} blending={AdditiveBlending} toneMapped={false} />
        </mesh>
        <mesh ref={eye} geometry={PLANE} visible={false} raycast={() => null} position={[0, 0, 0.01]} renderOrder={14}>
          <meshBasicMaterial map={eyeTexture()} transparent opacity={0} depthWrite={false} toneMapped={false} />
        </mesh>
      </group>
    </group>
  );
}

function WatchEffect({ watch, liftAt, upright, onDone }: { watch: Watch; liftAt: EffectProps["liftAt"]; upright: number; onDone: () => void; }) {
  const clock = useRef(0);
  const done = useRef(false);
  const heard = useRef(false);
  const still = useMemo(() => reducedMotion(), []);
  useFrame((state, delta) => {
    if (done.current) return;
    clock.current += Math.min(delta, 0.05);
    if (clock.current >= END) { done.current = true; onDone(); return; }
    if (!heard.current && clock.current >= AFTER_CAST) { heard.current = true; playSfx("infoUp", 0.4); }
    state.invalidate();
  });
  return <>{watch.leaders.map((l, i) => <Eye key={i} at={l} lift={liftAt(l.x, l.y)} upright={upright} clock={clock} still={still} />)}</>;
}

/** An all-seeing eye over every enemy leader (The Eye of Truth). */
export default function EyeOfTruth({ liftAt, upright }: EffectProps) {
  const [watches, finish] = useEffectQueue(make);
  return <>{watches.map((w) => <WatchEffect key={w.key} watch={w} liftAt={liftAt} upright={upright} onDone={() => finish(w.key)} />)}</>;
}
