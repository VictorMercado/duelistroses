import { useMemo, useRef } from "react";
import { useFrame } from "@react-three/fiber";
import { AdditiveBlending, CanvasTexture, DoubleSide, Group, Mesh, MeshBasicMaterial, PlaneGeometry, RingGeometry, SRGBColorSpace } from "three";
import { catalogCard } from "@/game/catalog";
import { playSfx } from "@/game/sfx";
import type { GameEvent, GameView } from "@/net/protocol";
import { castOf, clamp01, easeOut, leaderAt, useEffectQueue } from "../effectQueue";
import type { EffectProps } from "./types";

/*
 * Solomon's Lawbook (one more play this turn): a golden tome hovers over the
 * caster's deck leader and falls open, a page lights up, and a "+1 PLAY"
 * glyph rises out of it and fades.
 */

const OPS = new Set(["extraPlay"]);
const opOf = (num: number) => catalogCard(num)?.effect?.op;
const reducedMotion = () => window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;

const PLANE = new PlaneGeometry(1, 1);
const RING = new RingGeometry(0.4, 0.5, 48);

const AFTER_CAST = 0.5;
const APPEAR = 0.3; // the closed tome fades in and settles
const OPEN = 0.45; // the cover swings open
const GLOW = 0.35; // a page lights up
const RISE = 0.9; // the glyph climbs and fades
const CLOSE = 0.35; // the tome fades away
const END = AFTER_CAST + APPEAR + OPEN + GLOW + RISE + CLOSE;
const HOVER = 0.75;
const PAGE_W = 0.36, PAGE_H = 0.5;

const glyphs = new Map<string, CanvasTexture>();

/** Text painted once on a transparent canvas, glowing gold: for glyphs that rise off the board. */
function glyphTexture(text: string, color = "#ffd76a") {
  const hit = glyphs.get(`${color}|${text}`);
  if (hit) return hit;
  const c = document.createElement("canvas");
  c.width = 256; c.height = 96;
  const g = c.getContext("2d")!;
  g.font = "bold 58px Georgia, serif";
  g.textAlign = "center";
  g.textBaseline = "middle";
  g.shadowColor = color;
  g.shadowBlur = 16;
  g.lineWidth = 5;
  g.strokeStyle = "rgba(90,50,0,0.9)";
  g.strokeText(text, 128, 50);
  g.fillStyle = color;
  g.fillText(text, 128, 50);
  g.shadowBlur = 0;
  g.fillStyle = "#fffbe8";
  g.fillText(text, 128, 48);
  const tex = new CanvasTexture(c);
  tex.colorSpace = SRGBColorSpace;
  glyphs.set(`${color}|${text}`, tex);
  return tex;
}
let cover: CanvasTexture | null = null, page: CanvasTexture | null = null;
/** The tome's leather cover and its written page, painted once. */
function bookTextures() {
  if (cover && page) return { cover, page };
  const paint = (draw: (g: CanvasRenderingContext2D) => void) => {
    const c = document.createElement("canvas");
    c.width = 96; c.height = 128;
    draw(c.getContext("2d")!);
    const tex = new CanvasTexture(c);
    tex.colorSpace = SRGBColorSpace;
    return tex;
  };
  cover = paint((g) => {
    g.fillStyle = "#5a2a12";
    g.fillRect(0, 0, 96, 128);
    g.strokeStyle = "#e7b94a";
    g.lineWidth = 5;
    g.strokeRect(6, 6, 84, 116);
    g.lineWidth = 2;
    g.strokeRect(14, 14, 68, 100);
    g.fillStyle = "#e7b94a";
    g.beginPath();
    g.arc(48, 64, 14, 0, Math.PI * 2);
    g.fill();
    g.fillStyle = "#5a2a12";
    g.beginPath();
    g.arc(48, 64, 8, 0, Math.PI * 2);
    g.fill();
  });
  page = paint((g) => {
    g.fillStyle = "#f6ead0";
    g.fillRect(0, 0, 96, 128);
    g.fillStyle = "rgba(110,80,40,0.55)";
    for (let y = 18; y < 116; y += 9) g.fillRect(12, y, y % 4 ? 72 : 54, 3);
  });
  return { cover, page };
}

interface Tome { key: string; x: number; y: number; }

function make(events: GameEvent[], view: GameView, prior: GameView | null, key: string): Tome | null {
  const cast = castOf(events, "spell", OPS, opOf);
  if (!cast) return null;
  const at = leaderAt(cast.seat, view, prior);
  return at ? { key, ...at } : null;
}

function TomeEffect({ tome, liftAt, upright, onDone }: { tome: Tome; liftAt: EffectProps["liftAt"]; upright: number; onDone: () => void; }) {
  const clock = useRef(0);
  const done = useRef(false);
  const heard = useRef(false);
  const book = useRef<Group>(null);
  const hinge = useRef<Group>(null);
  const shine = useRef<Mesh>(null);
  const halo = useRef<Mesh>(null);
  const ring = useRef<Mesh>(null);
  const glyph = useRef<Mesh>(null);
  const mats = useRef<MeshBasicMaterial[]>([]);
  const still = useMemo(() => reducedMotion(), []);
  const { cover: coverTex, page: pageTex } = bookTextures();
  const addMat = (m: MeshBasicMaterial | null) => { if (m && !mats.current.includes(m)) mats.current.push(m); };

  useFrame((state, delta) => {
    if (done.current) return;
    clock.current += Math.min(delta, 0.05);
    const t = clock.current - AFTER_CAST;
    if (clock.current >= END) { done.current = true; onDone(); return; }
    const opened = APPEAR + OPEN, lit = opened + GLOW, risen = lit + RISE;
    const fadeIn = easeOut(t / APPEAR);
    const fadeOut = 1 - clamp01((t - risen) / CLOSE);
    if (book.current) {
      book.current.visible = t >= 0;
      book.current.position.z = HOVER - 0.25 * (1 - fadeIn) + (still ? 0 : 0.03 * Math.sin(t * 3));
    }
    mats.current.forEach((m) => { m.opacity = fadeIn * fadeOut; });
    // Closed, the right cover lies over the left; it swings open about the spine.
    if (hinge.current) hinge.current.rotation.y = -Math.PI * (1 - (still ? 1 : easeOut((t - APPEAR) / OPEN)));
    if (shine.current) {
      const k = clamp01((t - opened) / GLOW);
      shine.current.visible = t >= opened && fadeOut > 0;
      (shine.current.material as MeshBasicMaterial).opacity = (0.35 + 0.5 * k + 0.15 * Math.sin(t * 12)) * fadeOut;
    }
    if (halo.current) {
      halo.current.visible = t >= APPEAR && fadeOut > 0;
      (halo.current.material as MeshBasicMaterial).opacity = 0.35 * clamp01((t - APPEAR) / OPEN) * fadeOut;
    }
    if (ring.current) {
      const k = clamp01((t - opened) / 0.6);
      ring.current.visible = t >= opened && k < 1;
      ring.current.scale.setScalar(0.3 + 1.5 * easeOut(k));
      (ring.current.material as MeshBasicMaterial).opacity = 0.85 * (1 - k);
    }
    if (glyph.current) {
      const k = clamp01((t - lit + 0.1) / RISE);
      glyph.current.visible = t >= lit - 0.1 && k < 1;
      if (glyph.current.visible && !heard.current) { heard.current = true; playSfx("powerup", 0.4); }
      glyph.current.position.set(0, 0.15 + 0.45 * easeOut(k), HOVER + 0.1 + 0.6 * easeOut(k));
      glyph.current.scale.set(0.9 * (0.7 + 0.3 * easeOut(k * 2)), 0.34 * (0.7 + 0.3 * easeOut(k * 2)), 1);
      (glyph.current.material as MeshBasicMaterial).opacity = clamp01(k * 5) * (1 - clamp01((k - 0.65) / 0.35));
    }
    state.invalidate();
  });

  return (
    <group position={[tome.x, tome.y, liftAt(tome.x, tome.y) + 0.1]}>
      <mesh ref={ring} geometry={RING} visible={false} raycast={() => null} position={[0, 0, 0.03]} renderOrder={10}>
        <meshBasicMaterial color="#ffe08a" transparent opacity={0} depthWrite={false} blending={AdditiveBlending} toneMapped={false} />
      </mesh>
      <group rotation={[0, 0, upright]}>
        <group ref={book} visible={false}>
          <mesh ref={halo} geometry={PLANE} scale={[1.15, 0.9, 1]} position={[0, 0, -0.03]} visible={false} raycast={() => null} renderOrder={10}>
            <meshBasicMaterial color="#ffc84a" transparent opacity={0} depthWrite={false} blending={AdditiveBlending} toneMapped={false} />
          </mesh>
          {/* The left half: cover underneath, page on top. */}
          <mesh geometry={PLANE} scale={[PAGE_W + 0.03, PAGE_H + 0.03, 1]} position={[-PAGE_W / 2, 0, -0.005]} raycast={() => null} renderOrder={11}>
            <meshBasicMaterial ref={addMat} map={coverTex} transparent opacity={0} depthWrite={false} side={DoubleSide} toneMapped={false} />
          </mesh>
          <mesh geometry={PLANE} scale={[PAGE_W, PAGE_H, 1]} position={[-PAGE_W / 2, 0, 0]} raycast={() => null} renderOrder={12}>
            <meshBasicMaterial ref={addMat} map={pageTex} transparent opacity={0} depthWrite={false} toneMapped={false} />
          </mesh>
          {/* The right half swings about the spine. */}
          <group ref={hinge} position={[0, 0, 0.01]}>
            <mesh geometry={PLANE} scale={[PAGE_W, PAGE_H, 1]} position={[PAGE_W / 2, 0, 0]} raycast={() => null} renderOrder={12}>
              <meshBasicMaterial ref={addMat} map={pageTex} transparent opacity={0} depthWrite={false} toneMapped={false} />
            </mesh>
            <mesh geometry={PLANE} scale={[PAGE_W + 0.03, PAGE_H + 0.03, 1]} position={[PAGE_W / 2, 0, -0.005]} rotation={[0, Math.PI, 0]} raycast={() => null} renderOrder={11}>
              <meshBasicMaterial ref={addMat} map={coverTex} transparent opacity={0} depthWrite={false} toneMapped={false} />
            </mesh>
            <mesh ref={shine} geometry={PLANE} scale={[PAGE_W, PAGE_H, 1]} position={[PAGE_W / 2, 0, 0.005]} visible={false} raycast={() => null} renderOrder={13}>
              <meshBasicMaterial color="#ffe9a0" transparent opacity={0} depthWrite={false} blending={AdditiveBlending} toneMapped={false} />
            </mesh>
          </group>
        </group>
        <mesh ref={glyph} geometry={PLANE} visible={false} raycast={() => null} renderOrder={14}>
          <meshBasicMaterial map={glyphTexture("+1 PLAY")} transparent opacity={0} depthWrite={false} toneMapped={false} />
        </mesh>
      </group>
    </group>
  );
}

/** A tome opening over the caster's leader and granting one more play (Solomon's Lawbook). */
export default function SolomonsLawbook({ liftAt, upright }: EffectProps) {
  const [tomes, finish] = useEffectQueue(make);
  return <>{tomes.map((t) => <TomeEffect key={t.key} tome={t} liftAt={liftAt} upright={upright} onDone={() => finish(t.key)} />)}</>;
}
