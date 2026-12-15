import { Suspense, useEffect, useMemo, useRef } from "react";
import { useFrame } from "@react-three/fiber";
import {
  AdditiveBlending, BufferAttribute, BufferGeometry, CanvasTexture, DoubleSide, Group, Mesh, MeshBasicMaterial,
  PlaneGeometry, Points, PointsMaterial, RingGeometry, SRGBColorSpace, Vector3,
} from "three";
import { playSfx } from "@/game/sfx";
import { showBanner, useStageStore } from "@/stores/stageStore";
import { useGameStore } from "@/stores/gameStore";
import type { GameEvent, GameView } from "@/net/protocol";
import { LeaderPiece } from "./LeaderPiece";
import { STRIKE_TRAVEL } from "./LeaderStrikes";
import { burnLanding } from "./fireballTiming";
import { useEffectQueue } from "./effectQueue";
import { focusCamera, releaseCamera } from "@/stores/cameraFocus";

/*
 * A duelist knocked out of the duel (an `eliminated` event: LP gone, or
 * conceded) is sent to the shadow realm. Their deck leader's piece reels from
 * the last blow; the ground under it tears open into a violet abyss ringed by
 * a turning seal while the shadows around it darken; tendrils of shadow rise
 * from the rim, curl over the piece and drag it down, spinning and fading to
 * black, into the dark. The abyss then snaps shut in a burst of violet light.
 *
 * The board takes the beaten seat's leader away with the step itself, so the
 * piece drawn here is a copy (the same LeaderPiece the board uses), standing
 * where the leader stood just before.
 *
 * First the camera closes in on the beaten leader, centred on the screen
 * (see cameraFocus), and it eases back once the abyss has shut.
 */

const PLANE = new PlaneGeometry(1, 1);
const FLASH_RING = new RingGeometry(0.44, 0.5, 64);
// A tendril grows from its foot (the origin) along +y.
const TENDRIL = (() => { const g = new PlaneGeometry(0.13, 0.62, 1, 8); g.translate(0, 0.31, 0); return g; })();
const TENDRILS = 7;
const WISPS = 48;
const noRaycast = () => null;

// Timeline, in seconds after the last blow lands (see Realm.hold).
const REEL = 0.45; // the piece shudders from the hit
const OPEN_AT = 0.3, OPEN = 0.6; // the abyss tears open
const RISE_AT = 0.75, RISE = 0.55; // the tendrils climb out of it
const CURL_AT = 1.3, CURL = 0.4; // ...and wrap over the piece
const SINK_AT = 1.65, SINK = 1.3; // the piece is dragged down
const CLOSE_AT = 3.0, CLOSE = 0.4; // the abyss snaps shut
const FLASH = 0.65; // the burst as it does
const END = CLOSE_AT + FLASH + 0.15;
// The camera closes in on the leader before anything happens to it (see cameraFocus).
const ZOOM_LEAD = 0.85;
// How close it comes: a share of the distance it stood at.
const ZOOM = 0.42;

const clamp01 = (t: number) => Math.min(1, Math.max(0, t));
const phase = (t: number, from: number, length: number) => clamp01((t - from) / length);
const easeOut = (t: number) => 1 - Math.pow(1 - t, 3);
const easeIn = (t: number) => t * t * t;
const easeInOut = (t: number) => (t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2);
const lerp = (a: number, b: number, t: number) => a + (b - a) * t;
const reducedMotion = () => typeof window !== "undefined" && window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
const setOpacity = (m: { material: unknown; } | null | undefined, value: number) => { if (m) (m.material as MeshBasicMaterial).opacity = value; };

// --- textures, painted once -------------------------------------------------

function canvas(size: number, paint: (g: CanvasRenderingContext2D, size: number) => void): CanvasTexture {
  const c = document.createElement("canvas");
  c.width = c.height = size;
  paint(c.getContext("2d")!, size);
  const t = new CanvasTexture(c);
  t.colorSpace = SRGBColorSpace;
  return t;
}

let abyssTexture: CanvasTexture | null = null;
/** The abyss: black at the heart, bruised violet towards a ragged rim, swirling arms of shadow. */
function abyss() {
  return (abyssTexture ??= canvas(256, (g, s) => {
    const r = s / 2;
    const fill = g.createRadialGradient(r, r, 0, r, r, r);
    fill.addColorStop(0, "rgba(0,0,0,1)");
    fill.addColorStop(0.45, "rgba(8,0,20,1)");
    fill.addColorStop(0.72, "rgba(48,8,92,0.92)");
    fill.addColorStop(0.9, "rgba(90,30,160,0.45)");
    fill.addColorStop(1, "rgba(90,30,160,0)");
    g.fillStyle = fill;
    g.fillRect(0, 0, s, s);
    // Arms of light winding into the dark.
    g.translate(r, r);
    for (let arm = 0; arm < 5; arm++) {
      g.beginPath();
      for (let i = 0; i <= 60; i++) {
        const k = i / 60;
        const angle = arm * (Math.PI * 2 / 5) + k * 3.2;
        const radius = r * (0.92 - k * 0.8);
        if (i) g.lineTo(Math.cos(angle) * radius, Math.sin(angle) * radius);
        else g.moveTo(Math.cos(angle) * radius, Math.sin(angle) * radius);
      }
      g.strokeStyle = "rgba(170,90,255,0.35)";
      g.lineWidth = 5;
      g.stroke();
    }
  }));
}

let sealTexture: CanvasTexture | null = null;
/** The seal round the abyss: two rings with marks between them, white on clear (the material tints it). */
function seal() {
  return (sealTexture ??= canvas(256, (g, s) => {
    const r = s / 2;
    g.translate(r, r);
    g.strokeStyle = "#fff";
    g.lineWidth = 3;
    for (const radius of [r * 0.96, r * 0.8]) { g.beginPath(); g.arc(0, 0, radius, 0, Math.PI * 2); g.stroke(); }
    g.lineWidth = 2;
    g.beginPath(); g.arc(0, 0, r * 0.66, 0, Math.PI * 2); g.stroke();
    // A ring of angular marks, like a script nobody reads any more.
    const marks = 18;
    for (let i = 0; i < marks; i++) {
      g.save();
      g.rotate((i / marks) * Math.PI * 2);
      g.translate(0, -r * 0.88);
      g.beginPath();
      const shape = i % 3;
      if (shape === 0) { g.moveTo(-6, -5); g.lineTo(0, 6); g.lineTo(6, -5); }
      else if (shape === 1) { g.moveTo(-6, 0); g.lineTo(6, 0); g.moveTo(0, -6); g.lineTo(0, 6); }
      else { g.moveTo(-5, 5); g.lineTo(-5, -5); g.lineTo(5, -5); g.lineTo(5, 5); }
      g.stroke();
      g.restore();
    }
    // A six-pointed figure within.
    g.lineWidth = 2;
    for (let tri = 0; tri < 2; tri++) {
      g.beginPath();
      for (let i = 0; i <= 3; i++) {
        const a = tri * Math.PI / 3 + (i / 3) * Math.PI * 2 - Math.PI / 2;
        const p = [Math.cos(a) * r * 0.64, Math.sin(a) * r * 0.64];
        if (i) g.lineTo(p[0], p[1]); else g.moveTo(p[0], p[1]);
      }
      g.stroke();
    }
  }));
}

let gloomTexture: CanvasTexture | null = null;
/** The darkness spreading round the abyss: soft black, fading out. */
function gloom() {
  return (gloomTexture ??= canvas(128, (g, s) => {
    const r = s / 2;
    const fill = g.createRadialGradient(r, r, 0, r, r, r);
    fill.addColorStop(0, "rgba(6,0,14,0.95)");
    fill.addColorStop(0.5, "rgba(6,0,14,0.6)");
    fill.addColorStop(1, "rgba(6,0,14,0)");
    g.fillStyle = fill;
    g.fillRect(0, 0, s, s);
  }));
}

let tendrilTexture: CanvasTexture | null = null;
/** A tendril: black at the foot, violet along its edges, thinning to nothing at the tip. */
function tendril() {
  return (tendrilTexture ??= canvas(64, (g, s) => {
    const along = g.createLinearGradient(0, s, 0, 0);
    along.addColorStop(0, "rgba(10,0,24,1)");
    along.addColorStop(0.7, "rgba(40,6,80,0.9)");
    along.addColorStop(1, "rgba(120,50,220,0)");
    g.fillStyle = along;
    // Tapered: wide at the foot, a point at the tip.
    g.beginPath();
    g.moveTo(s * 0.1, s);
    g.quadraticCurveTo(s * 0.2, s * 0.4, s * 0.5, 0);
    g.quadraticCurveTo(s * 0.8, s * 0.4, s * 0.9, s);
    g.closePath();
    g.fill();
  }));
}

let wispTexture: CanvasTexture | null = null;
function wisp() {
  return (wispTexture ??= canvas(32, (g, s) => {
    const r = s / 2;
    const fill = g.createRadialGradient(r, r, 0, r, r, r);
    fill.addColorStop(0, "rgba(255,255,255,1)");
    fill.addColorStop(1, "rgba(255,255,255,0)");
    g.fillStyle = fill;
    g.fillRect(0, 0, s, s);
  }));
}

// --- what plays -------------------------------------------------------------

/** One beaten duelist: where their leader stood, and what it looked like. */
interface Fallen { seat: number; team: number; num: number; x: number; y: number; name: string; }
interface Realm { key: string; fallen: Fallen[]; /** Seconds until the last blow lands on the leader. */ hold: number; }

function realmOf(events: GameEvent[], view: GameView, prior: GameView | null, key: string): Realm | null {
  const out = events.filter((e) => e.type === "eliminated");
  if (!out.length) return null;
  const before = prior ?? view;
  const players = useGameStore.getState().players;
  const fallen = out.flatMap((e): Fallen[] => {
    const s = before.seats.find((x) => x.index === e.seat);
    if (!s) return [];
    return [{ seat: s.index, team: s.team, num: s.leaderNum ?? -1, x: s.leaderX, y: s.leaderY, name: players[s.index]?.name || `Seat ${s.index + 1}` }];
  });
  if (!fallen.length) return null;
  // The blow that did it lands first, as it would on the board's own leader (see GameBoard's Leader).
  const direct = events.some((e) => e.type === "damage" && e.text === "direct attack");
  const hold = burnLanding(events) ?? (direct && !useStageStore.getState().attackAnnounced ? STRIKE_TRAVEL : 0);
  return { key, fallen, hold };
}

function Abyss({ fallen, lift, facing, clock }: { fallen: Fallen; lift: number; facing: number; clock: { current: number; }; }) {
  const piece = useRef<Group>(null);
  const body = useRef<Group>(null);
  const shade = useRef<Mesh>(null);
  const hurt = useRef<Mesh>(null);
  const rim = useRef<Mesh>(null);
  const hole = useRef<Mesh>(null);
  const ring = useRef<Mesh>(null);
  const dark = useRef<Mesh>(null);
  const flash = useRef<Mesh>(null);
  const tendrils = useRef<(Group | null)[]>([]);
  const wisps = useRef<Points>(null);
  const calm = useRef(reducedMotion());
  // Each wisp's angle, height and speed: scattered, but the same every time.
  const seeds = useMemo(() => Array.from({ length: WISPS }, (_, i) => {
    const r = (k: number) => (Math.sin((i + 1) * 12.9898 + k * 78.233) * 43758.5453) % 1;
    return { a: (i / WISPS) * Math.PI * 2 + Math.abs(r(1)), h: Math.abs(r(2)), v: 0.5 + Math.abs(r(3)) * 0.7 };
  }), []);
  const geometry = useMemo(() => {
    const g = new BufferGeometry();
    g.setAttribute("position", new BufferAttribute(new Float32Array(WISPS * 3), 3));
    return g;
  }, []);
  useEffect(() => () => geometry.dispose(), [geometry]);

  useFrame(() => {
    const t = clock.current;
    const open = easeOut(phase(t, OPEN_AT, OPEN));
    const close = easeIn(phase(t, CLOSE_AT, CLOSE));
    const size = open * (1 - close);
    const sink = easeInOut(phase(t, SINK_AT, SINK));

    // The piece: reels from the blow, then is wrapped in shadow and pulled down, turning, into the dark.
    if (piece.current && body.current) {
      const reel = phase(t, 0, REEL);
      const knock = calm.current || reel >= 1 ? 0 : 0.09 * (1 - reel) * Math.sin(t * 60);
      // A tremble as the shadows take hold, growing until it goes under.
      const grip = phase(t, CURL_AT, SINK_AT + SINK * 0.4 - CURL_AT);
      const tremble = calm.current ? 0 : 0.025 * grip * (1 - sink) * Math.sin(t * 47);
      body.current.position.set(knock + tremble, knock * 0.4 + tremble * 0.6, 0);
      piece.current.visible = sink < 1;
      piece.current.scale.setScalar(Math.max(0.001, 1 - sink * 0.92));
      piece.current.rotation.z = (calm.current ? 0 : 1) * easeIn(sink) * Math.PI * 3;
      piece.current.position.z = 0.1 + lift - sink * 0.09;
      setOpacity(hurt.current, t < REEL ? 0.6 * (1 - reel) : 0);
      setOpacity(shade.current, 0.9 * Math.max(grip * 0.55, sink));
      setOpacity(rim.current, 0.7 * grip * (1 - sink));
    }

    // The ground opens: the gloom spreads, the abyss and its seal turn against each other.
    if (hole.current) {
      hole.current.visible = size > 0.001;
      hole.current.scale.setScalar(1.25 * size);
      hole.current.rotation.z = -t * 1.6;
      setOpacity(hole.current, Math.min(1, size * 1.2));
    }
    if (ring.current) {
      ring.current.visible = size > 0.001;
      ring.current.scale.setScalar(1.55 * size);
      ring.current.rotation.z = t * 0.9;
      setOpacity(ring.current, size * (0.75 + 0.25 * Math.sin(t * 9)));
    }
    if (dark.current) {
      const gloomy = open * (1 - phase(t, CLOSE_AT, CLOSE + FLASH));
      dark.current.visible = gloomy > 0.001;
      dark.current.scale.setScalar(3.4 * (0.6 + 0.4 * open));
      setOpacity(dark.current, 0.75 * gloomy);
    }

    // The tendrils climb out of the rim, curl over the piece, and are drawn down with it.
    const rise = easeOut(phase(t, RISE_AT, RISE));
    const curl = easeInOut(phase(t, CURL_AT, CURL));
    tendrils.current.forEach((g, i) => {
      if (!g) return;
      const wave = calm.current ? 0 : Math.sin(t * 6 + i * 1.7) * 0.12;
      g.visible = rise > 0 && sink < 1 && close < 1;
      const stand = g.children[0];
      if (!stand) return;
      // Lying outward (0), standing (π/2), leaning in over the piece (past π/2).
      stand.rotation.x = lerp(0.35, 1.55, rise) + curl * 0.75 + wave;
      stand.scale.set(1, Math.max(0.001, rise * (1 - sink) * (0.85 + (i % 3) * 0.12)), 1);
    });

    // Wisps of shadow-light spiral up out of the abyss.
    const points = wisps.current;
    const position = geometry.getAttribute("position") as BufferAttribute;
    if (points) {
      points.visible = size > 0.01;
      seeds.forEach((w, i) => {
        const h = (w.h + t * w.v * 0.45) % 1;
        const a = w.a + t * w.v * 2.2;
        const radius = 0.55 * size * (1 - h * 0.55);
        position.setXYZ(i, Math.cos(a) * radius, Math.sin(a) * radius, 0.05 + h * 0.75);
      });
      position.needsUpdate = true;
      (points.material as PointsMaterial).opacity = 0.85 * size;
    }

    // The abyss snaps shut in a burst of violet light.
    if (flash.current) {
      const f = phase(t, CLOSE_AT + CLOSE * 0.6, FLASH);
      flash.current.visible = f > 0 && f < 1;
      flash.current.scale.setScalar(0.4 + easeOut(f) * 2.4);
      setOpacity(flash.current, 0.95 * (1 - f));
    }
  });

  const z = lift + 0.105;
  return (
    <group position={[fallen.x, fallen.y, 0]}>
      <mesh ref={dark} geometry={PLANE} position={[0, 0, z]} visible={false} raycast={noRaycast} renderOrder={9}>
        <meshBasicMaterial map={gloom()} transparent opacity={0} depthWrite={false} toneMapped={false} />
      </mesh>
      <mesh ref={hole} geometry={PLANE} position={[0, 0, z + 0.004]} visible={false} raycast={noRaycast} renderOrder={10}>
        <meshBasicMaterial map={abyss()} transparent opacity={0} depthWrite={false} toneMapped={false} />
      </mesh>
      <mesh ref={ring} geometry={PLANE} position={[0, 0, z + 0.008]} visible={false} raycast={noRaycast} renderOrder={11}>
        <meshBasicMaterial map={seal()} color="#b46bff" transparent opacity={0} depthWrite={false} blending={AdditiveBlending} toneMapped={false} />
      </mesh>
      <mesh ref={flash} geometry={FLASH_RING} position={[0, 0, z + 0.3]} visible={false} raycast={noRaycast} renderOrder={14}>
        <meshBasicMaterial color="#d9a6ff" transparent opacity={0} depthWrite={false} blending={AdditiveBlending} toneMapped={false} />
      </mesh>

      {/* The piece, on the board's lift like the leader it stands in for. */}
      <group ref={piece} position={[0, 0, 0.1 + lift]}>
        <group ref={body}>
          <Suspense fallback={null}>
            <LeaderPiece seat={fallen.seat} team={fallen.team} num={fallen.num} facing={facing} />
          </Suspense>
          {/* The red of the last blow, then the shadow swallowing it. */}
          <mesh ref={hurt} geometry={PLANE} position={[0, 0, 0.03]} raycast={noRaycast}>
            <meshBasicMaterial color="#ff2020" transparent opacity={0} depthWrite={false} blending={AdditiveBlending} toneMapped={false} />
          </mesh>
          <mesh ref={shade} geometry={PLANE} position={[0, 0, 0.035]} raycast={noRaycast}>
            <meshBasicMaterial color="#07000f" transparent opacity={0} depthWrite={false} toneMapped={false} />
          </mesh>
          <mesh ref={rim} geometry={FLASH_RING} scale={1.12} position={[0, 0, 0.04]} raycast={noRaycast}>
            <meshBasicMaterial color="#9a4dff" transparent opacity={0} depthWrite={false} blending={AdditiveBlending} toneMapped={false} />
          </mesh>
        </group>
      </group>

      {/* Tendrils round the rim: each one's +y points outward, and tips up and over by its rotation.x. */}
      <group position={[0, 0, z + 0.01]}>
        {Array.from({ length: TENDRILS }, (_, i) => {
          const a = (i / TENDRILS) * Math.PI * 2 + 0.3;
          const r = 0.5;
          return (
            <group key={i} ref={(g) => { tendrils.current[i] = g; }} position={[Math.cos(a) * r, Math.sin(a) * r, 0]} rotation={[0, 0, a - Math.PI / 2]} visible={false}>
              <mesh geometry={TENDRIL} raycast={noRaycast} renderOrder={12}>
                <meshBasicMaterial map={tendril()} transparent depthWrite={false} side={DoubleSide} toneMapped={false} />
              </mesh>
            </group>
          );
        })}
      </group>

      <points ref={wisps} geometry={geometry} position={[0, 0, z]} visible={false} raycast={noRaycast} renderOrder={13}>
        <pointsMaterial map={wisp()} color="#c48cff" size={0.09} transparent opacity={0} depthWrite={false} blending={AdditiveBlending} toneMapped={false} />
      </points>
    </group>
  );
}

function RealmEffect({ realm, liftAt, facingFor, onDone }: { realm: Realm; liftAt: (x: number, y: number) => number; facingFor: (seat: number) => number; onDone: () => void; }) {
  // Seconds since the blow landed: negative while it is on its way, or while the camera closes in.
  const clock = useRef(-Math.max(realm.hold, ZOOM_LEAD));
  const done = useRef(false);
  const cues = useRef({ open: false, sink: false });
  // Where the camera closes in: amid the beaten leaders, on the board's lift (the board turns with the seat, so ask the scene where).
  const anchor = useRef<Group>(null);
  const focused = useRef(false);
  const mid = useMemo(() => {
    const n = realm.fallen.length;
    const x = realm.fallen.reduce((a, f) => a + f.x, 0) / n;
    const y = realm.fallen.reduce((a, f) => a + f.y, 0) / n;
    const span = Math.max(0, ...realm.fallen.map((f) => Math.hypot(f.x - x, f.y - y)));
    return { x, y, z: 0.1 + liftAt(x, y) + 0.25, zoom: Math.min(1, ZOOM + span * 0.12) };
  }, [realm, liftAt]);
  useEffect(() => () => releaseCamera(), []);
  useFrame((state, delta) => {
    if (done.current) return;
    if (!focused.current && anchor.current) {
      focused.current = true;
      const p = anchor.current.getWorldPosition(new Vector3());
      focusCamera({ x: p.x, y: p.y, z: p.z, zoom: mid.zoom });
    }
    clock.current += Math.min(delta, 0.05);
    const t = clock.current;
    if (!cues.current.open && t >= OPEN_AT) {
      cues.current.open = true;
      playSfx("effect", 0.55);
      const names = realm.fallen.map((f) => f.name).join(" & ");
      void showBanner("SHADOW REALM", `${names} ${realm.fallen.length > 1 ? "are" : "is"} sent to the`, realm.fallen[0].seat, true);
    }
    if (!cues.current.sink && t >= SINK_AT + SINK * 0.8) {
      cues.current.sink = true;
      playSfx("destroyed", 0.5);
    }
    if (t >= END) { done.current = true; releaseCamera(); onDone(); return; }
    state.invalidate(); // the board renders on demand: keep frames coming
  });
  return (
    <>
      <group ref={anchor} position={[mid.x, mid.y, mid.z]} />
      {realm.fallen.map((f) => <Abyss key={f.seat} fallen={f} lift={liftAt(f.x, f.y)} facing={facingFor(f.seat)} clock={clock} />)}
    </>
  );
}

/** Every duelist knocked out of the duel, dragged with their deck leader into the shadow realm. */
export default function ShadowRealm({ liftAt, facingFor }: { liftAt: (x: number, y: number) => number; facingFor: (seat: number) => number; }) {
  const [realms, finish] = useEffectQueue(realmOf);
  return <>{realms.map((r) => <RealmEffect key={r.key} realm={r} liftAt={liftAt} facingFor={facingFor} onDone={() => finish(r.key)} />)}</>;
}

