import { useRef } from "react";
import { useFrame } from "@react-three/fiber";
import { AdditiveBlending, BufferGeometry, DoubleSide, Float32BufferAttribute, Group, Mesh, MeshBasicMaterial, PlaneGeometry } from "three";

/*
 * A blade of wind and the cross it cuts through a card, shared by every
 * effect that slashes cards (Mirror Force, a monster attacking another).
 * Both run off their effect's clock: the blade flies from `launch` to `hit`,
 * and the cut sweeps through the card from `hit`.
 */

const PLANE = new PlaneGeometry(1, 1);
/** How long the cross cut takes. */
const CUT = 0.32;
/** How high above the board the blades fly. */
const HEIGHT = 0.32;

const clamp01 = (t: number) => Math.min(1, Math.max(0, t));
const easeOut = (t: number) => 1 - Math.pow(1 - t, 3);
const easeIn = (t: number) => t * t;

/** Where a blade lands and when: it leaves at `launch` and lands at `hit` (seconds on its effect's clock). */
export interface SlashMark { x: number; y: number; launch: number; hit: number; }

/**
 * A crescent: an arc whose ends taper to points, its bulge facing +x, lying
 * in the xy plane. `spread` is the half angle of the arc.
 */
function crescentGeometry(radius: number, width: number, spread: number): BufferGeometry {
  const SEGMENTS = 28;
  const positions: number[] = [];
  const edge = (k: number) => {
    const a = -spread + 2 * spread * k;
    const w = width * Math.pow(Math.sin(Math.PI * k), 0.7);
    const outer = [Math.cos(a) * radius - radius, Math.sin(a) * radius];
    const inner = [Math.cos(a) * (radius - w) - radius, Math.sin(a) * (radius - w)];
    return { outer, inner };
  };
  for (let i = 0; i < SEGMENTS; i++) {
    const a = edge(i / SEGMENTS), b = edge((i + 1) / SEGMENTS);
    positions.push(a.outer[0], a.outer[1], 0, b.outer[0], b.outer[1], 0, b.inner[0], b.inner[1], 0);
    positions.push(a.outer[0], a.outer[1], 0, b.inner[0], b.inner[1], 0, a.inner[0], a.inner[1], 0);
  }
  const geometry = new BufferGeometry();
  geometry.setAttribute("position", new Float32BufferAttribute(positions, 3));
  return geometry;
}

// Shared by every blade: a bright core in a wider glow.
const BLADE_CORE = crescentGeometry(0.42, 0.06, 1.05);
const BLADE_GLOW = crescentGeometry(0.46, 0.16, 1.15);
const CUT_CORE = crescentGeometry(0.7, 0.05, 0.75);
const CUT_GLOW = crescentGeometry(0.74, 0.14, 0.8);

export function Blend({ color, opacity = 0 }: { color: string; opacity?: number; }) {
  return <meshBasicMaterial color={color} transparent opacity={opacity} depthWrite={false} blending={AdditiveBlending} side={DoubleSide} toneMapped={false} />;
}

/** One blade of wind, from `from` to its mark, bulge first. */
export function Blade({ from, mark, lift, clock, glow = "#7dffcf", core = "#f4fffb", trail = "#5fe0b0" }: {
  from: { x: number; y: number; }; mark: SlashMark; lift: number; clock: { current: number; };
  glow?: string; core?: string; trail?: string;
}) {
  const group = useRef<Group>(null);
  const coreMesh = useRef<Mesh>(null);
  const glowMesh = useRef<Mesh>(null);
  const trailMesh = useRef<Mesh>(null);
  const heading = Math.atan2(mark.y - from.y, mark.x - from.x);
  const distance = Math.hypot(mark.x - from.x, mark.y - from.y);
  const fly = Math.max(0.01, mark.hit - mark.launch);
  useFrame(() => {
    const t = clock.current - mark.launch;
    const k = clamp01(t / fly);
    const on = t >= 0 && k < 1;
    if (group.current) {
      group.current.visible = on;
      const e = easeIn(k) * 0.55 + k * 0.45; // speeds up as it goes
      // Curves a little to one side on the way, and dips onto the card.
      const side = Math.sin(Math.PI * e) * 0.18 * Math.min(1, distance / 2);
      group.current.position.set(
        from.x + (mark.x - from.x) * e - Math.sin(heading) * side,
        from.y + (mark.y - from.y) * e + Math.cos(heading) * side,
        lift + 0.12 + HEIGHT * Math.sin(Math.PI * Math.min(1, e * 1.4)) * 0.6 + 0.08,
      );
      group.current.rotation.z = heading + Math.sin(Math.PI * e) * 0.25;
      // Stretched along its flight as it speeds up.
      group.current.scale.set(0.9 + 0.5 * k, 1 + 0.25 * Math.sin(Math.PI * k), 1);
    }
    const fade = k < 0.12 ? k / 0.12 : 1;
    if (coreMesh.current) (coreMesh.current.material as MeshBasicMaterial).opacity = 0.95 * fade;
    if (glowMesh.current) (glowMesh.current.material as MeshBasicMaterial).opacity = 0.5 * fade;
    if (trailMesh.current) (trailMesh.current.material as MeshBasicMaterial).opacity = 0.3 * fade;
  });
  return (
    <group ref={group} visible={false}>
      <mesh ref={glowMesh} geometry={BLADE_GLOW} raycast={() => null} renderOrder={10}><Blend color={glow} /></mesh>
      <mesh ref={coreMesh} geometry={BLADE_CORE} raycast={() => null} renderOrder={11}><Blend color={core} /></mesh>
      {/* The wind behind it. */}
      <mesh ref={trailMesh} geometry={PLANE} raycast={() => null} position={[-0.5, 0, -0.01]} scale={[0.9, 0.5, 1]} renderOrder={9}><Blend color={trail} /></mesh>
    </group>
  );
}

/** The cross a blade cuts through the card on its mark (the card itself is drawn elsewhere), with a flash on the card. */
export function Cut({ mark, heading, lift, facing, clock, glow = "#7dffcf", core = "#ffffff", flash = "#e8fff6" }: {
  mark: SlashMark; heading: number; lift: number; facing: number; clock: { current: number; };
  glow?: string; core?: string; flash?: string;
}) {
  const cover = useRef<Mesh>(null);
  const cuts = useRef<(Group | null)[]>([]);

  useFrame(() => {
    const t = clock.current - mark.hit;
    if (cover.current) {
      const k = clamp01(t / CUT);
      cover.current.visible = t >= 0 && k < 1;
      (cover.current.material as MeshBasicMaterial).opacity = 0.65 * (1 - k);
    }
    // The cross: two crescents swept across the card, one after the other.
    cuts.current.forEach((cut, i) => {
      if (!cut) return;
      const k = clamp01((t - i * 0.07) / CUT);
      cut.visible = t - i * 0.07 >= 0 && k < 1;
      const base = heading + (i === 0 ? 0.8 : -0.8);
      cut.rotation.z = base + (i === 0 ? -1 : 1) * (0.9 * easeOut(k) - 0.45);
      cut.scale.setScalar(0.75 + 0.35 * easeOut(k));
      cut.children.forEach((child, j) => {
        ((child as Mesh).material as MeshBasicMaterial).opacity = (j === 0 ? 0.55 : 1) * (k < 0.15 ? k / 0.15 : 1 - (k - 0.15) / 0.85);
      });
    });
  });
  return (
    <group position={[mark.x, mark.y, lift + 0.11]}>
      <group rotation={[0, 0, facing]}>
        <mesh ref={cover} geometry={PLANE} scale={[0.68, 0.98, 1]} position={[0, 0, 0.03]} visible={false} raycast={() => null}>
          <meshBasicMaterial color={flash} transparent opacity={0} depthWrite={false} toneMapped={false} />
        </mesh>
      </group>
      {[0, 1].map((i) => (
        <group key={i} ref={(g) => { cuts.current[i] = g; }} position={[0.32, 0, 0.1]} visible={false}>
          <mesh geometry={CUT_GLOW} raycast={() => null} renderOrder={12}><Blend color={glow} /></mesh>
          <mesh geometry={CUT_CORE} raycast={() => null} position={[0, 0, 0.005]} renderOrder={13}><Blend color={core} /></mesh>
        </group>
      ))}
    </group>
  );
}
