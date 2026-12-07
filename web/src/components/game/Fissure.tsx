import { Suspense, useEffect, useMemo, useRef, useState } from "react";
import { useFrame } from "@react-three/fiber";
import {
  AdditiveBlending, CanvasTexture, DoubleSide, Group, Mesh, MeshBasicMaterial,
  PlaneGeometry, RingGeometry, ShaderMaterial, SRGBColorSpace,
} from "three";
import { ASSET_URL } from "@/const";
import { catalogCard } from "@/game/catalog";
import { loadCardTexture, useColorTexture } from "@/game/cardTextures";
import { isDestruction, registerStrikes, type Strike } from "@/game/destruction";
import { playSfxAlone } from "@/game/sfx";
import { holdFlash } from "@/stores/activationStore";
import { useGameStore } from "@/stores/gameStore";
import type { GameEvent } from "@/net/protocol";

/*
 * Fissure (#726, op: "destroyWeakest"):
 * Cracked stone plates (fissure_stone.png) shudder beneath the weakest monster's
 * square as a jagged glowing chasm tears open across the ground, venting
 * magma-amber and abyssal violet light rays upward. registerStrikes("fissure")
 * holds the monster until the fault reaches full split, then triggers its tear.
 */

const STONE_URL = `${ASSET_URL}/textures/fissure_stone.png`;
if (typeof window !== "undefined") void loadCardTexture(STONE_URL);

const PLANE = new PlaneGeometry(1, 1);
const QUAKE_RING = new RingGeometry(0.32, 0.46, 36);

// Timeline in seconds (fissure.wav starts at CRACK = 0.40s and peaks its fault snap at +0.36s = 0.76s).
const CRACK = 0.40;     // ground begins trembling & fissure.wav starts
const RUPTURE = 0.76;   // chasm splits wide open & monster destruction triggers
const VENT_HOLD = 0.65; // magma/violet rays stream upward while the monster spins & tears
const CLOSE = 0.42;     // fault seals and embers fade

const clamp01 = (t: number) => Math.min(1, Math.max(0, t));
const easeOut = (t: number) => 1 - Math.pow(1 - t, 3);
const reducedMotion = () =>
  typeof window !== "undefined" && window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;

interface Fault {
  key: string;
  spellId: number | undefined;
  victimId: number | undefined;
  x: number;
  y: number;
  ruptureAt: number;
  seed: number;
  end: number;
}

// --- glowing stone-chasm fracture shader ---------------------------------------------

const CHASM_VERT = /* glsl */ `
  varying vec2 vUv;
  void main() {
    vUv = uv;
    gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  }
`;

const CHASM_FRAG = /* glsl */ `
  uniform sampler2D uStone;
  uniform float uSplit;
  uniform float uFade;
  uniform float uSeed;
  varying vec2 vUv;

  void main() {
    vec2 p = vUv * 2.0 - 1.0; // [-1, 1]
    float r = length(p);
    if (r > 1.0) discard;

    // Jagged main fault line running diagonally with secondary branch cracks
    float rot = 0.42 + 0.35 * sin(uSeed);
    float c = cos(rot), s = sin(rot);
    vec2 q = vec2(c * p.x - s * p.y, s * p.x + c * p.y);

    float jag = 0.13 * sin(q.y * 8.5 + uSeed)
              + 0.065 * sin(q.y * 21.0 - uSeed * 1.7)
              + 0.03 * sin(q.y * 43.0 + uSeed * 0.5);
    float distMain = abs(q.x - jag);

    // Secondary branch fracture splitting off the fault
    float branchJag = 0.09 * sin(q.x * 13.0 + uSeed * 2.1);
    float distBranch = abs((q.y - 0.12 * q.x) - branchJag) + smoothstep(0.0, 0.75, abs(q.x)) * 0.12;

    // Progressive lengthwise opening from center outward
    float reach = uSplit * 1.15;
    float inReach = 1.0 - smoothstep(reach - 0.18, reach + 0.05, abs(q.y));
    float halfGap = (0.02 + 0.18 * pow(uSplit, 1.35)) * inReach * (1.0 - 0.55 * r * r);

    // Displace stone UVs outward on either side of the splitting fault
    float side = q.x < jag ? -1.0 : 1.0;
    vec2 stoneUv = vUv + vec2(c * side, s * side) * (0.045 * uSplit);
    vec3 stone = texture2D(uStone, fract(stoneUv)).rgb * 0.72;

    // Abyssal pit inside the open fault + white-hot magma & violet rim glow
    float inPit = 1.0 - smoothstep(halfGap * 0.68, halfGap, distMain);
    float rimMain = (1.0 - smoothstep(halfGap * 0.5, halfGap + 0.11, distMain)) * inReach;
    float rimBranch = (1.0 - smoothstep(0.0, 0.055 * uSplit + 0.01, distBranch)) * uSplit * 0.75;
    float glow = max(rimMain, rimBranch);

    vec3 rimCol = mix(vec3(0.68, 0.22, 1.0), vec3(1.0, 0.62, 0.16), smoothstep(0.2, 0.75, glow));
    rimCol = mix(rimCol, vec3(1.0, 0.96, 0.82), smoothstep(0.75, 1.0, glow));

    // Deep abyss core with pulsing violet-ember veins at the bottom of the chasm
    float abyssPulse = 0.5 + 0.5 * sin(q.y * 12.0 - uSplit * 8.0);
    vec3 pitCol = mix(vec3(0.05, 0.01, 0.09), vec3(0.75, 0.18, 0.95), 0.35 * abyssPulse * uSplit);

    float edgeMask = 1.0 - smoothstep(0.68, 1.0, r);
    vec3 col = mix(stone, rimCol, glow);
    col = mix(col, pitCol, inPit * 0.88);

    // Only show stone strongly near the fault so the board tile around the edges blends naturally
    float stoneAlpha = smoothstep(0.55, 0.1, distMain) * 0.85 * edgeMask;
    float alpha = clamp(max(stoneAlpha, max(glow, inPit)) * edgeMask * uFade, 0.0, 1.0);
    if (alpha < 0.02) discard;

    gl_FragColor = vec4(col, alpha);
    #include <tonemapping_fragment>
    #include <colorspace_fragment>
  }
`;

// --- procedural upward chasm light-ray texture ---------------------------------------

let cachedRay: CanvasTexture | null = null;
function chasmRayTexture(): CanvasTexture {
  if (cachedRay) return cachedRay;
  const c = document.createElement("canvas");
  c.width = 256;
  c.height = 256;
  const ctx = c.getContext("2d")!;
  ctx.clearRect(0, 0, 256, 256);

  // Fan of jagged light beams shooting upward from bottom center (y=256 -> y=0)
  const beams = [
    { xTop: 128, wTop: 46, wBot: 26, color0: "rgba(255, 235, 175, 0.92)", color1: "rgba(255, 120, 40, 0)" },
    { xTop: 68, wTop: 34, wBot: 16, color0: "rgba(205, 110, 255, 0.82)", color1: "rgba(150, 50, 255, 0)" },
    { xTop: 188, wTop: 34, wBot: 16, color0: "rgba(255, 150, 55, 0.82)", color1: "rgba(255, 80, 20, 0)" },
    { xTop: 34, wTop: 22, wBot: 12, color0: "rgba(255, 195, 95, 0.65)", color1: "rgba(255, 120, 40, 0)" },
    { xTop: 222, wTop: 22, wBot: 12, color0: "rgba(190, 95, 255, 0.65)", color1: "rgba(140, 40, 255, 0)" },
  ];

  for (const b of beams) {
    const grad = ctx.createLinearGradient(128, 252, b.xTop, 8);
    grad.addColorStop(0, b.color0);
    grad.addColorStop(0.55, b.color0.replace(/0\.\d+/, "0.42"));
    grad.addColorStop(1, b.color1);
    ctx.fillStyle = grad;
    ctx.beginPath();
    ctx.moveTo(128 - b.wBot, 256);
    ctx.lineTo(128 + b.wBot, 256);
    ctx.lineTo(b.xTop + b.wTop, 6);
    ctx.lineTo(b.xTop - b.wTop, 6);
    ctx.closePath();
    ctx.fill();
  }

  const tex = new CanvasTexture(c);
  tex.colorSpace = SRGBColorSpace;
  cachedRay = tex;
  return tex;
}

// --- event parser --------------------------------------------------------------------

function faultOf(events: GameEvent[], key: string): Fault | null {
  const spell = events.find((e) => e.type === "spell" && catalogCard(e.num ?? -1)?.effect?.op === "destroyWeakest");
  if (!spell) return null;
  if (events.some((e) => e.type === "destroyed" && e.text === "negated" && e.cardId === spell.cardId)) return null;

  const victim = events.find((e) => isDestruction(e) && e.cardId !== spell.cardId);
  const x = victim ? victim.x : spell.x;
  const y = victim ? victim.y : spell.y;
  const ruptureAt = reducedMotion() ? CRACK + 0.08 : RUPTURE;

  return {
    key,
    spellId: spell.cardId,
    victimId: victim?.cardId,
    x,
    y,
    ruptureAt,
    seed: (x * 7.3 + y * 13.7 + (victim?.cardId ?? 3) * 1.9),
    end: ruptureAt + VENT_HOLD + CLOSE,
  };
}

// Hold the weakest monster on the trembling square until the chasm splits wide open.
registerStrikes("fissure", (events) => {
  const fault = faultOf(events, "");
  const strikes = new Map<number, Strike>();
  if (!fault || fault.victimId == null) return strikes;
  strikes.set(fault.victimId, { at: fault.ruptureAt });
  return strikes;
});

// --- 3D sub-components ---------------------------------------------------------------

function ChasmSurface({ fault, clock }: { fault: Fault; clock: { current: number } }) {
  const stoneTex = useColorTexture(STONE_URL);
  const group = useRef<Group>(null);
  const chasmMatRef = useRef<ShaderMaterial | null>(null);
  const rayA = useRef<Mesh>(null);
  const rayB = useRef<Mesh>(null);
  const ring = useRef<Mesh>(null);
  const shardRefs = useRef<(Mesh | null)[]>([]);
  const rayTex = useMemo(() => chasmRayTexture(), []);
  const fast = reducedMotion();

  const chasmMat = useMemo(
    () =>
      new ShaderMaterial({
        vertexShader: CHASM_VERT,
        fragmentShader: CHASM_FRAG,
        transparent: true,
        depthWrite: false,
        side: DoubleSide,
        uniforms: {
          uStone: { value: stoneTex },
          uSplit: { value: 0 },
          uFade: { value: 0 },
          uSeed: { value: fault.seed },
        },
      }),
    [stoneTex, fault.seed],
  );
  useEffect(() => {
    chasmMatRef.current = chasmMat;
    return () => {
      chasmMatRef.current = null;
      chasmMat.dispose();
    };
  }, [chasmMat]);

  const shards = useMemo(() => {
    const out: { angle: number; speed: number; height: number; spin: number; size: number; tint: string }[] = [];
    for (let i = 0; i < 8; i++) {
      const a = (i / 8) * Math.PI * 2 + 0.3;
      out.push({
        angle: a,
        speed: 0.35 + (i % 3) * 0.16,
        height: 0.55 + (i % 4) * 0.22,
        spin: (i % 2 ? 1 : -1) * (6 + i),
        size: 0.08 + (i % 3) * 0.035,
        tint: i % 2 === 0 ? "#ffb347" : "#c07aff",
      });
    }
    return out;
  }, []);

  useFrame(() => {
    const now = clock.current;
    const ct = now - CRACK;
    const on = ct >= 0 && now < fault.end;
    if (group.current) {
      group.current.visible = on;
      if (!on) return;

      // Ground tremor intensifies up to RUPTURE, then settles
      const quakeWindow = Math.max(0.05, fault.ruptureAt - CRACK);
      const buildK = clamp01(ct / quakeWindow);
      const afterRupture = Math.max(0, now - fault.ruptureAt);
      const shakeAmp = fast
        ? 0
        : now < fault.ruptureAt
          ? 0.042 * buildK
          : 0.05 * Math.max(0, 1 - afterRupture / 0.28);
      group.current.position.set(
        shakeAmp * Math.sin(now * 92),
        shakeAmp * Math.cos(now * 79),
        0,
      );

      // Fault split progression & final fade
      const split = now < fault.ruptureAt ? 0.42 * buildK : 0.42 + 0.58 * easeOut(clamp01(afterRupture / 0.18));
      const fadeOut = 1 - clamp01((afterRupture - VENT_HOLD) / CLOSE);
      if (chasmMatRef.current) {
        chasmMatRef.current.uniforms.uStone.value = stoneTex;
        chasmMatRef.current.uniforms.uSplit.value = split;
        chasmMatRef.current.uniforms.uFade.value = clamp01(ct / 0.1) * fadeOut;
      }

      // Upward magma & violet light rays erupting from the open fault
      const rayIn = now < fault.ruptureAt ? 0.2 * buildK : easeOut(clamp01(afterRupture / 0.16));
      const rayPulse = 0.84 + 0.16 * Math.sin(now * 22);
      for (const [idx, rMesh] of [rayA.current, rayB.current].entries()) {
        if (!rMesh) continue;
        rMesh.visible = ct >= 0.08;
        const h = 1.65 * (0.3 + 0.7 * rayIn);
        rMesh.position.z = h * 0.48;
        rMesh.scale.set(1.12, h, 1);
        (rMesh.material as MeshBasicMaterial).opacity = (idx === 0 ? 0.88 : 0.72) * rayIn * rayPulse * fadeOut;
      }

      if (ring.current) {
        const rk = clamp01(afterRupture / 0.48);
        ring.current.visible = afterRupture >= 0 && rk < 1;
        ring.current.scale.setScalar(0.36 + 1.65 * easeOut(rk));
        (ring.current.material as MeshBasicMaterial).opacity = 0.88 * (1 - rk);
      }

      // Glowing rock/magma shards thrown upward at rupture
      if (!fast) {
        shards.forEach((sh, i) => {
          const m = shardRefs.current[i];
          if (!m) return;
          const sk = clamp01(afterRupture / 0.65);
          const sOn = afterRupture >= 0 && sk < 1;
          m.visible = sOn;
          if (!sOn) return;
          const r = 0.12 + sk * sh.speed;
          const z = Math.sin(Math.PI * sk) * sh.height;
          m.position.set(Math.cos(sh.angle) * r, Math.sin(sh.angle) * r, 0.08 + z);
          m.rotation.set(afterRupture * sh.spin, afterRupture * sh.spin * 0.7, sh.angle);
          m.scale.setScalar(sh.size * (1 - sk * 0.6));
          (m.material as MeshBasicMaterial).opacity = 0.95 * (1 - sk);
        });
      }
    }
  });

  return (
    <group ref={group} visible={false}>
      {/* Fracturing stone slab & glowing chasm */}
      <mesh geometry={PLANE} material={chasmMat} scale={[1.28, 1.28, 1]} raycast={() => null} renderOrder={8} />

      {/* Seismic rupture ring */}
      <mesh ref={ring} geometry={QUAKE_RING} position={[0, 0, 0.03]} visible={false} raycast={() => null} renderOrder={10}>
        <meshBasicMaterial color="#ff9d42" transparent opacity={0} depthWrite={false} blending={AdditiveBlending} side={DoubleSide} toneMapped={false} />
      </mesh>

      {/* Crossed upward magma/violet chasm rays */}
      <mesh ref={rayA} geometry={PLANE} rotation={[Math.PI / 2, 0.42, 0]} visible={false} raycast={() => null} renderOrder={13}>
        <meshBasicMaterial map={rayTex} color="#ffcf87" transparent opacity={0} depthWrite={false} blending={AdditiveBlending} side={DoubleSide} toneMapped={false} />
      </mesh>
      <mesh ref={rayB} geometry={PLANE} rotation={[Math.PI / 2, 0.42 + Math.PI / 2, 0]} visible={false} raycast={() => null} renderOrder={13}>
        <meshBasicMaterial map={rayTex} color="#cf8aff" transparent opacity={0} depthWrite={false} blending={AdditiveBlending} side={DoubleSide} toneMapped={false} />
      </mesh>

      {/* Upward glowing stone/ember sparks */}
      {shards.map((sh, i) => (
        <mesh
          key={i}
          ref={(m) => { shardRefs.current[i] = m; }}
          geometry={PLANE}
          visible={false}
          raycast={() => null}
          renderOrder={14}
        >
          <meshBasicMaterial color={sh.tint} transparent opacity={0} depthWrite={false} blending={AdditiveBlending} side={DoubleSide} toneMapped={false} />
        </mesh>
      ))}
    </group>
  );
}

function FissureEffect({ fault, liftAt, onDone }: {
  fault: Fault; liftAt: (x: number, y: number) => number; onDone: () => void;
}) {
  const clock = useRef(0);
  const done = useRef(false);
  const soundPlayed = useRef(false);
  const sky = useRef<Mesh>(null);
  const lift = liftAt(fault.x, fault.y);

  useFrame((state, delta) => {
    if (done.current) return;
    clock.current += Math.min(delta, 0.05);
    const t = clock.current;

    if (!soundPlayed.current && t >= CRACK) {
      soundPlayed.current = true;
      playSfxAlone("fissure", 0.62);
    }

    if (sky.current) {
      const rt = t - fault.ruptureAt;
      const k = rt < 0 ? 0 : rt < 0.08 ? rt / 0.08 : Math.max(0, 1 - (rt - 0.08) / 0.65);
      (sky.current.material as MeshBasicMaterial).opacity = 0.14 * k;
    }

    if (t >= fault.end) {
      done.current = true;
      onDone();
      return;
    }
    state.invalidate();
  });

  return (
    <>
      <mesh ref={sky} geometry={PLANE} scale={[44, 44, 1]} position={[0, 0, 0.6]} raycast={() => null}>
        <meshBasicMaterial color="#b35cff" transparent opacity={0} depthWrite={false} blending={AdditiveBlending} toneMapped={false} />
      </mesh>
      <group position={[fault.x, fault.y, lift + 0.08]}>
        <Suspense fallback={null}>
          <ChasmSurface fault={fault} clock={clock} />
        </Suspense>
      </group>
    </>
  );
}

/** Seismic earth-crack and glowing magma/violet chasm beneath the weakest monster when Fissure resolves. */
export default function Fissure({ liftAt }: { liftAt: (x: number, y: number) => number }) {
  const [faults, setFaults] = useState<Fault[]>([]);
  const holds = useRef(new Map<string, () => void>());

  useEffect(() => {
    const live = holds.current;
    const stop = useGameStore.subscribe((state, previous) => {
      if (state.eventSeq === previous.eventSeq || !state.view) return;
      const fault = faultOf(state.lastEvents, `${state.eventSeq}`);
      if (!fault) return;
      live.set(fault.key, holdFlash());
      setFaults((current) => [...current, fault]);
    });
    return () => {
      stop();
      live.forEach((release) => release());
      live.clear();
    };
  }, []);

  const finish = (key: string) => {
    holds.current.get(key)?.();
    holds.current.delete(key);
    setFaults((current) => current.filter((f) => f.key !== key));
  };

  return (
    <>
      {faults.map((fault) => (
        <FissureEffect key={fault.key} fault={fault} liftAt={liftAt} onDone={() => finish(fault.key)} />
      ))}
    </>
  );
}
