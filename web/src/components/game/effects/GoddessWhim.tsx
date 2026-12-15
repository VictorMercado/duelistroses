import { useEffect, useRef } from "react";
import { useFrame } from "@react-three/fiber";
import { AdditiveBlending, CanvasTexture, CircleGeometry, CylinderGeometry, Group, Mesh, MeshBasicMaterial, PlaneGeometry, RingGeometry, SphereGeometry } from "three";
import { playSfx } from "@/game/sfx";
import type { GameEvent } from "@/net/protocol";
import { clamp01, easeOut, useEffectQueue } from "../effectQueue";
import type { EffectProps } from "./types";

/*
 * Goddess of Whim (whim): a golden coin launches above the monster, spins
 * end-over-end, and lands on Heads (sun, ATK bonus) or Tails (crescent moon,
 * ATK penalty) matching the swing reported by the server.
 */

const COIN_RIM = new CylinderGeometry(0.29, 0.29, 0.048, 28);
const COIN_FACE = new CircleGeometry(0.28, 28);
const BURST_RING = new RingGeometry(0.32, 0.44, 36);
const BADGE_PLANE = new PlaneGeometry(1.1, 0.42);
const SPARK = new SphereGeometry(1, 6, 5);

const SPIN_DUR = 0.82;
const HOLD_DUR = 0.76;
const FADE_DUR = 0.3;
const TOTAL = SPIN_DUR + HOLD_DUR + FADE_DUR + 0.05;
const REDUCED_TOTAL = 1.05;
const SPARKS = 8;

const reducedMotion = () =>
  typeof window !== "undefined" && window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;

let headsTex: CanvasTexture | null = null;
function headsTexture(): CanvasTexture {
  if (headsTex) return headsTex;
  const c = document.createElement("canvas");
  c.width = 256;
  c.height = 256;
  const g = c.getContext("2d")!;
  const grad = g.createRadialGradient(112, 108, 16, 128, 128, 126);
  grad.addColorStop(0, "#fff8c4");
  grad.addColorStop(0.55, "#f5be36");
  grad.addColorStop(1, "#b57612");
  g.fillStyle = grad;
  g.fillRect(0, 0, 256, 256);

  g.strokeStyle = "#fff3b0";
  g.lineWidth = 10;
  g.beginPath();
  g.arc(128, 128, 110, 0, Math.PI * 2);
  g.stroke();

  // Radiant 8-point sun star
  g.fillStyle = "#fff9dc";
  g.beginPath();
  for (let i = 0; i < 16; i++) {
    const a = (i * Math.PI) / 8 - Math.PI / 2;
    const r = i % 2 === 0 ? 78 : 34;
    const x = 128 + Math.cos(a) * r;
    const y = 128 + Math.sin(a) * r;
    if (i === 0) g.moveTo(x, y);
    else g.lineTo(x, y);
  }
  g.closePath();
  g.fill();

  headsTex = new CanvasTexture(c);
  return headsTex;
}

let tailsTex: CanvasTexture | null = null;
function tailsTexture(): CanvasTexture {
  if (tailsTex) return tailsTex;
  const c = document.createElement("canvas");
  c.width = 256;
  c.height = 256;
  const g = c.getContext("2d")!;
  const grad = g.createRadialGradient(116, 112, 14, 128, 128, 126);
  grad.addColorStop(0, "#8f62d6");
  grad.addColorStop(0.55, "#422178");
  grad.addColorStop(1, "#1e0d3d");
  g.fillStyle = grad;
  g.fillRect(0, 0, 256, 256);

  g.strokeStyle = "#d9c2ff";
  g.lineWidth = 10;
  g.beginPath();
  g.arc(128, 128, 110, 0, Math.PI * 2);
  g.stroke();

  // Crescent moon emblem
  g.fillStyle = "#efe6ff";
  g.beginPath();
  g.arc(128, 128, 66, 0, Math.PI * 2);
  g.fill();
  g.fillStyle = "#422178";
  g.beginPath();
  g.arc(154, 114, 54, 0, Math.PI * 2);
  g.fill();

  tailsTex = new CanvasTexture(c);
  return tailsTex;
}

const badgeCache = new Map<string, CanvasTexture>();
function badgeTexture(label: string, tone: "heads" | "tails" | "even"): CanvasTexture {
  const key = `${tone}:${label}`;
  const hit = badgeCache.get(key);
  if (hit) return hit;

  const c = document.createElement("canvas");
  c.width = 256;
  c.height = 96;
  const g = c.getContext("2d")!;

  const bg = tone === "heads" ? "rgba(56, 36, 4, 0.88)" : tone === "tails" ? "rgba(38, 12, 58, 0.88)" : "rgba(24, 34, 48, 0.88)";
  const border = tone === "heads" ? "#ffd84d" : tone === "tails" ? "#d08aff" : "#b8d0f0";
  const text = tone === "heads" ? "#fff2a6" : tone === "tails" ? "#f0d4ff" : "#e6f0ff";

  g.fillStyle = bg;
  g.strokeStyle = border;
  g.lineWidth = 6;
  g.beginPath();
  g.roundRect(8, 12, 240, 72, 24);
  g.fill();
  g.stroke();

  g.fillStyle = text;
  g.font = "bold 36px system-ui, -apple-system, sans-serif";
  g.textAlign = "center";
  g.textBaseline = "middle";
  g.fillText(label, 128, 50);

  const tex = new CanvasTexture(c);
  badgeCache.set(key, tex);
  return tex;
}

interface WhimEffectData {
  key: string;
  x: number;
  y: number;
  amount: number;
  tone: "heads" | "tails" | "even";
  label: string;
  end: number;
  reduced: boolean;
}

function whimOf(events: GameEvent[], _view: unknown, _prior: unknown, key: string): WhimEffectData | null {
  const ability = events.find((e) => e.type === "ability" && e.op === "whim");
  if (!ability) return null;

  let amount = ability.amount;
  if (amount === undefined) {
    const boost = events.find((e) => e.type === "boost" && e.cardId === ability.cardId);
    amount = boost?.amount ?? 0;
  }

  const tone: "heads" | "tails" | "even" = amount > 0 ? "heads" : amount < 0 ? "tails" : "even";
  const label =
    tone === "heads"
      ? `HEADS +${amount}`
      : tone === "tails"
        ? `TAILS ${amount}`
        : "EVEN ±0";

  const reduced = reducedMotion();
  return {
    key,
    x: ability.x,
    y: ability.y,
    amount,
    tone,
    label,
    end: reduced ? REDUCED_TOTAL : TOTAL,
    reduced,
  };
}

function WhimVisual({
  data,
  liftAt,
  upright,
  onDone,
}: {
  data: WhimEffectData;
  liftAt: (x: number, y: number) => number;
  upright: number;
  onDone: () => void;
}) {
  const clock = useRef(0);
  const done = useRef(false);
  const landedSfx = useRef(false);

  const coin = useRef<Group>(null);
  const rim = useRef<Mesh>(null);
  const heads = useRef<Mesh>(null);
  const tails = useRef<Mesh>(null);
  const ring = useRef<Mesh>(null);
  const badge = useRef<Mesh>(null);
  const sparks = useRef<(Mesh | null)[]>([]);

  const lift = liftAt(data.x, data.y);
  const isTails = data.tone === "tails";
  const accent = data.tone === "heads" ? "#ffd84d" : isTails ? "#c975ff" : "#bdd8ff";
  const targetRotX = isTails ? Math.PI : 0;

  useEffect(() => {
    playSfx("flip", 0.55);
  }, []);

  useFrame((state, delta) => {
    if (done.current) return;
    clock.current += Math.min(delta, 0.05);
    const t = clock.current;
    if (t >= data.end) {
      done.current = true;
      onDone();
      return;
    }

    if (data.reduced) {
      const fade = Math.sin(clamp01(t / REDUCED_TOTAL) * Math.PI);
      if (coin.current) {
        coin.current.position.set(0, 0, 0.58);
        coin.current.rotation.set(targetRotX, 0, 0);
      }
      if (rim.current && heads.current && tails.current) {
        (rim.current.material as MeshBasicMaterial).opacity = fade;
        (heads.current.material as MeshBasicMaterial).opacity = fade;
        (tails.current.material as MeshBasicMaterial).opacity = fade;
      }
      if (badge.current) {
        badge.current.visible = fade > 0;
        badge.current.position.set(0, 0.42, 0.72);
        (badge.current.material as MeshBasicMaterial).opacity = fade;
      }
      state.invalidate();
      return;
    }

    const spinK = clamp01(t / SPIN_DUR);
    const fade = 1 - clamp01((t - SPIN_DUR - HOLD_DUR) / FADE_DUR);

    if (t >= SPIN_DUR && !landedSfx.current) {
      landedSfx.current = true;
      playSfx(isTails ? "cancel" : "powerup", 0.48);
    }

    if (coin.current) {
      // Parabolic toss up to z = 1.48 and settle down to z = 0.56.
      const arc = 4 * spinK * (1 - spinK);
      const z = spinK < 1 ? 0.22 + 0.34 * spinK + 1.08 * arc : 0.56 + 0.04 * Math.sin((t - SPIN_DUR) * 6);
      coin.current.position.set(0, 0, z);
      const totalRot = 3 * Math.PI * 2 + targetRotX;
      coin.current.rotation.set(spinK < 1 ? totalRot * easeOut(spinK) : targetRotX, 0, 0);
      coin.current.scale.setScalar(0.85 + 0.22 * arc);
    }

    if (rim.current && heads.current && tails.current) {
      (rim.current.material as MeshBasicMaterial).opacity = fade;
      (heads.current.material as MeshBasicMaterial).opacity = fade;
      (tails.current.material as MeshBasicMaterial).opacity = fade;
    }

    const landT = t - SPIN_DUR;
    if (ring.current) {
      const rK = clamp01(landT / 0.55);
      ring.current.visible = landT >= 0 && rK < 1;
      ring.current.scale.setScalar(0.3 + 1.55 * easeOut(rK));
      (ring.current.material as MeshBasicMaterial).opacity = 0.95 * (1 - rK);
    }

    if (badge.current) {
      const bIn = easeOut(landT / 0.22);
      badge.current.visible = landT >= 0 && fade > 0;
      badge.current.position.set(0, 0.44 + 0.1 * bIn, 0.76);
      badge.current.scale.setScalar(0.7 + 0.3 * bIn);
      (badge.current.material as MeshBasicMaterial).opacity = bIn * fade;
    }

    sparks.current.forEach((sp, i) => {
      if (!sp) return;
      const sK = clamp01(landT / 0.68);
      sp.visible = landT >= 0 && sK < 1;
      const a = (i / SPARKS) * Math.PI * 2;
      const r = 0.18 + 0.58 * easeOut(sK);
      sp.position.set(Math.cos(a) * r, Math.sin(a) * r, 0.56 + 0.25 * Math.sin(sK * Math.PI));
      sp.scale.setScalar(0.042 * (1 - sK * 0.7));
      (sp.material as MeshBasicMaterial).opacity = 0.95 * (1 - sK);
    });

    state.invalidate();
  });

  return (
    <group position={[data.x, data.y, lift + 0.11]} rotation={[0, 0, upright]}>
      <group ref={coin}>
        <mesh ref={rim} geometry={COIN_RIM} rotation={[Math.PI / 2, 0, 0]} raycast={() => null} renderOrder={12}>
          <meshBasicMaterial color="#e6a92e" transparent opacity={1} depthWrite={false} toneMapped={false} />
        </mesh>
        <mesh ref={heads} geometry={COIN_FACE} position={[0, 0, 0.025]} raycast={() => null} renderOrder={13}>
          <meshBasicMaterial map={headsTexture()} transparent opacity={1} depthWrite={false} toneMapped={false} />
        </mesh>
        <mesh ref={tails} geometry={COIN_FACE} position={[0, 0, -0.025]} rotation={[Math.PI, 0, 0]} raycast={() => null} renderOrder={13}>
          <meshBasicMaterial map={tailsTexture()} transparent opacity={1} depthWrite={false} toneMapped={false} />
        </mesh>
      </group>
      <mesh ref={ring} geometry={BURST_RING} position={[0, 0, 0.52]} visible={false} raycast={() => null} renderOrder={11}>
        <meshBasicMaterial color={accent} transparent opacity={0} depthWrite={false} blending={AdditiveBlending} toneMapped={false} />
      </mesh>
      <mesh ref={badge} geometry={BADGE_PLANE} visible={false} raycast={() => null} renderOrder={14}>
        <meshBasicMaterial map={badgeTexture(data.label, data.tone)} transparent opacity={0} depthWrite={false} toneMapped={false} />
      </mesh>
      {Array.from({ length: SPARKS }, (_, i) => (
        <mesh key={i} ref={(m) => { sparks.current[i] = m; }} geometry={SPARK} visible={false} raycast={() => null} renderOrder={12}>
          <meshBasicMaterial color={i % 2 ? "#ffffff" : accent} transparent opacity={0} depthWrite={false} blending={AdditiveBlending} toneMapped={false} />
        </mesh>
      ))}
    </group>
  );
}

/** Spinning coin flip over Goddess of Whim landing on heads or tails. */
export default function GoddessWhim({ liftAt, upright }: EffectProps) {
  const [items, finish] = useEffectQueue(whimOf);
  return (
    <>
      {items.map((item) => (
        <WhimVisual key={item.key} data={item} liftAt={liftAt} upright={upright} onDone={() => finish(item.key)} />
      ))}
    </>
  );
}
