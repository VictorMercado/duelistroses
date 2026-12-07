import { useMemo, useRef } from "react";
import { useFrame } from "@react-three/fiber";
import { AdditiveBlending, DoubleSide, Group, Mesh, MeshBasicMaterial, PlaneGeometry, RingGeometry, Shape, ShapeGeometry } from "three";
import type { GameEvent } from "@/net/protocol";
import { clamp01, easeOut, useEffectQueue } from "./effectQueue";

/*
 * Spells that power up monsters on the field (Limiter Removal, Rain of Mercy,
 * Yellow Luster Shield, Riryoku): a gold ring bursts out under every monster
 * it reaches, streaks of light flare up round it, and chevrons climb through
 * it. A power-up turned into a loss (Reverse Trap) plays in red, the chevrons
 * sinking instead.
 */

const RING = new RingGeometry(0.4, 0.5, 40);
const STREAK = new PlaneGeometry(1, 1);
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

// Timeline, in seconds from the step. It waits for the spell's card to light up (see SpellCasts).
const START = 0.5;
const STAGGER = 0.07; // between one monster and the next
const SURGE = 1.1;
const STREAKS = 6;
const CHEVRONS = 3;

interface Surge { x: number; y: number; at: number; up: boolean; }
interface Wave { key: string; surges: Surge[]; end: number; }

function waveOf(events: GameEvent[], _view: unknown, _prior: unknown, key: string): Wave | null {
  const surges = events.filter((e) => e.type === "boost" && (e.amount ?? 0) !== 0)
    .map((e, i) => ({ x: e.x, y: e.y, at: START + i * STAGGER, up: (e.amount ?? 0) > 0 }));
  if (!surges.length) return null;
  return { key, surges, end: surges[surges.length - 1].at + SURGE + 0.1 };
}

function SurgeAt({ surge, lift, clock }: { surge: Surge; lift: number; clock: { current: number; }; }) {
  const ring = useRef<Mesh>(null);
  const streaks = useRef<Group>(null);
  const chevrons = useRef<(Mesh | null)[]>([]);
  const color = surge.up ? "#ffcc33" : "#ff3030";
  const bright = surge.up ? "#fff3b0" : "#ffb0b0";
  const lanes = useMemo(() => Array.from({ length: STREAKS }, (_, i) => ({ a: (i / STREAKS) * Math.PI * 2 + 0.4, delay: (i % 3) * 0.08, h: 0.7 + (i % 2) * 0.35 })), []);

  useFrame(() => {
    const t = clock.current - surge.at;
    const k = clamp01(t / SURGE);
    const fade = 1 - clamp01((t - SURGE * 0.6) / (SURGE * 0.4));
    if (ring.current) {
      const r = clamp01(t / 0.5);
      ring.current.visible = t >= 0 && r < 1;
      ring.current.scale.setScalar(0.4 + 1.3 * easeOut(r));
      (ring.current.material as MeshBasicMaterial).opacity = 0.95 * (1 - r);
    }
    if (streaks.current) {
      streaks.current.visible = t >= 0 && k < 1;
      streaks.current.children.forEach((child, i) => {
        const lane = lanes[i];
        const s = clamp01((t - lane.delay) / 0.45);
        const height = lane.h * easeOut(s);
        child.position.set(Math.cos(lane.a) * 0.4, Math.sin(lane.a) * 0.4, height / 2 + (surge.up ? 0 : (1 - s) * 0.5));
        child.scale.set(0.035, 0.001 + height, 1);
        ((child as Mesh).material as MeshBasicMaterial).opacity = 0.85 * fade * (t >= lane.delay ? 1 : 0);
      });
    }
    chevrons.current.forEach((chevron, i) => {
      if (!chevron) return;
      const c = clamp01((t - 0.15 - i * 0.16) / 0.6);
      chevron.visible = c > 0 && c < 1;
      const climb = easeOut(c);
      chevron.position.z = surge.up ? 0.1 + 1.0 * climb : 1.1 - 1.0 * climb;
      (chevron.material as MeshBasicMaterial).opacity = Math.sin(c * Math.PI);
    });
  });

  return (
    <group position={[surge.x, surge.y, lift + 0.12]}>
      <mesh ref={ring} geometry={RING} visible={false} raycast={() => null}>
        <meshBasicMaterial color={bright} transparent opacity={0} depthWrite={false} blending={AdditiveBlending} toneMapped={false} />
      </mesh>
      <group ref={streaks} visible={false}>
        {lanes.map((lane, i) => (
          // Standing up, edge on to the middle.
          <mesh key={i} geometry={STREAK} rotation={[Math.PI / 2, lane.a + Math.PI / 2, 0]} raycast={() => null} renderOrder={10}>
            <meshBasicMaterial color={color} transparent opacity={0} depthWrite={false} blending={AdditiveBlending} side={DoubleSide} toneMapped={false} />
          </mesh>
        ))}
      </group>
      {Array.from({ length: CHEVRONS }, (_, i) => (
        // Upright, facing down the board towards the near player; flipped for a loss.
        <mesh key={i} ref={(m) => { chevrons.current[i] = m; }} geometry={CHEVRON} rotation={[Math.PI / 2, 0, surge.up ? 0 : Math.PI]} visible={false} raycast={() => null} renderOrder={12}>
          <meshBasicMaterial color={i === 1 ? bright : color} transparent opacity={0} depthWrite={false} blending={AdditiveBlending} side={DoubleSide} toneMapped={false} />
        </mesh>
      ))}
    </group>
  );
}

function WaveEffect({ wave, liftAt, onDone }: { wave: Wave; liftAt: (x: number, y: number) => number; onDone: () => void; }) {
  const clock = useRef(0);
  const done = useRef(false);
  useFrame((state, delta) => {
    if (done.current) return;
    clock.current += Math.min(delta, 0.05);
    if (clock.current >= wave.end) { done.current = true; onDone(); return; }
    state.invalidate(); // the board renders on demand: keep frames coming
  });
  return <>{wave.surges.map((s, i) => <SurgeAt key={i} surge={s} lift={liftAt(s.x, s.y)} clock={clock} />)}</>;
}

/** Power surging into every monster a spell powers up. */
export default function PowerSurge({ liftAt }: { liftAt: (x: number, y: number) => number; }) {
  const [waves, finish] = useEffectQueue(waveOf);
  return <>{waves.map((w) => <WaveEffect key={w.key} wave={w} liftAt={liftAt} onDone={() => finish(w.key)} />)}</>;
}
