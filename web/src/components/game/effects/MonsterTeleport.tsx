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
 * Monster teleport (Leghul, Ooguchi, Turtle Raccoon): lighter and quicker than
 * Dimensionhole — the monster blinks out in a bright cyan-lavender puff and
 * reappears on its new square inside a crisp expanding ring.
 */

const RING = new RingGeometry(0.32, 0.41, 36);
const INNER_RING = new RingGeometry(0.18, 0.24, 32);
const PLANE = new PlaneGeometry(1, 1);
const MOTE = new SphereGeometry(1, 8, 6);

const PUFF_MOTES = 8;
const ARRIVE_MOTES = 6;

const DEPART_DUR = 0.44;
const ARRIVE_AT = 0.2;
const ARRIVE_DUR = 0.68;
const END = ARRIVE_AT + ARRIVE_DUR + 0.08;
const REDUCED_END = 0.45;

const reducedMotion = () => window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;

let puffTexCache: CanvasTexture | null = null;
function puffTexture(): CanvasTexture {
  if (puffTexCache) return puffTexCache;
  const c = document.createElement("canvas");
  c.width = 128;
  c.height = 128;
  const ctx = c.getContext("2d");
  if (ctx) {
    const g = ctx.createRadialGradient(64, 64, 4, 64, 64, 62);
    g.addColorStop(0, "rgba(255, 255, 255, 1)");
    g.addColorStop(0.35, "rgba(180, 238, 255, 0.85)");
    g.addColorStop(0.7, "rgba(145, 120, 255, 0.35)");
    g.addColorStop(1, "rgba(120, 80, 255, 0)");
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, 128, 128);
  }
  puffTexCache = new CanvasTexture(c);
  return puffTexCache;
}

interface Pt { x: number; y: number; }
interface TeleportItem {
  key: string;
  from: Pt | null;
  to: Pt;
  reduced: boolean;
  end: number;
}

function make(events: GameEvent[], _view: GameView, prior: GameView | null, key: string): TeleportItem | null {
  const ab = events.find((e) => e.type === "ability" && e.op === "teleport");
  if (!ab) return null;
  const moved = events.find((e) => e.type === "move" && (e.cardId === ab.cardId || e.seat === ab.seat));
  const to: Pt = moved ? { x: moved.x, y: moved.y } : { x: ab.x, y: ab.y };
  const was = moved?.cardId != null ? prior?.cards.find((c) => c.id === moved.cardId) : undefined;
  let from: Pt | null = null;
  if (was && (was.x !== to.x || was.y !== to.y)) {
    from = { x: was.x, y: was.y };
  } else if (ab.x !== to.x || ab.y !== to.y) {
    from = { x: ab.x, y: ab.y };
  }
  const reduced = !!reducedMotion();
  return { key, from, to, reduced, end: reduced ? REDUCED_END : END };
}

function TeleportVisual({ item, liftAt, onDone }: { item: TeleportItem; liftAt: (x: number, y: number) => number; onDone: () => void; }) {
  const clock = useRef(0);
  const done = useRef(false);
  const played = useRef(false);

  const departPuff = useRef<Mesh>(null);
  const departRing = useRef<Mesh>(null);
  const departMotes = useRef<(Mesh | null)[]>([]);

  const arriveGlow = useRef<Mesh>(null);
  const arriveOuter = useRef<Mesh>(null);
  const arriveInner = useRef<Mesh>(null);
  const arriveMotes = useRef<(Mesh | null)[]>([]);

  const tex = useMemo(() => puffTexture(), []);
  const liftFrom = item.from ? liftAt(item.from.x, item.from.y) + 0.14 : 0;
  const liftTo = liftAt(item.to.x, item.to.y) + 0.14;

  useFrame((state, delta) => {
    if (done.current) return;
    if (!played.current) {
      played.current = true;
      playSfx("blip", 0.65);
    }
    clock.current += Math.min(delta, 0.05);
    const t = clock.current;
    if (t >= item.end) {
      done.current = true;
      onDone();
      return;
    }

    if (item.reduced) {
      const k = clamp01(t / REDUCED_END);
      const a = Math.sin(k * Math.PI);
      if (departPuff.current) {
        departPuff.current.visible = !!item.from && a > 0.01;
        departPuff.current.scale.setScalar(0.9);
        (departPuff.current.material as MeshBasicMaterial).opacity = 0.7 * a;
      }
      if (arriveGlow.current) {
        arriveGlow.current.visible = a > 0.01;
        arriveGlow.current.scale.setScalar(0.95);
        (arriveGlow.current.material as MeshBasicMaterial).opacity = 0.75 * a;
      }
      state.invalidate();
      return;
    }

    // Departure puff at old square
    if (item.from) {
      const kd = clamp01(t / DEPART_DUR);
      const onD = kd < 1;
      if (departPuff.current) {
        departPuff.current.visible = onD;
        const s = 0.45 + 0.85 * easeOut(kd);
        departPuff.current.scale.setScalar(s);
        (departPuff.current.material as MeshBasicMaterial).opacity = 0.9 * (1 - easeIn(kd));
      }
      if (departRing.current) {
        departRing.current.visible = onD;
        // Quick pop-inward blink
        departRing.current.scale.setScalar(1.15 - 0.85 * easeIn(kd));
        (departRing.current.material as MeshBasicMaterial).opacity = 0.85 * Math.sin(kd * Math.PI);
      }
      departMotes.current.forEach((m, i) => {
        if (!m) return;
        m.visible = onD;
        const angle = (i / PUFF_MOTES) * Math.PI * 2 + 0.35;
        const dist = (0.12 + 0.45 * easeOut(kd)) * (i % 2 === 0 ? 1 : 0.75);
        m.position.set(Math.cos(angle) * dist, Math.sin(angle) * dist, 0.08 + 0.28 * easeOut(kd));
        m.scale.setScalar(0.055 * (1 - kd * 0.8));
        (m.material as MeshBasicMaterial).opacity = 0.9 * (1 - easeIn(kd));
      });
    }

    // Arrival ring at new square
    const ta = t - ARRIVE_AT;
    const ka = clamp01(ta / ARRIVE_DUR);
    const onA = ta >= 0 && ka < 1;
    if (arriveGlow.current) {
      arriveGlow.current.visible = onA;
      arriveGlow.current.scale.setScalar(0.4 + 0.7 * easeOut(ka));
      (arriveGlow.current.material as MeshBasicMaterial).opacity = 0.75 * Math.sin(ka * Math.PI);
    }
    if (arriveOuter.current) {
      arriveOuter.current.visible = onA;
      arriveOuter.current.scale.setScalar(0.35 + 1.25 * easeOut(ka));
      (arriveOuter.current.material as MeshBasicMaterial).opacity = 0.95 * (1 - easeIn(ka));
    }
    if (arriveInner.current) {
      arriveInner.current.visible = onA;
      arriveInner.current.scale.setScalar(1.5 - 0.85 * easeOut(ka));
      arriveInner.current.rotation.z = ta * 4.5;
      (arriveInner.current.material as MeshBasicMaterial).opacity = 0.9 * Math.sin(ka * Math.PI);
    }
    arriveMotes.current.forEach((m, i) => {
      if (!m) return;
      m.visible = onA;
      const angle = (i / ARRIVE_MOTES) * Math.PI * 2 + ta * 1.6;
      const dist = 0.18 + 0.42 * easeOut(ka);
      m.position.set(Math.cos(angle) * dist, Math.sin(angle) * dist, 0.06 + 0.22 * Math.sin(ka * Math.PI));
      m.scale.setScalar(0.048 * Math.sin(ka * Math.PI));
      (m.material as MeshBasicMaterial).opacity = 0.9 * (1 - ka);
    });

    state.invalidate();
  });

  return (
    <>
      {item.from && (
        <group position={[item.from.x, item.from.y, liftFrom]}>
          <mesh ref={departPuff} geometry={PLANE} visible={false} raycast={() => null} renderOrder={11}>
            <meshBasicMaterial map={tex} color="#c8f4ff" transparent opacity={0} depthWrite={false} blending={AdditiveBlending} toneMapped={false} />
          </mesh>
          <mesh ref={departRing} geometry={RING} visible={false} raycast={() => null} renderOrder={12}>
            <meshBasicMaterial color="#b39dff" transparent opacity={0} depthWrite={false} blending={AdditiveBlending} toneMapped={false} />
          </mesh>
          {Array.from({ length: PUFF_MOTES }, (_, i) => (
            <mesh key={i} ref={(m) => { departMotes.current[i] = m; }} geometry={MOTE} visible={false} raycast={() => null} renderOrder={13}>
              <meshBasicMaterial color={i % 2 === 0 ? "#e6fbff" : "#a88cff"} transparent opacity={0} depthWrite={false} blending={AdditiveBlending} toneMapped={false} />
            </mesh>
          ))}
        </group>
      )}
      <group position={[item.to.x, item.to.y, liftTo]}>
        <mesh ref={arriveGlow} geometry={PLANE} visible={false} raycast={() => null} renderOrder={10}>
          <meshBasicMaterial map={tex} color="#9beeff" transparent opacity={0} depthWrite={false} blending={AdditiveBlending} toneMapped={false} />
        </mesh>
        <mesh ref={arriveOuter} geometry={RING} visible={false} raycast={() => null} renderOrder={11}>
          <meshBasicMaterial color="#7ae8ff" transparent opacity={0} depthWrite={false} blending={AdditiveBlending} toneMapped={false} />
        </mesh>
        <mesh ref={arriveInner} geometry={INNER_RING} visible={false} raycast={() => null} renderOrder={12}>
          <meshBasicMaterial color="#d4b3ff" transparent opacity={0} depthWrite={false} blending={AdditiveBlending} toneMapped={false} />
        </mesh>
        {Array.from({ length: ARRIVE_MOTES }, (_, i) => (
          <mesh key={i} ref={(m) => { arriveMotes.current[i] = m; }} geometry={MOTE} visible={false} raycast={() => null} renderOrder={13}>
            <meshBasicMaterial color={i % 2 === 0 ? "#ffffff" : "#80e5ff"} transparent opacity={0} depthWrite={false} blending={AdditiveBlending} toneMapped={false} />
          </mesh>
        ))}
      </group>
    </>
  );
}

/** Blink-out puff and arrival ring for teleporting monsters. */
export default function MonsterTeleport({ liftAt }: EffectProps) {
  const [items, finish] = useEffectQueue(make);
  return <>{items.map((t) => <TeleportVisual key={t.key} item={t} liftAt={liftAt} onDone={() => finish(t.key)} />)}</>;
}
