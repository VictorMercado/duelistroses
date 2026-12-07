import { createPortal } from "react-dom";
import { Suspense, useEffect, useMemo, useRef, useState, type PointerEvent as ReactPointerEvent } from "react";
import { playSfx } from "@/game/sfx";
import { Canvas, useFrame } from "@react-three/fiber";
import type { Group } from "three";
import YugiohCard from "@/components/game/YugiohCard";
import { cardArt, catalogCard, previewRenderCard } from "@/game/catalog";
import { useInteraction } from "@/game/interaction";
import { useUIStore } from "@/stores/uiStore";
import { terrainTone } from "@/game/terrain";
import { ASSET_URL, RARITIES, UNLOCKED_RARITIES, rarityInfo, rarityProgress } from "@/const";
import type { Rarity } from "@/types";
import type { CatalogCard } from "@/net/api";

const MAX_TILT_X = 1.1; // radians; past this the card turns edge-on
const DRAG_SPEED = 0.01; // radians per pixel dragged
const EASE = 12; // how quickly the card catches up with the drag (per second)

/** Shared between the DOM drag handlers and the 3D frame loop. */
type Tilt = { x: number; y: number; };

/** Eases the card toward the dragged rotation; draws frames only while it is still turning. */
function Tilter({ target, children }: { target: React.RefObject<Tilt>; children: React.ReactNode; }) {
  const group = useRef<Group>(null);
  useFrame((state, delta) => {
    const g = group.current;
    if (!g) return;
    const k = 1 - Math.exp(-EASE * delta);
    const dx = target.current.x - g.rotation.x;
    const dy = target.current.y - g.rotation.y;
    g.rotation.x += dx * k;
    g.rotation.y += dy * k;
    if (Math.abs(dx) > 1e-4 || Math.abs(dy) > 1e-4) state.invalidate();
  });
  return <group ref={group}>{children}</group>;
}

interface InspectorProps {
  num: number;
  atk?: number;
  def?: number;
  /** What the card's square adds to its ATK and DEF: colours them, and says so. */
  terrain?: number;
  onClose: () => void;
  /** Extra controls (e.g. deck actions) shown under the card text. */
  children?: React.ReactNode;
  /** A deck leader: its art alone, without the card frame, stars or ATK/DEF it is based on. */
  portrait?: boolean;
  /** The card's rarity, drawn and named; common when unset. */
  rarity?: Rarity;
  /** The rarity points this player's copy has: shows how far it is from the next rarity. */
  points?: number;
}

// ---- The inspector's look: a card's own parts, at the size of a panel. ----

const SERIF = { fontFamily: '"Palatino Linotype", "Book Antiqua", Palatino, "Iowan Old Style", Georgia, serif' };
const GOLD = "#c9a13b";

/** The name plate's colour for each card frame, as printed on the card: [light, base, dark, name ink]. */
const FRAMES: Record<string, [string, string, string, string]> = {
  normal: ["#f1d79a", "#d2ab5c", "#8a6428", "#1a1208"],
  effect: ["#f0ad78", "#c8682e", "#7a3512", "#1a0d05"],
  fusion: ["#b892d6", "#7b4fa1", "#3e2259", "#fff8ea"],
  ritual: ["#9fb8e6", "#4c71b4", "#22386a", "#fff8ea"],
  spell: ["#7fd3c3", "#1f8f7f", "#0d4a41", "#fff8ea"],
  trap: ["#e08ac0", "#a2367a", "#55163e", "#fff8ea"],
  divine: ["#f6e2a0", "#b8892f", "#5e4210", "#1a1208"],
};

function frameOf(card: CatalogCard | undefined): [string, string, string, string] {
  if (!card) return FRAMES.normal;
  if (card.kind === "spell" || card.kind === "trap") return FRAMES[card.kind];
  if (card.kind === "ritual") return FRAMES.spell;
  return FRAMES[card.frame ?? "normal"] ?? FRAMES.divine;
}

/** A gold rule with a diamond in the middle. */
function Divider() {
  return (
    <div className="flex items-center gap-2" aria-hidden>
      <span className="h-px flex-1" style={{ background: `linear-gradient(to right, transparent, ${GOLD})` }} />
      <span className="h-1.5 w-1.5 rotate-45" style={{ background: GOLD }} />
      <span className="h-px flex-1" style={{ background: `linear-gradient(to left, transparent, ${GOLD})` }} />
    </div>
  );
}

/** Gold corner brackets over a box. */
function Corners() {
  const corner = "pointer-events-none absolute h-5 w-5 border-[#d4af37]";
  return (
    <>
      <span className={`${corner} left-1.5 top-1.5 border-l-2 border-t-2`} />
      <span className={`${corner} right-1.5 top-1.5 border-r-2 border-t-2`} />
      <span className={`${corner} bottom-1.5 left-1.5 border-b-2 border-l-2`} />
      <span className={`${corner} bottom-1.5 right-1.5 border-b-2 border-r-2`} />
    </>
  );
}

/** The card's name on its frame-coloured plate, with its attribute. */
function NamePlate({ card }: { card: CatalogCard; }) {
  const [light, base, dark, ink] = frameOf(card);
  return (
    <div
      className="flex items-center gap-3 px-3 py-2"
      style={{
        background: `linear-gradient(to bottom, ${light}, ${base} 45%, ${dark})`,
        border: `2px solid ${GOLD}`,
        boxShadow: "inset 0 1px 0 rgba(255,255,255,0.45), inset 0 -2px 4px rgba(0,0,0,0.35), 0 2px 6px rgba(0,0,0,0.6)",
      }}
    >
      <p
        className="min-w-0 flex-1 text-xl font-bold leading-tight tracking-wide [font-variant:small-caps]"
        style={{ ...SERIF, color: ink, textShadow: ink === "#fff8ea" ? "0 1px 2px rgba(0,0,0,0.7)" : "0 1px 0 rgba(255,255,255,0.35)" }}
      >{card.name}</p>
      {card.attributeIcon && (
        <img src={`${ASSET_URL}/${card.attributeIcon}`} alt={card.attribute ?? card.kind} title={card.attribute ?? card.kind}
          className="h-9 w-9 shrink-0 rounded-full drop-shadow-[0_1px_2px_rgba(0,0,0,0.7)]" draggable={false} />
      )}
    </div>
  );
}

/** A monster's level stars, right-aligned under the name as on the card; a spell or trap's kind instead. */
function LevelLine({ card }: { card: CatalogCard; }) {
  if (card.kind === "monster") {
    const level = card.level ?? 0;
    if (level <= 0) return null;
    return (
      <div className="flex justify-end gap-0.5 px-1" aria-label={`Level ${level}`} title={`Level ${level}`}>
        {Array.from({ length: level }, (_, i) => (
          <img key={i} src={ASSET_URL + "/textures/levelStar.png"} alt="" className="h-6 w-6 drop-shadow-[0_1px_1px_rgba(0,0,0,0.6)]" draggable={false} />
        ))}
      </div>
    );
  }
  const label = card.kind === "ritual" ? "Ritual Spell" : card.kind === "spell" ? "Spell Card" : "Trap Card";
  return (
    <p className="px-1 text-right text-base font-bold tracking-wide text-[#f3e3b8]" style={SERIF}>
      [{label}]{card.implemented === false && <span className="ml-2 text-xs font-normal italic text-[#f3e3b8]/55">effect not available yet</span>}
    </p>
  );
}

/** "[Dragon / Effect]": the bold first line of a monster's text box. */
function typeLine(card: CatalogCard): string | null {
  if (card.kind !== "monster") return null;
  const parts = [card.type];
  if (card.frame && card.frame !== "normal" && FRAMES[card.frame]) parts.push(card.frame);
  else if (card.frame === "normal") parts.push("normal");
  return `[${parts.filter(Boolean).map((p) => p!.replace(/(^|[\s-])\w/g, (c) => c.toUpperCase())).join(" / ")}]`;
}

/** The parchment text box: type line, effect or description, and ATK/DEF along its foot. */
function TextBox({ card, stats, terrain }: { card: CatalogCard | undefined; stats?: { atk: number; def: number; }; terrain?: number; }) {
  const body = card?.text || card?.flavor;
  const flavor = !!card && (!card.text || (card.kind === "monster" && card.frame === "normal"));
  const heading = card && typeLine(card);
  return (
    <div
      className="relative px-4 py-3 text-[#1d150b]"
      style={{
        ...SERIF,
        background: "radial-gradient(ellipse at 30% 20%, #f6ecd2, #e6d5ad 60%, #d5bf8d)",
        border: `2px solid ${frameOf(card)[2]}`,
        outline: `1px solid ${GOLD}`,
        outlineOffset: "2px",
        boxShadow: "inset 0 0 18px rgba(120,85,30,0.35), 0 3px 10px rgba(0,0,0,0.6)",
      }}
    >
      {!card ? (
        <p className="text-[15px] italic leading-relaxed">A face-down card. Attack it to find out what it is.</p>
      ) : (
        <>
          {heading && <p className="mb-1 text-[15px] font-bold tracking-wide">{heading}</p>}
          {body && <p className={`text-[15px] leading-relaxed ${flavor ? "italic" : ""}`}>{body}</p>}
          {card.abilityPending && <p className="mt-2 text-xs italic text-[#1d150b]/60">Ability not active yet.</p>}
          {stats && (
            <div className="mt-3 flex justify-end gap-5 border-t border-[#1d150b]/50 pt-1.5 text-lg font-bold tabular-nums tracking-wide">
              <span>ATK/<span className={terrainTone(terrain, true)}>{stats.atk}</span></span>
              <span>DEF/<span className={terrainTone(terrain, true)}>{stats.def}</span></span>
            </div>
          )}
        </>
      )}
    </div>
  );
}

/** "Secret Rare", in its colour, and how many points the next rarity needs. */
/** Over the card stage: its rarity at the top, and the points toward the next one in the bottom corner (tap it for the ladder). */
function RarityOverlay({ rarity, points }: { rarity: Rarity; points?: number; }) {
  const [ladder, setLadder] = useState(false);
  const info = rarityInfo(rarity);
  const next = points !== undefined ? rarityProgress(points).next : undefined;
  return (
    <>
      {(rarity !== "common" || points !== undefined) && (
        <p className="pointer-events-none absolute inset-x-16 top-4 text-center text-sm font-bold uppercase tracking-[0.25em]" style={{ ...SERIF, color: info.color, textShadow: `0 0 10px ${info.color}66, 0 1px 3px #000` }}>
          {info.name}
        </p>
      )}
      {points !== undefined && (
        <button
          className="absolute bottom-2 right-3 z-10 rounded-full border px-2.5 py-1 text-xs font-bold tabular-nums transition hover:brightness-125 pointer-coarse:min-h-9 pointer-coarse:px-3"
          style={{ ...SERIF, color: (next ?? info).color, borderColor: `${(next ?? info).color}88`, background: "rgba(0,0,0,0.55)" }}
          onPointerDown={(e) => e.stopPropagation()}
          onDoubleClick={(e) => e.stopPropagation()}
          onClick={() => { playSfx("select", 0.4); setLadder(true); }}
          aria-label={next ? `${points} of ${next.points} points to ${next.name}: show the rarities` : `${points} points: show the rarities`}
        >
          {next ? `${points}/${next.points}` : points}
        </button>
      )}
      {ladder && points !== undefined && <RarityLadder rarity={rarity} points={points} onClose={() => setLadder(false)} />}
    </>
  );
}

/** Every rarity in order, the one the card has and how far it is from the next. */
function RarityLadder({ rarity, points, onClose }: { rarity: Rarity; points: number; onClose: () => void; }) {
  const { next } = rarityProgress(points);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") { e.stopPropagation(); onClose(); } };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [onClose]);
  return (
    <div className="absolute inset-0 z-20 flex items-center justify-center bg-black/70 p-4" onPointerDown={(e) => e.stopPropagation()} onClick={onClose}>
      <div
        role="dialog" aria-modal="true" aria-label="Rarities"
        className="w-full max-w-sm space-y-3 p-4 text-[#f3e3b8]"
        style={{ background: "linear-gradient(160deg, #241809, #120c06)", boxShadow: `0 0 0 1px #000, 0 0 0 2px ${GOLD}, 0 12px 40px rgba(0,0,0,0.8)` }}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-baseline justify-between">
          <p className="text-sm font-bold uppercase tracking-[0.25em]" style={SERIF}>Rarities</p>
          <button className="px-2 text-sm text-[#e8d7ad]/60 hover:text-[#f3e3b8]" onClick={onClose} aria-label="Close the rarities">✕</button>
        </div>
        <ol className="space-y-1.5">
          {RARITIES.map((r, i) => {
            const reached = points >= r.points;
            const current = r.id === rarity;
            const isNext = next?.id === r.id;
            const from = i > 0 ? RARITIES[i - 1].points : 0;
            const fill = isNext ? Math.min(1, (points - from) / (r.points - from)) : reached ? 1 : 0;
            return (
              <li key={r.id} className={`border px-3 py-2 ${current ? "border-current" : "border-white/10"}`} style={{ color: r.color, background: current ? `${r.color}14` : undefined }}>
                <div className="flex items-baseline justify-between gap-2 text-xs">
                  <span className="font-bold uppercase tracking-[0.15em]" style={SERIF}>{r.name}</span>
                  <span className="tabular-nums text-[#e8d7ad]/70">
                    {current ? "this card" : isNext ? `${r.points - points} to go` : reached ? "✓" : `${r.points} pts`}
                  </span>
                </div>
                {i > 0 && (
                  <div className="mt-1.5 h-1 bg-white/10">
                    <div className="h-full" style={{ width: `${fill * 100}%`, background: r.color, opacity: reached || isNext ? 1 : 0.3 }} />
                  </div>
                )}
              </li>
            );
          })}
          {UNLOCKED_RARITIES.map((r) => (
            <li key={r.id} className={`border px-3 py-2 text-xs ${r.id === rarity ? "border-current" : "border-dashed border-white/15"}`} style={{ color: r.color }}>
              <div className="flex items-baseline justify-between gap-2">
                <span className="font-bold uppercase tracking-[0.15em]" style={SERIF}>{r.name}</span>
                <span className="text-[#e8d7ad]/50">{r.id === rarity ? "this card" : "unlocked, not earned"}</span>
              </div>
            </li>
          ))}
        </ol>
        <p className="text-center text-[11px] text-[#e8d7ad]/60">
          {points} point{points === 1 ? "" : "s"} · 1 per monster destroyed, 10 for the final blow to a deck leader
        </p>
      </div>
    </div>
  );
}

/**
 * A card drawn in 3D with its holographic foil, in a modal. Drag (mouse or
 * finger) to turn it and watch the foil catch the light; the backdrop or ✕
 * closes it.
 */
export function CardInspector({ num, atk, def: defValue, terrain, onClose: close, children, portrait = false, rarity = "common", points }: InspectorProps) {
  const lowPower = useUIStore((s) => s.lowPower);
  const tilt = useRef<Tilt>({ x: 0, y: 0 });
  const drag = useRef<{ id: number; x: number; y: number; } | null>(null);
  const invalidate = useRef<() => void>(() => { });

  const card = useMemo(() => previewRenderCard(num, atk, defValue, terrain, rarity), [num, atk, defValue, terrain, rarity]);

  useEffect(() => { tilt.current = { x: 0, y: 0 }; invalidate.current(); }, [num]);

  const def = catalogCard(num);
  const glow = frameOf(def)[1];

  const onPointerDown = (e: ReactPointerEvent<HTMLDivElement>) => {
    e.currentTarget.setPointerCapture(e.pointerId);
    drag.current = { id: e.pointerId, x: e.clientX, y: e.clientY };
  };
  const onPointerMove = (e: ReactPointerEvent<HTMLDivElement>) => {
    const d = drag.current;
    if (!d || d.id !== e.pointerId) return;
    tilt.current.y += (e.clientX - d.x) * DRAG_SPEED;
    tilt.current.x = Math.max(-MAX_TILT_X, Math.min(MAX_TILT_X, tilt.current.x + (e.clientY - d.y) * DRAG_SPEED));
    d.x = e.clientX;
    d.y = e.clientY;
    invalidate.current();
  };
  const onPointerUp = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (drag.current?.id === e.pointerId) drag.current = null;
  };
  const reset = () => { tilt.current = { x: 0, y: 0 }; invalidate.current(); };

  // Behind the card: a spotlight in its frame's colour, fading into the dark.
  const stage = { background: `radial-gradient(ellipse at 50% 45%, ${glow}55, #0d0a14 62%, #050307)` };
  const showStats = def?.kind === "monster" && !portrait;

  // Portalled to <body>: a parent with a transform, filter or backdrop blur (the profile's
  // panels) would otherwise become the box `fixed` is measured against, and trap the modal in it.
  return createPortal(
    <div className="fixed inset-0 z-[90] flex items-center justify-center bg-black/80 py-[max(0.5rem,env(safe-area-inset-top))] md:px-4 md:backdrop-blur-sm" onClick={close}>
      <div
        className="relative flex h-full max-h-[52rem] w-full flex-col overflow-hidden text-[#f3e3b8] md:max-w-5xl md:flex-row landscape:flex-row"
        style={{
          background: "linear-gradient(160deg, #241809, #120c06 55%, #1c1209)",
          boxShadow: `0 0 0 1px #000, 0 0 0 3px ${GOLD}, 0 0 0 4px #3a2a10, 0 20px 60px rgba(0,0,0,0.8)`,
        }}
        onClick={(e) => e.stopPropagation()}
      >
        <button
          onClick={close}
          className="absolute right-3 top-3 z-10 flex h-9 w-9 items-center justify-center rounded-full text-base text-[#f3e3b8] transition hover:brightness-125 pointer-coarse:h-11 pointer-coarse:w-11"
          style={{ background: "radial-gradient(circle at 35% 30%, #4a3416, #120c06)", border: `2px solid ${GOLD}`, boxShadow: "0 2px 6px rgba(0,0,0,0.7)" }}
          aria-label="Close preview"
        >
          ✕
        </button>

        {portrait ? (
          <div className="relative flex min-h-0 flex-1 items-center justify-center p-6 md:basis-3/5 landscape:basis-3/5" style={stage}>
            <img src={cardArt(num).artFull} alt={def?.name ?? "Deck leader"} draggable={false}
              className="max-h-full max-w-full object-contain shadow-2xl shadow-black" style={{ outline: `2px solid ${GOLD}`, outlineOffset: "4px" }} />
            <Corners />
          </div>
        ) : (
        <div
          className="relative min-h-0 flex-1 cursor-grab touch-none active:cursor-grabbing md:basis-3/5 landscape:basis-3/5"
          style={stage}
          onPointerDown={onPointerDown}
          onPointerMove={onPointerMove}
          onPointerUp={onPointerUp}
          onPointerCancel={onPointerUp}
          onDoubleClick={reset}
        >
          <Canvas frameloop="demand" dpr={lowPower ? [1, 1.5] : [1, 2]} camera={{ position: [0, 0, 1.9], fov: 45 }}
            onCreated={(state) => { invalidate.current = () => state.invalidate(); }}>
            <ambientLight intensity={1.5} />
            <pointLight position={[2, 2, 3]} intensity={2} />
            <Suspense fallback={null}>
              <Tilter target={tilt}>
                <YugiohCard card={card} isPreview />
              </Tilter>
            </Suspense>
          </Canvas>
          <Corners />
          <RarityOverlay rarity={card.rarity} points={points} />
          <p className="pointer-events-none absolute inset-x-0 bottom-3 text-center text-xs italic tracking-wide text-[#e8d7ad]/45" style={SERIF}>
            Drag to turn · double-click to reset
          </p>
        </div>
        )}

        {/* The card's parts, read top to bottom as on the card itself. */}
        <div
          className="flex max-h-[45%] flex-col gap-3 overflow-y-auto p-5 text-sm md:max-h-none md:basis-2/5 md:pt-14 landscape:max-h-none landscape:basis-2/5"
          style={{ borderLeft: `1px solid ${GOLD}55`, background: "linear-gradient(to bottom, rgba(0,0,0,0.15), rgba(0,0,0,0.35))" }}
        >
          {def && <NamePlate card={def} />}
          {def && !portrait && <LevelLine card={def} />}

          <div className="my-auto space-y-2 py-2">
            <TextBox card={def} stats={showStats ? { atk: atk ?? def.atk ?? 0, def: defValue ?? def.def ?? 0 } : undefined} terrain={terrain} />
            {showStats && !!terrain && (
              <p className={`text-center text-xs italic ${terrainTone(terrain)}`} style={SERIF}>
                {terrain > 0 ? `+${terrain}` : terrain} ATK/DEF from the terrain it stands on
              </p>
            )}
          </div>

          {/* Footer: pinned to the bottom of the column. */}
          {children && (
            <div className="space-y-3">
              <Divider />
              {children}
            </div>
          )}
        </div>
      </div>
    </div>,
    document.body,
  );
}

const closePreview = () => { playSfx('cancel', 0.4); useInteraction.setState({ preview: null }); };

/** The in-game card preview, opened from the board or hand. */
export default function CardPreview() {
  const preview = useInteraction((s) => s.preview);
  if (!preview) return null;
  return (
    <CardInspector num={preview.num} atk={preview.atk} def={preview.def} terrain={preview.terrain} rarity={preview.rarity} onClose={closePreview} portrait={preview.leader}>
      {preview.note && <p className="text-center text-xs uppercase tracking-[0.2em] text-[#e8d7ad]/65">On the board: {preview.note}</p>}
    </CardInspector>
  );
}
