import { Component, memo, Suspense, useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { useFrame, useThree, type ThreeEvent } from "@react-three/fiber";
import { useTexture } from "@react-three/drei";
import { AdditiveBlending, BufferAttribute, BufferGeometry, CanvasTexture, Group, LinearMipmapLinearFilter, Mesh, MeshBasicMaterial, PlaneGeometry, RepeatWrapping, SRGBColorSpace, Vector3, type Texture } from "three";
import YugiohCard, { WarmCardFont } from "./YugiohCard";
import { LeaderArt, LeaderPiece } from "./LeaderPiece";
import ShadowRealmEffect from "./ShadowRealm";
import MonsterEffectsHub from "./effects/MonsterEffects";
import SpellEffectsHub from "./effects/SpellEffects";
import TrapEffectsHub from "./effects/TrapEffects";
import SpellCastsEffect from "./SpellCasts";
import DestructionsEffect from "./Destructions";
import RitualRitesEffect from "./RitualRites";
import { useRitualStore } from "@/stores/ritualStore";
import LightningEffect from "./Lightning";
import FeatherDusterEffect from "./FeatherDuster";
import SwordsOfRevealingLightEffect from "./SwordsOfRevealingLight";
import HeavyStormEffect from "./HeavyStorm";
import WidespreadRuinEffect from "./WidespreadRuin";
import FissureEffect from "./Fissure";
import SpellbindingEffect from "./Spellbinding";
import MeteorsEffect from "./Meteors";
import DarkHoleEffect from "./DarkHole";
import MirrorForceEffect from "./MirrorForce";
import AttackSlashesEffect from "./AttackSlashes";
import ExodiaEffect from "./Exodia";
import LeaderStrikesEffect, { STRIKE_TRAVEL } from "./LeaderStrikes";
import Fireballs from "./Fireballs";
import { burnLanding } from "./fireballTiming";
import HealingLight from "./HealingLight";
import TypePurge from "./TypePurge";
import TrapJaws from "./TrapJaws";
import MindControl from "./MindControl";
import Revival from "./Revival";
import CardDraw from "./CardDraw";
import NegateBarrier from "./NegateBarrier";
import Dimensionhole from "./Dimensionhole";
import PowerSurge from "./PowerSurge";
import SpyMarks from "./SpyMarks";
import { useFusionStore } from "@/stores/fusionStore";
import { endShift, useStageStore, type TerrainShift } from "@/stores/stageStore";
import { ASSET_URL, SEAT_COLORS } from "@/const";
import { ROSE_EMBLEM } from "@/game/rose";
import { selectPerspective, useGameStore } from "@/stores/gameStore";
import { useUIStore } from "@/stores/uiStore";
import { useMenuStore } from "@/stores/menuStore";
import { useReplayStore } from "@/net/replay";
import { pointTile, selectionOf, useInteraction } from "@/game/interaction";
import type { GameView, Pos, Selection } from "@/net/protocol";
import { ease } from "@/game/motion";
import { playSfxAlone } from "@/game/sfx";
import { BOARD_ROTATION, displayRotation } from "@/game/orientation";
import { catalogCard, toRenderCard } from "@/game/catalog";
import { useArenaView } from "@/game/arenaDisplay";
import { FOREST_TREE_HEIGHT, LABYRINTH_WALL_HEIGHT, liftAt, MOUNTAIN_HEIGHT, TOON_BOOK_HEIGHT } from "@/game/terrain";

const TERRAINS = ["normal", "sogen", "forest", "wasteland", "mountain", "umi", "yami", "toon", "crush", "labyrinth"];
// The labyrinth, toon and forest squares are built in 3D from their own atlases (see labyrinthGeometry,
// toonGeometry, forestGeometry); their plain PNGs stay the flat pictures used in menus and the builder.
const BUILT_3D = ["labyrinth", "toon", "forest"];
const TERRAIN_URLS = Object.fromEntries(TERRAINS.map((name) => [name, `${ASSET_URL}/terrains/${BUILT_3D.includes(name) ? `${name}_3d` : name}.png`]));
const reducedMotion = () => typeof window !== "undefined" && window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
const EMBLEMS = Object.values(ROSE_EMBLEM);
// Fetched as soon as the board's code loads, so neither the leaders on the
// board nor the battle overlay's rose waits on them (the overlay's <img> reads
// the same cached file).
EMBLEMS.forEach((url) => useTexture.preload(url));

const GUARD_RETRIES = 4;
const GUARD_RETRY_MS = 1000; // doubled each time

/**
 * Keeps a card that fails to draw from taking the whole scene down with it.
 * Its textures never fail (they fall back, see game/cardTextures.ts), so this
 * is for anything else (the font, say): the card is tried again shortly,
 * rather than left missing for the rest of the duel.
 */
class CardGuard extends Component<{ children: ReactNode; }, { failed: boolean; }> {
  state = { failed: false };
  private retries = 0;
  private timer: ReturnType<typeof setTimeout> | null = null;
  static getDerivedStateFromError() { return { failed: true }; }
  componentDidCatch(error: unknown) {
    console.warn("card failed to draw", error);
    if (this.retries >= GUARD_RETRIES) return;
    this.timer = setTimeout(() => this.setState({ failed: false }), GUARD_RETRY_MS * 2 ** this.retries++);
  }
  componentWillUnmount() { if (this.timer) clearTimeout(this.timer); }
  render() { return this.state.failed ? null : this.props.children; }
}

// One geometry for every flat square on the board.
const SQUARE = new PlaneGeometry(1, 1);

// The mountain is drawn in relief: its artwork doubles as a height map
// (brighter is higher). Vertices per side of the mesh, shared by every mountain square.
const RELIEF_SEGMENTS = 64;
// Where the light comes from when shading the slopes (upper left, toward the viewer).
const RELIEF_LIGHT = new Vector3(-0.45, 0.55, 0.7).normalize();

/**
 * Builds the mountain's mesh from its picture: each vertex rises with the
 * brightness under it, and sinks back to the board at the edges so the
 * square meets its neighbours without a gap. Slopes are shaded into vertex
 * colours, so the material can stay unlit like the rest of the board.
 */
function reliefGeometry(image: CanvasImageSource): PlaneGeometry {
  const n = RELIEF_SEGMENTS + 1;
  const geometry = new PlaneGeometry(1, 1, RELIEF_SEGMENTS, RELIEF_SEGMENTS);
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = n;
  const ctx = canvas.getContext("2d", { willReadFrequently: true });
  if (!ctx) return geometry;
  // Drawing it this small also smooths the paint strokes out of the heights.
  ctx.imageSmoothingQuality = "high";
  let pixels: Uint8ClampedArray;
  try {
    ctx.drawImage(image, 0, 0, n, n);
    pixels = ctx.getImageData(0, 0, n, n).data;
  } catch {
    return geometry; // an image the page may not read (no CORS): stay flat
  }

  const brightness = new Float32Array(n * n);
  let min = Infinity, max = -Infinity;
  for (let i = 0; i < n * n; i++) {
    const v = 0.2126 * pixels[i * 4] + 0.7152 * pixels[i * 4 + 1] + 0.0722 * pixels[i * 4 + 2];
    brightness[i] = v;
    min = Math.min(min, v);
    max = Math.max(max, v);
  }

  // PlaneGeometry lays its vertices out row by row from the top, like the image.
  const position = geometry.attributes.position;
  const edge = (t: number) => {
    const d = Math.min(t, 1 - t) / 0.12; // the outer 12% eases down to the board
    return d >= 1 ? 1 : d * d * (3 - 2 * d);
  };
  for (let row = 0; row < n; row++) {
    for (let col = 0; col < n; col++) {
      const i = row * n + col;
      const h = (brightness[i] - min) / Math.max(1, max - min);
      position.setZ(i, h * MOUNTAIN_HEIGHT * edge(col / (n - 1)) * edge(row / (n - 1)));
    }
  }
  geometry.computeVertexNormals();
  geometry.computeBoundingSphere();

  const normals = geometry.attributes.normal;
  const colors = new Float32Array(n * n * 3);
  const normal = new Vector3();
  for (let i = 0; i < n * n; i++) {
    normal.fromBufferAttribute(normals, i);
    const shade = Math.min(1.15, 0.55 + 0.6 * Math.max(0, normal.dot(RELIEF_LIGHT)));
    colors[i * 3] = colors[i * 3 + 1] = colors[i * 3 + 2] = shade;
  }
  geometry.setAttribute("color", new BufferAttribute(colors, 3));
  return geometry;
}

/**
 * Collects the faces of a small solid built by hand (a terrain's 3D props).
 * Each face is shaded by how it turns toward RELIEF_LIGHT, baked into vertex
 * colours so the material can stay unlit like the rest of the board.
 */
class Solid {
  private positions: number[] = [];
  private uvs: number[] = [];
  private colors: number[] = [];
  private normal = new Vector3();
  private ab = new Vector3();
  private ac = new Vector3();

  /** A quad with corners in counter-clockwise order seen from outside; lit=false keeps it at full brightness. */
  quad(corners: number[][], uv: number[][], lit = true) {
    let shade = 1;
    if (lit) {
      const [a, b, c] = corners;
      this.ab.set(b[0] - a[0], b[1] - a[1], b[2] - a[2]);
      this.ac.set(c[0] - a[0], c[1] - a[1], c[2] - a[2]);
      this.normal.crossVectors(this.ab, this.ac).normalize();
      shade = Math.min(1.15, 0.55 + 0.6 * Math.max(0, this.normal.dot(RELIEF_LIGHT)));
    }
    for (const i of [0, 1, 2, 0, 2, 3]) {
      this.positions.push(...corners[i]);
      this.uvs.push(...uv[i]);
      this.colors.push(shade, shade, shade);
    }
  }

  /** The square's ground, filling the atlas rectangle u0..u1, v0..v1. */
  floor(u0: number, v0: number, u1: number, v1: number) {
    this.quad([[-0.5, -0.5, 0], [0.5, -0.5, 0], [0.5, 0.5, 0], [-0.5, 0.5, 0]], [[u0, v0], [u1, v0], [u1, v1], [u0, v1]], false);
  }

  build(): BufferGeometry {
    const geometry = new BufferGeometry();
    geometry.setAttribute("position", new BufferAttribute(new Float32Array(this.positions), 3));
    geometry.setAttribute("uv", new BufferAttribute(new Float32Array(this.uvs), 2));
    geometry.setAttribute("color", new BufferAttribute(new Float32Array(this.colors), 3));
    geometry.computeVertexNormals();
    geometry.computeBoundingSphere();
    return geometry;
  }
}

// The labyrinth square: a walled ring around the emblem, with a wall running
// from the middle of each side out to the edge, so neighbouring labyrinth
// squares join into one maze. Half-width of the ring, and wall thickness.
const LABYRINTH_RING = 0.3;
const LABYRINTH_WALL = 0.07;

/**
 * Builds the labyrinth's mesh. Its texture (labyrinth_3d.png) is an atlas:
 * the left half is the floor seen from above, the right half the wall stone.
 */
function labyrinthGeometry(): BufferGeometry {
  const solid = new Solid();
  const h = LABYRINTH_WALL_HEIGHT;
  // Inset from the seam so mipmapping never bleeds one half into the other.
  const wallU = (t: number) => 0.505 + 0.49 * (t + 0.5);
  // Sides show a band of brick about as tall as the wall would be at this scale.
  const wallV = (z: number) => 0.3 + (z / h) * 0.25;

  solid.floor(0.005, 0, 0.495, 1);

  // One wall block from (x0, y0) to (x1, y1): its top and four sides.
  const block = (x0: number, y0: number, x1: number, y1: number) => {
    // Top, textured as if the stone were seen from above, continuous across blocks.
    solid.quad([[x0, y0, h], [x1, y0, h], [x1, y1, h], [x0, y1, h]],
      [[wallU(x0), y0 + 0.5], [wallU(x1), y0 + 0.5], [wallU(x1), y1 + 0.5], [wallU(x0), y1 + 0.5]]);
    // Sides, with the brick courses running along the wall.
    solid.quad([[x0, y0, 0], [x1, y0, 0], [x1, y0, h], [x0, y0, h]], [[wallU(x0), wallV(0)], [wallU(x1), wallV(0)], [wallU(x1), wallV(h)], [wallU(x0), wallV(h)]]); // -y
    solid.quad([[x1, y1, 0], [x0, y1, 0], [x0, y1, h], [x1, y1, h]], [[wallU(x1), wallV(0)], [wallU(x0), wallV(0)], [wallU(x0), wallV(h)], [wallU(x1), wallV(h)]]); // +y
    solid.quad([[x1, y0, 0], [x1, y1, 0], [x1, y1, h], [x1, y0, h]], [[wallU(y0), wallV(0)], [wallU(y1), wallV(0)], [wallU(y1), wallV(h)], [wallU(y0), wallV(h)]]); // +x
    solid.quad([[x0, y1, 0], [x0, y0, 0], [x0, y0, h], [x0, y1, h]], [[wallU(y1), wallV(0)], [wallU(y0), wallV(0)], [wallU(y0), wallV(h)], [wallU(y1), wallV(h)]]); // -x
  };

  const r = LABYRINTH_RING, t = LABYRINTH_WALL, s = t / 2;
  // The ring.
  block(-r, r - t, r, r);
  block(-r, -r, r, -r + t);
  block(-r, -r + t, -r + t, r - t);
  block(r - t, -r + t, r, r - t);
  // The spurs out to the middle of each edge.
  block(-s, r, s, 0.5);
  block(-s, -0.5, s, -r);
  block(r, -s, 0.5, s);
  block(-0.5, -s, -r, s);
  return solid.build();
}

// The toon square: an open Toon World book lying on a rainbow floor.
// Half-size of the page spread (the two pages together are square), how far
// the cover reaches past the pages, and the cover's thickness.
const BOOK_HALF = 0.32;
const BOOK_COVER_LIP = 0.025;
const BOOK_COVER = 0.014;
// Strips across each page, for the curve from the spine to the outer edge.
const BOOK_STRIPS = 8;

/** Height of the page surface at t (0 at the spine, 1 at the outer edge): it dips into the gutter and levels out. */
function pageHeight(t: number): number {
  return BOOK_COVER + 0.022 + (TOON_BOOK_HEIGHT - BOOK_COVER - 0.022) * Math.sin(Math.min(1, t * 1.6) * Math.PI / 2);
}

/**
 * Builds the toon mesh. Its texture (toon_3d.png, the old Toon World sprite)
 * is an atlas: the left half holds the two pages, the top right quarter the
 * page block seen end-on, the band under it the page edges, and the bottom
 * right the purple cover beside the rainbow floor.
 */
function toonGeometry(): BufferGeometry {
  const solid = new Solid();
  const w = BOOK_HALF, c = BOOK_COVER, top = TOON_BOOK_HEIGHT;

  // The rainbow floor (bottom right eighth of the atlas), inset from its edges.
  solid.floor(0.755, 0.01, 0.995, 0.49);

  // The cover: a thin purple slab a little larger than the pages. Its whole
  // surface samples one plain patch of the cover art, so it reads as cloth.
  const coverUV = [[0.505, 0.15], [0.53, 0.15], [0.53, 0.35], [0.505, 0.35]];
  const k = w + BOOK_COVER_LIP;
  solid.quad([[-k, -k, c], [k, -k, c], [k, k, c], [-k, k, c]], coverUV);
  solid.quad([[-k, -k, 0], [k, -k, 0], [k, -k, c], [-k, -k, c]], coverUV);
  solid.quad([[k, k, 0], [-k, k, 0], [-k, k, c], [k, k, c]], coverUV);
  solid.quad([[k, -k, 0], [k, k, 0], [k, k, c], [k, -k, c]], coverUV);
  solid.quad([[-k, k, 0], [-k, -k, 0], [-k, -k, c], [-k, k, c]], coverUV);

  // Page edges seen end-on (top right quarter), and from the side (the band below).
  const endU = (x: number) => 0.505 + 0.49 * ((x + w) / (2 * w));
  const endV = (z: number) => 0.8 + 0.17 * ((z - c) / (top - c));
  const edgeU = (y: number) => 0.505 + 0.49 * ((y + w) / (2 * w));
  const edgeV = (z: number) => 0.52 + 0.21 * ((z - c) / (top - c));

  // Each page curves from the spine (x = 0) to its outer edge, strip by strip.
  for (const side of [-1, 1]) {
    for (let i = 0; i < BOOK_STRIPS; i++) {
      const t0 = i / BOOK_STRIPS, t1 = (i + 1) / BOOK_STRIPS;
      // Keep x0 < x1 so every face below winds the same way on both pages.
      const [ta, tb] = side < 0 ? [t1, t0] : [t0, t1];
      const xa = side * ta * w, xb = side * tb * w;
      const za = pageHeight(ta), zb = pageHeight(tb);
      // The page itself: the left page is the atlas's first quarter, the right page the second.
      const pageU = (x: number) => 0.005 + 0.49 * ((x + w) / (2 * w));
      solid.quad([[xa, -w, za], [xb, -w, zb], [xb, w, zb], [xa, w, za]],
        [[pageU(xa), 0], [pageU(xb), 0], [pageU(xb), 1], [pageU(xa), 1]]);
      // The page block's ends, near (-y) and far (+y), following the curve.
      solid.quad([[xa, -w, c], [xb, -w, c], [xb, -w, zb], [xa, -w, za]],
        [[endU(xa), endV(c)], [endU(xb), endV(c)], [endU(xb), endV(zb)], [endU(xa), endV(za)]]);
      solid.quad([[xb, w, c], [xa, w, c], [xa, w, za], [xb, w, zb]],
        [[endU(xb), endV(c)], [endU(xa), endV(c)], [endU(xa), endV(za)], [endU(xb), endV(zb)]]);
    }
    // The outer edge of the page block.
    const x = side * w, z = pageHeight(1);
    const outer = side > 0
      ? [[x, -w, c], [x, w, c], [x, w, z], [x, -w, z]]
      : [[x, w, c], [x, -w, c], [x, -w, z], [x, w, z]];
    solid.quad(outer, outer.map(([, y, zz]) => [edgeU(y), edgeV(zz)]));
  }
  return solid.build();
}

// The forest square: a few small pines around the edge of a mossy floor,
// leaving the middle clear for a card. Sides of each cone.
const PINE_SEGMENTS = 8;
// Each pine: position, and how big it is next to the others.
const PINES = [
  { x: -0.34, y: 0.33, size: 1 },
  { x: 0.35, y: 0.3, size: 0.85 },
  { x: 0.33, y: -0.35, size: 1.05 },
  { x: -0.31, y: -0.33, size: 0.8 },
];

/**
 * Builds the forest mesh. Its texture (forest_3d.png) is an atlas: the left
 * half is the forest floor, the top right quarter holds two cone wraps side
 * by side, the needles and then the bark, each a triangle whose top-left
 * corner is the cone's tip and whose bottom edge runs around its base.
 */
function forestGeometry(): BufferGeometry {
  const solid = new Solid();
  solid.floor(0.005, 0, 0.495, 1);

  // A cone standing at (x, y) from z0 to its tip, wrapped with one triangle of the atlas.
  type Wrap = { tip: number[]; u0: number; u1: number; v: number; };
  const needles: Wrap = { tip: [0.525, 0.99], u0: 0.505, u1: 0.68, v: 0.515 };
  const bark: Wrap = { tip: [0.76, 0.99], u0: 0.755, u1: 0.98, v: 0.515 };
  const cone = (x: number, y: number, z0: number, radius: number, tip: number, wrap: Wrap, turn: number) => {
    for (let i = 0; i < PINE_SEGMENTS; i++) {
      const a0 = turn + (i / PINE_SEGMENTS) * Math.PI * 2;
      const a1 = turn + ((i + 1) / PINE_SEGMENTS) * Math.PI * 2;
      const u = (t: number) => wrap.u0 + (wrap.u1 - wrap.u0) * t;
      const apex = [x, y, tip];
      solid.quad(
        [[x + radius * Math.cos(a0), y + radius * Math.sin(a0), z0], [x + radius * Math.cos(a1), y + radius * Math.sin(a1), z0], apex, apex],
        [[u(i / PINE_SEGMENTS), wrap.v], [u((i + 1) / PINE_SEGMENTS), wrap.v], wrap.tip, wrap.tip],
      );
    }
  };

  for (const [n, { x, y, size }] of PINES.entries()) {
    const turn = n * 0.7; // so the seams and facets do not all line up
    cone(x, y, 0, 0.03 * size, FOREST_TREE_HEIGHT * 0.45 * size, bark, turn);
    // Two tiers of needles, the upper one narrower.
    cone(x, y, FOREST_TREE_HEIGHT * 0.18 * size, 0.12 * size, FOREST_TREE_HEIGHT * 0.72 * size, needles, turn);
    cone(x, y, FOREST_TREE_HEIGHT * 0.5 * size, 0.085 * size, FOREST_TREE_HEIGHT * size, needles, turn + 0.4);
  }
  return solid.build();
}

// One mesh each, shared by every square of that terrain.
const LABYRINTH = labyrinthGeometry();
const TOON = toonGeometry();
const FOREST = forestGeometry();

// On a touchscreen one finger pans the board, and a pan that ends on the square
// it began on still arrives as a click. Anything that travelled is a drag, not a tap.
const TAP_SLOP_PX = 10;

/** Clicks and taps on a square, ignoring drags. */
function onTap(x: number, y: number) {
  return (e: ThreeEvent<MouseEvent>) => {
    e.stopPropagation();
    if (e.delta > TAP_SLOP_PX) return;
    pointTile(x, y);
  };
}

// Each seat sees the board turned so its own edge is at the bottom of the
// screen, and its cards face it.
const CARD_FACING = [0, Math.PI, Math.PI / 2, -Math.PI / 2];
const facingFor = (owner: number) => CARD_FACING[owner] ?? 0;

// The effects re-render only when their props change: GameBoard re-renders on
// every server state, and they follow the store themselves.
const SpellCasts = memo(SpellCastsEffect);
const Destructions = memo(DestructionsEffect);
const RitualRites = memo(RitualRitesEffect);
const Lightning = memo(LightningEffect);
const FeatherDuster = memo(FeatherDusterEffect);
const SwordsOfRevealingLight = memo(SwordsOfRevealingLightEffect);
const HeavyStorm = memo(HeavyStormEffect);
const WidespreadRuin = memo(WidespreadRuinEffect);
const Fissure = memo(FissureEffect);
const Spellbinding = memo(SpellbindingEffect);
const Meteors = memo(MeteorsEffect);
const DarkHole = memo(DarkHoleEffect);
const MirrorForce = memo(MirrorForceEffect);
const AttackSlashes = memo(AttackSlashesEffect);
const Exodia = memo(ExodiaEffect);
const LeaderStrikes = memo(LeaderStrikesEffect);
const ShadowRealm = memo(ShadowRealmEffect);
const MonsterEffects = memo(MonsterEffectsHub);
const SpellEffects = memo(SpellEffectsHub);
const TrapEffects = memo(TrapEffectsHub);

/**
 * A tap on a board card: the square it stands on, looked up when tapped. One
 * function for every card, so the memoised cards are not re-rendered for a new one each time.
 */
function selectCard(cardId: number) {
  const card = useGameStore.getState().view?.cards.find((c) => c.id === cardId);
  if (card) pointTile(card.x, card.y);
}

// The board rests on a slab of wooden planks. How far it reaches past the
// squares on each side, how thick it is, and how much of the board one copy
// of the wood texture covers (it holds four planks).
const TABLE_BORDER = 0.4;
const TABLE_THICKNESS = 0.3;
const WOOD_SPAN = 2.5;
// The slab's top sits just under the squares, and a dark plate between them
// keeps the hairline gaps between squares reading as a grid.
const TABLE_TOP = -0.02;
const GRID_PLATE = -0.01;

/**
 * Paints planks of wood onto a canvas: a shade per plank, wavy grain, the odd
 * knot, butt joints and seams. Grain waves complete whole cycles across the
 * canvas, so the texture tiles without a visible edge.
 */
function woodTexture(): CanvasTexture {
  const size = 512, planks = 4, ph = size / planks;
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = size;
  const ctx = canvas.getContext("2d");
  const texture = new CanvasTexture(canvas);
  if (!ctx) return texture;
  // Seeded, so the table looks the same on every load.
  let seed = 20240607;
  const rand = () => (seed = (seed * 16807) % 2147483647) / 2147483647;

  for (let p = 0; p < planks; p++) {
    const y0 = p * ph;
    const light = 30 + rand() * 12;
    ctx.save();
    ctx.beginPath();
    ctx.rect(0, y0, size, ph);
    ctx.clip();
    ctx.fillStyle = `hsl(${24 + rand() * 8}, 48%, ${light}%)`;
    ctx.fillRect(0, y0, size, ph);

    for (let g = 0; g < 45; g++) {
      const gy = y0 + rand() * ph;
      const amp = 0.5 + rand() * 3;
      const freq = ((1 + Math.floor(rand() * 3)) * 2 * Math.PI) / size;
      const phase = rand() * Math.PI * 2;
      ctx.strokeStyle = `hsla(22, 55%, ${light - 8 - rand() * 12}%, ${0.15 + rand() * 0.35})`;
      ctx.lineWidth = 0.5 + rand() * 1.5;
      ctx.beginPath();
      for (let x = 0; x <= size; x += 8) {
        const y = gy + amp * Math.sin(x * freq + phase);
        if (x === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
      }
      ctx.stroke();
    }

    if (rand() < 0.6) {
      const kx = 48 + rand() * (size - 96), ky = y0 + ph * (0.3 + rand() * 0.4);
      for (let r = 5; r >= 1; r--) {
        ctx.strokeStyle = `hsla(20, 55%, ${light - 14}%, 0.5)`;
        ctx.lineWidth = 1.2;
        ctx.beginPath();
        ctx.ellipse(kx, ky, 4 + r * 5, 2 + r * 1.6, 0, 0, Math.PI * 2);
        ctx.stroke();
      }
      ctx.fillStyle = `hsl(18, 50%, ${light - 20}%)`;
      ctx.beginPath();
      ctx.ellipse(kx, ky, 4, 2, 0, 0, Math.PI * 2);
      ctx.fill();
    }

    // Where two lengths of this plank butt together.
    const joint = rand() * size;
    ctx.fillStyle = "rgba(25, 12, 5, 0.75)";
    ctx.fillRect(joint, y0, 2, ph);
    ctx.restore();

    // The seam with the plank above: a dark groove and a lit lip.
    ctx.fillStyle = "rgba(20, 10, 4, 0.85)";
    ctx.fillRect(0, y0, size, 3);
    ctx.fillStyle = "rgba(255, 220, 170, 0.12)";
    ctx.fillRect(0, y0 + 3, size, 1);
  }

  texture.wrapS = texture.wrapT = RepeatWrapping;
  texture.colorSpace = SRGBColorSpace;
  texture.anisotropy = 4; // the camera looks at the table at a slant
  return texture;
}

/** The slab: its top, and the four sides with the grain running along each edge. */
function tableGeometry(size: number): BufferGeometry {
  const solid = new Solid();
  const e = size / 2 + TABLE_BORDER;
  const top = TABLE_TOP, bottom = TABLE_TOP - TABLE_THICKNESS;
  const u = (t: number) => t / WOOD_SPAN;
  // A side shows a band of one plank, as if looking at its end grain from the side.
  const v = (z: number) => 0.03 + ((z - bottom) / TABLE_THICKNESS) * 0.18;
  solid.quad([[-e, -e, top], [e, -e, top], [e, e, top], [-e, e, top]],
    [[u(-e), u(-e)], [u(e), u(-e)], [u(e), u(e)], [u(-e), u(e)]], false);
  solid.quad([[-e, -e, bottom], [e, -e, bottom], [e, -e, top], [-e, -e, top]], [[u(-e), v(bottom)], [u(e), v(bottom)], [u(e), v(top)], [u(-e), v(top)]]);
  solid.quad([[e, e, bottom], [-e, e, bottom], [-e, e, top], [e, e, top]], [[u(e), v(bottom)], [u(-e), v(bottom)], [u(-e), v(top)], [u(e), v(top)]]);
  solid.quad([[e, -e, bottom], [e, e, bottom], [e, e, top], [e, -e, top]], [[u(-e), v(bottom)], [u(e), v(bottom)], [u(e), v(top)], [u(-e), v(top)]]);
  solid.quad([[-e, e, bottom], [-e, -e, bottom], [-e, -e, top], [-e, e, top]], [[u(e), v(bottom)], [u(-e), v(bottom)], [u(-e), v(top)], [u(e), v(top)]]);
  return solid.build();
}

/** The wooden table under the board. Rebuilt only when the board's size changes. */
const Table = memo(function Table({ size }: { size: number; }) {
  const texture = useMemo(() => woodTexture(), []);
  const material = useMemo(() => new MeshBasicMaterial({ map: texture, toneMapped: false, vertexColors: true }), [texture]);
  const geometry = useMemo(() => tableGeometry(size), [size]);
  useEffect(() => () => { texture.dispose(); material.dispose(); }, [texture, material]);
  useEffect(() => () => geometry.dispose(), [geometry]);
  return (
    <>
      {/* Drawn before everything else, so squares dropping through the board (TerrainShiftEffect) show over them. */}
      <mesh geometry={geometry} material={material} raycast={() => null} renderOrder={-3} />
      <mesh position={[0, 0, GRID_PLATE]} scale={size} geometry={SQUARE} raycast={() => null} renderOrder={-3}>
        <meshBasicMaterial color="#120a05" />
      </mesh>
    </>
  );
});

/** The terrain squares. Re-renders only when the terrain itself changes. */
const Tiles = memo(function Tiles({ layout, size }: { layout: string; size: number; }) {
  const textures = useTexture(TERRAIN_URLS) as Record<string, Texture>;
  // One material per terrain, shared by every square of it, instead of one per square.
  // Terrain is flat artwork, so it is drawn exactly as painted: the PNGs are
  // sRGB (left unset, three treats them as linear and lightens them), the
  // material is unlit (the scene's strong ambient light overexposed it), and
  // tone mapping is off (ACES desaturates).
  const materials = useMemo(() => {
    const out: Record<string, MeshBasicMaterial> = {};
    for (const [name, texture] of Object.entries(textures)) {
      texture.minFilter = LinearMipmapLinearFilter;
      texture.colorSpace = SRGBColorSpace;
      texture.needsUpdate = true;
      // The mountain's slopes are shaded through vertex colours (see reliefGeometry).
      out[name] = new MeshBasicMaterial({ map: texture, toneMapped: false, vertexColors: name === "mountain" || BUILT_3D.includes(name) });
    }
    return out;
  }, [textures]);
  useEffect(() => () => Object.values(materials).forEach((material) => material.dispose()), [materials]);
  const relief = useMemo(() => (textures.mountain?.image ? reliefGeometry(textures.mountain.image as CanvasImageSource) : SQUARE), [textures]);
  useEffect(() => () => { if (relief !== SQUARE) relief.dispose(); }, [relief]);
  const half = Math.floor(size / 2);
  const tiles = useMemo(() => layout.split(","), [layout]);
  // Squares a field spell is reshaping are drawn by the shift until it has played.
  const shift = useStageStore((s) => s.shift);
  const shifting = useMemo(() => new Set(shift?.squares.map((sq) => sq.index)), [shift]);
  const geometryOf = useCallback((terrain: string) => tileGeometry(terrain, relief), [relief]);

  return (
    <>
      {tiles.map((terrain, index) => {
        if (shifting.has(index)) return null;
        const x = (index % size) - half;
        const y = Math.floor(index / size) - half;
        return (
          // A hairline gap between squares keeps the grid readable on uniform ground.
          <mesh key={index} geometry={geometryOf(terrain)} material={materials[terrain] ?? materials.normal} scale={0.985} position={[x, y, 0]} onClick={onTap(x, y)} />
        );
      })}
      {shift && <TerrainShiftEffect key={shift.key} shift={shift} materials={materials} geometryOf={geometryOf} />}
    </>
  );
});

const tileGeometry = (terrain: string, relief: BufferGeometry) =>
  terrain === "mountain" ? relief : terrain === "labyrinth" ? LABYRINTH : terrain === "toon" ? TOON : terrain === "forest" ? FOREST : SQUARE;

// A field spell reshaping the ground, timed to alterTerrain.wav (2.03s),
// which plays from the shift's own clock as it starts: it builds for 0.2s
// as the first square starts to fall, rumbles while the squares go from the
// spell's square outwards, each dropping through the board then its new
// terrain rising up out of it, and the last has settled by 1.75s, as the
// rumble dies away. The shift ends with the sound.
const SHIFT_SOUND = 2.03;
const SHIFT_START = 0.2;
const SHIFT_SETTLED = 1.75;
// One square, before it is stretched to fill the time a lone square has.
const SQUARE_FALL = 0.5;
const SQUARE_RISE_AFTER = 0.3; // after its old square starts to fall
const SQUARE_RISE = 0.55;
const SHIFT_DEPTH = 1.1;
const PIT = new MeshBasicMaterial({ color: "#000000", depthTest: false, depthWrite: false, toneMapped: false });
const clamp01 = (t: number) => Math.min(1, Math.max(0, t));
/** Overshoots a little and settles. */
const easeOutBack = (k: number) => 1 + 2.2 * Math.pow(k - 1, 3) + 1.2 * Math.pow(k - 1, 2);

/**
 * The squares a field spell reshapes: each old square drops down through the
 * board into the dark, tumbling a little, and the new terrain rises up out of
 * the hole and settles into place. Below the board's surface they are drawn
 * through it (depth test off, drawn just after the table), so the squares
 * around a hole hide all but what shows through it.
 */
function TerrainShiftEffect({ shift, materials, geometryOf }: {
  shift: TerrainShift; materials: Record<string, MeshBasicMaterial>; geometryOf: (terrain: string) => BufferGeometry;
}) {
  const clock = useRef(0);
  const done = useRef(false);
  const olds = useRef<(Mesh | null)[]>([]);
  const news = useRef<(Mesh | null)[]>([]);
  const pits = useRef<(Mesh | null)[]>([]);
  // Their own materials, darkened as they go down.
  const own = useMemo(() => shift.squares.map((sq) => ({
    from: (materials[sq.from] ?? materials.normal).clone(),
    to: (materials[sq.to] ?? materials.normal).clone(),
  })), [shift, materials]);
  useEffect(() => () => own.forEach((m) => { m.from.dispose(); m.to.dispose(); }), [own]);
  // Fitted to the sound: the squares furthest out settle as it dies away.
  const timing = useMemo(() => {
    const distance = shift.squares.map((sq) => Math.abs(sq.x - shift.x) + Math.abs(sq.y - shift.y));
    const span = Math.max(...distance);
    const window = SHIFT_SETTLED - SHIFT_START;
    const one = SQUARE_RISE_AFTER + SQUARE_RISE;
    // A lone square (or a ring all as far out) takes the whole time itself.
    const stretch = span > 0 ? 1 : window / one;
    const spread = span > 0 ? (window - one) / span : 0;
    return {
      delays: distance.map((d) => SHIFT_START + spread * d),
      fall: SQUARE_FALL * stretch, riseAfter: SQUARE_RISE_AFTER * stretch, rise: SQUARE_RISE * stretch,
    };
  }, [shift]);
  const { delays } = timing;
  const heard = useRef(false);

  useFrame((state, delta) => {
    if (done.current) return;
    // The sound starts on the shift's first frame, so the two cannot drift apart.
    if (!heard.current) { heard.current = true; playSfxAlone("terrain"); }
    clock.current += Math.min(delta, 0.05);
    shift.squares.forEach((_, i) => {
      const d = clock.current - delays[i];
      const old = olds.current[i];
      if (old) {
        const k = clamp01(d / timing.fall);
        const fall = k * k;
        old.visible = k < 1;
        old.position.z = -SHIFT_DEPTH * fall;
        old.rotation.x = 0.35 * fall * (i % 2 ? 1 : -1);
        old.rotation.y = 0.25 * fall * ((i >> 1) % 2 ? 1 : -1);
        own[i].from.color.setScalar(1 - 0.85 * k);
        own[i].from.depthTest = old.position.z > -0.015;
      }
      const rising = news.current[i];
      const k = clamp01((d - timing.riseAfter) / timing.rise);
      if (rising) {
        rising.visible = d >= timing.riseAfter;
        rising.position.z = -SHIFT_DEPTH * (1 - easeOutBack(k));
        own[i].to.color.setScalar(0.2 + 0.8 * clamp01(k * 1.4));
        own[i].to.depthTest = rising.position.z > -0.015;
      }
      const pit = pits.current[i];
      if (pit) pit.visible = d > 0 && k < 0.75;
    });
    if (clock.current >= SHIFT_SOUND) { done.current = true; endShift(shift.key); return; }
    state.invalidate(); // the board renders on demand: keep frames coming
  });

  return (
    <>
      {shift.squares.map((sq, i) => (
        <group key={sq.index} position={[sq.x, sq.y, 0]}>
          <mesh ref={(m) => { pits.current[i] = m; }} geometry={SQUARE} material={PIT} scale={0.985} position={[0, 0, -0.015]} renderOrder={-2} visible={false} raycast={() => null} />
          <mesh ref={(m) => { olds.current[i] = m; }} geometry={geometryOf(sq.from)} material={own[i].from} scale={0.985} renderOrder={-1} raycast={() => null} />
          <mesh ref={(m) => { news.current[i] = m; }} geometry={geometryOf(sq.to)} material={own[i].to} scale={0.985} renderOrder={-1} visible={false} onClick={onTap(sq.x, sq.y)} />
        </group>
      ))}
    </>
  );
}

/** Colour of the halo around the turn player's pieces. */
const READY_COLOR = "#ffb300";
/** How far the halo spreads, in squares: a little past the square's edge. */
const HALO_SIZE = 1.3;

/**
 * The halo's glow: a soft square ring, faint in the middle (under the card), bright
 * around where the card's edges are, and fading out past the square. Painted
 * once on a canvas and shared by every halo.
 */
let haloTexture: CanvasTexture | null = null;
function halo(): CanvasTexture {
  if (haloTexture) return haloTexture;
  const size = 256;
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = size;
  const ctx = canvas.getContext("2d");
  if (ctx) {
    // A square glow: the same amber stops as before, laid out by distance to
    // the square's edge rather than to its centre. A high p-norm squares it
    // off while keeping the corners a touch soft.
    const stops: [number, number, number, number, number][] = [
      [0, 255, 170, 0, 0.35],
      [0.3, 255, 170, 0, 0.6],
      [0.45, 255, 150, 0, 1],
      [0.65, 255, 120, 0, 0.55],
      [1, 255, 90, 0, 0],
    ];
    const P = 8;
    const image = ctx.createImageData(size, size);
    const c = size / 2;
    for (let y = 0; y < size; y++) {
      for (let x = 0; x < size; x++) {
        const dx = Math.abs(x + 0.5 - c) / c, dy = Math.abs(y + 0.5 - c) / c;
        const d = Math.min(1, (dx ** P + dy ** P) ** (1 / P));
        let i = 1;
        while (i < stops.length - 1 && d > stops[i][0]) i++;
        const [t0, r0, g0, b0, a0] = stops[i - 1], [t1, r1, g1, b1, a1] = stops[i];
        const t = (d - t0) / (t1 - t0);
        const o = (y * size + x) * 4;
        image.data[o] = r0 + (r1 - r0) * t;
        image.data[o + 1] = g0 + (g1 - g0) * t;
        image.data[o + 2] = b0 + (b1 - b0) * t;
        image.data[o + 3] = 255 * (a0 + (a1 - a0) * t);
      }
    }
    ctx.putImageData(image, 0, 0);
  }
  haloTexture = new CanvasTexture(canvas);
  haloTexture.colorSpace = SRGBColorSpace;
  return haloTexture;
}

/**
 * One of the turn player's pieces, acted or not: a soft golden halo glowing
 * on its square, so whose turn it is shows on the board. It is still, not animated, so the board keeps rendering only when
 * something changes.
 */
function ReadyFrame({ p, z }: { p: Pos; z: number; }) {
  return (
    <mesh geometry={SQUARE} position={[p.x, p.y, z]} scale={[HALO_SIZE, HALO_SIZE, 1]} raycast={() => null} renderOrder={1}>
      <meshBasicMaterial map={halo()} color={READY_COLOR} transparent depthWrite={false} blending={AdditiveBlending} toneMapped={false} />
    </mesh>
  );
}

function Square({ p, color, opacity, z = 0.05 }: { p: Pos; color: string; opacity: number; z?: number; }) {
  return (
    <mesh geometry={SQUARE} position={[p.x, p.y, z]} raycast={() => null}>
      <meshBasicMaterial color={color} transparent opacity={opacity} depthWrite={false} />
    </mesh>
  );
}

/**
 * The lit squares for a selection, as seen by the team of the seat that made
 * it: blue for a summon, red where a move attacks, green where it merges two
 * of the team's cards, orange where the leader would eat one of its own.
 */
function SelectionSquares({ view, seat, sel }: { view: GameView; seat: number; sel: Selection; }) {
  const team = view.seats[seat]?.team;
  const summoning = sel.kind === "place" || sel.kind === "hand";
  return (
    <>
      {sel.targets.map((p) => {
        const occupant = view.cards.find((c) => c.x === p.x && c.y === p.y);
        const enemyLeader = view.seats.some((s) => s.alive && s.team !== team && s.leaderX === p.x && s.leaderY === p.y);
        const tint = summoning ? "#2a7bff"
          : sel.kind === "leader" && occupant ? "#ff9f1a"
          : enemyLeader || (occupant && view.seats[occupant.owner]?.team !== team) ? "#ff3b3b"
            : occupant ? "#39d353" : "#fff700";
        return <Square key={`${p.x},${p.y}`} p={p} color={tint} opacity={0.55} z={0.05 + liftAt(view, p.x, p.y)} />;
      })}
    </>
  );
}

/** Lights the squares the current mode can act on, and draws the cursor. */
function Highlights() {
  const mode = useInteraction((s) => s.mode);
  const cursor = useInteraction((s) => s.cursor);
  const view = useGameStore((s) => s.view);
  const seat = useGameStore(selectPerspective);
  // The arena display has no cursor of its own: it shows the players' (see RemoteSelections).
  const display = useGameStore((s) => s.display);
  if (!view || display) return null;
  return (
    <>
      <SelectionSquares view={view} seat={seat} sel={selectionOf(view, seat, mode)} />
      <ChoiceSquares view={view} />
      <Square p={cursor} color="#ffffff" opacity={0.4} z={0.4} />
    </>
  );
}

/**
 * While we choose a card on the field (Change of Heart, an absorb...): every
 * option's square in dim gold, the one highlighted in bright gold, lifted
 * over the card standing there so it shows on top of it.
 */
function ChoiceSquares({ view }: { view: GameView; }) {
  const seat = useGameStore((s) => s.seat);
  const choiceIndex = useInteraction((s) => s.choiceIndex);
  const pending = view.pending;
  if (!pending || pending.seat !== seat) return null;
  return (
    <>
      {(pending.options ?? []).map((o, i) => o.x === undefined || o.y === undefined ? null : (
        <Square
          key={i}
          p={{ x: o.x, y: o.y }}
          color="#facc15"
          opacity={i === choiceIndex ? 0.75 : 0.28}
          z={0.42 + liftAt(view, o.x, o.y)}
        />
      ))}
    </>
  );
}

/** On the arena display: what each player has picked up and where it may go, with the piece ringed in their colour. */
function RemoteSelections() {
  const selections = useGameStore((s) => s.selections);
  const view = useGameStore((s) => s.view);
  if (!view) return null;
  return (
    <>
      {Object.entries(selections).map(([cid, sel]) => (
        <group key={cid}>
          <SelectionSquares view={view} seat={sel.seat} sel={sel} />
          {sel.from && <Square p={sel.from} color={SEAT_COLORS[sel.seat] ?? "#ffffff"} opacity={0.6} z={0.39 + liftAt(view, sel.from.x, sel.from.y)} />}
        </group>
      ))}
    </>
  );
}

const MENU_LAYOUT = Array(49).fill("normal").join(",");

/** Where everyone else is pointing: players in their seat's colour, spectators much fainter. */
function RemoteCursors() {
  const cursors = useGameStore((s) => s.cursors);
  return (
    <>
      {Object.entries(cursors).map(([cid, c]) => (
        <Square key={cid} p={c} color={c.spectator ? "#d0d7de" : SEAT_COLORS[c.seat] ?? "#ffffff"} opacity={c.spectator ? 0.14 : 0.3} z={0.38} />
      ))}
    </>
  );
}

/**
 * The menu's board: the chosen deck's leader in the middle square, its art
 * alone. The rose, frame and seat colour beneath it are for duels only.
 */
function MenuLeader({ num, lift }: { num: number; lift: number; }) {
  return (
    <group position={[0, 0, 0.1 + lift]}>
      <LeaderArt num={num} facing={CARD_FACING[0]} />
    </group>
  );
}

/**
 * The squares around the menu's leader, nearest first (then clockwise from
 * the top), on a board `size` squares across with the leader in the middle.
 */
function squaresAroundCentre(size: number): Pos[] {
  const r = Math.floor(size / 2);
  const squares: Pos[] = [];
  for (let y = -r; y <= r; y++) for (let x = -r; x <= r; x++) if (x || y) squares.push({ x, y });
  const angle = (p: Pos) => (Math.atan2(p.x, p.y) + 2 * Math.PI) % (2 * Math.PI);
  return squares.sort((a, b) => (a.x * a.x + a.y * a.y) - (b.x * b.x + b.y * b.y) || angle(a) - angle(b));
}

// Preview ids for the menu's deck, clear of the inspector's (-1_000_000 - num).
const MENU_DECK_ID = -2_000_000;

/**
 * The menu's board: the chosen deck laid out face up around its leader, so a
 * player sees what they are about to duel with. Monsters come first, strongest
 * nearest the leader, then spells, power-ups, rituals and traps. The fusion
 * deck has the far edge's row to itself (the 40 still fit in the 41 squares
 * left), overlapping a little when it holds more cards than the row has squares.
 */
function MenuDeck({ nums, fusions, size, layout }: { nums: number[]; fusions: number[]; size: number; layout: string; }) {
  const cards = useMemo(() => {
    const view = { size, tiles: layout.split(",") };
    const edge = Math.floor(size / 2);
    const order = { monster: 0, spell: 1, ritual: 2, trap: 3 } as const;
    const known = nums.map((num) => ({ num, def: catalogCard(num) })).filter((c) => c.def);
    known.sort((a, b) => order[a.def!.kind] - order[b.def!.kind] || (b.def!.atk ?? 0) - (a.def!.atk ?? 0) || a.num - b.num);
    const row = fusions.filter((num) => catalogCard(num));
    const squares = squaresAroundCentre(size).filter((p) => !row.length || p.y !== edge);
    const place = (num: number, x: number, y: number, i: number) => {
      const def = catalogCard(num)!;
      return toRenderCard({
        id: MENU_DECK_ID - i, num, owner: 0, x, y, faceDown: false, defense: false, acted: false,
        atk: def.atk ?? 0, def: def.def ?? 0,
      }, i, liftAt(view, Math.round(x), y));
    };
    const main = known.slice(0, squares.length).map(({ num }, i) => place(num, squares[i].x, squares[i].y, i));
    // A square apiece while they fit, from the middle out; squeezed together past that.
    const step = row.length > size ? (size - 1) / (row.length - 1) : 1;
    const first = row.length > size ? -edge : -Math.floor((row.length - 1) / 2);
    const extra = row.map((num, i) => place(num, first + i * step, edge, main.length + i));
    return [...main, ...extra];
  }, [nums, fusions, size, layout]);
  return cards.map((card) => (
    <CardGuard key={card.id}>
      <Suspense fallback={null}>
        <YugiohCard card={card} facing={CARD_FACING[0] ?? 0} />
      </Suspense>
    </CardGuard>
  ));
}

// How long a deck leader reels from a hit, and how far it is knocked.
const HIT_TIME = 0.45;
const HIT_KNOCK = 0.09;

/** A deck leader's emblem, gliding to wherever the server says it stands, and reeling when it loses LP. */
function Leader({ seat, x, y, lift, team, mine, spectating, active, num, facing }: { seat: number; x: number; y: number; lift: number; team: number; mine: boolean; spectating: boolean; active: boolean; num: number; facing: number; }) {
  const group = useRef<Group>(null);
  const body = useRef<Group>(null);
  const hurt = useRef<Mesh>(null);
  const invalidate = useThree((s) => s.invalidate);
  // Seconds until the hit lands (a direct attack has to fly in first), then how long it has been reeling.
  const hit = useRef<{ wait: number; t: number; } | null>(null);
  useEffect(() => useGameStore.subscribe((state, previous) => {
    if (state.eventSeq === previous.eventSeq) return;
    const lost = state.lastEvents.filter((e) => e.type === "damage" && e.seat === seat && (e.amount ?? 0) > 0);
    if (!lost.length) return;
    hit.current = { wait: lost.some((e) => e.text === "direct attack") ? STRIKE_TRAVEL : burnLanding(state.lastEvents) ?? 0, t: 0 };
    invalidate();
  }), [seat, invalidate]);
  // Placed once; after that useFrame glides it. Passing the live position would
  // make React snap it there and skip the glide.
  const [start] = useState<[number, number, number]>(() => [x, y, 0.1 + lift]);
  useFrame((state, delta) => {
    const position = group.current?.position as unknown as Record<string, number> | undefined;
    if (!position) return;
    const movingX = ease(position, "x", x, 0.2, delta);
    const movingY = ease(position, "y", y, 0.2, delta);
    // Climbing onto (or off) high ground.
    const movingZ = ease(position, "z", 0.1 + lift, 0.2, delta);
    let reeling = false;
    if (hit.current && body.current) {
      const h = hit.current;
      const step = Math.min(delta, 0.05);
      if (h.wait > 0) h.wait -= step;
      else h.t += step;
      const k = Math.min(1, h.t / HIT_TIME);
      const shake = h.wait > 0 || reducedMotion() ? 0 : HIT_KNOCK * (1 - k) * Math.sin(h.t * 60);
      body.current.position.set(shake, shake * 0.4, 0);
      if (hurt.current) (hurt.current.material as MeshBasicMaterial).opacity = h.wait > 0 ? 0 : 0.6 * (1 - k);
      reeling = k < 1;
      if (!reeling) hit.current = null;
    }
    // The canvas renders on demand: keep asking for frames until we arrive.
    if (movingX || movingY || movingZ || reeling) state.invalidate();
  });
  return (
    <group ref={group} position={start} onClick={onTap(x, y)}>
     <group ref={body}>
      <LeaderPiece
        seat={seat} team={team} num={num} facing={facing}
        back={active ? "#ffe066" : spectating ? SEAT_COLORS[seat] ?? "#ffffff" : mine ? "#ffffff" : "#ff4343"}
        backOpacity={active ? 0.9 : 0.55}
        guard={(art) => <CardGuard>{art}</CardGuard>}
      />
      {/* Turns red for a moment when it is hit. */}
      <mesh ref={hurt} geometry={SQUARE} position={[0, 0, 0.03]} raycast={() => null}>
        <meshBasicMaterial color="#ff2020" transparent opacity={0} depthWrite={false} blending={AdditiveBlending} toneMapped={false} />
      </mesh>
     </group>
    </group>
  );
}

export default function GameBoard() {
  const backdrop = useMenuStore((s) => s.backdrop);
  const size = useGameStore((s) => s.view?.size) ?? backdrop?.size ?? 7;
  // Joined into a string so the selector's result only changes with the terrain.
  // With no duel on (the menu), the board is the map chosen in the lobby, or
  // an empty field of normal ground when the map is random.
  // Ground a field spell is about to reshape keeps its old terrain until its step (see game/beats).
  const stagedLayout = useStageStore((s) => s.terrain?.join(","));
  const duelLayout = useGameStore((s) => (s.view ? stagedLayout ?? s.view.tiles.join(",") : undefined));
  const menuLayout = useMemo(() => backdrop?.tiles.join(",") ?? MENU_LAYOUT, [backdrop]);
  const layout = duelLayout ?? menuLayout;
  const playing = useGameStore((s) => s.view !== null);
  const seats = useGameStore((s) => s.view?.seats);
  const turn = useGameStore((s) => s.view?.turn ?? -1);
  const views = useGameStore((s) => s.view?.cards);
  const cards = useGameStore((s) => s.cards);
  const seat = useGameStore(selectPerspective);
  const lastEvents = useGameStore((s) => s.lastEvents);
  // Cards that just came out of the hand (or graveyard) we are looking at.
  const fromHand = useMemo(() => new Set(lastEvents
    .filter((e) => e.type === "summon" && e.seat === seat)
    .map((e) => e.cardId)), [lastEvents, seat]);
  // Cards a fusion animation is still making: they appear once it lands, and
  // ours then fly onto their square like any card played from the hand.
  const fusing = useFusionStore((s) => s.queue.map((c) => c.resultId).join(","));
  // Ritual monsters still being summoned, likewise (see RitualRites).
  const ritualHidden = useRitualStore((s) => s.hidden);
  // Cards the state brings in at a step still to be played (see game/beats).
  const withheld = useStageStore((s) => s.withheld);
  const hiddenIds = useMemo(() => new Set([...(fusing ? fusing.split(",").map(Number) : []), ...ritualHidden, ...withheld]), [fusing, ritualHidden, withheld]);
  const landing = useFusionStore((s) => s.landing);
  // A card we just played flies in before the server answers (see Prediction).
  const predictedId = useGameStore((s) => s.prediction?.card.id);
  const selectedId = useInteraction((s) => (s.mode.kind === "card" ? s.mode.cardId : -1));
  // Changes staged on the picked-up card, shown on the board before they are committed.
  const stagedFlip = useInteraction((s) => s.mode.kind === "card" && s.mode.flip);
  const stagedPosition = useInteraction((s) => s.mode.kind === "card" && s.mode.switchPosition);
  // ...and kept shown once sent, until the server answers.
  const sentOrder = useInteraction((s) => s.sentOrder);
  const showTiles = useUIStore((s) => s.showTiles);
  const showCards = useUIStore((s) => s.showCards);
  const showPlayers = useUIStore((s) => s.showPlayers);
  // A replay knows every face-down card: it shows them face up unless the viewer turns that off.
  const peekFaceDown = useReplayStore((s) => s.doc !== null && s.peek);
  // The arena display turns the board as it is set to (see ArenaDisplay), as
  // does a sandbox trying the display out.
  const display = useArenaView();
  const arenaTurn = useUIStore((s) => s.arenaTurn);

  const myTeam = seats?.[seat]?.team ?? -1;
  // Teammates exist when more than one seat shares our team (2v2): then our side's cards are framed in green.
  const hasTeammates = (seats?.filter((s) => s.team === myTeam).length ?? 0) > 1;
  // Watching without a seat (e.g. a duel between bots): nobody is an enemy, so cards are framed in their owner's colour.
  const spectating = !!seats && !seats[seat];
  // Enough of the board to tell how high each square stands.
  const layoutView = useMemo(() => (duelLayout ? { size, tiles: duelLayout.split(",") } : null), [duelLayout, size]);
  // Cards the state took away at a step still to be played: drawn where they were, out of reach.
  const ghosts = useStageStore((s) => s.ghosts);
  // Duelists knocked out at a step still to play: their leaders stand until it does (see ShadowRealm).
  const fallen = useStageStore((s) => s.fallen);
  const staged = useStageStore((s) => s.staged);
  const shown = useMemo(() => {
    const lift = (x: number, y: number) => (layoutView ? liftAt(layoutView, x, y) : 0);
    const stagedById = staged.length ? new Map(staged.map((s) => [s.id, s])) : null;
    const live = cards.map((card, index) => {
      const st = stagedById?.get(card.id);
      if (!st) return { card, view: views?.[index] };
      return { card: toRenderCard(st, index, lift(st.x, st.y)), view: st };
    });
    if (!ghosts.length) return live;
    const present = new Set(cards.map((c) => c.id));
    const extra = ghosts.filter((g) => !present.has(g.id))
      .map((g, i) => ({ card: toRenderCard(g, cards.length + i, lift(g.x, g.y)), view: undefined }));
    return [...live, ...extra];
  }, [cards, views, ghosts, staged, layoutView]);
  const menuLeader = useMenuStore((s) => s.backdropLeader);
  const menuCards = useMenuStore((s) => s.backdropCards);
  const menuFusions = useMenuStore((s) => s.backdropFusions);
  const showMenuDeck = useUIStore((s) => s.showMenuDeck);
  const showMenuBoard = useUIStore((s) => s.showMenuBoard);
  // The canvas draws on demand: once the menu's deck has been laid out or
  // cleared away, draw it (the settings' own redraw comes before React does).
  const invalidate = useThree((s) => s.invalidate);
  useEffect(() => { invalidate(); }, [invalidate, showMenuDeck, showMenuBoard, menuCards, menuFusions, menuLeader]);
  // Its square's height on the menu's map (mountains and the like stand taller).
  const menuLeaderLift = useMemo(() => liftAt({ size, tiles: menuLayout.split(",") }, 0, 0), [size, menuLayout]);
  const liftOf = useCallback((x: number, y: number) => (layoutView ? liftAt(layoutView, x, y) : 0), [layoutView]);
  const isEnemyOwner = useCallback((owner: number) => seats?.[owner]?.team !== myTeam, [seats, myTeam]);
  const upright = -(display ? displayRotation(arenaTurn) : BOARD_ROTATION[seat] ?? 0);

  return (
    <group position={[0, 0, 1]} rotation={[0, 0, display ? displayRotation(arenaTurn) : BOARD_ROTATION[seat] ?? 0]}>
      {/* Behind the menu the table and its squares can be switched off, leaving
          the deck's cards on their own. Hidden, not unmounted: their textures stay loaded. */}
      <group visible={playing || showMenuBoard}>
        <Table size={size} />
        {showTiles && layout && <Tiles layout={layout} size={size} />}
      </group>
      {playing && <Highlights />}
      {/* The ATK/DEF font, loaded before the first card is played (a card would wait on it). */}
      {playing && <CardGuard><Suspense fallback={null}><WarmCardFont /></Suspense></CardGuard>}
      {playing && <RemoteCursors />}
      {playing && <RemoteSelections />}

      {showCards && shown.map(({ card: rendered, view }) => {
        if (hiddenIds.has(rendered.id)) return null;
        const sent = sentOrder?.cardId === rendered.id ? sentOrder : null;
        const flip = sent ? sent.flip : rendered.id === selectedId && stagedFlip;
        const position = sent ? sent.switchPosition : rendered.id === selectedId && stagedPosition;
        const peeked = peekFaceDown && rendered.isFaceDown && !rendered.hidden;
        const card = flip || position || peeked ? {
          ...rendered,
          isFaceDown: flip || peeked ? false : rendered.isFaceDown,
          isDefenseMode: position ? !rendered.isDefenseMode : rendered.isDefenseMode,
        } : rendered;
        return (
          <group key={card.id}>
            {/* Each card waits for its own art and font. Without this the
                board's Suspense would blank the whole scene every time a
                card with art not yet loaded appears. */}
            <CardGuard>
              <Suspense fallback={null}>
                <YugiohCard
                  card={card}
                  isSelected={card.id === selectedId}
                  isEnemy={!spectating && seats?.[card.owner]?.team !== myTeam}
                  frameColor={
                    spectating ? SEAT_COLORS[card.owner]
                    : seats?.[card.owner]?.team !== myTeam ? "#e01b1b"
                    : hasTeammates ? "#22c55e"
                    : undefined
                  }
                  ownerColor={SEAT_COLORS[card.owner]}
                  facing={CARD_FACING[card.owner] ?? 0}
                  entrance={fromHand.has(card.id) || landing.includes(card.id) || card.id === predictedId}
                  // The card catches taps meant for its square (it stands above the
                  // board, so the tile under the finger is often a neighbour).
                  onSelect={view ? selectCard : undefined}
                />
              </Suspense>
            </CardGuard>
            {/* The turn player's cards glow, so whose turn it is shows on the
                board; spent cards are dimmed and any spellbound card stays tinted purple. */}
            {view && ((view.owner === turn && view.acted) || !!view.spellbound) && (
              <Square p={view} color={view.spellbound ? "#7b2cff" : "#000000"} opacity={0.4} z={0.2 + (layoutView ? liftAt(layoutView, view.x, view.y) : 0)} />
            )}
            {view && view.owner === turn && (
              <ReadyFrame p={view} z={0.06 + (layoutView ? liftAt(layoutView, view.x, view.y) : 0)} />
            )}
          </group>
        );
      })}

      {/* Spells and traps going off, after the card itself has left the board. */}
      {playing && showCards && (
        <SpellCasts facingFor={facingFor} isEnemy={isEnemyOwner} />
      )}

      {/* A ritual summoning: the field darkens and the tributes orbit the board's centre. */}
      {playing && showCards && (
        <RitualRites
          size={size}
          facingFor={facingFor}
          upright={upright}
          isEnemy={isEnemyOwner}
        />
      )}

      {/* Every card the server marks destroyed, torn apart where it stood (see game/destruction). */}
      {playing && showCards && (
        <Destructions liftAt={liftOf} facingFor={facingFor} isEnemy={isEnemyOwner} />
      )}

      {/* An attack: a blade of wind from the attacker through the monster or deck leader it attacks. */}
      {playing && showCards && (
        <AttackSlashes liftAt={liftOf} facingFor={facingFor} />
      )}

      {/* Raigeki: lightning down every square of its row and column. */}
      {playing && showCards && (
        <Lightning liftAt={liftOf} />
      )}

      {/* Harpie's Feather Duster: sweeping feather gale down its row and column. */}
      {playing && showCards && (
        <FeatherDuster liftAt={liftOf} />
      )}

      {/* Swords of Revealing Light: radiant light swords descend onto enemy monsters. */}
      {playing && showCards && (
        <SwordsOfRevealingLight liftAt={liftOf} />
      )}

      {/* Heavy Storm: dark slate tempest & radial cyclone waves tear apart all spells/traps. */}
      {playing && showCards && (
        <HeavyStorm size={size} liftAt={liftOf} />
      )}

      {/* Widespread Ruin: 3×3 warning perimeter, crimson shockwave & PS2 flame plumes. */}
      {playing && showCards && (
        <WidespreadRuin liftAt={liftOf} />
      )}

      {/* Fissure: jagged stone chasm cracks open beneath the weakest monster. */}
      {playing && showCards && (
        <Fissure liftAt={liftOf} />
      )}

      {/* Spellbinding Circle (and other bind effects): arcane hexagram rings & chain pillars. */}
      {playing && showCards && (
        <Spellbinding liftAt={liftOf} />
      )}

      {/* Fairy Meteor Crush: meteors slam into the squares it hit. */}
      {playing && showCards && (
        <Meteors liftAt={liftOf} />
      )}

      {/* Mirror Force: blades of wind from the trap through the attacker's monsters. */}
      {playing && showCards && (
        <MirrorForce liftAt={liftOf} facingFor={facingFor} />
      )}

      {/* Burn spells (Hinotama, Ookazi...): a fireball arcs from the spell onto each leader it burns. */}
      {playing && showCards && <Fireballs liftAt={liftOf} />}

      {/* LP recovered: a column of healing light on the leader. */}
      {playing && showCards && <HealingLight liftAt={liftOf} />}

      {/* Warrior Elimination and the like: beams of judgement on every monster of the type. */}
      {playing && showCards && <TypePurge liftAt={liftOf} />}

      {/* Bear Trap, Eatgaboon...: steel jaws snap shut on the monster that stepped in. */}
      {playing && showCards && <TrapJaws liftAt={liftOf} />}

      {/* Change of Heart, Brain Control: a stream of light from the leader claims the monster. */}
      {playing && showCards && <MindControl liftAt={liftOf} />}

      {/* Monster Reborn, Call of the Haunted...: grave light where a card comes back. */}
      {playing && showCards && <Revival liftAt={liftOf} />}

      {/* Pot of Greed: cards spring from the spell into the player's hand. */}
      {playing && showCards && <CardDraw liftAt={liftOf} />}

      {/* Negate Attack: a dome of light stops the attacker dead. */}
      {playing && showCards && <NegateBarrier liftAt={liftOf} />}

      {/* Dimensionhole: a vortex at both ends of the leader's jump. */}
      {playing && showCards && <Dimensionhole liftAt={liftOf} />}

      {/* Limiter Removal, Riryoku...: power surging into every monster it reaches. */}
      {playing && showCards && <PowerSurge liftAt={liftOf} />}

      {/* Dark Hole: the field whirls into a black hole in the middle of the board. */}
      {playing && showCards && (
        <DarkHole size={size} liftAt={liftOf} facingFor={facingFor} isEnemy={isEnemyOwner} />
      )}

      {/* Exodia assembled: the Forbidden One rises over the field and obliterates the enemy. */}
      {playing && showCards && (
        <Exodia
          size={size}
          upright={upright}
          liftAt={liftOf}
          facingFor={facingFor}
          isEnemy={isEnemyOwner}
        />
      )}

      {/* The Inexperienced Spy: the enemy's hidden cards show their type for a few seconds. */}
      {playing && showCards && <SpyMarks liftAt={liftOf} upright={upright} />}

      {/* A deck leader losing LP: the hit, and how much it cost. */}
      {playing && showPlayers && (
        <LeaderStrikes
          liftAt={liftOf}
          upright={upright}
        />
      )}

      {/* A duelist knocked out: their deck leader is dragged down into the shadow realm. */}
      {playing && showPlayers && <ShadowRealm liftAt={liftOf} facingFor={facingFor} />}

      {/* The effect animations of each kind of card, one hub apiece (see effects/). */}
      {playing && showCards && <MonsterEffects size={size} liftAt={liftOf} facingFor={facingFor} isEnemy={isEnemyOwner} upright={upright} />}
      {playing && showCards && <SpellEffects size={size} liftAt={liftOf} facingFor={facingFor} isEnemy={isEnemyOwner} upright={upright} />}
      {playing && showCards && <TrapEffects size={size} liftAt={liftOf} facingFor={facingFor} isEnemy={isEnemyOwner} upright={upright} />}

      {/* No duel on: the deck chosen in the lobby shows its leader in the middle of the board. */}
      {!playing && menuLeader !== null && catalogCard(menuLeader) && (
        <CardGuard>
          <Suspense fallback={null}>
            <MenuLeader key={menuLeader} num={menuLeader} lift={menuLeaderLift} />
          </Suspense>
        </CardGuard>
      )}

      {/* ...and its cards face up around it, the deck at a glance. */}
      {!playing && showCards && showMenuDeck && menuCards.length > 0 && <MenuDeck nums={menuCards} fusions={menuFusions} size={size} layout={menuLayout} />}

      {/* The turn player's deck leader glows like their cards. */}
      {showPlayers && seats?.map((s) => s.alive && s.index === turn && (
        <ReadyFrame key={`ready-${s.index}`} p={{ x: s.leaderX, y: s.leaderY }} z={0.06 + (layoutView ? liftAt(layoutView, s.leaderX, s.leaderY) : 0)} />
      ))}
      {showPlayers && [...(seats?.filter((s) => s.alive) ?? []), ...fallen].map((s) => (
        <Leader key={s.index} seat={s.index} x={s.leaderX} y={s.leaderY} lift={layoutView ? liftAt(layoutView, s.leaderX, s.leaderY) : 0} team={s.team} mine={s.team === myTeam} spectating={spectating} active={s.index === turn} num={s.leaderNum ?? -1} facing={CARD_FACING[s.index] ?? 0} />
      ))}
    </group>
  );
}
