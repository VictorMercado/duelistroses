import { useEffect, useRef } from "react";
import { useFrame } from "@react-three/fiber";
import { AdditiveBlending, CanvasTexture, Mesh, MeshBasicMaterial, PlaneGeometry, RingGeometry, SphereGeometry } from "three";
import { playSfx } from "@/game/sfx";
import type { GameEvent } from "@/net/protocol";
import { clamp01, easeOut, useEffectQueue } from "../effectQueue";
import type { EffectProps } from "./types";

/*
 * Valkyrion the Magna Warrior (unfuse): a sharp electromagnetic split flash
 * erupts on Valkyrion's square, sending three colored magnetic energy comets
 * (Alpha cyan, Beta gold, Gamma coral) trailing out to the squares where the
 * Magnet Warriors appear. The board places the real cards.
 */

const FLASH_PLANE = new PlaneGeometry(1.4, 1.4);
const RAY_PLANE = new PlaneGeometry(1.1, 0.12);
const LAND_PLANE = new PlaneGeometry(0.95, 0.95);
const RING = new RingGeometry(0.38, 0.48, 36);
const ORB = new SphereGeometry(1, 10, 8);

const MAGNET_COLORS = ["#4ce6ff", "#ffd84d", "#ff5e78"] as const;
const TRAIL_COUNT = 10;
const SPLIT_DUR = 0.45;
const FLY_AT = 0.16;
const FLY_DUR = 0.68;
const LAND_DUR = 0.56;
const TOTAL = FLY_AT + FLY_DUR + LAND_DUR + 0.08;
const REDUCED_TOTAL = 0.9;
const ARC_H = 0.9;

const reducedMotion = () =>
  typeof window !== "undefined" && window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;

let burstTex: CanvasTexture | null = null;
function burstTexture(): CanvasTexture {
  if (burstTex) return burstTex;
  const c = document.createElement("canvas");
  c.width = 128;
  c.height = 128;
  const g = c.getContext("2d")!;
  const grad = g.createRadialGradient(64, 64, 4, 64, 64, 62);
  grad.addColorStop(0, "rgba(255,255,255,1)");
  grad.addColorStop(0.35, "rgba(220,248,255,0.75)");
  grad.addColorStop(0.7, "rgba(120,210,255,0.22)");
  grad.addColorStop(1, "rgba(120,210,255,0)");
  g.fillStyle = grad;
  g.fillRect(0, 0, 128, 128);
  burstTex = new CanvasTexture(c);
  return burstTex;
}

interface Pt { x: number; y: number; }
interface UnfuseEffectData {
  key: string;
  origin: Pt;
  targets: Pt[];
  end: number;
  reduced: boolean;
}

function unfuseOf(events: GameEvent[], _view: unknown, _prior: unknown, key: string): UnfuseEffectData | null {
  const ability = events.find((e) => e.type === "ability" && e.op === "unfuse");
  if (!ability) return null;
  const targets = events
    .filter((e) => e.type === "summon")
    .map((e) => ({ x: e.x, y: e.y }));
  const reduced = reducedMotion();
  return {
    key,
    origin: { x: ability.x, y: ability.y },
    targets,
    end: reduced ? REDUCED_TOTAL : TOTAL,
    reduced,
  };
}

function MagnetTrail({
  origin,
  target,
  color,
  index,
  liftAt,
  clock,
  reduced,
}: {
  origin: Pt;
  target: Pt;
  color: string;
  index: number;
  liftAt: (x: number, y: number) => number;
  clock: { current: number };
  reduced: boolean;
}) {
  const head = useRef<Mesh>(null);
  const trail = useRef<(Mesh | null)[]>([]);
  const landRing = useRef<Mesh>(null);
  const landGlow = useRef<Mesh>(null);

  const zFrom = liftAt(origin.x, origin.y) + 0.28;
  const zTo = liftAt(target.x, target.y) + 0.22;
  const dx = target.x - origin.x;
  const dy = target.y - origin.y;
  const delay = FLY_AT + index * 0.05;

  useFrame(() => {
    const t = clock.current;
    if (reduced) {
      const fade = Math.sin(clamp01(t / REDUCED_TOTAL) * Math.PI);
      if (landGlow.current) {
        landGlow.current.visible = fade > 0;
        (landGlow.current.material as MeshBasicMaterial).opacity = 0.75 * fade;
      }
      if (landRing.current) {
        landRing.current.visible = fade > 0;
        landRing.current.scale.setScalar(0.95);
        (landRing.current.material as MeshBasicMaterial).opacity = 0.85 * fade;
      }
      return;
    }

    const flyK = clamp01((t - delay) / FLY_DUR);
    const inFlight = t >= delay && flyK < 1;

    if (head.current) {
      head.current.visible = inFlight;
      if (inFlight) {
        const k = easeOut(flyK);
        head.current.position.set(
          origin.x + dx * k,
          origin.y + dy * k,
          zFrom + (zTo - zFrom) * k + ARC_H * 4 * k * (1 - k),
        );
        head.current.scale.setScalar(0.11 * (0.85 + 0.3 * Math.sin(flyK * Math.PI)));
        (head.current.material as MeshBasicMaterial).opacity = 1;
      }
    }

    trail.current.forEach((dot, i) => {
      if (!dot) return;
      const lag = (i + 1) * 0.042;
      const kRaw = clamp01((t - delay - lag) / FLY_DUR);
      const vis = t >= delay + lag && kRaw < 1;
      dot.visible = vis;
      if (vis) {
        const k = easeOut(kRaw);
        const taper = 1 - (i + 1) / (TRAIL_COUNT + 1);
        dot.position.set(
          origin.x + dx * k,
          origin.y + dy * k,
          zFrom + (zTo - zFrom) * k + ARC_H * 4 * k * (1 - k),
        );
        dot.scale.setScalar(0.08 * taper);
        (dot.material as MeshBasicMaterial).opacity = 0.85 * taper * (1 - kRaw * 0.35);
      }
    });

    const landStart = delay + FLY_DUR * 0.88;
    const landK = clamp01((t - landStart) / LAND_DUR);
    const landing = t >= landStart && landK < 1;
    if (landRing.current) {
      landRing.current.visible = landing;
      landRing.current.scale.setScalar(0.25 + 1.1 * easeOut(landK));
      (landRing.current.material as MeshBasicMaterial).opacity = 0.95 * (1 - landK);
    }
    if (landGlow.current) {
      landGlow.current.visible = landing;
      landGlow.current.scale.setScalar(0.6 + 0.7 * easeOut(landK));
      (landGlow.current.material as MeshBasicMaterial).opacity = 0.75 * Math.sin(landK * Math.PI);
    }
  });

  return (
    <>
      <mesh ref={head} geometry={ORB} visible={false} raycast={() => null} renderOrder={13}>
        <meshBasicMaterial color="#ffffff" transparent opacity={0} depthWrite={false} blending={AdditiveBlending} toneMapped={false} />
      </mesh>
      {Array.from({ length: TRAIL_COUNT }, (_, i) => (
        <mesh key={i} ref={(m) => { trail.current[i] = m; }} geometry={ORB} visible={false} raycast={() => null} renderOrder={12}>
          <meshBasicMaterial color={color} transparent opacity={0} depthWrite={false} blending={AdditiveBlending} toneMapped={false} />
        </mesh>
      ))}
      <mesh ref={landRing} geometry={RING} position={[target.x, target.y, zTo]} visible={false} raycast={() => null} renderOrder={11}>
        <meshBasicMaterial color={color} transparent opacity={0} depthWrite={false} blending={AdditiveBlending} toneMapped={false} />
      </mesh>
      <mesh ref={landGlow} geometry={LAND_PLANE} position={[target.x, target.y, zTo - 0.02]} visible={false} raycast={() => null} renderOrder={10}>
        <meshBasicMaterial map={burstTexture()} color={color} transparent opacity={0} depthWrite={false} blending={AdditiveBlending} toneMapped={false} />
      </mesh>
    </>
  );
}

function UnfuseVisual({
  data,
  liftAt,
  onDone,
}: {
  data: UnfuseEffectData;
  liftAt: (x: number, y: number) => number;
  onDone: () => void;
}) {
  const clock = useRef(0);
  const done = useRef(false);
  const core = useRef<Mesh>(null);
  const shock = useRef<Mesh>(null);
  const rays = useRef<(Mesh | null)[]>([]);
  const zOrigin = liftAt(data.origin.x, data.origin.y) + 0.22;

  useEffect(() => {
    playSfx("fusion", 0.55);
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

    const sK = clamp01(t / (data.reduced ? REDUCED_TOTAL : SPLIT_DUR));
    if (core.current) {
      core.current.visible = sK < 1;
      core.current.scale.setScalar(data.reduced ? 1.0 : 0.4 + 1.35 * easeOut(sK));
      (core.current.material as MeshBasicMaterial).opacity = (data.reduced ? 0.8 : 1) * Math.sin(sK * Math.PI);
    }
    if (shock.current) {
      shock.current.visible = !data.reduced && sK < 1;
      shock.current.scale.setScalar(0.3 + 2.2 * easeOut(sK));
      (shock.current.material as MeshBasicMaterial).opacity = 0.9 * (1 - sK);
    }
    rays.current.forEach((ray, i) => {
      if (!ray) return;
      ray.visible = !data.reduced && sK < 1;
      ray.scale.set(0.3 + 1.5 * easeOut(sK), 1 - 0.5 * sK, 1);
      (ray.material as MeshBasicMaterial).opacity = 0.9 * (1 - sK);
      ray.rotation.z = (i * Math.PI * 2) / 3 + 0.35;
    });

    state.invalidate();
  });

  return (
    <>
      <group position={[data.origin.x, data.origin.y, zOrigin]}>
        <mesh ref={core} geometry={FLASH_PLANE} visible={false} raycast={() => null} renderOrder={13}>
          <meshBasicMaterial map={burstTexture()} color="#fff6d6" transparent opacity={0} depthWrite={false} blending={AdditiveBlending} toneMapped={false} />
        </mesh>
        <mesh ref={shock} geometry={RING} visible={false} raycast={() => null} renderOrder={12}>
          <meshBasicMaterial color="#9ceeff" transparent opacity={0} depthWrite={false} blending={AdditiveBlending} toneMapped={false} />
        </mesh>
        {MAGNET_COLORS.map((col, i) => (
          <mesh key={i} ref={(m) => { rays.current[i] = m; }} geometry={RAY_PLANE} visible={false} raycast={() => null} renderOrder={12}>
            <meshBasicMaterial color={col} transparent opacity={0} depthWrite={false} blending={AdditiveBlending} toneMapped={false} />
          </mesh>
        ))}
      </group>
      {data.targets.map((pt, i) => (
        <MagnetTrail
          key={i}
          origin={data.origin}
          target={pt}
          color={MAGNET_COLORS[i % MAGNET_COLORS.length]}
          index={i}
          liftAt={liftAt}
          clock={clock}
          reduced={data.reduced}
        />
      ))}
    </>
  );
}

/** Split flash and three colored trails when Valkyrion unfuses into the Magnet Warriors. */
export default function ValkyrionUnfuse({ liftAt }: EffectProps) {
  const [items, finish] = useEffectQueue(unfuseOf);
  return (
    <>
      {items.map((item) => (
        <UnfuseVisual key={item.key} data={item} liftAt={liftAt} onDone={() => finish(item.key)} />
      ))}
    </>
  );
}
