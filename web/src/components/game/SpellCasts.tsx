import { Suspense, useEffect, useMemo, useRef, useState } from "react";
import { useFrame } from "@react-three/fiber";
import { AdditiveBlending, Group, Mesh, MeshBasicMaterial, PlaneGeometry, Vector3 } from "three";
import YugiohCard from "./YugiohCard";
import { isRitualCast } from "@/stores/ritualStore";
import { cardName, previewRenderCard } from "@/game/catalog";
import { useGameStore } from "@/stores/gameStore";
import { castsHeardOnBoard } from "@/game/castSounds";
import { playSfxAlone, type Sfx } from "@/game/sfx";

// The card's face, in board units (see YugiohCard).
const CARD_W = 0.68;
const CARD_H = 0.98;
const PLANE = new PlaneGeometry(1, 1);

// Timeline, in seconds: the card lifts and glows, turns to light, then the
// light fades. Stretched to the length of the cast's sound (see LENGTH), which
// starts on its first frame: the light is gone as the sound ends.
const LIFT = 0.35;
const WHITE_FROM = 0.75;
const WHITE_TO = 1.05;
const END = 1.6;
/** How long each cast's sound plays: magic1.wav, trap.wav. */
const LENGTH = { spell: 1.29, trap: 1.38 };
const LIFT_HEIGHT = 0.35;

// Soft halo faked with stacked additive planes, each bigger and fainter.
const HALO = [
  { grow: 1.08, alpha: 0.55 },
  { grow: 1.2, alpha: 0.3 },
  { grow: 1.38, alpha: 0.15 },
];

const clamp01 = (t: number) => Math.min(1, Math.max(0, t));
const easeOut = (t: number) => 1 - Math.pow(1 - t, 3);

interface Cast {
  key: string; num: number; x: number; y: number; seat: number; trap: boolean;
  /** Its sound, played from its first frame; null when heard otherwise (or once already for the step). */
  voice: Sfx | null;
  /** Seconds it lasts. */
  end: number;
}

/** One activation: a stand-in for the card that has already left the board, glowing out. */
function CastEffect({ cast, facing, isEnemy, onDone }: { cast: Cast; facing: number; isEnemy: boolean; onDone: () => void; }) {
  const lift = useRef<Group>(null);
  const cardGroup = useRef<Group>(null);
  const cover = useRef<Mesh>(null);
  const halos = useRef<(Mesh | null)[]>([]);
  const t = useRef(0);
  const done = useRef(false);
  const tint = cast.trap ? "#ff9ad5" : "#ffffff";
  const heard = useRef(false);
  // The whole timeline, fitted to the sound.
  const k = cast.end / END;
  const lifted = LIFT * k, whiteFrom = WHITE_FROM * k, whiteTo = WHITE_TO * k;

  const card = useMemo(() => ({ ...previewRenderCard(cast.num), isFaceDown: false, position: new Vector3(0, 0, 0) }), [cast.num]);

  useFrame((state, delta) => {
    if (done.current) return;
    if (!heard.current) { heard.current = true; if (cast.voice) playSfxAlone(cast.voice); }
    t.current += Math.min(delta, 0.05);
    const time = t.current;

    if (lift.current) lift.current.position.z = 0.11 + LIFT_HEIGHT * easeOut(clamp01(time / lifted));

    // Halo: swells in, pulses while the effect resolves, then grows and fades with the light.
    const fadeOut = clamp01((time - whiteTo) / (cast.end - whiteTo));
    const pulse = 0.75 + 0.25 * Math.sin(time * 14);
    const haloIn = easeOut(clamp01(time / 0.25));
    halos.current.forEach((mesh, i) => {
      if (!mesh) return;
      const grow = HALO[i].grow * (1 + 0.35 * fadeOut);
      mesh.scale.set(CARD_W * grow, CARD_H * grow, 1);
      (mesh.material as MeshBasicMaterial).opacity = HALO[i].alpha * haloIn * pulse * (1 - fadeOut);
    });

    // The card washes out to white, then only the light is left, which fades.
    const white = clamp01((time - whiteFrom) / (whiteTo - whiteFrom));
    if (cover.current) {
      (cover.current.material as MeshBasicMaterial).opacity = white * (1 - fadeOut);
      const grow = 1 + 0.25 * fadeOut;
      cover.current.scale.set(CARD_W * grow, CARD_H * grow, 1);
    }
    if (cardGroup.current) cardGroup.current.visible = time < whiteTo;

    if (time >= cast.end) { done.current = true; onDone(); return; }
    state.invalidate(); // the board renders on demand: keep frames coming
  });

  return (
    <group position={[cast.x, cast.y, 0]}>
      <group ref={lift} position={[0, 0, 0.11]}>
        <group ref={cardGroup}>
          <Suspense fallback={null}>
            <YugiohCard card={card} facing={facing} isEnemy={isEnemy} />
          </Suspense>
        </group>
        <group rotation={[0, 0, facing]}>
          {HALO.map((_, i) => (
            <mesh key={i} ref={(m) => { halos.current[i] = m; }} geometry={PLANE} position={[0, 0, -0.01 - i * 0.002]} raycast={() => null}>
              <meshBasicMaterial color={tint} transparent opacity={0} depthWrite={false} blending={AdditiveBlending} toneMapped={false} />
            </mesh>
          ))}
          <mesh ref={cover} geometry={PLANE} position={[0, 0, 0.02]} raycast={() => null}>
            <meshBasicMaterial color={tint} transparent opacity={0} depthWrite={false} toneMapped={false} />
          </mesh>
        </group>
      </group>
    </group>
  );
}

/**
 * Spells (and traps) leave the board the moment they resolve. This keeps a
 * glowing stand-in where each one was activated, so the player sees it go off.
 */
export default function SpellCasts({ facingFor, isEnemy }: { facingFor: (seat: number) => number; isEnemy: (seat: number) => boolean; }) {
  const [casts, setCasts] = useState<Cast[]>([]);

  useEffect(() => useGameStore.subscribe((state, previous) => {
    if (state.eventSeq === previous.eventSeq) return;
    const fresh = state.lastEvents
      // A deck leader winning by its passive glows on the leader the same way (Exodia has its own show: see Exodia).
      .filter((e) => (e.type === "spell" || e.type === "trap" || (e.type === "leaderWin" && !cardName(e.num).includes("Exodia"))) && e.num !== undefined)
      // A ritual card goes off in its rite instead (see RitualRites).
      .filter((e) => !isRitualCast(e, state.lastEvents))
      .map((e, i) => {
        const kind: "spell" | "trap" | null = e.type === "trap" ? "trap" : e.type === "spell" ? "spell" : null;
        return { key: `${state.eventSeq}:${i}`, num: e.num!, x: e.x, y: e.y, seat: e.seat, trap: kind === "trap", kind };
      });
    // Each kind of cast is heard once for the step, from the first of them.
    const heard = castsHeardOnBoard(state.lastEvents);
    const voiced = new Set<Sfx>();
    const casts: Cast[] = fresh.map(({ kind, ...cast }) => {
      const voice = heard && kind && !voiced.has(kind) ? kind : null;
      if (voice) voiced.add(voice);
      return { ...cast, voice, end: kind ? LENGTH[kind] : END };
    });
    if (casts.length) setCasts((current) => [...current, ...casts]);
  }), []);

  return (
    <>
      {casts.map((cast) => (
        <CastEffect
          key={cast.key}
          cast={cast}
          facing={facingFor(cast.seat)}
          isEnemy={isEnemy(cast.seat)}
          onDone={() => setCasts((current) => current.filter((c) => c.key !== cast.key))}
        />
      ))}
    </>
  );
}
