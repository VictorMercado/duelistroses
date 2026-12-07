import { Suspense, useEffect, useRef, useState } from "react";
import { useFrame } from "@react-three/fiber";
import { Text } from "@react-three/drei";
import { AdditiveBlending, Group, Mesh, MeshBasicMaterial, PlaneGeometry, RingGeometry } from "three";
import { ASSET_URL, SEAT_COLORS } from "@/const";
import { useGameStore } from "@/stores/gameStore";
import type { GameEvent } from "@/net/protocol";
import { burnLanding } from "./fireballTiming";

const FONT_URL = ASSET_URL + "/fonts/UtopiaStd-Subh.otf";
const PLANE = new PlaneGeometry(1, 1);
const RING = new RingGeometry(0.42, 0.5, 40);
// The LP lost is drawn over everything on the board (leaders, cards, ground), never hidden behind a piece.
const ON_TOP = 1000;
const LABEL_MATERIAL = new MeshBasicMaterial({ transparent: true, depthTest: false, depthWrite: false, toneMapped: false });

// Timeline, in seconds. A direct attack lands once the attacker's blade of
// wind has flown to the leader (see AttackSlashes); damage from anything else
// lands straight away.
export const STRIKE_TRAVEL = 0.22;
const FLASH = 0.28;
const RINGS = 0.5;
const NUMBER_RISE = 1.1;
const NUMBER_FADE = 0.45;
const RISE_HEIGHT = 0.55;

const clamp01 = (t: number) => Math.min(1, Math.max(0, t));
const easeOut = (t: number) => 1 - Math.pow(1 - t, 3);

interface Strike {
  key: string;
  to: { x: number; y: number; };
  /** Seconds until it lands: a direct attack's blade, or a burn spell's fireball, has to fly in first. */
  wait: number;
  /** LP lost, or null when nothing got through (a trap stopped it, an ability absorbed it). */
  amount: number | null;
  color: string;
  /** Shows the LP lost (or "Blocked") rising off the leader: only for a card's effect, or an attack stopped. */
  label: boolean;
}

/**
 * Pairs each direct attack with the damage it did, and gives every other loss
 * of LP (battle overflow, burn spells) a strike of its own.
 */
function strikesOf(events: GameEvent[], seq: number): Strike[] {
  const strikes: Strike[] = [];
  const used = new Set<number>();
  events.forEach((e, i) => {
    if (e.type === "attack" && e.target === -1) {
      const hit = events.findIndex((d, j) => j > i && !used.has(j) && d.type === "damage" && d.text === "direct attack" && d.x === e.x && d.y === e.y);
      if (hit >= 0) used.add(hit);
      strikes.push({
        key: `${seq}:${i}`,
        to: { x: e.x, y: e.y },
        wait: STRIKE_TRAVEL,
        // The battle overlay tells what got through; only a blocked attack is spelled out here.
        amount: hit >= 0 ? events[hit].amount ?? 0 : null,
        label: hit < 0,
        color: SEAT_COLORS[e.seat] ?? "#ffffff",
      });
    }
  });
  const burned = burnLanding(events) ?? 0;
  events.forEach((e, i) => {
    if (e.type !== "damage" || used.has(i) || e.text === "battle") return;
    strikes.push({ key: `${seq}:${i}`, to: { x: e.x, y: e.y }, wait: burned, amount: e.amount ?? 0, color: "#ff4343", label: true });
  });
  return strikes;
}

function StrikeEffect({ strike, lift, upright, onDone }: { strike: Strike; lift: number; upright: number; onDone: () => void; }) {
  const flash = useRef<Mesh>(null);
  const rings = useRef<(Mesh | null)[]>([]);
  const number = useRef<Group>(null);
  const text = useRef<{ fillOpacity: number; outlineOpacity: number; } | null>(null);
  const t = useRef(0);
  const done = useRef(false);
  const travel = strike.wait;
  const end = travel + NUMBER_RISE;

  useFrame((state, delta) => {
    if (done.current) return;
    t.current += Math.min(delta, 0.05);
    const time = t.current;

    // Impact: a flash on the leader and two rings spreading out from it.
    const since = time - travel;
    if (flash.current) {
      const k = clamp01(since / FLASH);
      flash.current.visible = since >= 0 && k < 1;
      flash.current.scale.setScalar(0.9 + 0.5 * easeOut(k));
      (flash.current.material as MeshBasicMaterial).opacity = 0.85 * (1 - k);
    }
    rings.current.forEach((ring, i) => {
      if (!ring) return;
      const k = clamp01((since - i * 0.08) / RINGS);
      ring.visible = since - i * 0.08 >= 0 && k < 1;
      ring.scale.setScalar(0.5 + 1.3 * easeOut(k));
      (ring.material as MeshBasicMaterial).opacity = 0.9 * (1 - k);
    });

    // The LP lost rises off the leader and fades.
    if (number.current) {
      const k = clamp01(since / NUMBER_RISE);
      number.current.visible = since >= 0;
      number.current.position.z = 0.5 + RISE_HEIGHT * easeOut(k);
      const pop = since < 0.12 ? 1 + 0.6 * (1 - since / 0.12) : 1;
      number.current.scale.setScalar(pop);
      const fade = clamp01((since - (NUMBER_RISE - NUMBER_FADE)) / NUMBER_FADE);
      // Troika reads these each frame; its material is shared by every label, so never touch that.
      if (text.current) { text.current.fillOpacity = 1 - fade; text.current.outlineOpacity = 1 - fade; }
    }

    if (time >= end) { done.current = true; onDone(); return; }
    state.invalidate(); // the board renders on demand: keep frames coming
  });

  const label = strike.amount === null ? "Blocked" : strike.amount > 0 ? `-${strike.amount}` : "0";

  return (
    <group>
      <group position={[strike.to.x, strike.to.y, lift]}>
        <mesh ref={flash} geometry={PLANE} position={[0, 0, 0.4]} visible={false} raycast={() => null}>
          <meshBasicMaterial color="#ffffff" transparent opacity={0} depthWrite={false} blending={AdditiveBlending} toneMapped={false} />
        </mesh>
        {[0, 1].map((i) => (
          <mesh key={i} ref={(m) => { rings.current[i] = m; }} geometry={RING} position={[0, 0, 0.41]} visible={false} raycast={() => null}>
            <meshBasicMaterial color={i === 0 ? "#ffffff" : strike.color} transparent opacity={0} depthWrite={false} blending={AdditiveBlending} toneMapped={false} />
          </mesh>
        ))}
        {strike.label && <group ref={number} visible={false} rotation={[0, 0, upright]}>
          <Suspense fallback={null}>
            <Text
              ref={text as never}
              font={FONT_URL}
              fontSize={strike.amount === null ? 0.26 : 0.36}
              color={strike.amount === null ? "#d0d7de" : "#ff3b3b"}
              outlineWidth={0.03}
              outlineColor="#000000"
              anchorX="center"
              anchorY="middle"
              position={[0, 0.25, 0]}
              material={LABEL_MATERIAL}
              renderOrder={ON_TOP}
              raycast={() => null}
            >
              {label}
            </Text>
          </Suspense>
        </group>}
      </group>
    </group>
  );
}

/**
 * Every hit a deck leader takes shows on the board: a direct attack lands as
 * the attacker's blade does (see AttackSlashes), the leader flashes, and the LP lost rises off it. The
 * HUD's counter alone was easy to miss, so an attack felt like it had not
 * gone through.
 */
export default function LeaderStrikes({ liftAt, upright }: { liftAt: (x: number, y: number) => number; upright: number; }) {
  const [strikes, setStrikes] = useState<Strike[]>([]);

  useEffect(() => useGameStore.subscribe((state, previous) => {
    if (state.eventSeq === previous.eventSeq) return;
    const fresh = strikesOf(state.lastEvents, state.eventSeq);
    if (fresh.length) setStrikes((current) => [...current, ...fresh]);
  }), []);

  return (
    <>
      {strikes.map((strike) => (
        <StrikeEffect
          key={strike.key}
          strike={strike}
          lift={liftAt(strike.to.x, strike.to.y)}
          upright={upright}
          onDone={() => setStrikes((current) => current.filter((s) => s.key !== strike.key))}
        />
      ))}
    </>
  );
}
