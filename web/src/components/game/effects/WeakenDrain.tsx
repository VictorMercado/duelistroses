import { useRef } from "react";
import { useFrame } from "@react-three/fiber";
import { AdditiveBlending, DoubleSide, Mesh, MeshBasicMaterial, PlaneGeometry, RingGeometry, Shape, ShapeGeometry, SphereGeometry } from "three";
import type { GameEvent, GameView } from "@/net/protocol";
import { playSfx } from "@/game/sfx";
import { clamp01, easeIn, easeOut, useEffectQueue } from "../effectQueue";
import type { EffectProps } from "./types";

/*
 * Monsters that sap ATK/DEF (Sectarian of Secrets, Skull Stalker, Fungi of
 * the Musk, Tongyo: weakenFoe; Korogashi: weakenCross): crimson waves lash
 * out from the source (a siphon arc to the foe, or a 4-way cross blast) and
 * red down-chevrons drain from each weakened target. If a negative `boost`
 * event is already in the step, PowerSurge draws the chevrons so this effect
 * draws only the source-to-target link / cross wave.
 */

const RING = new RingGeometry(0.38, 0.48, 36);
const PLANE = new PlaneGeometry(1, 1);
const ORB = new SphereGeometry(1, 8, 6);
const CHEVRON = (() => {
  const s = new Shape();
  s.moveTo(-0.22, -0.06);
  s.lineTo(0, 0.12);
  s.lineTo(0.22, -0.06);
  s.lineTo(0.22, -0.13);
  s.lineTo(0, 0.05);
  s.lineTo(-0.22, -0.13);
  s.closePath();
  return new ShapeGeometry(s);
})();

const CARDINALS: readonly [number, number][] = [[1, 0], [-1, 0], [0, 1], [0, -1]];
const ORBS = 10;
const CHEVRONS = 3;

const reducedMotion = () => window.matchMedia?.("(prefers-reduced-motion: reduce)").matches ?? false;

interface Target { x: number; y: number; }
interface Weaken {
  key: string;
  op: "weakenFoe" | "weakenCross";
  from: Target;
  targets: Target[];
  drawChevrons: boolean;
  reduced: boolean;
  end: number;
}

function weakenOf(events: GameEvent[], view: GameView, prior: GameView | null, key: string): Weaken | null {
  const ab = events.find((e) => e.type === "ability" && (e.op === "weakenFoe" || e.op === "weakenCross"));
  if (!ab) return null;
  const op = ab.op as "weakenFoe" | "weakenCross";
  const from = { x: ab.x, y: ab.y };
  const drawChevrons = !events.some((e) => e.type === "boost" && (e.amount ?? 0) < 0);

  // Find weakened monsters by comparing atkMod/defMod against prior, or via event target / adjacency.
  const targets: Target[] = [];
  if (prior) {
    const before = new Map(prior.cards.map((c) => [c.id, c]));
    for (const c of view.cards) {
      const p = before.get(c.id);
      if (p && ((c.atkMod ?? 0) < (p.atkMod ?? 0) || (c.defMod ?? 0) < (p.defMod ?? 0))) {
        targets.push({ x: c.x, y: c.y });
      }
    }
  }
  if (!targets.length && ab.target !== undefined) {
    const t = view.cards.find((c) => c.id === ab.target) ?? prior?.cards.find((c) => c.id === ab.target);
    if (t) targets.push({ x: t.x, y: t.y });
  }
  if (!targets.length && op === "weakenCross") {
    for (const [dx, dy] of CARDINALS) {
      const x = from.x + dx;
      const y = from.y + dy;
      if (view.cards.some((c) => c.x === x && c.y === y)) targets.push({ x, y });
    }
  }
  if (!targets.length && op === "weakenFoe") {
    const adj = view.cards.find(
      (c) => c.id !== ab.cardId && Math.abs(c.x - from.x) + Math.abs(c.y - from.y) === 1,
    );
    if (adj) targets.push({ x: adj.x, y: adj.y });
  }

  const reduced = reducedMotion();
  return { key, op, from, targets, drawChevrons, reduced, end: reduced ? 0.9 : 1.55 };
}

function SiphonArc({ from, to, liftAt, clock, reduced }: {
  from: Target; to: Target; liftAt: (x: number, y: number) => number; clock: { current: number }; reduced: boolean;
}) {
  const orbs = useRef<(Mesh | null)[]>([]);
  const beam = useRef<Mesh>(null);
  const dx = from.x - to.x;
  const dy = from.y - to.y;
  const len = Math.hypot(dx, dy) || 1;
  const angle = Math.atan2(dy, dx);
  const nx = -dy / len;
  const ny = dx / len;
  const liftTo = liftAt(to.x, to.y) + 0.22;
  const liftFrom = liftAt(from.x, from.y) + 0.22;

  useFrame(() => {
    const t = clock.current;
    if (beam.current) {
      const k = clamp01(t / (reduced ? 0.8 : 0.95));
      beam.current.visible = k > 0 && k < 1;
      (beam.current.material as MeshBasicMaterial).opacity = 0.5 * Math.sin(k * Math.PI);
    }
    orbs.current.forEach((orb, i) => {
      if (!orb) return;
      if (reduced) { orb.visible = false; return; }
      const start = (i / ORBS) * 0.55;
      const k = clamp01((t - start) / 0.45);
      orb.visible = t >= start && k < 1;
      const sway = 0.1 * Math.sin(k * Math.PI * 2 + i * 1.1) * Math.sin(k * Math.PI);
      // Drain flows from target back toward the weakening monster.
      orb.position.set(
        to.x + dx * k + nx * sway,
        to.y + dy * k + ny * sway,
        liftTo + (liftFrom - liftTo) * k + 0.45 * 4 * k * (1 - k),
      );
      orb.scale.setScalar((i % 2 === 0 ? 0.075 : 0.05) * (0.7 + 0.5 * Math.sin(k * Math.PI)));
      (orb.material as MeshBasicMaterial).opacity = 0.95 * Math.sin(k * Math.PI);
    });
  });

  return (
    <>
      <mesh
        ref={beam}
        geometry={PLANE}
        position={[(from.x + to.x) / 2, (from.y + to.y) / 2, Math.max(liftFrom, liftTo) + 0.04]}
        rotation={[0, 0, angle]}
        scale={[len, 0.14, 1]}
        visible={false}
        raycast={() => null}
        renderOrder={10}
      >
        <meshBasicMaterial color="#ff2a3c" transparent opacity={0} depthWrite={false} blending={AdditiveBlending} toneMapped={false} />
      </mesh>
      {Array.from({ length: ORBS }, (_, i) => (
        <mesh key={i} ref={(m) => { orbs.current[i] = m; }} geometry={ORB} visible={false} raycast={() => null} renderOrder={12}>
          <meshBasicMaterial color={i % 3 === 0 ? "#ff99a4" : "#e6192e"} transparent opacity={0} depthWrite={false} blending={AdditiveBlending} toneMapped={false} />
        </mesh>
      ))}
    </>
  );
}

function CrossWave({ from, liftAt, clock, reduced }: {
  from: Target; liftAt: (x: number, y: number) => number; clock: { current: number }; reduced: boolean;
}) {
  const arms = useRef<(Mesh | null)[]>([]);
  const center = useRef<Mesh>(null);
  const lift = liftAt(from.x, from.y) + 0.14;

  useFrame(() => {
    const t = clock.current;
    const dur = reduced ? 0.75 : 0.85;
    const k = clamp01(t / dur);
    if (center.current) {
      center.current.visible = k > 0 && k < 1;
      center.current.scale.setScalar(reduced ? 0.9 : 0.35 + 1.05 * easeOut(k));
      (center.current.material as MeshBasicMaterial).opacity = 0.85 * Math.sin(k * Math.PI);
    }
    arms.current.forEach((arm, i) => {
      if (!arm) return;
      const [dx, dy] = CARDINALS[i];
      const ext = reduced ? 1 : easeOut(clamp01(t / 0.35));
      const fade = 1 - easeIn(clamp01((t - 0.35) / (dur - 0.35)));
      arm.visible = k > 0 && k < 1;
      arm.position.set(from.x + dx * (0.55 * ext), from.y + dy * (0.55 * ext), lift + 0.02);
      arm.scale.set(dx !== 0 ? 1.15 * ext : 0.32, dy !== 0 ? 1.15 * ext : 0.32, 1);
      (arm.material as MeshBasicMaterial).opacity = 0.8 * fade;
    });
  });

  return (
    <>
      <mesh ref={center} geometry={RING} position={[from.x, from.y, lift]} visible={false} raycast={() => null} renderOrder={11}>
        <meshBasicMaterial color="#ff5263" transparent opacity={0} depthWrite={false} blending={AdditiveBlending} toneMapped={false} />
      </mesh>
      {CARDINALS.map((_, i) => (
        <mesh key={i} ref={(m) => { arms.current[i] = m; }} geometry={PLANE} visible={false} raycast={() => null} renderOrder={11}>
          <meshBasicMaterial color="#d9162a" transparent opacity={0} depthWrite={false} blending={AdditiveBlending} toneMapped={false} />
        </mesh>
      ))}
    </>
  );
}

function DrainChevrons({ target, lift, clock, reduced }: {
  target: Target; lift: number; clock: { current: number }; reduced: boolean;
}) {
  const ring = useRef<Mesh>(null);
  const chevrons = useRef<(Mesh | null)[]>([]);

  useFrame(() => {
    const t = clock.current - 0.15;
    if (ring.current) {
      const r = clamp01(t / 0.65);
      ring.current.visible = t >= 0 && r < 1;
      ring.current.scale.setScalar(reduced ? 0.9 : 1.25 - 0.7 * easeOut(r));
      (ring.current.material as MeshBasicMaterial).opacity = 0.9 * Math.sin(r * Math.PI);
    }
    chevrons.current.forEach((ch, i) => {
      if (!ch) return;
      const c = clamp01((t - i * 0.16) / (reduced ? 0.55 : 0.65));
      ch.visible = c > 0 && c < 1;
      const sink = reduced ? 0.5 : easeOut(c);
      ch.position.z = 1.05 - 0.95 * sink;
      (ch.material as MeshBasicMaterial).opacity = Math.sin(c * Math.PI);
    });
  });

  return (
    <group position={[target.x, target.y, lift + 0.13]}>
      <mesh ref={ring} geometry={RING} visible={false} raycast={() => null} renderOrder={11}>
        <meshBasicMaterial color="#ff4757" transparent opacity={0} depthWrite={false} blending={AdditiveBlending} toneMapped={false} />
      </mesh>
      {Array.from({ length: CHEVRONS }, (_, i) => (
        <mesh key={i} ref={(m) => { chevrons.current[i] = m; }} geometry={CHEVRON} rotation={[Math.PI / 2, 0, Math.PI]} visible={false} raycast={() => null} renderOrder={12}>
          <meshBasicMaterial color={i === 1 ? "#ffb3ba" : "#ff2e40"} transparent opacity={0} depthWrite={false} blending={AdditiveBlending} side={DoubleSide} toneMapped={false} />
        </mesh>
      ))}
    </group>
  );
}

function WeakenEffect({ weaken, liftAt, onDone }: {
  weaken: Weaken; liftAt: (x: number, y: number) => number; onDone: () => void;
}) {
  const clock = useRef(0);
  const done = useRef(false);
  const sounded = useRef(false);

  useFrame((state, delta) => {
    if (done.current) return;
    if (!sounded.current) {
      sounded.current = true;
      playSfx("effect", 0.5);
    }
    clock.current += Math.min(delta, 0.05);
    if (clock.current >= weaken.end) { done.current = true; onDone(); return; }
    state.invalidate();
  });

  return (
    <>
      {weaken.op === "weakenCross"
        ? <CrossWave from={weaken.from} liftAt={liftAt} clock={clock} reduced={weaken.reduced} />
        : weaken.targets.map((t, i) => (
          <SiphonArc key={i} from={weaken.from} to={t} liftAt={liftAt} clock={clock} reduced={weaken.reduced} />
        ))}
      {weaken.drawChevrons && weaken.targets.map((t, i) => (
        <DrainChevrons key={i} target={t} lift={liftAt(t.x, t.y)} clock={clock} reduced={weaken.reduced} />
      ))}
    </>
  );
}

/** Crimson drain and cross-wave for weakenFoe and weakenCross monster abilities. */
export default function WeakenDrain({ liftAt }: EffectProps) {
  const [items, finish] = useEffectQueue(weakenOf);
  return <>{items.map((w) => <WeakenEffect key={w.key} weaken={w} liftAt={liftAt} onDone={() => finish(w.key)} />)}</>;
}
