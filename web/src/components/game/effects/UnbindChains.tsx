import { useMemo, useRef } from "react";
import { useFrame } from "@react-three/fiber";
import { AdditiveBlending, CanvasTexture, DoubleSide, Mesh, MeshBasicMaterial, PlaneGeometry, RingGeometry, SphereGeometry } from "three";
import type { GameEvent, GameView } from "@/net/protocol";
import { playSfx } from "@/game/sfx";
import { clamp01, easeIn, easeOut, useEffectQueue } from "../effectQueue";
import type { EffectProps } from "./types";

/*
 * Unbinding abilities (Dragon Piper 613, Pot the Trick 642): musical notes
 * (Dragon Piper) or iridescent bubbles (Pot the Trick) float out from the
 * monster, and crossed iron chains across every newly freed card snap apart
 * in a flash of light.
 */

const PLANE = new PlaneGeometry(1, 1);
const RING = new RingGeometry(0.36, 0.44, 36);
const SPARK = new SphereGeometry(1, 6, 6);
const POT_THE_TRICK = 642;
const MOTES = 10;
const SPARKS = 8;

const reducedMotion = () => window.matchMedia?.("(prefers-reduced-motion: reduce)").matches ?? false;

let noteTex: CanvasTexture | null = null;
function getNoteTexture(): CanvasTexture {
  if (noteTex) return noteTex;
  const c = document.createElement("canvas");
  c.width = 128;
  c.height = 128;
  const g = c.getContext("2d")!;
  g.clearRect(0, 0, 128, 128);
  const glow = g.createRadialGradient(64, 68, 8, 64, 68, 56);
  glow.addColorStop(0, "rgba(180, 255, 240, 0.7)");
  glow.addColorStop(1, "rgba(80, 220, 200, 0)");
  g.fillStyle = glow;
  g.fillRect(0, 0, 128, 128);
  // Crisp eighth-note silhouette
  g.fillStyle = "#fff8d6";
  g.beginPath();
  g.ellipse(46, 86, 17, 13, -0.35, 0, Math.PI * 2);
  g.fill();
  g.fillRect(58, 28, 8, 56);
  g.beginPath();
  g.moveTo(64, 28);
  g.quadraticCurveTo(96, 36, 90, 62);
  g.quadraticCurveTo(84, 46, 64, 44);
  g.closePath();
  g.fill();
  noteTex = new CanvasTexture(c);
  return noteTex;
}

let bubbleTex: CanvasTexture | null = null;
function getBubbleTexture(): CanvasTexture {
  if (bubbleTex) return bubbleTex;
  const c = document.createElement("canvas");
  c.width = 128;
  c.height = 128;
  const g = c.getContext("2d")!;
  g.clearRect(0, 0, 128, 128);
  const rim = g.createRadialGradient(64, 64, 22, 64, 64, 52);
  rim.addColorStop(0, "rgba(160, 245, 255, 0.12)");
  rim.addColorStop(0.7, "rgba(120, 230, 255, 0.45)");
  rim.addColorStop(0.92, "rgba(220, 255, 255, 0.95)");
  rim.addColorStop(1, "rgba(120, 230, 255, 0)");
  g.fillStyle = rim;
  g.beginPath();
  g.arc(64, 64, 52, 0, Math.PI * 2);
  g.fill();
  // Specular highlight
  g.fillStyle = "rgba(255, 255, 255, 0.92)";
  g.beginPath();
  g.ellipse(46, 44, 12, 7, -0.6, 0, Math.PI * 2);
  g.fill();
  bubbleTex = new CanvasTexture(c);
  return bubbleTex;
}

let chainTex: CanvasTexture | null = null;
function getChainTexture(): CanvasTexture {
  if (chainTex) return chainTex;
  const c = document.createElement("canvas");
  c.width = 256;
  c.height = 64;
  const g = c.getContext("2d")!;
  g.clearRect(0, 0, 256, 64);
  for (let i = 0; i < 6; i++) {
    const cx = 24 + i * 42;
    g.strokeStyle = i % 2 === 0 ? "#c8d0e0" : "#96a2ba";
    g.lineWidth = 7;
    g.beginPath();
    g.roundRect(cx - 16, 18, 32, 28, 12);
    g.stroke();
    g.strokeStyle = "#ffffff";
    g.lineWidth = 2;
    g.beginPath();
    g.moveTo(cx - 10, 22);
    g.lineTo(cx + 10, 22);
    g.stroke();
  }
  chainTex = new CanvasTexture(c);
  return chainTex;
}

interface Pt { x: number; y: number; }
interface Unbind {
  key: string;
  origin: Pt;
  bubbles: boolean;
  freed: Pt[];
  reduced: boolean;
  end: number;
}

function unbindOf(events: GameEvent[], view: GameView, prior: GameView | null, key: string): Unbind | null {
  const ab = events.find((e) => e.type === "ability" && e.op === "unbind");
  if (!ab) return null;
  const freed: Pt[] = [];
  if (prior) {
    const after = new Map(view.cards.map((c) => [c.id, c]));
    for (const pc of prior.cards) {
      if ((pc.spellbound ?? 0) > 0) {
        const vc = after.get(pc.id);
        if (vc && (vc.spellbound ?? 0) === 0) freed.push({ x: vc.x, y: vc.y });
      }
    }
  }
  const reduced = reducedMotion();
  return {
    key,
    origin: { x: ab.x, y: ab.y },
    bubbles: ab.num === POT_THE_TRICK,
    freed,
    reduced,
    end: reduced ? 0.95 : 1.75,
  };
}

function SourceMotes({ origin, lift, bubbles, upright, clock, reduced }: {
  origin: Pt; lift: number; bubbles: boolean; upright: number; clock: { current: number }; reduced: boolean;
}) {
  const ring = useRef<Mesh>(null);
  const motes = useRef<(Mesh | null)[]>([]);
  const tex = useMemo(() => (bubbles ? getBubbleTexture() : getNoteTexture()), [bubbles]);
  const seeds = useMemo(() => Array.from({ length: MOTES }, (_, i) => ({
    angle: (i / MOTES) * Math.PI * 2 + (i % 2) * 0.35,
    delay: i * 0.06,
    dist: 0.55 + (i % 3) * 0.28,
    height: 0.75 + (i % 4) * 0.22,
    size: bubbles ? 0.16 + (i % 3) * 0.05 : 0.22 + (i % 2) * 0.06,
  })), [bubbles]);

  useFrame(() => {
    const t = clock.current;
    if (ring.current) {
      const r = clamp01(t / 0.75);
      ring.current.visible = r > 0 && r < 1;
      ring.current.scale.setScalar(reduced ? 1.1 : 0.4 + 1.8 * easeOut(r));
      (ring.current.material as MeshBasicMaterial).opacity = 0.85 * (1 - r);
    }
    motes.current.forEach((m, i) => {
      if (!m) return;
      const s = seeds[i];
      const dur = reduced ? 0.65 : 1.05;
      const k = clamp01((t - s.delay) / dur);
      m.visible = t >= s.delay && k < 1;
      const out = reduced ? 0.45 : easeOut(k);
      const sway = reduced ? 0 : Math.sin(k * Math.PI * 3 + i) * 0.1;
      m.position.set(
        Math.cos(s.angle) * s.dist * out - Math.sin(s.angle) * sway,
        Math.sin(s.angle) * s.dist * out + Math.cos(s.angle) * sway,
        0.15 + s.height * k,
      );
      const sc = s.size * (0.75 + 0.35 * Math.sin(k * Math.PI));
      m.scale.set(sc, sc, 1);
      (m.material as MeshBasicMaterial).opacity = Math.sin(k * Math.PI);
    });
  });

  return (
    <group position={[origin.x, origin.y, lift + 0.14]}>
      <mesh ref={ring} geometry={RING} visible={false} raycast={() => null} renderOrder={11}>
        <meshBasicMaterial color={bubbles ? "#7ef4ff" : "#a8ffe6"} transparent opacity={0} depthWrite={false} blending={AdditiveBlending} toneMapped={false} />
      </mesh>
      {seeds.map((_, i) => (
        <mesh key={i} ref={(m) => { motes.current[i] = m; }} geometry={PLANE} rotation={[Math.PI / 2, upright, 0]} visible={false} raycast={() => null} renderOrder={13}>
          <meshBasicMaterial map={tex} color={bubbles ? "#b8f8ff" : "#ffe999"} transparent opacity={0} depthWrite={false} blending={AdditiveBlending} side={DoubleSide} toneMapped={false} />
        </mesh>
      ))}
    </group>
  );
}

function SnappingChains({ target, lift, clock, reduced }: {
  target: Pt; lift: number; clock: { current: number }; reduced: boolean;
}) {
  // Two crossed chains, each split into left and right halves that fly apart on snap.
  const halves = useRef<(Mesh | null)[]>([]);
  const flash = useRef<Mesh>(null);
  const sparks = useRef<(Mesh | null)[]>([]);
  const tex = useMemo(() => getChainTexture(), []);
  const sparkAngles = useMemo(() => Array.from({ length: SPARKS }, (_, i) => (i / SPARKS) * Math.PI * 2 + 0.2), []);

  const SNAP_AT = reduced ? 0.25 : 0.42;

  useFrame(() => {
    const t = clock.current;
    const pre = clamp01(t / SNAP_AT);
    const post = clamp01((t - SNAP_AT) / (reduced ? 0.55 : 0.75));
    const alive = t < SNAP_AT + (reduced ? 0.55 : 0.75);

    // 4 halves: chain A (-0.65 rad) left/right, chain B (+0.65 rad) left/right
    const angles = [-0.65, -0.65, 0.65, 0.65];
    const dirs = [-1, 1, -1, 1];
    halves.current.forEach((m, i) => {
      if (!m) return;
      m.visible = alive;
      const a = angles[i];
      const dir = dirs[i];
      const jitter = !reduced && t < SNAP_AT ? Math.sin(t * 65 + i) * 0.025 * pre : 0;
      const recoil = reduced ? 0.14 * easeOut(post) : 0.42 * easeOut(post);
      const baseOff = 0.22 * dir;
      const dist = baseOff + recoil * dir;
      m.position.set(
        Math.cos(a) * dist + jitter,
        Math.sin(a) * dist + jitter,
        0.04 + (reduced ? 0 : 0.22 * Math.sin(post * Math.PI)),
      );
      m.rotation.z = a + (reduced ? 0 : dir * 0.55 * easeOut(post));
      (m.material as MeshBasicMaterial).opacity = t < SNAP_AT ? 0.95 * Math.min(1, pre * 3) : 0.95 * (1 - easeIn(post));
    });

    if (flash.current) {
      const f = clamp01((t - SNAP_AT) / 0.35);
      flash.current.visible = t >= SNAP_AT && f < 1;
      flash.current.scale.setScalar(0.25 + 1.15 * easeOut(f));
      (flash.current.material as MeshBasicMaterial).opacity = 0.95 * (1 - f);
    }

    sparks.current.forEach((sp, i) => {
      if (!sp) return;
      if (reduced) { sp.visible = false; return; }
      const s = clamp01((t - SNAP_AT) / 0.6);
      sp.visible = t >= SNAP_AT && s < 1;
      const a = sparkAngles[i];
      const d = 0.58 * easeOut(s);
      sp.position.set(Math.cos(a) * d, Math.sin(a) * d, 0.08 + 0.32 * Math.sin(s * Math.PI));
      sp.scale.setScalar(0.04 * (1 - s * 0.6));
      (sp.material as MeshBasicMaterial).opacity = 1 - s;
    });
  });

  return (
    <group position={[target.x, target.y, lift + 0.15]}>
      {[0, 1, 2, 3].map((i) => (
        <mesh key={i} ref={(m) => { halves.current[i] = m; }} geometry={PLANE} scale={[0.46, 0.15, 1]} visible={false} raycast={() => null} renderOrder={12}>
          <meshBasicMaterial map={tex} color="#dce6ff" transparent opacity={0} depthWrite={false} toneMapped={false} />
        </mesh>
      ))}
      <mesh ref={flash} geometry={RING} visible={false} raycast={() => null} renderOrder={13}>
        <meshBasicMaterial color="#ffffff" transparent opacity={0} depthWrite={false} blending={AdditiveBlending} toneMapped={false} />
      </mesh>
      {sparkAngles.map((_, i) => (
        <mesh key={i} ref={(m) => { sparks.current[i] = m; }} geometry={SPARK} visible={false} raycast={() => null} renderOrder={13}>
          <meshBasicMaterial color={i % 2 === 0 ? "#a8f8ff" : "#ffffff"} transparent opacity={0} depthWrite={false} blending={AdditiveBlending} toneMapped={false} />
        </mesh>
      ))}
    </group>
  );
}

function UnbindEffect({ unbind, liftAt, upright, onDone }: {
  unbind: Unbind; liftAt: (x: number, y: number) => number; upright: number; onDone: () => void;
}) {
  const clock = useRef(0);
  const done = useRef(false);
  const played = useRef(false);
  const snapped = useRef(false);

  useFrame((state, delta) => {
    if (done.current) return;
    if (!played.current) {
      played.current = true;
      playSfx("effect", 0.5);
    }
    clock.current += Math.min(delta, 0.05);
    if (!snapped.current && unbind.freed.length > 0 && clock.current >= (unbind.reduced ? 0.25 : 0.42)) {
      snapped.current = true;
      playSfx("select", 0.65);
    }
    if (clock.current >= unbind.end) { done.current = true; onDone(); return; }
    state.invalidate();
  });

  return (
    <>
      <SourceMotes
        origin={unbind.origin}
        lift={liftAt(unbind.origin.x, unbind.origin.y)}
        bubbles={unbind.bubbles}
        upright={upright}
        clock={clock}
        reduced={unbind.reduced}
      />
      {unbind.freed.map((pt, i) => (
        <SnappingChains key={i} target={pt} lift={liftAt(pt.x, pt.y)} clock={clock} reduced={unbind.reduced} />
      ))}
    </>
  );
}

/** Floating notes or bubbles and snapping chains for unbind monster abilities. */
export default function UnbindChains({ liftAt, upright }: EffectProps) {
  const [items, finish] = useEffectQueue(unbindOf);
  return <>{items.map((u) => <UnbindEffect key={u.key} unbind={u} liftAt={liftAt} upright={upright} onDone={() => finish(u.key)} />)}</>;
}
