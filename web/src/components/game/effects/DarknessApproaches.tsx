import { useRef } from "react";
import { useFrame } from "@react-three/fiber";
import { Mesh, MeshBasicMaterial } from "three";
import { catalogCard } from "@/game/catalog";
import type { GameEvent, GameView } from "@/net/protocol";
import { castOf, clamp01, useEffectQueue } from "../effectQueue";
import { PLANE, SoundAt, WaveRing, patchTexture, planSweep, useEffectClock, type Hit, type SweepPlan } from "./sideSweep";
import type { EffectProps } from "./types";

/*
 * Darkness Approaches (hideAll): a wave of darkness rolls out from the cast
 * square across the whole field, and each card goes under a shadow veil as
 * it passes. The server turns the cards face down; this only shows it.
 */

const OPS = new Set(["hideAll"]);
const opOf = (num: number) => catalogCard(num)?.effect?.op;

const AFTER_CAST = 0.5;
const VEIL_IN = 0.15;
const VEIL_HOLD = 0.35;
const VEIL_OUT = 0.4;
const VEIL = VEIL_IN + VEIL_HOLD + VEIL_OUT;

interface Darkness { key: string; plan: SweepPlan; hits: Hit[]; end: number; }

function make(events: GameEvent[], view: GameView, prior: GameView | null, key: string): Darkness | null {
  const cast = castOf(events, "spell", OPS, opOf);
  if (!cast) return null;
  // Every card left face down on the field (the spell itself goes).
  const before = prior ? new Set(prior.cards.map((c) => c.id)) : null;
  const cards = view.cards.filter((c) => c.faceDown && c.id !== cast.cardId && (!before || before.has(c.id)));
  const half = view.size / 2;
  const { plan, hits } = planSweep(cast, cards, {
    start: AFTER_CAST, speed: 7, mode: "radial", maxTime: 1.1,
    // Reach the board's far corners even if the cards are all close.
    minReach: Math.hypot(half + Math.abs(cast.x), half + Math.abs(cast.y)) * 0.75,
  });
  const last = hits.length ? hits[hits.length - 1].at + VEIL : 0;
  return { key, plan, hits, end: Math.max(plan.arrive + 0.45, last) + 0.05 };
}

function Veil({ hit, clock, lift }: { hit: Hit; clock: { current: number; }; lift: number; }) {
  const mesh = useRef<Mesh>(null);
  useFrame(() => {
    const m = mesh.current;
    if (!m) return;
    const t = clock.current - hit.at;
    const on = t >= 0 && t < VEIL;
    m.visible = on;
    if (!on) return;
    const fadeIn = clamp01(t / VEIL_IN);
    const fadeOut = 1 - clamp01((t - VEIL_IN - VEIL_HOLD) / VEIL_OUT);
    (m.material as MeshBasicMaterial).opacity = 0.85 * fadeIn * fadeOut;
    // It draws down over the card, top first, like a cloth.
    const cover = 0.4 + 0.6 * fadeIn;
    m.scale.set(0.86, 1.2 * cover, 1);
    m.position.y = hit.y + 0.6 * (1 - cover);
  });
  return (
    <mesh ref={mesh} geometry={PLANE} position={[hit.x, hit.y, lift + 0.2]} visible={false} raycast={() => null} renderOrder={13}>
      <meshBasicMaterial map={patchTexture()} color="#0d0418" transparent opacity={0} depthWrite={false} toneMapped={false} />
    </mesh>
  );
}

function Wave({ dark, liftAt, onDone }: { dark: Darkness; liftAt: EffectProps["liftAt"]; onDone: () => void; }) {
  const clock = useEffectClock(dark.end, onDone);
  const lift = liftAt(dark.plan.ox, dark.plan.oy);
  return (
    <>
      <WaveRing plan={dark.plan} clock={clock} lift={lift} filled look={{ color: "#120420", opacity: 0.6, additive: false }} linger={0.45} />
      <WaveRing plan={dark.plan} clock={clock} lift={lift + 0.005} look={{ color: "#7a3cff", opacity: 0.55 }} linger={0.2} />
      {dark.hits.map((h) => <Veil key={h.id} hit={h} clock={clock} lift={liftAt(h.x, h.y)} />)}
      {dark.hits.length > 0 && <SoundAt at={dark.hits[0].at} clock={clock} name="flip" volume={0.35} />}
    </>
  );
}

/** The wave of darkness for every Darkness Approaches cast. */
export default function DarknessApproaches({ liftAt }: EffectProps) {
  const [items, finish] = useEffectQueue(make);
  return <>{items.map((d) => <Wave key={d.key} dark={d} liftAt={liftAt} onDone={() => finish(d.key)} />)}</>;
}
