import { useRef } from "react";
import { useFrame } from "@react-three/fiber";
import { AdditiveBlending, BoxGeometry, Mesh, MeshBasicMaterial, PlaneGeometry, RingGeometry } from "three";
import { catalogCard } from "@/game/catalog";
import type { GameEvent, GameView } from "@/net/protocol";
import { castOf, clamp01, easeIn, easeOut, useEffectQueue } from "../effectQueue";
import type { EffectProps } from "./types";

/*
 * Labyrinth Wall: stone slabs grind up out of the cast square one after
 * another, kicking up a ring of dust, shudder once, then settle away as the
 * square's terrain turns to labyrinth (that swap animates on its own).
 */

const OPS = new Set(["terrainHere"]);
const opOf = (num: number) => catalogCard(num)?.effect?.op;

const BOX = new BoxGeometry(1, 1, 1);
const PLANE = new PlaneGeometry(1, 1);
const DUST = new RingGeometry(0.3, 0.5, 32);

// Slabs: centre x, y, length along x, length along y. Four edges and a spur inside, like a maze cell.
const SLABS: [number, number, number, number][] = [
  [0, 0.44, 0.96, 0.1],
  [0.44, 0, 0.1, 0.96],
  [0, -0.44, 0.96, 0.1],
  [-0.44, 0, 0.1, 0.96],
  [-0.1, 0.12, 0.1, 0.55],
];
const HEIGHT = 0.42;
const GROUND = 0.1; // a tile's top

// Timeline, in seconds from the step: it waits for the spell's card to light up.
const AFTER_CAST = 0.5;
const STAGGER = 0.07;
const RISE = 0.3;
const SHAKE_AT = AFTER_CAST + RISE + STAGGER * SLABS.length;
const SINK_AT = SHAKE_AT + 0.4;
const SINK = 0.35;
const END = SINK_AT + SINK + 0.05;

interface Wall { key: string; x: number; y: number; }

function wallOf(events: GameEvent[], _view: GameView, _prior: GameView | null, key: string): Wall | null {
  const cast = castOf(events, "spell", OPS, opOf);
  if (!cast) return null;
  const terrain = events.find((e) => e.type === "terrain" && e.seat === cast.seat);
  if (terrain?.text !== "labyrinth") return null;
  return { key, x: terrain.x, y: terrain.y };
}

function WallRise({ wall, onDone }: { wall: Wall; onDone: () => void; }) {
  const clock = useRef(0);
  const done = useRef(false);
  const slabs = useRef<(Mesh | null)[]>([]);
  const tops = useRef<(Mesh | null)[]>([]);
  const dust = useRef<Mesh>(null);
  useFrame((state, delta) => {
    if (done.current) return;
    clock.current += Math.min(delta, 0.05);
    const t = clock.current;
    if (t >= END) { done.current = true; onDone(); return; }
    const sink = easeIn((t - SINK_AT) / SINK);
    const shake = t > SHAKE_AT && t < SHAKE_AT + 0.25 ? Math.sin((t - SHAKE_AT) * 80) * 0.012 * (1 - (t - SHAKE_AT) / 0.25) : 0;
    SLABS.forEach(([sx, sy, lx, ly], i) => {
      const slab = slabs.current[i];
      const top = tops.current[i];
      const r = (t - AFTER_CAST - i * STAGGER) / RISE;
      // A small overshoot as each slab slams up.
      const up = r <= 0 ? 0 : r < 1 ? easeOut(r) * 1.08 : 1.08 - 0.08 * clamp01((r - 1) * 4);
      const h = Math.max(0.001, HEIGHT * (i === 4 ? 0.8 : 1) * up * (1 - sink * 0.6));
      const fade = 1 - sink;
      if (slab) {
        slab.visible = r > 0 && fade > 0;
        slab.scale.set(lx, ly, h);
        slab.position.set(sx + shake, sy, GROUND + h / 2);
        (slab.material as MeshBasicMaterial).opacity = 0.95 * fade;
      }
      if (top) {
        top.visible = r > 0 && fade > 0;
        top.scale.set(lx + 0.04, ly + 0.04, 1);
        top.position.set(sx + shake, sy, GROUND + h + 0.005);
        (top.material as MeshBasicMaterial).opacity = 0.7 * fade * (r < 1.2 ? 1 : 0.6);
      }
    });
    if (dust.current) {
      const d = (t - AFTER_CAST) / 0.8;
      dust.current.visible = d > 0 && d < 1;
      dust.current.scale.setScalar(0.8 + d * 0.9);
      (dust.current.material as MeshBasicMaterial).opacity = 0.55 * (1 - clamp01(d));
    }
    state.invalidate(); // the board renders on demand: keep frames coming
  });
  return (
    <group position={[wall.x, wall.y, 0]}>
      <mesh ref={dust} geometry={DUST} position={[0, 0, GROUND + 0.02]} visible={false} raycast={() => null} renderOrder={10}>
        <meshBasicMaterial color="#b49a72" transparent opacity={0} depthWrite={false} blending={AdditiveBlending} toneMapped={false} />
      </mesh>
      {SLABS.map(([, , lx], i) => (
        <mesh key={`s${i}`} ref={(m) => { slabs.current[i] = m; }} geometry={BOX} visible={false} raycast={() => null} renderOrder={11}>
          {/* No lights on the board: walls along x and along y take two stone shades so the corners read. */}
          <meshBasicMaterial color={lx > 0.5 ? "#6f665a" : "#8b8273"} transparent opacity={0} toneMapped={false} />
        </mesh>
      ))}
      {SLABS.map((_, i) => (
        <mesh key={`t${i}`} ref={(m) => { tops.current[i] = m; }} geometry={PLANE} visible={false} raycast={() => null} renderOrder={12}>
          <meshBasicMaterial color="#ffd89a" transparent opacity={0} depthWrite={false} blending={AdditiveBlending} toneMapped={false} />
        </mesh>
      ))}
    </group>
  );
}

/** Stone walls rising out of the square a Labyrinth Wall was cast on. */
export default function LabyrinthWall(props: EffectProps) {
  void props; // the walls stand on the tile, whatever ground it had
  const [walls, finish] = useEffectQueue(wallOf);
  return <>{walls.map((w) => <WallRise key={w.key} wall={w} onDone={() => finish(w.key)} />)}</>;
}
