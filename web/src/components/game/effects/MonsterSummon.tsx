import { useEffect, useMemo, useRef } from "react";
import { useFrame } from "@react-three/fiber";
import { AdditiveBlending, CanvasTexture, CylinderGeometry, DoubleSide, Mesh, MeshBasicMaterial, PlaneGeometry, RingGeometry, SphereGeometry } from "three";
import { playSfx } from "@/game/sfx";
import type { GameEvent } from "@/net/protocol";
import { clamp01, easeOut, useEffectQueue } from "../effectQueue";
import type { EffectProps } from "./types";

/*
 * Monster summon abilities (Kageningen, Doron, Spirit of the Books, Toad Master):
 * a glowing golden-azure summoning circle opens on each new card's square with
 * a rising light column and drifting sparkles as the summoned card appears.
 */

const CIRCLE_PLANE = new PlaneGeometry(1.18, 1.18);
const LINK_PLANE = new PlaneGeometry(1, 1);
const OUTER_RING = new RingGeometry(0.46, 0.52, 40);
const COLUMN = new CylinderGeometry(0.32, 0.42, 1, 24, 1, true);
const MOTE = new SphereGeometry(1, 6, 5);

const OPEN = 0.34;
const HOLD = 0.68;
const FADE = 0.42;
const TOTAL = OPEN + HOLD + FADE + 0.06;
const REDUCED_TOTAL = 0.85;
const COLUMN_H = 1.65;
const MOTES = 8;

const reducedMotion = () =>
  typeof window !== "undefined" && window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;

let circleTex: CanvasTexture | null = null;
function circleTexture(): CanvasTexture {
  if (circleTex) return circleTex;
  const c = document.createElement("canvas");
  c.width = 256;
  c.height = 256;
  const g = c.getContext("2d")!;
  const cx = 128;
  const cy = 128;

  // Soft center glow
  const glow = g.createRadialGradient(cx, cy, 8, cx, cy, 118);
  glow.addColorStop(0, "rgba(255,248,210,0.45)");
  glow.addColorStop(0.55, "rgba(110,231,255,0.22)");
  glow.addColorStop(1, "rgba(110,231,255,0)");
  g.fillStyle = glow;
  g.fillRect(0, 0, 256, 256);

  // Outer double circle
  g.strokeStyle = "rgba(255,235,160,0.95)";
  g.lineWidth = 5;
  g.beginPath();
  g.arc(cx, cy, 112, 0, Math.PI * 2);
  g.stroke();

  g.strokeStyle = "rgba(130,236,255,0.85)";
  g.lineWidth = 3;
  g.beginPath();
  g.arc(cx, cy, 96, 0, Math.PI * 2);
  g.stroke();

  // Hexagram (two interlocking triangles)
  g.strokeStyle = "rgba(255,244,196,0.9)";
  g.lineWidth = 3.5;
  for (let tri = 0; tri < 2; tri++) {
    g.beginPath();
    for (let i = 0; i < 3; i++) {
      const a = (i * 2 * Math.PI) / 3 + tri * (Math.PI / 3) - Math.PI / 2;
      const x = cx + Math.cos(a) * 92;
      const y = cy + Math.sin(a) * 92;
      if (i === 0) g.moveTo(x, y);
      else g.lineTo(x, y);
    }
    g.closePath();
    g.stroke();
  }

  // Inner ring and ticks
  g.beginPath();
  g.arc(cx, cy, 46, 0, Math.PI * 2);
  g.stroke();
  for (let i = 0; i < 12; i++) {
    const a = (i * Math.PI * 2) / 12;
    g.beginPath();
    g.moveTo(cx + Math.cos(a) * 98, cy + Math.sin(a) * 98);
    g.lineTo(cx + Math.cos(a) * 110, cy + Math.sin(a) * 110);
    g.stroke();
  }

  circleTex = new CanvasTexture(c);
  return circleTex;
}

interface Square { x: number; y: number; }
interface SummonEffectData {
  key: string;
  origin: Square;
  squares: Square[];
  end: number;
  reduced: boolean;
}

function summonOf(events: GameEvent[], _view: unknown, _prior: unknown, key: string): SummonEffectData | null {
  const ability = events.find((e) => e.type === "ability" && e.op === "summon");
  if (!ability) return null;
  const squares = events
    .filter((e) => e.type === "summon" && e.text !== "revived")
    .map((e) => ({ x: e.x, y: e.y }));
  if (!squares.length) return null;
  const reduced = reducedMotion();
  return {
    key,
    origin: { x: ability.x, y: ability.y },
    squares,
    end: reduced ? REDUCED_TOTAL : TOTAL,
    reduced,
  };
}

function SummonCircle({
  origin,
  square,
  liftAt,
  clock,
  reduced,
}: {
  origin: Square;
  square: Square;
  liftAt: (x: number, y: number) => number;
  clock: { current: number };
  reduced: boolean;
}) {
  const sigil = useRef<Mesh>(null);
  const ring = useRef<Mesh>(null);
  const column = useRef<Mesh>(null);
  const link = useRef<Mesh>(null);
  const motes = useRef<(Mesh | null)[]>([]);
  const paths = useMemo(
    () => Array.from({ length: MOTES }, (_, i) => ({ angle: (i / MOTES) * Math.PI * 2, delay: 0.1 + i * 0.07 })),
    [],
  );

  const lift = liftAt(square.x, square.y);
  const dx = square.x - origin.x;
  const dy = square.y - origin.y;
  const dist = Math.hypot(dx, dy);
  const angle = Math.atan2(dy, dx);
  const zLink = Math.max(lift, liftAt(origin.x, origin.y)) + 0.18;

  useFrame(() => {
    const t = clock.current;
    if (reduced) {
      const fade = Math.sin(clamp01(t / REDUCED_TOTAL) * Math.PI);
      if (sigil.current) {
        sigil.current.visible = fade > 0;
        sigil.current.scale.setScalar(1);
        (sigil.current.material as MeshBasicMaterial).opacity = 0.85 * fade;
      }
      return;
    }

    const open = easeOut(t / OPEN);
    const fade = 1 - clamp01((t - OPEN - HOLD) / FADE);

    if (sigil.current) {
      sigil.current.visible = fade > 0;
      sigil.current.scale.setScalar(0.2 + 0.88 * open);
      sigil.current.rotation.z = t * 0.9;
      (sigil.current.material as MeshBasicMaterial).opacity = 0.95 * fade;
    }
    if (ring.current) {
      const pulse = easeOut(t / (OPEN + 0.25));
      ring.current.visible = fade > 0;
      ring.current.scale.setScalar(0.35 + 0.95 * pulse);
      (ring.current.material as MeshBasicMaterial).opacity = 0.8 * (1 - pulse * 0.45) * fade;
    }
    if (column.current) {
      const rise = easeOut((t - 0.06) / 0.36);
      column.current.visible = t >= 0.06 && fade > 0;
      const h = Math.max(0.001, COLUMN_H * rise);
      column.current.scale.set(1, h, 1);
      column.current.position.y = h / 2;
      (column.current.material as MeshBasicMaterial).opacity = 0.34 * fade * (0.85 + 0.15 * Math.sin(t * 16));
    }
    if (link.current && dist > 0.1) {
      const lK = clamp01(t / 0.55);
      link.current.visible = lK < 1;
      link.current.scale.set(dist * easeOut(lK / 0.5), 0.12 * (1 - lK * 0.6), 1);
      (link.current.material as MeshBasicMaterial).opacity = 0.65 * Math.sin(lK * Math.PI);
    }

    motes.current.forEach((m, i) => {
      if (!m) return;
      const p = paths[i];
      const k = clamp01((t - p.delay) / 0.95);
      m.visible = t >= p.delay && k < 1;
      const r = 0.28 + 0.18 * (1 - k * 0.5);
      const a = p.angle + k * 2.2;
      m.position.set(Math.cos(a) * r, Math.sin(a) * r, 0.08 + 1.45 * easeOut(k));
      m.scale.setScalar(0.042 * Math.sin(k * Math.PI));
      (m.material as MeshBasicMaterial).opacity = 0.95 * Math.sin(k * Math.PI);
    });
  });

  return (
    <>
      {dist > 0.1 && (
        <mesh
          ref={link}
          geometry={LINK_PLANE}
          position={[origin.x + dx * 0.5, origin.y + dy * 0.5, zLink]}
          rotation={[0, 0, angle]}
          visible={false}
          raycast={() => null}
          renderOrder={10}
        >
          <meshBasicMaterial color="#9ef0ff" transparent opacity={0} depthWrite={false} blending={AdditiveBlending} toneMapped={false} />
        </mesh>
      )}
      <group position={[square.x, square.y, lift + 0.12]}>
        <mesh ref={sigil} geometry={CIRCLE_PLANE} visible={false} raycast={() => null} renderOrder={11}>
          <meshBasicMaterial map={circleTexture()} transparent opacity={0} depthWrite={false} blending={AdditiveBlending} toneMapped={false} />
        </mesh>
        <mesh ref={ring} geometry={OUTER_RING} position={[0, 0, 0.01]} visible={false} raycast={() => null} renderOrder={11}>
          <meshBasicMaterial color="#ffe082" transparent opacity={0} depthWrite={false} blending={AdditiveBlending} toneMapped={false} />
        </mesh>
        <group rotation={[Math.PI / 2, 0, 0]}>
          <mesh ref={column} geometry={COLUMN} visible={false} raycast={() => null} renderOrder={10}>
            <meshBasicMaterial color="#7ceeff" transparent opacity={0} depthWrite={false} blending={AdditiveBlending} side={DoubleSide} toneMapped={false} />
          </mesh>
        </group>
        {paths.map((_, i) => (
          <mesh key={i} ref={(m) => { motes.current[i] = m; }} geometry={MOTE} visible={false} raycast={() => null} renderOrder={12}>
            <meshBasicMaterial color={i % 2 ? "#fff4c2" : "#7ceeff"} transparent opacity={0} depthWrite={false} blending={AdditiveBlending} toneMapped={false} />
          </mesh>
        ))}
      </group>
    </>
  );
}

function SummonVisual({
  data,
  liftAt,
  onDone,
}: {
  data: SummonEffectData;
  liftAt: (x: number, y: number) => number;
  onDone: () => void;
}) {
  const clock = useRef(0);
  const done = useRef(false);

  useEffect(() => {
    playSfx("effect", 0.55);
  }, []);

  useFrame((state, delta) => {
    if (done.current) return;
    clock.current += Math.min(delta, 0.05);
    if (clock.current >= data.end) {
      done.current = true;
      onDone();
      return;
    }
    state.invalidate();
  });

  return (
    <>
      {data.squares.map((sq, i) => (
        <SummonCircle key={i} origin={data.origin} square={sq} liftAt={liftAt} clock={clock} reduced={data.reduced} />
      ))}
    </>
  );
}

/** Summoning circles for monster-summon abilities (Kageningen, Doron, Spirit of the Books, Toad Master). */
export default function MonsterSummon({ liftAt }: EffectProps) {
  const [items, finish] = useEffectQueue(summonOf);
  return (
    <>
      {items.map((item) => (
        <SummonVisual key={item.key} data={item} liftAt={liftAt} onDone={() => finish(item.key)} />
      ))}
    </>
  );
}
