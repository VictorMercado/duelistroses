import { useMemo, useRef, type ComponentType } from "react";
import { useFrame } from "@react-three/fiber";
import { AdditiveBlending, CanvasTexture, Group, Mesh, MeshBasicMaterial, PlaneGeometry, Texture } from "three";
import { catalogCard } from "@/game/catalog";
import type { ChainStep } from "@/net/protocol";
import { clamp01, easeIn, easeOut } from "../effectQueue";

/*
 * A touch of character on a fusion made with a morph card (see
 * FusionSequence): Metalmorph's fusion catches a metal sheen, Cocoon of
 * Evolution's is wrapped in silk that falls away, and Elegant Egotist's
 * splits into mirror images. The fusion sequence already shows the merge and
 * its result; an accent only rides on the result card once it appears, in
 * the sequence's own space, so it follows wherever the card goes.
 */

type Look = "metal" | "cocoon" | "mirror";

/** Per card, so a new morph card gets the plain fusion until it has a look of its own. */
const LOOKS: Record<number, Look> = { 797: "mirror", 798: "cocoon", 799: "metal" };

const lookOf = (num: number): Look | undefined => (num >= 0 && catalogCard(num)?.effect?.op === "morph" ? LOOKS[num] : undefined);

const CARD_W = 0.68;
const CARD_H = 0.98;
const PLANE = new PlaneGeometry(1, 1);

// Timeline, in seconds from when the fusion appears (under the sequence's white flash).
const LEAD = 0.18; // let the flash fade first
const END = 1.5;

const reducedMotion = () => typeof window !== "undefined" && window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;

let frameTex: Texture | null = null;
/** A glowing card outline, painted once. */
function frame(): Texture {
  if (frameTex) return frameTex;
  const c = document.createElement("canvas");
  c.width = 128;
  c.height = 184;
  const g = c.getContext("2d")!;
  g.strokeStyle = "white";
  g.shadowColor = "white";
  g.shadowBlur = 10;
  g.lineWidth = 5;
  g.beginPath();
  g.roundRect(12, 12, 104, 160, 8);
  g.stroke();
  g.stroke();
  frameTex = new CanvasTexture(c);
  return frameTex;
}

let sheenTex: Texture | null = null;
/** A soft diagonal band of light, clear of the edges so it can slide off the card. */
function sheen(): Texture {
  if (sheenTex) return sheenTex;
  const c = document.createElement("canvas");
  c.width = 128;
  c.height = 128;
  const g = c.getContext("2d")!;
  g.translate(64, 64);
  g.rotate(-0.45);
  const band = g.createLinearGradient(-22, 0, 22, 0);
  band.addColorStop(0, "rgba(255,255,255,0)");
  band.addColorStop(0.42, "rgba(220,235,255,0.7)");
  band.addColorStop(0.5, "rgba(255,255,255,1)");
  band.addColorStop(0.58, "rgba(220,235,255,0.7)");
  band.addColorStop(1, "rgba(255,255,255,0)");
  g.fillStyle = band;
  g.fillRect(-22, -110, 44, 220);
  sheenTex = new CanvasTexture(c);
  return sheenTex;
}

const glow = { transparent: true, opacity: 0, depthWrite: false, toneMapped: false, blending: AdditiveBlending } as const;
const opacity = (m: Mesh | null, value: number) => { if (m) (m.material as MeshBasicMaterial).opacity = value; };

/** Metalmorph: two sweeps of a metal sheen and a silver rim. */
function Metal({ clock }: { clock: { current: number; }; }) {
  const band = useRef<Mesh>(null);
  const rim = useRef<Mesh>(null);
  const tex = useMemo(() => { const t = sheen().clone(); t.needsUpdate = true; return t; }, []);
  useFrame(() => {
    const t = clock.current - LEAD;
    // Each sweep crosses the card left to right; the second is quicker and fainter.
    const first = clamp01(t / 0.55);
    const second = clamp01((t - 0.65) / 0.4);
    const sweep = t < 0.6 ? first : second;
    const map = band.current && (band.current.material as MeshBasicMaterial).map;
    if (map) map.offset.x = 0.85 - 1.7 * easeOut(sweep);
    opacity(band.current, t < 0 ? 0 : (t < 0.6 ? 0.9 : 0.6) * Math.sin(Math.PI * sweep));
    opacity(rim.current, t < 0 ? 0 : 0.7 * Math.sin(Math.PI * clamp01(t / 1.1)));
  });
  return (
    <>
      <mesh ref={band} geometry={PLANE} scale={[CARD_W, CARD_H, 1]} position={[0, 0, 0.03]} raycast={() => null} renderOrder={12}>
        <meshBasicMaterial map={tex} color="#e8f0ff" {...glow} />
      </mesh>
      <mesh ref={rim} geometry={PLANE} scale={[CARD_W * 1.12, CARD_H * 1.08, 1]} position={[0, 0, 0.02]} raycast={() => null} renderOrder={12}>
        <meshBasicMaterial map={frame()} color="#c9d6e8" {...glow} />
      </mesh>
    </>
  );
}

// Silk strands across the card: [y, tilt, delay].
const STRANDS: [number, number, number][] = [[0.3, 0.35, 0], [-0.05, -0.3, 0.08], [0.18, -0.15, 0.16], [-0.28, 0.25, 0.24], [0.02, 0.1, 0.32], [-0.38, -0.2, 0.4]];

/** Cocoon of Evolution: silk wraps the card, then splits off as it hatches in a green glow. */
function Cocoon({ clock }: { clock: { current: number; }; }) {
  const strands = useRef<(Mesh | null)[]>([]);
  const bloom = useRef<Mesh>(null);
  useFrame(() => {
    const t = clock.current - LEAD;
    const hatch = clamp01((t - 0.8) / 0.4);
    strands.current.forEach((m, i) => {
      if (!m) return;
      const [y, , delay] = STRANDS[i];
      const wrap = easeOut((t - delay) / 0.25);
      m.visible = t > delay;
      // Wound on from alternate sides, then they drift apart and fade as the card hatches.
      m.scale.x = 0.9 * wrap;
      m.position.x = (i % 2 ? 1 : -1) * 0.45 * (1 - wrap);
      m.position.y = y + Math.sign(y || 1) * 0.25 * easeIn(hatch);
      opacity(m, 0.75 * (1 - hatch));
    });
    opacity(bloom.current, t < 0.8 ? 0 : 0.85 * Math.sin(Math.PI * clamp01((t - 0.8) / 0.55)));
    if (bloom.current) bloom.current.scale.set(CARD_W * (1.05 + 0.2 * hatch), CARD_H * (1.03 + 0.14 * hatch), 1);
  });
  return (
    <>
      {STRANDS.map(([y, tilt], i) => (
        <mesh key={i} ref={(m) => { strands.current[i] = m; }} geometry={PLANE} visible={false} position={[0, y, 0.03 + i * 0.001]} rotation={[0, 0, tilt]} scale={[0, 0.045, 1]} raycast={() => null} renderOrder={12}>
          <meshBasicMaterial color="#f4f1e4" {...glow} />
        </mesh>
      ))}
      <mesh ref={bloom} geometry={PLANE} position={[0, 0, 0.02]} raycast={() => null} renderOrder={12}>
        <meshBasicMaterial map={frame()} color="#b8f58a" {...glow} />
      </mesh>
    </>
  );
}

/** Elegant Egotist: a bright seam down the middle, and two mirror images that split off to either side. */
function Mirror({ clock }: { clock: { current: number; }; }) {
  const seam = useRef<Mesh>(null);
  const twins = useRef<(Mesh | null)[]>([]);
  useFrame(() => {
    const t = clock.current - LEAD;
    const s = clamp01(t / 0.3);
    opacity(seam.current, t < 0 ? 0 : Math.sin(Math.PI * s));
    if (seam.current) seam.current.scale.set(0.03, CARD_H * 1.1 * easeOut(s * 2), 1);
    const split = clamp01((t - 0.2) / 0.85);
    twins.current.forEach((m, i) => {
      if (!m) return;
      m.position.x = (i ? 1 : -1) * 0.55 * easeOut(split);
      opacity(m, t < 0.2 ? 0 : 0.8 * (1 - easeIn(split)));
    });
  });
  return (
    <>
      <mesh ref={seam} geometry={PLANE} position={[0, 0, 0.04]} raycast={() => null} renderOrder={13}>
        <meshBasicMaterial color="#fff0fa" {...glow} />
      </mesh>
      {[0, 1].map((i) => (
        <mesh key={i} ref={(m) => { twins.current[i] = m; }} geometry={PLANE} scale={[CARD_W * 1.04, CARD_H * 1.03, 1]} position={[0, 0, 0.02]} raycast={() => null} renderOrder={12}>
          <meshBasicMaterial map={frame()} color="#ff9fd8" {...glow} />
        </mesh>
      ))}
    </>
  );
}

const VISUALS: Record<Look, ComponentType<{ clock: { current: number; }; }>> = { metal: Metal, cocoon: Cocoon, mirror: Mirror };

/** One accent: waits for its result card to appear, then rides on it until done (or until the card goes). */
function Accent({ look, target, groups }: { look: Look; target: string; groups: { current: Map<string, Group>; }; }) {
  const holder = useRef<Group>(null);
  const clock = useRef(0);
  const started = useRef(false);
  const done = useRef(false);
  useFrame((state, delta) => {
    const h = holder.current;
    if (done.current || !h) return;
    const card = groups.current.get(target);
    if (!started.current) {
      if (!card?.visible) return;
      started.current = true;
    }
    clock.current += Math.min(delta, 0.05); // from delta, so it keeps the sequence's pace
    if (clock.current >= END || !card?.visible) {
      done.current = true;
      h.visible = false;
      return;
    }
    h.visible = true;
    h.position.copy(card.position);
    h.scale.copy(card.scale);
    h.rotation.copy(card.rotation);
    state.invalidate(); // the canvas renders on demand: keep frames coming
  });
  const Visual = VISUALS[look];
  return (
    <group ref={holder} visible={false}>
      <Visual clock={clock} />
    </group>
  );
}

/**
 * Accents for a fusion sequence's merges. Render it inside the sequence's
 * root group, with its beats and its map of actor groups.
 */
export default function MergeAccents({ beats, groups }: { beats: { step: ChainStep; result: string; }[]; groups: { current: Map<string, Group>; }; }) {
  const accents = useMemo(() => beats.flatMap((b) => {
    if (b.step.kind !== "fuse") return [];
    const look = lookOf(b.step.add) ?? lookOf(b.step.base);
    return look ? [{ look, target: b.result }] : [];
  }), [beats]);
  if (reducedMotion()) return null;
  return <>{accents.map((a) => <Accent key={a.target} look={a.look} target={a.target} groups={groups} />)}</>;
}
