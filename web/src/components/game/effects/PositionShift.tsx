import { useRef } from "react";
import { useFrame } from "@react-three/fiber";
import {
  AdditiveBlending, Mesh, MeshBasicMaterial, PlaneGeometry, RingGeometry, SphereGeometry,
} from "three";
import type { GameEvent, GameView } from "@/net/protocol";
import { playSfx } from "@/game/sfx";
import { clamp01, easeIn, easeOut, useEffectQueue } from "../effectQueue";
import type { EffectProps } from "./types";

/*
 * Position shift (The Drdek, Key Mace): a magnetic pulse radiates from the
 * source monster across the board, and each target spins in a bright orbital
 * arc as it snaps into its new battle position.
 */

const WAVE_RING = new RingGeometry(0.42, 0.5, 48);
const ARC_RING = new RingGeometry(0.36, 0.44, 32, 1, 0, Math.PI * 1.15);
const PLANE = new PlaneGeometry(1, 1);
const SPARK = new SphereGeometry(1, 8, 6);

const WAVE_DUR = 0.85;
const SPIN_DUR = 0.72;
const TARGET_SPARKS = 4;
const REDUCED_END = 0.5;

const reducedMotion = () => window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;

interface Pt { x: number; y: number; }
interface ShiftTarget { x: number; y: number; toDefense: boolean; at: number; }
interface PositionShiftItem {
  key: string;
  source: Pt;
  targets: ShiftTarget[];
  maxDist: number;
  reduced: boolean;
  end: number;
}

function make(events: GameEvent[], view: GameView, prior: GameView | null, key: string): PositionShiftItem | null {
  const ab = events.find((e) => e.type === "ability" && e.op === "position");
  if (!ab) return null;
  const source: Pt = { x: ab.x, y: ab.y };

  const posEvents = events.filter((e) => e.type === "position");
  const rawTargets: { x: number; y: number; toDefense: boolean }[] = [];

  if (posEvents.length > 0) {
    for (const e of posEvents) {
      const card = e.cardId != null ? view.cards.find((c) => c.id === e.cardId) : undefined;
      rawTargets.push({ x: e.x, y: e.y, toDefense: card?.defense ?? true });
    }
  } else if (prior) {
    // Fallback if position events weren't emitted: detect cards whose defense flag flipped.
    for (const c of view.cards) {
      const prev = prior.cards.find((p) => p.id === c.id);
      if (prev && prev.defense !== c.defense) {
        rawTargets.push({ x: c.x, y: c.y, toDefense: c.defense });
      }
    }
  }

  let maxDist = 2.5;
  let maxAt = 0.15;
  const targets: ShiftTarget[] = rawTargets.map((t) => {
    const dist = Math.hypot(t.x - source.x, t.y - source.y);
    if (dist > maxDist) maxDist = dist;
    const at = 0.1 + Math.min(dist * 0.065, 0.45);
    if (at > maxAt) maxAt = at;
    return { ...t, at };
  });

  const reduced = !!reducedMotion();
  return {
    key,
    source,
    targets,
    maxDist,
    reduced,
    end: reduced ? REDUCED_END : Math.max(WAVE_DUR + 0.15, maxAt + SPIN_DUR + 0.1),
  };
}

function TargetSpin({ target, liftAt, clock, reduced }: {
  target: ShiftTarget;
  liftAt: (x: number, y: number) => number;
  clock: { current: number; };
  reduced: boolean;
}) {
  const arcA = useRef<Mesh>(null);
  const arcB = useRef<Mesh>(null);
  const flash = useRef<Mesh>(null);
  const sparks = useRef<(Mesh | null)[]>([]);

  const lift = liftAt(target.x, target.y) + 0.15;
  const dir = target.toDefense ? -1 : 1;
  const primary = target.toDefense ? "#5cc8ff" : "#ffad42";
  const accent = target.toDefense ? "#c9efff" : "#ffe6b3";

  useFrame(() => {
    if (reduced) {
      const a = Math.sin(clamp01(clock.current / REDUCED_END) * Math.PI);
      if (flash.current) {
        flash.current.visible = a > 0.01;
        (flash.current.material as MeshBasicMaterial).opacity = 0.55 * a;
      }
      return;
    }

    const t = clock.current - target.at;
    const k = clamp01(t / SPIN_DUR);
    const on = t >= 0 && k < 1;
    const spin = easeOut(k) * Math.PI * 1.75 * dir;
    const envelope = Math.sin(k * Math.PI);

    if (arcA.current) {
      arcA.current.visible = on;
      arcA.current.rotation.z = spin;
      arcA.current.scale.setScalar(1.3 - 0.35 * easeOut(k));
      (arcA.current.material as MeshBasicMaterial).opacity = 0.92 * envelope;
    }
    if (arcB.current) {
      arcB.current.visible = on;
      arcB.current.rotation.z = spin + Math.PI;
      arcB.current.scale.setScalar(1.15 - 0.25 * easeOut(k));
      (arcB.current.material as MeshBasicMaterial).opacity = 0.78 * envelope;
    }
    if (flash.current) {
      const fk = clamp01((k - 0.45) / 0.55);
      flash.current.visible = on && fk > 0;
      (flash.current.material as MeshBasicMaterial).opacity = 0.55 * Math.sin(fk * Math.PI);
    }

    sparks.current.forEach((s, i) => {
      if (!s) return;
      s.visible = on;
      const angle = spin + (i / TARGET_SPARKS) * Math.PI * 2;
      const radius = 0.52 - 0.14 * easeOut(k);
      s.position.set(Math.cos(angle) * radius, Math.sin(angle) * radius, 0.08 + 0.12 * envelope);
      s.scale.setScalar(0.048 * envelope);
      (s.material as MeshBasicMaterial).opacity = 0.95 * envelope;
    });
  });

  return (
    <group position={[target.x, target.y, lift]}>
      <mesh ref={arcA} geometry={ARC_RING} visible={false} raycast={() => null} renderOrder={12}>
        <meshBasicMaterial color={primary} transparent opacity={0} depthWrite={false} blending={AdditiveBlending} toneMapped={false} />
      </mesh>
      <mesh ref={arcB} geometry={ARC_RING} visible={false} raycast={() => null} renderOrder={12}>
        <meshBasicMaterial color={accent} transparent opacity={0} depthWrite={false} blending={AdditiveBlending} toneMapped={false} />
      </mesh>
      <mesh ref={flash} geometry={PLANE} scale={[0.76, 1.04, 1]} visible={false} raycast={() => null} renderOrder={11}>
        <meshBasicMaterial color={primary} transparent opacity={0} depthWrite={false} blending={AdditiveBlending} toneMapped={false} />
      </mesh>
      {Array.from({ length: TARGET_SPARKS }, (_, i) => (
        <mesh key={i} ref={(m) => { sparks.current[i] = m; }} geometry={SPARK} visible={false} raycast={() => null} renderOrder={13}>
          <meshBasicMaterial color={i % 2 === 0 ? accent : primary} transparent opacity={0} depthWrite={false} blending={AdditiveBlending} toneMapped={false} />
        </mesh>
      ))}
    </group>
  );
}

function PositionShiftVisual({ item, liftAt, onDone }: {
  item: PositionShiftItem;
  liftAt: (x: number, y: number) => number;
  onDone: () => void;
}) {
  const clock = useRef(0);
  const done = useRef(false);
  const played = useRef(false);
  const wave1 = useRef<Mesh>(null);
  const wave2 = useRef<Mesh>(null);
  const core = useRef<Mesh>(null);

  const liftSrc = liftAt(item.source.x, item.source.y) + 0.14;
  const waveSpan = Math.min(Math.max(item.maxDist * 2.1, 4.5), 11);

  useFrame((state, delta) => {
    if (done.current) return;
    if (!played.current) {
      played.current = true;
      playSfx("effect", 0.65);
    }
    clock.current += Math.min(delta, 0.05);
    const t = clock.current;
    if (t >= item.end) {
      done.current = true;
      onDone();
      return;
    }

    if (item.reduced) {
      const a = Math.sin(clamp01(t / REDUCED_END) * Math.PI);
      if (core.current) {
        core.current.visible = a > 0.01;
        (core.current.material as MeshBasicMaterial).opacity = 0.65 * a;
      }
      state.invalidate();
      return;
    }

    const k1 = clamp01(t / WAVE_DUR);
    if (wave1.current) {
      wave1.current.visible = k1 < 1;
      wave1.current.scale.setScalar(0.5 + waveSpan * easeOut(k1));
      (wave1.current.material as MeshBasicMaterial).opacity = 0.85 * (1 - easeIn(k1));
    }

    const k2 = clamp01((t - 0.14) / (WAVE_DUR - 0.08));
    if (wave2.current) {
      wave2.current.visible = t >= 0.14 && k2 < 1;
      wave2.current.scale.setScalar(0.4 + waveSpan * 0.85 * easeOut(k2));
      (wave2.current.material as MeshBasicMaterial).opacity = 0.65 * (1 - easeIn(k2));
    }

    if (core.current) {
      const kc = clamp01(t / 0.55);
      core.current.visible = kc < 1;
      (core.current.material as MeshBasicMaterial).opacity = 0.7 * Math.sin(kc * Math.PI);
    }

    state.invalidate();
  });

  return (
    <>
      <group position={[item.source.x, item.source.y, liftSrc]}>
        <mesh ref={core} geometry={PLANE} scale={[0.85, 1.1, 1]} visible={false} raycast={() => null} renderOrder={10}>
          <meshBasicMaterial color="#7da8ff" transparent opacity={0} depthWrite={false} blending={AdditiveBlending} toneMapped={false} />
        </mesh>
        <mesh ref={wave1} geometry={WAVE_RING} visible={false} raycast={() => null} renderOrder={11}>
          <meshBasicMaterial color="#73a6ff" transparent opacity={0} depthWrite={false} blending={AdditiveBlending} toneMapped={false} />
        </mesh>
        <mesh ref={wave2} geometry={WAVE_RING} visible={false} raycast={() => null} renderOrder={11}>
          <meshBasicMaterial color="#c4dcff" transparent opacity={0} depthWrite={false} blending={AdditiveBlending} toneMapped={false} />
        </mesh>
      </group>
      {item.targets.map((target, i) => (
        <TargetSpin key={i} target={target} liftAt={liftAt} clock={clock} reduced={item.reduced} />
      ))}
    </>
  );
}

/** Magnetic pulse and target spin for position-changing monster abilities (The Drdek, Key Mace). */
export default function PositionShift({ liftAt }: EffectProps) {
  const [items, finish] = useEffectQueue(make);
  return <>{items.map((t) => <PositionShiftVisual key={t.key} item={t} liftAt={liftAt} onDone={() => finish(t.key)} />)}</>;
}
