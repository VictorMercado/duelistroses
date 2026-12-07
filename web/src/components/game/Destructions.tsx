import { Suspense, useEffect, useMemo, useRef, useState } from "react";
import { useFrame } from "@react-three/fiber";
import {
  AdditiveBlending, DoubleSide, Group, InstancedBufferAttribute, InstancedBufferGeometry, Mesh, MeshBasicMaterial,
  PlaneGeometry, ShaderMaterial, Vector3,
} from "three";
import YugiohCard from "./YugiohCard";
import { previewRenderCard } from "@/game/catalog";
import { MYSTERY_CARD, useColorTexture } from "@/game/cardTextures";
import { ASSET_URL } from "@/const";
import { useGameStore } from "@/stores/gameStore";
import { holdFlash } from "@/stores/activationStore";
import { useUIStore } from "@/stores/uiStore";
import { HURT_LEAD, TEAR_AT, destructionsOf, hearBlow, hearDestroyed, type Destruction } from "@/game/destruction";

// The card's face, in board units (see YugiohCard).
const CARD_W = 0.68;
const CARD_H = 0.98;
// Where the artwork sits on the face, as uv (x0, y0, x1, y1): a 0.65 × 0.7 plane raised 0.1244.
const ART_RECT = [
  (CARD_W - 0.65) / 2 / CARD_W,
  (CARD_H / 2 + 0.1244 - 0.35) / CARD_H,
  1 - (CARD_W - 0.65) / 2 / CARD_W,
  (CARD_H / 2 + 0.1244 + 0.35) / CARD_H,
];
const PLANE = new PlaneGeometry(1, 1);

// Timeline, in seconds: the card settles (finishing its move, if it was moving), spins up, then shreds pixel-by-pixel while spinning.
const DROP = 0.15;
const SPIN_END = TEAR_AT;
const TURNS = 0.75;
const OMEGA = (2 * Math.PI * TURNS * 2) / (SPIN_END - DROP);
const LIFE = 0.75; // how long a pixel lasts once torn off
const RIP_LENGTH = 1.25; // until the last pixel has torn off
const END = SPIN_END + RIP_LENGTH + LIFE; // from the start of the animation (after the blow's HURT_LEAD)
const REST_Z = 0.11;

const clamp01 = (t: number) => Math.min(1, Math.max(0, t));
const easeOut = (t: number) => 1 - Math.pow(1 - t, 3);

// Every pixel is drawn by the GPU from its own few numbers, so a card's worth costs one draw call.
const VERTEX = /* glsl */ `
  attribute vec2 aHome;
  attribute vec2 aUv;
  attribute float aSide;
  attribute float aDelay;
  attribute vec3 aVel;
  attribute float aSpin;
  attribute float aEdge;
  uniform float uTime;
  uniform float uOmega;
  uniform vec2 uCell;
  uniform vec2 uCellUv;
  varying vec2 vUv;
  varying float vLife;
  varying float vEdge;

  vec2 rot2(vec2 v, float a) {
    float c = cos(a), s = sin(a);
    return vec2(c * v.x - s * v.y, s * v.x + c * v.y);
  }

  void main() {
    float t = max(uTime, 0.0);
    float lt = max(t - aDelay, 0.0);
    vLife = clamp(lt / ${LIFE.toFixed(2)}, 0.0, 1.0);
    // Still-attached pixels keep spinning with the card; detached pixels peel off from their detach angle.
    float attachT = lt > 0.0 ? aDelay : t;
    float spinAngle = uOmega * attachT;
    float pull = smoothstep(0.0, 0.35, attachT) * 0.025;
    vec2 home = rot2(aHome + vec2(aSide * pull, 0.0), spinAngle);
    vec3 p = vec3(home, 0.0);
    // Torn off: flung out radially + tangentially with drag, tumbling, shrinking to nothing.
    float flight = (1.0 - exp(-2.6 * lt)) / 2.6;
    vec2 velXY = rot2(aVel.xy + vec2(-aHome.y, aHome.x) * 0.75, spinAngle);
    p += vec3(velXY, aVel.z) * flight;
    p.z += 0.4 * lt * lt * step(0.0, lt);
    float chipAngle = spinAngle + aSpin * lt;
    float size = 1.0 - smoothstep(0.35, 1.0, vLife);
    vec2 corner = position.xy * uCell * size;
    corner.x *= mix(1.0, abs(cos(aSpin * lt * 0.7)) * 0.8 + 0.2, step(0.0001, lt)); // a flat chip turning over
    p.xy += rot2(corner, chipAngle);
    vUv = aUv + uv * uCellUv;
    vEdge = aEdge * smoothstep(0.0, 0.15, t);
    gl_Position = projectionMatrix * modelViewMatrix * vec4(p, 1.0);
  }
`;

const FRAGMENT = /* glsl */ `
  uniform sampler2D uTemplate;
  uniform sampler2D uArt;
  uniform vec4 uArtRect;
  uniform float uMystery;
  varying vec2 vUv;
  varying float vLife;
  varying float vEdge;

  void main() {
    vec2 artUv = (vUv - uArtRect.xy) / (uArtRect.zw - uArtRect.xy);
    bool inArt = uMystery < 0.5 && all(greaterThanEqual(artUv, vec2(0.0))) && all(lessThanEqual(artUv, vec2(1.0)));
    vec3 color = inArt ? texture2D(uArt, artUv).rgb : texture2D(uTemplate, vUv).rgb;
    // The tear glows white-hot; torn pixels flare to embers, then char.
    color = mix(color, vec3(1.0, 0.92, 0.75), vEdge * (1.0 - vLife) * 0.85);
    color = mix(color, vec3(1.0, 0.42, 0.12), smoothstep(0.0, 0.45, vLife) * 0.75);
    color = mix(color, vec3(0.12, 0.02, 0.02), smoothstep(0.45, 1.0, vLife) * 0.7);
    float alpha = 1.0 - smoothstep(0.65, 1.0, vLife);
    gl_FragColor = vec4(color, alpha);
    #include <tonemapping_fragment>
    #include <colorspace_fragment>
  }
`;

/** Pseudo-random in [0, 1), the same for the same inputs. */
function hash(n: number) {
  const x = Math.sin(n * 127.1 + 311.7) * 43758.5453;
  return x - Math.floor(x);
}

/** The card's face cut into a grid of pixels, each with where it sits, when it tears off and where it flies. */
function pixelGeometry(cols: number, rows: number, seed: number): InstancedBufferGeometry {
  const n = cols * rows;
  const home = new Float32Array(n * 2), uv = new Float32Array(n * 2), side = new Float32Array(n);
  const delay = new Float32Array(n), vel = new Float32Array(n * 3), spin = new Float32Array(n), edge = new Float32Array(n);
  const cw = CARD_W / cols, ch = CARD_H / rows;
  // A jagged tear down the middle, a little different every time.
  const tearX = (y: number) => 0.045 * Math.sin(y * 21 + seed * 7) + 0.022 * Math.sin(y * 57 + seed * 3) + 0.012 * Math.sin(y * 131);
  for (let row = 0; row < rows; row++) {
    for (let col = 0; col < cols; col++) {
      const i = row * cols + col;
      const x = -CARD_W / 2 + (col + 0.5) * cw;
      const y = -CARD_H / 2 + (row + 0.5) * ch;
      const r = (k: number) => hash(i * 13.37 + k * 7.1 + seed);
      const dx = x - tearX(y);
      const d = Math.abs(dx);
      home.set([x, y], i * 2);
      uv.set([col / cols, row / rows], i * 2);
      side[i] = dx < 0 ? -1 : 1;
      edge[i] = d < cw * 1.6 ? 1 : 0;
      // Outer corners and the jagged tear peel off first while the inner core keeps spinning.
      const rad = Math.hypot(x / CARD_W, y / CARD_H);
      delay[i] = Math.max(0.01, (0.72 - rad) * 0.7 + d * 0.65 + r(1) * 0.24);
      const out = 0.35 + r(2) * 0.7;
      vel.set([side[i] * out + (r(3) - 0.5) * 0.25, y * 0.6 + (r(4) - 0.5) * 0.5, 0.25 + r(5) * 0.6], i * 3);
      spin[i] = (r(6) < 0.5 ? -1 : 1) * (5 + r(7) * 10);
    }
  }
  const geometry = new InstancedBufferGeometry();
  geometry.index = PLANE.index;
  geometry.setAttribute("position", PLANE.getAttribute("position"));
  geometry.setAttribute("uv", PLANE.getAttribute("uv"));
  geometry.setAttribute("aHome", new InstancedBufferAttribute(home, 2));
  geometry.setAttribute("aUv", new InstancedBufferAttribute(uv, 2));
  geometry.setAttribute("aSide", new InstancedBufferAttribute(side, 1));
  geometry.setAttribute("aDelay", new InstancedBufferAttribute(delay, 1));
  geometry.setAttribute("aVel", new InstancedBufferAttribute(vel, 3));
  geometry.setAttribute("aSpin", new InstancedBufferAttribute(spin, 1));
  geometry.setAttribute("aEdge", new InstancedBufferAttribute(edge, 1));
  geometry.instanceCount = n;
  return geometry;
}

function Pixels({ textureUrl, fallbackUrl, templateUrl, mystery, cols, rows, seed, material }: {
  textureUrl: string; fallbackUrl?: string; templateUrl: string; mystery: boolean; cols: number; rows: number; seed: number;
  material: (m: ShaderMaterial | null) => void;
}) {
  const art = useColorTexture(textureUrl, fallbackUrl ?? MYSTERY_CARD);
  const template = useColorTexture(mystery ? MYSTERY_CARD : templateUrl, ASSET_URL + "/textures/normalTemplate.png");
  const geometry = useMemo(() => pixelGeometry(cols, rows, seed), [cols, rows, seed]);
  const shader = useMemo(() => new ShaderMaterial({
    vertexShader: VERTEX,
    fragmentShader: FRAGMENT,
    transparent: true,
    depthWrite: false,
    side: DoubleSide,
    uniforms: {
      uTime: { value: -1 },
      uOmega: { value: OMEGA },
      uCell: { value: [CARD_W / cols, CARD_H / rows] },
      uCellUv: { value: [1 / cols, 1 / rows] },
      uTemplate: { value: template },
      uArt: { value: art },
      uArtRect: { value: ART_RECT },
      uMystery: { value: mystery ? 1 : 0 },
    },
  }), [cols, rows, template, art, mystery]);
  useEffect(() => () => { geometry.dispose(); shader.dispose(); }, [geometry, shader]);
  useEffect(() => { material(shader); return () => material(null); }, [shader, material]);
  return <mesh geometry={geometry} material={shader} frustumCulled={false} raycast={() => null} />;
}

/**
 * One destroyed card. The blow lands (hurt.wav) and it jolts; when hurt.wav
 * ends it spins up, tears and comes apart pixel by pixel, destroyed.wav
 * starting on that same frame. The sounds are played from this frame clock,
 * never a timer, so they cannot drift from the animation.
 */
function TearEffect({ gone, lift, facing, isEnemy, onTorn, onDone }: {
  gone: Destruction; lift: number; facing: number; isEnemy: boolean; onTorn: () => void; onDone: () => void;
}) {
  const lowPower = useUIStore((s) => s.lowPower);
  const spin = useRef<Group>(null);
  const cardGroup = useRef<Group>(null);
  const pixelGroup = useRef<Group>(null);
  const halo = useRef<Mesh>(null);
  const pixels = useRef<ShaderMaterial | null>(null);
  // Counts up from -delay: below zero it stands on its square, waiting for the
  // blow; from zero hurt.wav plays; from HURT_LEAD the destroyed animation runs.
  const t = useRef(-gone.delay);
  const done = useRef(false);
  const wasTorn = useRef(false);
  const struck = useRef(false);
  const started = useRef(false);

  const card = useMemo(() => {
    const preview = previewRenderCard(gone.num ?? -1);
    return { ...preview, isFaceDown: false, position: new Vector3(0, 0, 0) };
  }, [gone.num]);
  const mystery = gone.num === undefined;
  // Each tear is jagged its own way, the same on every render.
  const seed = useMemo(() => hash([...gone.key].reduce((n, ch) => n * 31 + ch.charCodeAt(0), 7) % 9973) * 100, [gone.key]);
  const setPixels = useMemo(() => (m: ShaderMaterial | null) => { pixels.current = m; }, []);

  useFrame((state, delta) => {
    if (done.current) return;
    t.current += Math.min(delta, 0.05);
    if (t.current >= 0 && !struck.current) { struck.current = true; hearBlow(); }
    const time = Math.max(0, t.current - HURT_LEAD);
    if (t.current >= HURT_LEAD && !started.current) { started.current = true; hearDestroyed(); }

    // Spin: winds up to SPIN_END; after that Pixels carries uOmega continuously per-pixel.
    let angle: number;
    if (time < DROP) angle = 0;
    else if (time < SPIN_END) angle = 2 * Math.PI * TURNS * Math.pow((time - DROP) / (SPIN_END - DROP), 2);
    else angle = 2 * Math.PI * TURNS;

    if (spin.current) {
      spin.current.rotation.z = angle;
      const rise = 0.18 * clamp01((time - DROP) / (SPIN_END - DROP));
      spin.current.position.z = REST_Z + rise;
      // A card that moved this step finishes its move first.
      const left = gone.from ? 1 - easeOut(clamp01(time / DROP)) : 0;
      // Jolted by the blow (while hurt.wav plays), then a shudder as it winds up, just before it gives.
      const blow = t.current >= 0 && t.current < HURT_LEAD ? 0.03 * (1 - t.current / HURT_LEAD) : 0;
      const shake = blow + 0.012 * clamp01((time - SPIN_END + 0.35) / 0.35) * (time < SPIN_END ? 1 : 0);
      spin.current.position.x = shake * Math.sin(time * 90) + (gone.from ? (gone.from.x - gone.x) * left : 0);
      spin.current.position.y = shake * Math.cos(time * 77) + (gone.from ? (gone.from.y - gone.y) * left : 0);
    }

    const torn = time >= SPIN_END;
    if (torn && !wasTorn.current) { wasTorn.current = true; onTorn(); }
    if (cardGroup.current) cardGroup.current.visible = !torn;
    if (pixelGroup.current) pixelGroup.current.visible = torn;
    if (pixels.current) pixels.current.uniforms.uTime.value = time - SPIN_END;

    // A red glow underneath, pulsing faster as it spins up, gone once it tears.
    if (halo.current) {
      const glow = t.current < HURT_LEAD ? 0 : clamp01((time - DROP) / 0.3) * (1 - clamp01((time - SPIN_END) / 0.4));
      const pulse = 0.7 + 0.3 * Math.sin(time * (10 + 30 * clamp01(time / SPIN_END)));
      (halo.current.material as MeshBasicMaterial).opacity = 0.55 * glow * pulse;
      const grow = 1.15 + 0.35 * clamp01((time - SPIN_END) / 0.4);
      halo.current.scale.set(CARD_W * grow, CARD_W * grow, 1);
    }

    if (time >= END) { done.current = true; onDone(); return; }
    state.invalidate(); // the board renders on demand: keep frames coming
  });

  return (
    <group position={[gone.x, gone.y, lift]}>
      <mesh ref={halo} geometry={PLANE} position={[0, 0, REST_Z - 0.01]} raycast={() => null}>
        <meshBasicMaterial color="#ff3a2a" transparent opacity={0} depthWrite={false} blending={AdditiveBlending} toneMapped={false} />
      </mesh>
      <group ref={spin} position={[
        gone.from ? gone.from.x - gone.x : 0, gone.from ? gone.from.y - gone.y : 0, REST_Z,
      ]}>
        <group ref={cardGroup}>
          <Suspense fallback={null}>
            <YugiohCard card={card} facing={facing} isEnemy={isEnemy} />
          </Suspense>
        </group>
        <group ref={pixelGroup} rotation={[0, 0, facing]} visible={false}>
          <Suspense fallback={null}>
            <Pixels
              textureUrl={card.textureUrl}
              fallbackUrl={card.textureFallbackUrl}
              templateUrl={card.templateUrl}
              mystery={mystery}
              cols={lowPower ? 16 : 24}
              rows={lowPower ? 23 : 35}
              seed={seed}
              material={setPixels}
            />
          </Suspense>
        </group>
      </group>
    </group>
  );
}

/** A card an effect destroys with an animation of its own (Dark Hole): nothing to draw, only heard as it goes (hurt, then destroyed). */
function Taken({ gone, onDone }: { gone: Destruction; onDone: () => void; }) {
  const t = useRef(-gone.delay);
  const struck = useRef(false);
  const done = useRef(false);
  useFrame((state, delta) => {
    if (done.current) return;
    t.current += Math.min(delta, 0.05);
    if (t.current >= 0 && !struck.current) { struck.current = true; hearBlow(); }
    if (t.current >= HURT_LEAD) { done.current = true; hearDestroyed(); onDone(); return; }
    state.invalidate();
  });
  return null;
}

/**
 * The destruction layer on the board (see game/destruction): every card the
 * server marks destroyed spins up and tears apart where it stood, and is
 * heard as it tears. The server has already taken it off the board, and the
 * staged board drops it at its step (see game/beats), so this draws a
 * stand-in. A card a board effect strikes (Raigeki, Mirror Force) stands
 * until the blow lands; one an effect takes itself (Dark Hole) is only heard.
 * The popups wait for each card to go.
 */
export default function Destructions({ liftAt, facingFor, isEnemy }: {
  liftAt: (x: number, y: number) => number; facingFor: (seat: number) => number; isEnemy: (seat: number) => boolean;
}) {
  const [going, setGoing] = useState<Destruction[]>([]);
  // The popup waits for each card to tear (see holdFlash): taken as it starts, before the popup is queued.
  const holds = useRef(new Map<string, () => void>());

  useEffect(() => {
    const live = holds.current;
    const stop = useGameStore.subscribe((state, previous) => {
      if (state.eventSeq === previous.eventSeq || !state.view) return;
      const fresh = destructionsOf(state.lastEvents, state.view, state.priorView, `${state.eventSeq}`);
      if (!fresh.length) return;
      for (const gone of fresh) live.set(gone.key, holdFlash());
      setGoing((current) => [...current, ...fresh]);
    });
    return () => { stop(); live.forEach((release) => release()); live.clear(); };
  }, []);
  const release = (key: string) => {
    holds.current.get(key)?.();
    holds.current.delete(key);
  };

  return (
    <>
      {going.map((gone) => gone.own ? (
        <Taken
          key={gone.key}
          gone={gone}
          onDone={() => {
            release(gone.key);
            setGoing((current) => current.filter((g) => g.key !== gone.key));
          }}
        />
      ) : (
        <TearEffect
          key={gone.key}
          gone={gone}
          lift={liftAt(gone.x, gone.y)}
          facing={facingFor(gone.seat)}
          isEnemy={isEnemy(gone.seat)}
          onTorn={() => release(gone.key)}
          onDone={() => {
            release(gone.key);
            setGoing((current) => current.filter((g) => g.key !== gone.key));
          }}
        />
      ))}
    </>
  );
}
