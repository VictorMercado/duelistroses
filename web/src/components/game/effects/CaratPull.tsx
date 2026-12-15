import { useMemo, useRef } from "react";
import { useFrame } from "@react-three/fiber";
import {
  AdditiveBlending, CanvasTexture, Mesh, MeshBasicMaterial, PlaneGeometry, RingGeometry, SphereGeometry,
} from "three";
import type { GameEvent, GameView } from "@/net/protocol";
import { playSfx } from "@/game/sfx";
import { clamp01, easeIn, easeOut, useEffectQueue } from "../effectQueue";
import type { EffectProps } from "./types";

/*
 * Carat Idol's pull: a radiant gem pulse contracts into the idol while
 * magnetic trails and sparkling motes draw each affected card one square
 * toward it.
 */

const RING = new RingGeometry(0.4, 0.47, 6); // hexagonal gem ring
const PLANE = new PlaneGeometry(1, 1);
const MOTE = new SphereGeometry(1, 8, 6);

const PULL_RINGS = 3;
const TRAIL_MOTES = 6;
const PULSE_DUR = 1.15;
const TRAIL_AT = 0.1;
const TRAIL_DUR = 0.95;
const END = 1.3;
const REDUCED_END = 0.5;

const reducedMotion = () => window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;

let gemTexCache: CanvasTexture | null = null;
function gemTexture(): CanvasTexture {
  if (gemTexCache) return gemTexCache;
  const c = document.createElement("canvas");
  c.width = 128;
  c.height = 128;
  const ctx = c.getContext("2d");
  if (ctx) {
    const g = ctx.createRadialGradient(64, 64, 2, 64, 64, 60);
    g.addColorStop(0, "rgba(255, 250, 220, 1)");
    g.addColorStop(0.35, "rgba(255, 212, 92, 0.85)");
    g.addColorStop(0.7, "rgba(104, 238, 255, 0.35)");
    g.addColorStop(1, "rgba(104, 238, 255, 0)");
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, 128, 128);
  }
  gemTexCache = new CanvasTexture(c);
  return gemTexCache;
}

interface Pt { x: number; y: number; }
interface PullLink { from: Pt; to: Pt; }
interface CaratPullItem {
  key: string;
  idol: Pt;
  pulls: PullLink[];
  reduced: boolean;
  end: number;
}

function make(events: GameEvent[], _view: GameView, prior: GameView | null, key: string): CaratPullItem | null {
  const ab = events.find((e) => e.type === "ability" && e.op === "caratPull");
  if (!ab) return null;
  const idol: Pt = { x: ab.x, y: ab.y };
  const pulls: PullLink[] = [];
  for (const e of events) {
    if (e.type !== "move") continue;
    const to: Pt = { x: e.x, y: e.y };
    const was = e.cardId != null ? prior?.cards.find((c) => c.id === e.cardId) : undefined;
    if (was && (was.x !== to.x || was.y !== to.y)) {
      pulls.push({ from: { x: was.x, y: was.y }, to });
    } else {
      // Fallback if prior isn't available: infer 1 square back away from the idol.
      const dx = to.x - idol.x;
      const dy = to.y - idol.y;
      const stepX = Math.abs(dx) >= Math.abs(dy) ? Math.sign(dx) : 0;
      const stepY = Math.abs(dy) > Math.abs(dx) ? Math.sign(dy) : 0;
      if (stepX !== 0 || stepY !== 0) {
        pulls.push({ from: { x: to.x + stepX, y: to.y + stepY }, to });
      }
    }
  }
  const reduced = !!reducedMotion();
  return { key, idol, pulls, reduced, end: reduced ? REDUCED_END : END };
}

function PullTrail({ link, idol, liftAt, clock, reduced }: {
  link: PullLink;
  idol: Pt;
  liftAt: (x: number, y: number) => number;
  clock: { current: number; };
  reduced: boolean;
}) {
  const streak = useRef<Mesh>(null);
  const tether = useRef<Mesh>(null);
  const motes = useRef<(Mesh | null)[]>([]);

  const liftFrom = liftAt(link.from.x, link.from.y) + 0.16;
  const liftTo = liftAt(link.to.x, link.to.y) + 0.16;
  const liftIdol = liftAt(idol.x, idol.y) + 0.18;

  const dx = link.to.x - link.from.x;
  const dy = link.to.y - link.from.y;
  const len = Math.hypot(dx, dy) || 1;
  const angle = Math.atan2(dy, dx);

  const tx = idol.x - link.to.x;
  const ty = idol.y - link.to.y;
  const tLen = Math.hypot(tx, ty) || 1;
  const tAngle = Math.atan2(ty, tx);

  useFrame(() => {
    const t = clock.current - TRAIL_AT;
    if (reduced) {
      const k = clamp01(clock.current / REDUCED_END);
      const a = Math.sin(k * Math.PI);
      if (streak.current) {
        streak.current.visible = a > 0.01;
        (streak.current.material as MeshBasicMaterial).opacity = 0.55 * a;
      }
      return;
    }

    const k = clamp01(t / TRAIL_DUR);
    const on = t >= 0 && k < 1;

    if (streak.current) {
      streak.current.visible = on;
      const grow = easeOut(clamp01(k * 2.2));
      const fade = 1 - easeIn(clamp01((k - 0.35) / 0.65));
      streak.current.scale.set(len * grow, 0.24 * (0.6 + 0.4 * fade), 1);
      (streak.current.material as MeshBasicMaterial).opacity = 0.72 * fade;
    }

    if (tether.current) {
      tether.current.visible = on && tLen > 0.2;
      const pulse = Math.sin(k * Math.PI);
      tether.current.scale.set(tLen, 0.065 * pulse, 1);
      (tether.current.material as MeshBasicMaterial).opacity = 0.42 * pulse;
    }

    motes.current.forEach((m, i) => {
      if (!m) return;
      const start = (i / TRAIL_MOTES) * 0.32;
      const mk = clamp01((t - start) / 0.55);
      m.visible = t >= start && mk < 1;
      const spread = ((i % 3) - 1) * 0.16 * (1 - mk);
      const nx = -dy / len;
      const ny = dx / len;
      m.position.set(
        link.from.x + dx * easeOut(mk) + nx * spread,
        link.from.y + dy * easeOut(mk) + ny * spread,
        liftFrom + (liftTo - liftFrom) * mk + 0.14 * Math.sin(mk * Math.PI),
      );
      m.scale.setScalar(0.052 * Math.sin(mk * Math.PI));
      (m.material as MeshBasicMaterial).opacity = 0.95 * (1 - mk * 0.7);
    });
  });

  return (
    <>
      <mesh
        ref={streak}
        geometry={PLANE}
        position={[(link.from.x + link.to.x) / 2, (link.from.y + link.to.y) / 2, (liftFrom + liftTo) / 2]}
        rotation={[0, 0, angle]}
        scale={[len, 0.22, 1]}
        visible={false}
        raycast={() => null}
        renderOrder={11}
      >
        <meshBasicMaterial color="#70efff" transparent opacity={0} depthWrite={false} blending={AdditiveBlending} toneMapped={false} />
      </mesh>
      <mesh
        ref={tether}
        geometry={PLANE}
        position={[(link.to.x + idol.x) / 2, (link.to.y + idol.y) / 2, (liftTo + liftIdol) / 2]}
        rotation={[0, 0, tAngle]}
        visible={false}
        raycast={() => null}
        renderOrder={10}
      >
        <meshBasicMaterial color="#ffd970" transparent opacity={0} depthWrite={false} blending={AdditiveBlending} toneMapped={false} />
      </mesh>
      {Array.from({ length: TRAIL_MOTES }, (_, i) => (
        <mesh key={i} ref={(m) => { motes.current[i] = m; }} geometry={MOTE} visible={false} raycast={() => null} renderOrder={13}>
          <meshBasicMaterial color={i % 2 === 0 ? "#fff4bd" : "#6bf0ff"} transparent opacity={0} depthWrite={false} blending={AdditiveBlending} toneMapped={false} />
        </mesh>
      ))}
    </>
  );
}

function CaratPullVisual({ item, liftAt, onDone }: { item: CaratPullItem; liftAt: (x: number, y: number) => number; onDone: () => void; }) {
  const clock = useRef(0);
  const done = useRef(false);
  const played = useRef(false);
  const core = useRef<Mesh>(null);
  const rings = useRef<(Mesh | null)[]>([]);

  const tex = useMemo(() => gemTexture(), []);
  const liftIdol = liftAt(item.idol.x, item.idol.y) + 0.15;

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
        core.current.scale.setScalar(1.05);
        (core.current.material as MeshBasicMaterial).opacity = 0.75 * a;
      }
      state.invalidate();
      return;
    }

    const kp = clamp01(t / PULSE_DUR);
    if (core.current) {
      core.current.visible = kp < 1;
      const breathe = 0.85 + 0.25 * Math.sin(t * 14);
      core.current.scale.setScalar(1.15 * breathe * Math.sin(kp * Math.PI));
      (core.current.material as MeshBasicMaterial).opacity = 0.85 * Math.sin(kp * Math.PI);
    }

    // Concentric hex gem rings contract inward into Carat Idol to convey magnetic pull.
    rings.current.forEach((ring, i) => {
      if (!ring) return;
      const start = i * 0.2;
      const rk = clamp01((t - start) / 0.7);
      ring.visible = t >= start && rk < 1;
      ring.scale.setScalar(2.6 - 2.25 * easeIn(rk));
      ring.rotation.z = t * (i % 2 === 0 ? 1.4 : -1.4) + i * 0.5;
      (ring.material as MeshBasicMaterial).opacity = 0.85 * Math.sin(rk * Math.PI);
    });

    state.invalidate();
  });

  return (
    <>
      <group position={[item.idol.x, item.idol.y, liftIdol]}>
        <mesh ref={core} geometry={PLANE} visible={false} raycast={() => null} renderOrder={11}>
          <meshBasicMaterial map={tex} color="#ffe794" transparent opacity={0} depthWrite={false} blending={AdditiveBlending} toneMapped={false} />
        </mesh>
        {Array.from({ length: PULL_RINGS }, (_, i) => (
          <mesh key={i} ref={(m) => { rings.current[i] = m; }} geometry={RING} visible={false} raycast={() => null} renderOrder={12}>
            <meshBasicMaterial color={i === 1 ? "#78f2ff" : "#ffd666"} transparent opacity={0} depthWrite={false} blending={AdditiveBlending} toneMapped={false} />
          </mesh>
        ))}
      </group>
      {item.pulls.map((link, i) => (
        <PullTrail key={i} link={link} idol={item.idol} liftAt={liftAt} clock={clock} reduced={item.reduced} />
      ))}
    </>
  );
}

/** Magnetic gem pulse and pull trails for Carat Idol. */
export default function CaratPull({ liftAt }: EffectProps) {
  const [items, finish] = useEffectQueue(make);
  return <>{items.map((t) => <CaratPullVisual key={t.key} item={t} liftAt={liftAt} onDone={() => finish(t.key)} />)}</>;
}
