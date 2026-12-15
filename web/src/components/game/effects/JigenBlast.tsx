import { useMemo, useRef } from "react";
import { useFrame } from "@react-three/fiber";
import {
  AdditiveBlending,
  CanvasTexture,
  Mesh,
  MeshBasicMaterial,
  PlaneGeometry,
  RingGeometry,
  SphereGeometry,
} from "three";
import { registerStrikes, type Strike } from "@/game/destruction";
import { playSfx } from "@/game/sfx";
import type { GameEvent, GameView } from "@/net/protocol";
import { clamp01, easeIn, easeOut, useEffectQueue } from "../effectQueue";
import type { EffectProps } from "./types";

/*
 * Jigen Bakudan (jigenBlast): a dimensional charge glows and compresses on the
 * monster, then detonates as a violet implosion ring across the 3×3 area.
 * Every card it destroys is held by the destruction layer until the ring reaches it.
 */

const JIGEN_BAKUDAN = 621;

const CORE = new SphereGeometry(0.24, 16, 12);
const CHARGE_RING = new RingGeometry(0.42, 0.48, 36);
const BLAST_RING = new RingGeometry(0.76, 1.0, 48);
const INNER_RING = new RingGeometry(0.62, 0.78, 40);
const PLANE = new PlaneGeometry(1, 1);
const SHARD = new SphereGeometry(1, 6, 5);

const CHARGE_END = 0.65;
const IMPLODE_AT = 0.82;
const RING_TIME = 0.36;
const RING_FADE = 0.45;
const MAX_RADIUS = 1.85;
const END = IMPLODE_AT + RING_TIME + RING_FADE + 0.1;
const SHARDS = 14;

const reducedMotion = () => window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;

function blastOf(events: GameEvent[]): GameEvent | undefined {
  const ab = events.find((e) => e.type === "ability" && e.op === "jigenBlast");
  const blast = events.find((e) => e.type === "blast" && (e.num === JIGEN_BAKUDAN || (ab && e.cardId === ab.cardId)));
  return blast ?? ab;
}

registerStrikes("jigenBlast", (events) => {
  const strikes = new Map<number, Strike>();
  const origin = blastOf(events);
  if (!origin) return strikes;
  for (const e of events) {
    if (e.type !== "destroyed" || e.text !== "blast" || e.cardId == null) continue;
    const dist = Math.hypot(e.x - origin.x, e.y - origin.y);
    strikes.set(e.cardId, { at: IMPLODE_AT + Math.min(1, dist / MAX_RADIUS) * RING_TIME });
  }
  return strikes;
});

let cachedFlash: CanvasTexture | null = null;
function flashTexture(): CanvasTexture {
  if (cachedFlash) return cachedFlash;
  const c = document.createElement("canvas");
  c.width = c.height = 256;
  const g = c.getContext("2d")!;
  g.clearRect(0, 0, 256, 256);

  const rad = g.createRadialGradient(128, 128, 4, 128, 128, 124);
  rad.addColorStop(0, "rgba(255, 240, 255, 1)");
  rad.addColorStop(0.25, "rgba(195, 105, 255, 0.85)");
  rad.addColorStop(0.6, "rgba(105, 25, 220, 0.35)");
  rad.addColorStop(1, "rgba(40, 0, 100, 0)");
  g.fillStyle = rad;
  g.fillRect(0, 0, 256, 256);

  // Sharp dimensional rays
  g.save();
  g.translate(128, 128);
  for (let i = 0; i < 12; i++) {
    g.rotate(Math.PI / 6);
    g.beginPath();
    g.moveTo(0, -4);
    g.lineTo(118, 0);
    g.lineTo(0, 4);
    g.closePath();
    g.fillStyle = i % 2 ? "rgba(240, 195, 255, 0.55)" : "rgba(155, 70, 255, 0.45)";
    g.fill();
  }
  g.restore();

  cachedFlash = new CanvasTexture(c);
  return cachedFlash;
}

interface BlastItem { key: string; x: number; y: number; }

function make(events: GameEvent[], _view: GameView, _prior: GameView | null, key: string): BlastItem | null {
  const origin = blastOf(events);
  return origin ? { key, x: origin.x, y: origin.y } : null;
}

function BlastVisual({ item, lift, onDone }: { item: BlastItem; lift: number; onDone: () => void }) {
  const clock = useRef(0);
  const done = useRef(false);
  const heardCharge = useRef(false);
  const heardBoom = useRef(false);
  const reduced = useMemo(() => reducedMotion(), []);

  const core = useRef<Mesh>(null);
  const voidDisc = useRef<Mesh>(null);
  const chargeA = useRef<Mesh>(null);
  const chargeB = useRef<Mesh>(null);
  const blastRing = useRef<Mesh>(null);
  const innerRing = useRef<Mesh>(null);
  const flash = useRef<Mesh>(null);
  const shards = useRef<(Mesh | null)[]>([]);

  const tex = useMemo(() => flashTexture(), []);
  const shardSeeds = useMemo(
    () => Array.from({ length: SHARDS }, (_, i) => ({
      angle: (i / SHARDS) * Math.PI * 2 + (i % 2 ? 0.14 : -0.14),
      speed: 1.35 + (i % 4) * 0.22,
      arc: 0.32 + (i % 3) * 0.18,
    })),
    [],
  );

  useFrame((state, delta) => {
    if (done.current) return;
    if (!heardCharge.current) {
      heardCharge.current = true;
      playSfx("effect", 0.55);
    }

    clock.current += Math.min(delta, 0.05);
    const t = clock.current;
    const total = reduced ? 0.75 : END;
    if (t >= total) {
      done.current = true;
      onDone();
      return;
    }

    if (reduced) {
      const k = clamp01(t / total);
      const a = Math.sin(k * Math.PI);
      if (blastRing.current) {
        blastRing.current.visible = true;
        blastRing.current.scale.setScalar(0.35 + easeOut(k) * MAX_RADIUS);
        (blastRing.current.material as MeshBasicMaterial).opacity = a * 0.85;
      }
      if (flash.current) {
        flash.current.visible = true;
        flash.current.scale.setScalar(1.4 + k * 0.9);
        (flash.current.material as MeshBasicMaterial).opacity = a * 0.6;
      }
      state.invalidate();
      return;
    }

    if (!heardBoom.current && t >= IMPLODE_AT) {
      heardBoom.current = true;
      playSfx("fissure", 0.65);
    }

    // 1. Charge & compression (0 .. IMPLODE_AT)
    const charging = t < IMPLODE_AT;
    if (core.current) {
      core.current.visible = charging;
      if (charging) {
        if (t < CHARGE_END) {
          const p = easeOut(t / CHARGE_END);
          const pulse = 1 + 0.16 * Math.sin(t * 28);
          core.current.scale.setScalar((0.2 + 0.95 * p) * pulse);
          (core.current.material as MeshBasicMaterial).opacity = 0.85 * p;
        } else {
          const snap = easeIn((t - CHARGE_END) / (IMPLODE_AT - CHARGE_END));
          core.current.scale.setScalar(Math.max(0.08, 1.15 * (1 - snap * 0.88)));
          (core.current.material as MeshBasicMaterial).opacity = 1;
        }
      }
    }

    if (voidDisc.current) {
      const showVoid = t >= CHARGE_END * 0.6 && t < IMPLODE_AT + 0.25;
      voidDisc.current.visible = showVoid;
      if (showVoid) {
        const peak = t < IMPLODE_AT
          ? easeOut((t - CHARGE_END * 0.6) / (IMPLODE_AT - CHARGE_END * 0.6))
          : 1 - easeOut((t - IMPLODE_AT) / 0.25);
        voidDisc.current.scale.setScalar(0.4 + 0.95 * peak);
        (voidDisc.current.material as MeshBasicMaterial).opacity = 0.68 * peak;
      }
    }

    if (chargeA.current && chargeB.current) {
      chargeA.current.visible = chargeB.current.visible = charging;
      if (charging) {
        const u = clamp01(t / IMPLODE_AT);
        const shrink = 1.65 * (1 - easeIn(u) * 0.82);
        chargeA.current.scale.setScalar(shrink);
        chargeA.current.rotation.z = t * 5;
        (chargeA.current.material as MeshBasicMaterial).opacity = Math.sin(u * Math.PI) * 0.85;

        const u2 = clamp01((t - 0.15) / (IMPLODE_AT - 0.15));
        chargeB.current.scale.setScalar(1.3 * (1 - easeIn(u2) * 0.85));
        chargeB.current.rotation.z = -t * 7;
        (chargeB.current.material as MeshBasicMaterial).opacity = t > 0.15 ? Math.sin(u2 * Math.PI) * 0.75 : 0;
      }
    }

    // 2. Dimensional implosion ring & starburst (IMPLODE_AT .. END)
    const exploding = t >= IMPLODE_AT;
    const bt = t - IMPLODE_AT;
    const expand = easeOut(bt / RING_TIME);
    const fade = 1 - clamp01((bt - RING_TIME) / RING_FADE);

    if (blastRing.current) {
      blastRing.current.visible = exploding && fade > 0;
      if (exploding) {
        blastRing.current.scale.setScalar(0.12 + expand * MAX_RADIUS);
        (blastRing.current.material as MeshBasicMaterial).opacity = 0.95 * fade;
      }
    }
    if (innerRing.current) {
      const expand2 = easeOut(Math.max(0, bt - 0.06) / (RING_TIME * 1.15));
      innerRing.current.visible = exploding && fade > 0;
      if (exploding) {
        innerRing.current.scale.setScalar(0.08 + expand2 * (MAX_RADIUS * 0.86));
        innerRing.current.rotation.z = bt * 3;
        (innerRing.current.material as MeshBasicMaterial).opacity = 0.75 * fade;
      }
    }
    if (flash.current) {
      const fFade = 1 - clamp01(bt / 0.45);
      flash.current.visible = exploding && fFade > 0;
      if (exploding) {
        flash.current.scale.setScalar(0.8 + easeOut(bt / 0.22) * 2.4);
        flash.current.rotation.z = bt * 1.8;
        (flash.current.material as MeshBasicMaterial).opacity = 0.9 * fFade;
      }
    }

    // 3. Shards: drawn inward during charge, burst outward on detonation
    shards.current.forEach((m, i) => {
      if (!m) return;
      const s = shardSeeds[i];
      if (charging) {
        const u = clamp01(t / CHARGE_END);
        const r = (1 - easeIn(u)) * 1.15;
        const a = s.angle + u * 2.2;
        m.visible = u < 1;
        m.position.set(Math.cos(a) * r, Math.sin(a) * r, 0.14 + (1 - u) * 0.25);
        m.scale.setScalar(0.04 * Math.sin(u * Math.PI));
        (m.material as MeshBasicMaterial).opacity = 0.85 * Math.sin(u * Math.PI);
      } else {
        const u = clamp01(bt / (RING_TIME + RING_FADE));
        m.visible = u < 1;
        if (u >= 1) return;
        const r = easeOut(u) * s.speed;
        const a = s.angle - u * 0.5;
        m.position.set(Math.cos(a) * r, Math.sin(a) * r, 0.1 + Math.sin(u * Math.PI) * s.arc);
        m.scale.setScalar(0.055 * (1 - u * 0.7));
        (m.material as MeshBasicMaterial).opacity = (1 - u) * 0.95;
      }
    });

    state.invalidate();
  });

  return (
    <group position={[item.x, item.y, lift + 0.13]}>
      <mesh ref={voidDisc} geometry={PLANE} visible={false} raycast={() => null} renderOrder={10}>
        <meshBasicMaterial color="#18042d" transparent opacity={0} depthWrite={false} toneMapped={false} />
      </mesh>
      <mesh ref={core} geometry={CORE} visible={false} raycast={() => null} renderOrder={12} position={[0, 0, 0.18]}>
        <meshBasicMaterial color="#e6a8ff" transparent opacity={0} depthWrite={false} blending={AdditiveBlending} toneMapped={false} />
      </mesh>
      <mesh ref={chargeA} geometry={CHARGE_RING} visible={false} raycast={() => null} renderOrder={11} position={[0, 0, 0.04]}>
        <meshBasicMaterial color="#9c45ff" transparent opacity={0} depthWrite={false} blending={AdditiveBlending} toneMapped={false} />
      </mesh>
      <mesh ref={chargeB} geometry={CHARGE_RING} visible={false} raycast={() => null} renderOrder={11} position={[0, 0, 0.06]}>
        <meshBasicMaterial color="#f0c2ff" transparent opacity={0} depthWrite={false} blending={AdditiveBlending} toneMapped={false} />
      </mesh>
      <mesh ref={flash} geometry={PLANE} visible={false} raycast={() => null} renderOrder={11} position={[0, 0, 0.05]}>
        <meshBasicMaterial map={tex} transparent opacity={0} depthWrite={false} blending={AdditiveBlending} toneMapped={false} />
      </mesh>
      <mesh ref={innerRing} geometry={INNER_RING} visible={false} raycast={() => null} renderOrder={11} position={[0, 0, 0.04]}>
        <meshBasicMaterial color="#8a38ff" transparent opacity={0} depthWrite={false} blending={AdditiveBlending} toneMapped={false} />
      </mesh>
      <mesh ref={blastRing} geometry={BLAST_RING} visible={false} raycast={() => null} renderOrder={12} position={[0, 0, 0.06]}>
        <meshBasicMaterial color="#e89cff" transparent opacity={0} depthWrite={false} blending={AdditiveBlending} toneMapped={false} />
      </mesh>
      {shardSeeds.map((_, i) => (
        <mesh key={i} ref={(m) => { shards.current[i] = m; }} geometry={SHARD} visible={false} raycast={() => null} renderOrder={13}>
          <meshBasicMaterial color={i % 2 ? "#f8e0ff" : "#b35cff"} transparent opacity={0} depthWrite={false} blending={AdditiveBlending} toneMapped={false} />
        </mesh>
      ))}
    </group>
  );
}

/** Charge glow and dimensional implosion ring for Jigen Bakudan. */
export default function JigenBlast({ liftAt }: EffectProps) {
  const [items, finish] = useEffectQueue(make);
  return <>{items.map((item) => <BlastVisual key={item.key} item={item} lift={liftAt(item.x, item.y)} onDone={() => finish(item.key)} />)}</>;
}
