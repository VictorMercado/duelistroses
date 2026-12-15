import { Suspense, useMemo, useRef } from "react";
import { useFrame } from "@react-three/fiber";
import {
  AdditiveBlending,
  CanvasTexture,
  Group,
  Mesh,
  MeshBasicMaterial,
  PlaneGeometry,
  RingGeometry,
  SphereGeometry,
  Vector3,
} from "three";
import { previewRenderCard } from "@/game/catalog";
import { playSfx } from "@/game/sfx";
import type { GameEvent, GameView } from "@/net/protocol";
import YugiohCard from "../YugiohCard";
import { clamp01, easeIn, easeOut, useEffectQueue } from "../effectQueue";
import type { EffectProps } from "./types";

/*
 * Banish (Dimensional Warrior, One Who Hunts Souls): a banished monster does
 * not go through the graveyard destruction layer, so we draw it here as a
 * pitch-black void rift tears open beneath it and sucks it out of existence.
 */

const PLANE = new PlaneGeometry(1, 1);
const RING = new RingGeometry(0.36, 0.44, 40);
const WISP = new SphereGeometry(1, 6, 5);

const DELAY = 0.12;
const OPEN = 0.34;
const SUCK_START = 0.3;
const SUCK_END = 1.28;
const SHUT_END = 1.66;
const END = 1.75;
const RINGS = 3;
const WISPS = 14;

const reducedMotion = () => window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;

let cachedRift: CanvasTexture | null = null;
function riftTexture(): CanvasTexture {
  if (cachedRift) return cachedRift;
  const c = document.createElement("canvas");
  c.width = c.height = 256;
  const g = c.getContext("2d")!;
  g.clearRect(0, 0, 256, 256);

  // Dark indigo-violet event-horizon rim
  const rim = g.createRadialGradient(128, 128, 42, 128, 128, 120);
  rim.addColorStop(0, "rgba(0, 0, 0, 1)");
  rim.addColorStop(0.58, "rgba(8, 2, 18, 0.98)");
  rim.addColorStop(0.76, "rgba(105, 32, 195, 0.78)");
  rim.addColorStop(0.9, "rgba(165, 80, 255, 0.32)");
  rim.addColorStop(1, "rgba(40, 0, 80, 0)");
  g.fillStyle = rim;
  g.fillRect(0, 0, 256, 256);

  // Pitch-black jagged inner abyss
  g.beginPath();
  for (let i = 0; i < 20; i++) {
    const a = (i / 20) * Math.PI * 2;
    const r = i % 2 === 0 ? 78 : 66;
    const x = 128 + Math.cos(a) * r;
    const y = 128 + Math.sin(a) * r;
    if (i === 0) g.moveTo(x, y);
    else g.lineTo(x, y);
  }
  g.closePath();
  g.fillStyle = "#020006";
  g.fill();

  cachedRift = new CanvasTexture(c);
  return cachedRift;
}

interface Victim { x: number; y: number; seat: number; num: number; }
interface BanishItem { key: string; victims: Victim[]; }

function make(events: GameEvent[], _view: GameView, _prior: GameView | null, key: string): BanishItem | null {
  const victims = events
    .filter((e) => e.type === "destroyed" && e.text === "banished")
    .map((e) => ({ x: e.x, y: e.y, seat: e.seat, num: e.num ?? -1 }));
  return victims.length ? { key, victims } : null;
}

function RiftVictim({
  victim,
  lift,
  facing,
  enemy,
  clock,
  reduced,
}: {
  victim: Victim;
  lift: number;
  facing: number;
  enemy: boolean;
  clock: { current: number };
  reduced: boolean;
}) {
  const rift = useRef<Mesh>(null);
  const rings = useRef<(Mesh | null)[]>([]);
  const wisps = useRef<(Mesh | null)[]>([]);
  const flash = useRef<Mesh>(null);
  const cardGroup = useRef<Group>(null);
  const tex = useMemo(() => riftTexture(), []);
  const card = useMemo(
    () => ({ ...previewRenderCard(victim.num), isFaceDown: false, position: new Vector3(0, 0, 0) }),
    [victim.num],
  );
  const wispSeeds = useMemo(
    () => Array.from({ length: WISPS }, (_, i) => ({
      angle: (i / WISPS) * Math.PI * 2,
      delay: (i % 7) * 0.09,
      radius: 0.6 + (i % 3) * 0.16,
      height: 0.35 + (i % 4) * 0.12,
    })),
    [],
  );

  useFrame(() => {
    const t = clock.current - DELAY;
    if (reduced) {
      const k = clamp01(t / 0.65);
      const on = t >= 0 && k < 1;
      if (rift.current) {
        rift.current.visible = on;
        rift.current.scale.setScalar(1.2 * Math.sin(k * Math.PI));
        (rift.current.material as MeshBasicMaterial).opacity = Math.sin(k * Math.PI);
      }
      if (cardGroup.current) {
        cardGroup.current.visible = on && k < 0.7;
        const s = 1 - easeIn(k / 0.7);
        cardGroup.current.scale.setScalar(Math.max(0.001, s));
      }
      return;
    }

    const open = easeOut(t / OPEN);
    const shut = easeIn((t - SUCK_END) / (SHUT_END - SUCK_END));
    const riftSize = open * (1 - shut);
    const on = t >= 0 && shut < 1;

    if (rift.current) {
      rift.current.visible = on;
      const throb = 1 + 0.05 * Math.sin(t * 16);
      rift.current.scale.setScalar(1.38 * riftSize * throb);
      rift.current.rotation.z = -t * 1.4;
      (rift.current.material as MeshBasicMaterial).opacity = Math.min(1, riftSize * 1.3);
    }

    rings.current.forEach((m, i) => {
      if (!m) return;
      m.visible = on;
      if (!on) return;
      const depth = i / (RINGS - 1);
      m.scale.setScalar(riftSize * (1.3 - depth * 0.55));
      m.position.z = 0.01 + depth * 0.02;
      m.rotation.z = t * (3.5 + depth * 5) * (i % 2 ? 1 : -1);
      (m.material as MeshBasicMaterial).opacity = (0.8 - depth * 0.3) * riftSize;
    });

    if (cardGroup.current) {
      const showCard = t >= 0 && t < SUCK_END;
      cardGroup.current.visible = showCard;
      if (showCard) {
        if (t < SUCK_START) {
          const liftK = easeOut(t / SUCK_START);
          cardGroup.current.position.set(0, 0, 0.04 + liftK * 0.22);
          cardGroup.current.rotation.set(liftK * 0.15, 0, 0);
          cardGroup.current.scale.setScalar(1);
        } else {
          const u = clamp01((t - SUCK_START) / (SUCK_END - SUCK_START));
          const pull = easeIn(u);
          const s = Math.max(0.001, 1 - pull);
          cardGroup.current.position.set(0, 0, 0.26 * (1 - pull) - 0.1 * pull);
          cardGroup.current.rotation.set(0.15 + pull * 1.1, pull * 0.5, pull * Math.PI * 3.2);
          cardGroup.current.scale.set(s * (1 - pull * 0.35), s * (1 + pull * 0.35), s);
        }
      }
    }

    wisps.current.forEach((m, i) => {
      if (!m) return;
      const w = wispSeeds[i];
      const u = clamp01((t - 0.08 - w.delay) / 0.72);
      const show = on && t >= 0.08 + w.delay && u < 1;
      m.visible = show;
      if (!show) return;
      const inv = 1 - easeIn(u);
      const a = w.angle + u * 3.8;
      const r = w.radius * inv;
      m.position.set(Math.cos(a) * r, Math.sin(a) * r, 0.03 + w.height * inv);
      m.scale.setScalar(0.045 * Math.sin(u * Math.PI));
      (m.material as MeshBasicMaterial).opacity = Math.sin(u * Math.PI) * 0.9;
    });

    if (flash.current) {
      const ft = t - SUCK_END;
      const f = clamp01(ft / 0.28);
      flash.current.visible = ft >= 0 && f < 1;
      if (ft >= 0 && f < 1) {
        flash.current.scale.setScalar(0.85 * (1 - easeIn(f)));
        (flash.current.material as MeshBasicMaterial).opacity = (1 - f) * 0.95;
      }
    }
  });

  return (
    <group position={[victim.x, victim.y, lift + 0.11]}>
      <mesh ref={rift} geometry={PLANE} visible={false} raycast={() => null} renderOrder={10}>
        <meshBasicMaterial map={tex} transparent opacity={0} depthWrite={false} toneMapped={false} />
      </mesh>
      {Array.from({ length: RINGS }, (_, i) => (
        <mesh key={i} ref={(m) => { rings.current[i] = m; }} geometry={RING} visible={false} raycast={() => null} renderOrder={11}>
          <meshBasicMaterial color={i === 0 ? "#8a2be2" : "#cfa3ff"} transparent opacity={0} depthWrite={false} blending={AdditiveBlending} toneMapped={false} />
        </mesh>
      ))}
      <group ref={cardGroup} visible={false}>
        <Suspense fallback={null}>
          <YugiohCard card={card} facing={facing} isEnemy={enemy} isPreview />
        </Suspense>
      </group>
      {wispSeeds.map((_, i) => (
        <mesh key={i} ref={(m) => { wisps.current[i] = m; }} geometry={WISP} visible={false} raycast={() => null} renderOrder={12}>
          <meshBasicMaterial color={i % 2 ? "#c27dff" : "#6c2bd9"} transparent opacity={0} depthWrite={false} blending={AdditiveBlending} toneMapped={false} />
        </mesh>
      ))}
      <mesh ref={flash} geometry={RING} visible={false} raycast={() => null} renderOrder={13} position={[0, 0, 0.05]}>
        <meshBasicMaterial color="#e8ccff" transparent opacity={0} depthWrite={false} blending={AdditiveBlending} toneMapped={false} />
      </mesh>
    </group>
  );
}

function BanishEffect({
  item,
  liftAt,
  facingFor,
  isEnemy,
  onDone,
}: {
  item: BanishItem;
  liftAt: (x: number, y: number) => number;
  facingFor: (seat: number) => number;
  isEnemy: (seat: number) => boolean;
  onDone: () => void;
}) {
  const clock = useRef(0);
  const done = useRef(false);
  const heard = useRef(false);
  const reduced = useMemo(() => reducedMotion(), []);
  const end = reduced ? 0.8 : END;

  useFrame((state, delta) => {
    if (done.current) return;
    clock.current += Math.min(delta, 0.05);
    if (!heard.current && clock.current >= DELAY) {
      heard.current = true;
      playSfx("effect", 0.55);
    }
    if (clock.current >= end) {
      done.current = true;
      onDone();
      return;
    }
    state.invalidate();
  });

  return (
    <>
      {item.victims.map((v, i) => (
        <RiftVictim
          key={i}
          victim={v}
          lift={liftAt(v.x, v.y)}
          facing={facingFor(v.seat)}
          enemy={isEnemy(v.seat)}
          clock={clock}
          reduced={reduced}
        />
      ))}
    </>
  );
}

/** Black void rift that sucks in monsters banished by Dimensional Warrior or One Who Hunts Souls. */
export default function BanishRift({ liftAt, facingFor, isEnemy }: EffectProps) {
  const [items, finish] = useEffectQueue(make);
  return (
    <>
      {items.map((item) => (
        <BanishEffect
          key={item.key}
          item={item}
          liftAt={liftAt}
          facingFor={facingFor}
          isEnemy={isEnemy}
          onDone={() => finish(item.key)}
        />
      ))}
    </>
  );
}
