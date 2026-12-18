import { useEffect, useRef, useState } from "react";
import { director } from "@/game/director";
import { VoiceButton, VoicePanel } from "./Voice";
import { create } from "zustand";
import { selectCanPause, selectPerspective, useGameStore } from "@/stores/gameStore";
import { useSessionStore } from "@/stores/sessionStore";
import { cardArt, catalogCard, HIDDEN_NUM } from "@/game/catalog";
import { closeTilePreview, commitPicked, graveRarity, graveyardOf, handOwner, showHandOf, visibleHand, inspectCard, inspectCursorCard, inspectCursorTile, pointChoice, pointGraveCard, pointGraveyard, pointHand, press, selectChoice, stagedDefense, useInteraction, type Mode } from "@/game/interaction";
import { GLYPHS } from "@/input/actions";
import { keyFor } from "@/input/keyboard";
import { session } from "@/net/session";
import { openSandboxReplay, useReplaying } from "@/net/replay";
import CardFace from "./CardFace";
import { hintsFor, isGraveChoice, terrainOf, trackBarHeight, trackInspector, type Hint } from "@/game/hints";
import { ASSET_URL, MONSTER_KINDS, NEGATIVE_TERRAIN, POSITIVE_TERRAIN } from "@/const";
import type { TerrainType } from "@/types";
import { ROSE_EMBLEM, roseOf } from "@/game/rose";
import ExodiaOverlay from "./ExodiaOverlay";
import { KeyboardHelpButton } from "./KeyboardHelp";
import { useExodiaStore } from "@/stores/exodiaStore";
import { DotrAttrOrb, DotrRoseCrest, DotrStoneButton, DotrTypeIcon, OrnateGoldFrame, SpinningTerrainTile } from "./DotrKit";
import {
  crestArchMdUrl,
  crestStuddedWideUrl,
  iconGraveUrl,
  iconStarsUrl,
  portraitFrameUrl,
  dotrTerrainLabel,
  plaqueEffectUrl,
  statusDefenseUrl,
  statusEffectAUrl,
  statusSpellboundUrl,
  statusTerrainDownUrl,
  statusTerrainUpUrl,
} from "./dotrAssets";

// What each terrain does, worked out from the type table in const.ts so the
// panel can never disagree with it.
const TERRAIN_RULES: Record<string, string> = {
  crush: "Destroys any non-Immortal monster with 1500+ ATK that enters.",
  labyrinth: "Cannot be entered.",
};

function terrainNote(terrain: string): string {
  const label = (kind: string) => kind.replace(/(^|-)\w/g, (c) => c.toUpperCase()).replace("-", " ");
  const strong = MONSTER_KINDS.filter((k) => k.strongIn.includes(terrain as TerrainType)).map((k) => label(k.monster));
  const weak = MONSTER_KINDS.filter((k) => k.weakIn.includes(terrain as TerrainType)).map((k) => label(k.monster));
  const parts: string[] = [];
  if (strong.length) parts.push(`+${POSITIVE_TERRAIN} ATK/DEF: ${strong.join(", ")}.`);
  // Almost every type is weak on toon terrain; say so instead of listing them.
  if (weak.length > MONSTER_KINDS.length / 2) parts.push(`${NEGATIVE_TERRAIN} ATK/DEF: everything else.`);
  else if (weak.length) parts.push(`${NEGATIVE_TERRAIN} ATK/DEF: ${weak.join(", ")}.`);
  if (TERRAIN_RULES[terrain]) parts.push(TERRAIN_RULES[terrain]);
  return parts.join(" ") || "No effect.";
}

/** A monster's level as a row of stars, as printed on the card. */
function LevelStars({ level }: { level: number; }) {
  return (
    <span className="flex shrink-0 items-center gap-0.5" aria-label={`Level ${level}`} title={`Level ${level}`}>
      {Array.from({ length: level }, (_, i) => (
        <img key={i} src={ASSET_URL + "/textures/levelStar.png"} alt="" className="h-4 w-4" draggable={false} />
      ))}
    </span>
  );
}

/** A card's name, kind and text. `stars` adds a monster's level stars beside the name. */
/** The order a hand card was picked for a fusion: its number on the select-frame texture. */
export function FuseBadge({ order }: { order: number; }) {
  return (
    <span
      className="pointer-events-none absolute -top-2 right-0 grid aspect-[174/140] w-8 place-items-center bg-contain bg-center bg-no-repeat font-mono text-sm font-bold leading-none text-white [text-shadow:0_1px_2px_#000]"
      style={{ backgroundImage: `url(${ASSET_URL}/textures/selectTexture.png)` }}
      title={`Fusion material ${order}`}
    >{order}</span>
  );
}

export function CardText({ num, stars = false }: { num: number; stars?: boolean; }) {
  const card = catalogCard(num);
  if (!card) return <p className="text-white/60">Face-down card. Attack it to find out what it is.</p>;
  return (
    <>
      <CardHeading num={num} stars={stars} />
      {card.text && <p className="mt-1 text-white/85">{card.text}{card.abilityPending && <span className="text-white/40"> (ability not active yet)</span>}</p>}
    </>
  );
}

/** A card's name (with level stars) and its type line. `large` is the card inspector's size. */
export function CardHeading({ num, stars = false, large = false }: { num: number; stars?: boolean; large?: boolean; }) {
  const card = catalogCard(num);
  if (!card) return null;
  const name = <p className={`font-bold text-yellow-200 ${large ? "text-xl leading-snug" : ""}`}>{card.name}</p>;
  return (
    <>
      {stars && card.kind === "monster" && (card.level ?? 0) > 0 ? (
        <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
          {name}
          <LevelStars level={card.level ?? 0} />
        </div>
      ) : name}
      <p className={`text-white/60 ${large ? "mt-0.5 text-base" : ""}`}>
        {card.kind === "monster" ? `${card.type} · ${card.attribute} · level ${card.level}` : card.kind}
        {card.kind !== "monster" && card.implemented === false && " · effect not available yet"}
      </p>
    </>
  );
}

/**
 * Kept as a mount point for App.tsx; the 3-panel Duelists of the Roses bottom
 * inspector (left card window, center info bar, right 3D terrain window) now
 * lives in ActionBar so all three ornate gold panels align as one bar.
 */
export function FocusPortals() {
  return null;
}

/** The terrain under a square, full screen, with what it does and what stands on it. */
export function TilePreview() {
  const at = useInteraction((s) => s.tilePreview);
  const view = useGameStore((s) => s.view);
  const room = useGameStore((s) => s.room);
  if (!at || !view) return null;

  const half = Math.floor(view.size / 2);
  const name = view.tiles[(at.y + half) * view.size + (at.x + half)] ?? "normal";
  const terrain = terrainOf(name);
  const card = view.cards.find((c) => c.x === at.x && c.y === at.y);
  const leader = view.seats.find((s) => s.alive && s.leaderX === at.x && s.leaderY === at.y);
  const standing = card ? (catalogCard(card.num)?.name ?? "A face-down card") + (card.shared ? " (shared by the team: each of you moves it on your turn)" : "") : leader ? `${room?.seats[leader.index]?.name || "Deck leader"} (deck leader)` : null;

  return (
    <div className="fixed inset-0 z-[75] flex items-center justify-center bg-black/70 p-4 md:backdrop-blur-sm" onClick={closeTilePreview}>
      <div
        className="relative w-full max-w-sm overflow-hidden border-2 border-yellow-700 bg-gray-900 font-mono text-sm text-white shadow-2xl [@media(max-height:500px)]:flex [@media(max-height:500px)]:max-w-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        <button onClick={closeTilePreview} className="absolute right-3 top-3 z-10 flex h-9 w-9 items-center justify-center bg-black/60 text-lg text-white/70 hover:text-white pointer-coarse:h-11 pointer-coarse:w-11" aria-label="Close terrain details">
          ✕
        </button>
        <div className="flex aspect-square w-full items-center justify-center dotr-theme-surface [@media(max-height:500px)]:w-2/5">
          <SpinningTerrainTile textureUrl={terrain.textureUrl} className="w-[58%]" />
        </div>
        <div className="space-y-2 border-t-2 border-yellow-700 p-4 [@media(max-height:500px)]:border-l-2 [@media(max-height:500px)]:border-t-0">
          <p className="text-lg font-bold text-yellow-400">{terrain.name} <span className="text-xs font-normal text-white/50">({at.x}, {at.y})</span></p>
          <p className="text-white/85">{terrainNote(name)}</p>
          {standing && <p className="text-white/60">Standing here: <span className="text-white">{standing}</span></p>}
        </div>
      </div>
    </div>
  );
}

// The bar's frame: green with a lighter middle band on my turn, red on the opponent's; gold border either way.
// The Hud's seat panels share these gradients: green for your side, red for the opponent's.
export const GRADIENT_MINE = "bg-[linear-gradient(to_bottom,#14301f,#3f7a5c_50%,#14301f)]";
export const GRADIENT_ENEMY = "bg-[linear-gradient(to_bottom,#3a1010,#8a2a2a_50%,#3a1010)]";

const TONE: Record<string, string> = {
  buff: "border-emerald-400/50 bg-emerald-900/60 text-emerald-200",
  debuff: "border-rose-400/50 bg-rose-900/60 text-rose-200",
  info: "border-white/20 bg-white/10 text-white/80",
  trait: "border-sky-400/40 bg-sky-900/50 text-sky-200",
};

const titleCase = (s: string) => s.replace(/(^|[-\s])\w/g, (c) => c.toUpperCase()).replace(/-/g, " ");

/** ATK or DEF in the overview: green or red, with the change, when it differs from `base`. */
function Stat({ label, value, base }: { label: string; value: number; base: number; }) {
  const diff = value - base;
  const color = diff > 0 ? "text-emerald-300" : diff < 0 ? "text-rose-300" : "text-white";
  return (
    <span className="flex items-baseline justify-end gap-1 whitespace-nowrap">
      <span className="text-[10px] text-white/60">{label}</span>
      <b className={`tabular-nums ${color}`}>{value}</b>
      {diff !== 0 && <span className={`text-[10px] ${color}`}>{diff > 0 ? "+" : ""}{diff}</span>}
    </span>
  );
}

/**
 * The card in focus at a glance, in one box at the top of the action bar:
 * whose it is, what sort of card (its type line and the kinds of effect it
 * has), its ATK and DEF against the printed card, and everything affecting it
 * on the field (spellbound, power-ups, auras, terrain). Any card on the board,
 * ours or the enemy's, is one tap away. With one of our monsters picked up,
 * the strength shown is on the square under the cursor, so a move onto
 * terrain it is weak on shows before it is made. Tapping it opens the inspector.
 */
export function CardOverview({ mode }: { mode: Mode; }) {
  const cursor = useInteraction((s) => s.cursor);
  const view = useGameStore((s) => s.view);
  const perspective = useGameStore(selectPerspective);
  if (!view || (mode.kind !== "browse" && mode.kind !== "card")) return null;
  const card = mode.kind === "card" ? view.cards.find((c) => c.id === mode.cardId) : view.cards.find((c) => c.x === cursor.x && c.y === cursor.y);
  if (!card) return null;

  const def = card.hidden ? undefined : catalogCard(card.num);
  const myTeam = view.seats[perspective]?.team;
  const whose = card.owner === perspective ? "Yours" : view.seats[card.owner]?.team === myTeam ? "Ally" : "Enemy";
  const monster = def?.kind === "monster";
  const name = def?.name ?? "Face-down card";

  // The type line: "Effect Monster · Dragon · Light · ★8", or what little we know of a hidden card.
  const typeLine = def
    ? [def.category ?? titleCase(def.kind), ...(monster ? [def.type && titleCase(def.type), def.attribute && titleCase(def.attribute), def.level ? `★${def.level}` : ""] : [])].filter(Boolean).join(" · ")
    : [card.class && titleCase(card.class), card.type && titleCase(card.type)].filter(Boolean).join(" · ") || "Unknown: attack it or flip it to find out";

  // Strength where it stands, or (picked up) on the square under the cursor.
  const half = Math.floor(view.size / 2);
  const tileAt = (x: number, y: number) => view.tiles[(y + half) * view.size + (x + half)] ?? "normal";
  const aiming = mode.kind === "card" && (cursor.x !== card.x || cursor.y !== card.y);
  const ground = aiming ? tileAt(cursor.x, cursor.y) : tileAt(card.x, card.y);
  const there = (aiming && view.legal?.strength?.[card.id]?.[ground]) || { atk: card.atk, def: card.def };
  // What that ground adds: the strength there, less the strength without the current square's bonus.
  const bonus = aiming ? there.atk - (card.atk - (card.terrain ?? 0)) : card.terrain ?? 0;

  // Short labels, the full sentence on hover; `kind` is for the icons that will replace the labels.
  const chips: { kind: string; label: string; detail: string; tone: string; }[] = [];
  for (const t of def?.traits ?? []) chips.push({ kind: "trait", label: t, detail: t, tone: "trait" });
  if (monster && bonus) {
    const amount = `${bonus > 0 ? "+" : ""}${bonus}`;
    const name = terrainOf(ground).name;
    chips.push({ kind: "terrain", label: `${aiming ? "→ " : ""}${name} ${amount}`, detail: `${amount} ATK/DEF ${aiming ? "moving onto" : "on"} ${name}`, tone: bonus > 0 ? "buff" : "debuff" });
  }
  for (const st of card.status ?? []) chips.push(st);
  if (card.acted && card.owner === view.turn && !card.spellbound) chips.push({ kind: "acted", label: "Acted", detail: "Done this turn", tone: "info" });

  return (
    <button
      onClick={() => inspectCard(card.id)}
      className="col-span-full flex min-w-0 items-start gap-2 border border-white/20 bg-black/60 px-2.5 py-1.5 text-left hover:border-yellow-400 sm:w-full"
      aria-label={`${name}: details`}
    >
      <span className="flex min-w-0 flex-1 flex-col gap-1">
        <span className="flex min-w-0 items-center gap-2">
          <span className={`shrink-0 px-1 text-[10px] font-bold uppercase ${whose === "Enemy" ? "bg-rose-800/80" : "bg-emerald-800/80"}`}>{whose}</span>
          <span className="truncate font-bold text-yellow-200">{name}</span>
        </span>
        <span className="truncate text-[10px] text-white/60">{typeLine}</span>
        {chips.length > 0 && (
          <span className="flex flex-wrap gap-0.5">
            {chips.map((c, i) => <span key={i} data-kind={c.kind} title={c.detail} className={`whitespace-nowrap border px-1 py-px text-[9px] leading-tight ${TONE[c.tone] ?? TONE.info}`}>{c.label}</span>)}
          </span>
        )}
      </span>
      {monster && (
        <span className="flex shrink-0 flex-col items-end border-l border-white/15 pl-2">
          <Stat label="ATK" value={there.atk} base={def?.atk ?? there.atk} />
          <Stat label="DEF" value={there.def} base={def?.def ?? there.def} />
        </span>
      )}
    </button>
  );
}

/** Short label for narrow screens so the command row stays on one clean line inside the center box. */
const SHORT_ACTION_TEXT: Record<string, string> = {
  "Next piece": "Next",
  "Graveyard": "Grave",
  "Move / confirm on card": "Move / OK",
  "Confirm on card": "Confirm",
  "Move / attack": "Move / Atk",
  "Flip / activate": "Flip",
  "Step / summon": "Step",
  "Summon here": "Place",
  "Mark to fuse": "Fuse",
  "Next graveyard": "Next grave",
};

/** Medieval Duelists of the Roses beveled plaque palette for commands inside the center HUD box. */
function dotrCommandStyle(action: Hint[0], text: string): string {
  if (action === "COMMIT") {
    return "border-amber-300/80 bg-[linear-gradient(180deg,#6e4e14,#3d2907)] text-amber-100 hover:brightness-125";
  }
  if (action === "CANCEL") {
    return "border-rose-400/65 bg-[linear-gradient(180deg,#61120e,#330604)] text-rose-100 hover:brightness-125";
  }
  if (action === "DETAILS") {
    return "border-amber-400/65 bg-[linear-gradient(180deg,#4e3110,#291705)] text-amber-200 hover:brightness-125";
  }
  if (text === "Play" || text.startsWith("Summon")) {
    return "dotr-theme-action-bevel text-white hover:brightness-125";
  }
  return "dotr-theme-cmd";
}

/**
 * Authentic 3-panel Duelists of the Roses bottom HUD:
 * - Left: Ornate gold-framed crimson CardFace preview box crowned with filigree arch
 * - Center: Ornate gold-framed crimson inspector & command box crowned with studded gold crest
 *   - Top 2x2 PS2 grid: Large Card Name + Type/Attribute/Effect on the left, stacked [𝒜 ATK] / [𝒟 DEF] on the right
 *   - Bottom strip: Integrated beveled command plaques + utility buttons & End Turn
 * - Right: Ornate gold-framed crimson Terrain box with continuously rotating 3D perspective tile & black nameplate.
 */
function DotrBottomInspector({
  mode,
  commandRow,
  phoneTools,
}: {
  mode: Mode;
  commandRow: React.ReactNode;
  /** Phones only: chat, mic and End turn, in the gap between the card and terrain previews. */
  phoneTools?: React.ReactNode;
}) {
  const cursor = useInteraction((s) => s.cursor);
  const view = useGameStore((s) => s.view)!;
  const room = useGameStore((s) => s.room);
  const perspective = useGameStore(selectPerspective);

  const half = Math.floor(view.size / 2);
  const tileAt = (x: number, y: number) => view.tiles[(y + half) * view.size + (x + half)] ?? "normal";
  const cursorTerrainType = tileAt(cursor.x, cursor.y);
  const terrain = terrainOf(cursorTerrainType);
  const terrainLabel = dotrTerrainLabel(terrain.type, terrain.name);

  const card =
    mode.kind === "card"
      ? view.cards.find((c) => c.id === mode.cardId)
      : view.cards.find((c) => c.x === cursor.x && c.y === cursor.y);
  const leader = !card
    ? view.seats.find((s) => s.alive && s.leaderX === cursor.x && s.leaderY === cursor.y)
    : undefined;

  const def = card && !card.hidden ? catalogCard(card.num) : undefined;
  const leaderDef = leader && leader.leaderNum >= 0 ? catalogCard(leader.leaderNum) : undefined;
  const myTeam = view.seats[perspective]?.team;
  const cardWhose = card
    ? card.owner === perspective
      ? "Yours"
      : view.seats[card.owner]?.team === myTeam
        ? "Ally"
        : "Enemy"
    : undefined;

  // Live strength on current square or target square while aiming a picked-up monster
  const aiming = !!card && mode.kind === "card" && (cursor.x !== card.x || cursor.y !== card.y);
  const ground = card ? (aiming ? cursorTerrainType : tileAt(card.x, card.y)) : cursorTerrainType;
  const there =
    card && ((aiming && view.legal?.strength?.[card.id]?.[ground]) || { atk: card.atk, def: card.def });
  const bonus =
    card && def?.kind === "monster"
      ? aiming && there
        ? there.atk - (card.atk - (card.terrain ?? 0))
        : card.terrain ?? 0
      : 0;

  const baseAtk = def?.atk ?? there?.atk ?? 0;
  const baseDef = def?.def ?? there?.def ?? 0;
  const atkColor =
    there && there.atk > baseAtk
      ? "text-emerald-300"
      : there && there.atk < baseAtk
        ? "text-rose-300"
        : "text-white";
  const defColor =
    there && there.def > baseDef
      ? "text-emerald-300"
      : there && there.def < baseDef
        ? "text-rose-300"
        : "text-white";

  const focusSeat = card ? card.owner : leader?.index;

  const canInspectInfo = (!!card && !card.hidden) || (!!leader && leader.leaderNum >= 0);
  const openFocusedDetails = () => {
    if (card && !card.hidden) inspectCard(card.id);
    else if (leader && leader.leaderNum >= 0) inspectCursorCard();
  };

  const hasMonsterEffect =
    def?.kind === "monster" &&
    (!!def.text || (def.traits?.length ?? 0) > 0 || !!def.category?.toLowerCase().includes("effect"));

  return (
    <div
      ref={trackInspector}
      // The bar wears the rose of whoever owns the card or leader in focus; otherwise our own (the page's).
      data-rose={focusSeat !== undefined ? roseOf(room, view, focusSeat) : undefined}
      className="hud-scale-bottom pointer-events-none absolute left-0 bottom-(--hud-bottom) z-40 px-[max(0.375rem,env(safe-area-inset-left))] sm:px-4 lg:px-8"
    >
      {/* Stacked (phones, upright tablets): the card and terrain previews sit on top, the centre box spans the full width under them */}
      <div className="mx-auto flex w-full max-w-[90rem] flex-wrap items-end justify-between gap-x-1.5 gap-y-3 spread:flex-nowrap spread:justify-start spread:gap-2.5">
        {/* LEFT BOX: Ornate Gold & Rose-Themed Card Preview Window */}
        <div className="pointer-events-auto relative h-[6.5rem] w-[4.85rem] shrink-0 dotr-theme-surface sm:h-[9.2rem] sm:w-[6.9rem] lg:h-[10.25rem] lg:w-[7.7rem]">
          <img
            src={crestArchMdUrl}
            alt=""
            aria-hidden
            draggable={false}
            className="pointer-events-none absolute left-1/2 top-0 z-30 h-3.5 w-[80%] -translate-x-1/2 -translate-y-[72%] select-none object-contain drop-shadow-[0_2px_3px_#000] sm:h-5"
          />
          <OrnateGoldFrame borderPx={10} />
          {card ? (
            <button
              type="button"
              disabled={!!card.hidden}
              onClick={!card.hidden ? () => inspectCard(card.id) : undefined}
              className={`relative z-10 flex size-full items-center justify-center overflow-hidden p-1.5 sm:p-2 ${
                !card.hidden ? "cursor-pointer transition-transform hover:brightness-110 active:scale-95" : "cursor-default"
              }`}
              title={def ? `Inspect ${def.name}` : "Face-down card"}
              aria-label={def ? `Inspect ${def.name}` : "Face-down card"}
            >
              <div className="aspect-[68/98] h-full max-w-full shadow-[0_2px_8px_rgba(0,0,0,0.9)]">
                <CardFace
                  num={card.hidden ? HIDDEN_NUM : card.num}
                  atk={there?.atk}
                  def={there?.def}
                  terrain={bonus}
                  rarity={card.rarity}
                  className="h-full w-full"
                />
              </div>
            </button>
          ) : leader && leaderDef ? (
            <button
              type="button"
              onClick={inspectCursorCard}
              className="relative z-10 flex size-full cursor-pointer items-center justify-center overflow-hidden p-1.5 transition-transform hover:brightness-110 active:scale-95 sm:p-2"
              title={`Inspect deck leader: ${leaderDef.name}`}
              aria-label={`Inspect deck leader: ${leaderDef.name}`}
            >
              <div className="relative aspect-[68/98] h-full max-w-full shadow-[0_2px_8px_rgba(0,0,0,0.9)]">
                <CardFace num={leader.leaderNum} className="h-full w-full" />
                <img
                  src={ROSE_EMBLEM[roseOf(room, view, leader.index)]}
                  alt=""
                  draggable={false}
                  className="pointer-events-none absolute bottom-1 right-1 size-4 drop-shadow-[0_1px_2px_#000] sm:size-5"
                />
              </div>
            </button>
          ) : (
            <div className="size-full" aria-hidden />
          )}
        </div>

        {/* Phones: the gap between the two previews holds one row: chat, End turn, mic */}
        {phoneTools && (
          <div className="pointer-events-auto flex min-w-0 flex-1 flex-col items-center justify-end gap-2 self-stretch pb-1 spread:hidden">
            {phoneTools}
          </div>
        )}

        {/* CENTER BOX: Authentic PS2 DotR Proportions (Big Name & Type on Left + Stacked [𝒜 ATK] / [𝒟 DEF] on Right) + Command Strip */}
        <div className="pointer-events-auto relative flex min-w-0 flex-1 flex-col justify-between gap-1.5 px-2.5 py-2 dotr-theme-surface stacked:order-last stacked:basis-full sm:px-3.5 sm:py-2.5 lg:px-4 lg:py-3">
          <img
            src={crestStuddedWideUrl}
            alt=""
            aria-hidden
            draggable={false}
            className="pointer-events-none absolute left-1/2 top-0 z-30 h-3.5 w-auto -translate-x-1/2 -translate-y-[74%] select-none drop-shadow-[0_2px_3px_#000] sm:h-5"
          />
          <OrnateGoldFrame borderPx={11} />

          {/* Command bar along the top of the center box, above the card's stats */}
          <div className="relative z-10 flex flex-wrap items-center gap-1 border-b pb-1.5 dotr-divider sm:flex-nowrap sm:gap-1.5">
            {commandRow}
          </div>

          {/* MAIN PS2 2-COLUMN x 2-ROW CARD PREVIEW (phones: name, then type | ATK | DEF on one line) */}
          <div
            onClick={canInspectInfo ? openFocusedDetails : undefined}
            className={`relative z-10 grid grid-cols-[minmax(0,1fr)_auto_auto] gap-1 max-sm:[&>*:not(.inspect-stat):not(.inspect-type)]:col-span-3 sm:grid-cols-[minmax(0,1.45fr)_minmax(0,1fr)] sm:gap-x-2 sm:gap-y-1.5 ${
              canInspectInfo ? "cursor-pointer" : ""
            }`}
          >
            {card?.hidden ? (
              <>
                {/* Hidden Card Top-Left: "? ? ? ? ? ? ? ? ? ? ? ?" */}
                <div className="flex h-7 min-w-0 items-center px-2.5 dotr-theme-bevel sm:h-9 sm:px-3.5 lg:h-[42px]">
                  {card.class || card.type ? (
                    <span className="flex min-w-0 items-center gap-2.5 truncate font-sans text-sm font-extrabold tracking-wider text-amber-200 dotr-text-shadow sm:text-[19px] lg:text-[22px]">
                      <span className="whitespace-nowrap tracking-[0.22em] text-white">? ? ? ?</span>
                      <span className="truncate text-xs uppercase text-amber-300 sm:text-base">
                        {[card.type && titleCase(card.type), card.class && titleCase(card.class)].filter(Boolean).join(" · ")}
                      </span>
                    </span>
                  ) : (
                    <span className="truncate whitespace-nowrap font-sans text-sm font-extrabold tracking-[0.22em] text-white dotr-text-shadow sm:text-[20px] sm:tracking-[0.28em] lg:text-[24px]">
                      ? ? ? ? ? ? ? ? ? ? ? ?
                    </span>
                  )}
                </div>
                <div className="hidden sm:block" aria-hidden />

                {/* Hidden Card Bottom-Left: [Slot] + [? ? ? ? ?] + [Slot] */}
                <div className="flex h-7 min-w-0 items-center gap-1.5 max-sm:order-1 sm:h-9 lg:h-[42px]">
                  <DotrTypeIcon
                    kind={card.class}
                    monsterType={card.type}
                    className="size-7 sm:size-9 lg:size-[42px]"
                    title={card.type || card.class ? `Scouted: ${card.type ?? card.class}` : "Unknown card type"}
                  />
                  <div className="flex h-full min-w-[7rem] items-center px-3 dotr-theme-accent-bevel sm:min-w-[11rem] sm:px-4">
                    <span className="font-sans text-sm font-extrabold tracking-[0.24em] text-white dotr-text-shadow sm:text-[20px] sm:tracking-[0.3em] lg:text-[24px]">
                      ? ? ? ? ?
                    </span>
                  </div>
                  {card.spellbound ? (
                    <img
                      src={statusSpellboundUrl}
                      alt="Spellbound"
                      title="Spellbound"
                      draggable={false}
                      className="size-7 shrink-0 sm:size-9 lg:size-[42px]"
                    />
                  ) : (
                    <span className="inline-block size-7 shrink-0 dotr-icon-slot sm:size-9 lg:size-[42px]" aria-hidden />
                  )}
                </div>
                <div className="hidden sm:block" aria-hidden />
              </>
            ) : def && card && def.kind === "monster" && there ? (
              <>
                {/* MONSTER ROW 1 LEFT: Big Card Name */}
                <div className="flex h-7 min-w-0 items-center justify-between gap-2 px-2.5 dotr-theme-bevel sm:h-9 sm:px-3.5 lg:h-[42px]">
                  <span className="truncate font-sans text-sm font-extrabold tracking-[0.07em] text-white dotr-text-shadow sm:text-[20px] lg:text-[24px]">
                    {def.name}
                  </span>
                  <span className="flex shrink-0 items-center gap-1.5 whitespace-nowrap">
                    {(def.level ?? 0) > 0 && (
                      <span className="font-sans text-xs font-extrabold text-amber-300 dotr-text-shadow sm:text-sm">
                        ★{def.level}
                      </span>
                    )}
                    {cardWhose && cardWhose !== "Yours" && (
                      <span
                        className={`px-1.5 py-0.5 text-[9px] font-extrabold uppercase text-white sm:text-[10px] ${
                          cardWhose === "Enemy"
                            ? "bg-red-900/90 ring-1 ring-amber-400/50"
                            : "bg-teal-900/90 ring-1 ring-amber-400/50"
                        }`}
                      >
                        {cardWhose}
                      </span>
                    )}
                  </span>
                </div>

                {/* MONSTER ROW 1 RIGHT: [𝒜] + Big Right-Aligned ATK */}
                <div className="inspect-stat flex h-7 min-w-0 items-center gap-0.5 max-sm:order-2 sm:gap-1.5 sm:h-9 lg:h-[42px]">
                  <img
                    src={statusEffectAUrl}
                    alt="ATK"
                    title="Attack"
                    draggable={false}
                    className="size-6 shrink-0 select-none sm:size-9 lg:size-[42px]"
                  />
                  <div className="flex h-full min-w-0 flex-1 items-center justify-end gap-2 px-1.5 dotr-theme-bevel sm:px-5">
                    {bonus !== 0 && (
                      <span
                        className={`font-mono text-[10px] font-bold max-sm:hidden sm:text-xs ${
                          bonus > 0 ? "text-emerald-300" : "text-rose-300"
                        }`}
                        title={`${bonus > 0 ? "+" : ""}${bonus} ATK/DEF ${aiming ? "moving onto" : "on"} ${terrain.name}`}
                      >
                        {bonus > 0 ? `+${bonus}` : bonus}
                      </span>
                    )}
                    <span
                      className={`font-sans text-sm font-extrabold tracking-normal tabular-nums sm:tracking-[0.18em] dotr-text-shadow sm:text-[21px] lg:text-[25px] ${atkColor}`}
                    >
                      {there.atk}
                    </span>
                  </div>
                </div>

                {/* MONSTER ROW 2 LEFT: [Type Icon] + Big Uppercase Type ("AQUA") + [Attr Orb] + [Effect Plaque] + Status Badges */}
                <div className="inspect-type flex h-7 min-w-0 items-center gap-1 max-sm:order-1 sm:h-9 sm:gap-1.5 lg:h-[42px]">
                  <DotrTypeIcon
                    kind="monster"
                    monsterType={def.type}
                    className="size-7 sm:size-9 lg:size-[42px]"
                    title={def.type ? titleCase(def.type) : "Monster"}
                  />
                  <div className="flex h-full min-w-0 flex-1 items-center px-2.5 dotr-theme-accent-bevel sm:px-3.5">
                    <span className="truncate font-sans text-xs font-extrabold uppercase tracking-[0.08em] text-white dotr-text-shadow sm:text-[19px] sm:tracking-[0.12em] lg:text-[22px]">
                      {(def.type ?? "MONSTER").replace(/-/g, " ")}
                    </span>
                  </div>
                  <DotrAttrOrb
                    attribute={def.attribute}
                    className="size-7 sm:size-9 lg:size-[42px]"
                    title={def.attribute ? titleCase(def.attribute) : undefined}
                  />
                  {hasMonsterEffect && (
                    <img
                      src={plaqueEffectUrl}
                      alt="Effect"
                      title={def.text || def.traits?.join(" · ") || "Effect Monster"}
                      draggable={false}
                      className="h-7 w-auto shrink-0 select-none max-sm:hidden sm:h-9 lg:h-[42px]"
                    />
                  )}
                  {bonus > 0 && (
                    <img
                      src={statusTerrainUpUrl}
                      alt="Terrain bonus"
                      title={`+${bonus} ATK/DEF on ${terrainLabel}`}
                      draggable={false}
                      className="size-7 shrink-0 max-sm:hidden sm:size-9 lg:size-[42px]"
                    />
                  )}
                  {bonus < 0 && (
                    <img
                      src={statusTerrainDownUrl}
                      alt="Terrain penalty"
                      title={`${bonus} ATK/DEF on ${terrainLabel}`}
                      draggable={false}
                      className="size-7 shrink-0 max-sm:hidden sm:size-9 lg:size-[42px]"
                    />
                  )}
                  {!!card.spellbound && (
                    <img
                      src={statusSpellboundUrl}
                      alt="Spellbound"
                      title="Spellbound"
                      draggable={false}
                      className="size-7 shrink-0 sm:size-9 lg:size-[42px]"
                    />
                  )}
                </div>

                {/* MONSTER ROW 2 RIGHT: [𝒟] + Big Right-Aligned DEF (stacked directly under ATK) */}
                <div className="inspect-stat flex h-7 min-w-0 items-center gap-0.5 max-sm:order-2 sm:gap-1.5 sm:h-9 lg:h-[42px]">
                  <img
                    src={statusDefenseUrl}
                    alt="DEF"
                    title="Defense"
                    draggable={false}
                    className="size-6 shrink-0 select-none sm:size-9 lg:size-[42px]"
                  />
                  <div className="flex h-full min-w-0 flex-1 items-center justify-end gap-2 px-1.5 dotr-theme-bevel sm:px-5">
                    {card.defense && (
                      <span className="font-mono text-[10px] font-bold uppercase text-cyan-200/85 max-sm:hidden sm:text-xs">
                        DEF
                      </span>
                    )}
                    <span
                      className={`font-sans text-sm font-extrabold tracking-normal tabular-nums sm:tracking-[0.18em] dotr-text-shadow sm:text-[21px] lg:text-[25px] ${defColor}`}
                    >
                      {there.def}
                    </span>
                  </div>
                </div>
              </>
            ) : def && card ? (
              <>
                {/* SPELL / TRAP / POWER-UP / RITUAL */}
                <div className="flex h-7 min-w-0 items-center justify-between gap-2 px-2.5 dotr-theme-bevel sm:h-9 sm:px-3.5 lg:h-[42px]">
                  <span className="truncate font-sans text-sm font-extrabold tracking-[0.07em] text-white dotr-text-shadow sm:text-[20px] lg:text-[24px]">
                    {def.name}
                  </span>
                  {cardWhose && cardWhose !== "Yours" && (
                    <span
                      className={`shrink-0 px-1.5 py-0.5 text-[9px] font-extrabold uppercase text-white sm:text-[10px] ${
                        cardWhose === "Enemy"
                          ? "bg-red-900/90 ring-1 ring-amber-400/50"
                          : "bg-teal-900/90 ring-1 ring-amber-400/50"
                      }`}
                    >
                      {cardWhose}
                    </span>
                  )}
                </div>

                {/* Right column spanning both rows for readable spell/trap effect text */}
                <div className="hidden min-w-0 items-center px-3 py-1 dotr-theme-bevel sm:row-span-2 sm:flex">
                  <p className="line-clamp-2 font-sans text-xs font-semibold leading-snug text-amber-50/95 dotr-text-shadow lg:text-sm">
                    {def.text || `${titleCase(def.category ?? def.kind)} card.`}
                  </p>
                </div>

                <div className="flex h-7 min-w-0 items-center gap-1.5 max-sm:order-1 sm:h-9 lg:h-[42px]">
                  <DotrTypeIcon
                    kind={def.kind}
                    category={def.category}
                    className="size-7 sm:size-9 lg:size-[42px]"
                    title={def.category ?? titleCase(def.kind)}
                  />
                  <div className="flex h-full min-w-0 flex-1 items-center px-2.5 dotr-theme-accent-bevel sm:px-3.5">
                    <span className="truncate font-sans text-sm font-extrabold uppercase tracking-[0.12em] text-white dotr-text-shadow sm:text-[19px] lg:text-[22px]">
                      {def.category ?? def.kind}
                    </span>
                  </div>
                  <DotrAttrOrb
                    attribute={def.kind === "trap" ? "trap" : "spell"}
                    className="size-7 sm:size-9 lg:size-[42px]"
                    title={titleCase(def.kind)}
                  />
                  <img
                    src={plaqueEffectUrl}
                    alt="Effect"
                    title={def.text || undefined}
                    draggable={false}
                    className="h-7 w-auto shrink-0 select-none sm:h-9 lg:h-[42px]"
                  />
                </div>
              </>
            ) : leader ? (
              <>
                {/* DECK LEADER: Big Name + Rank on Left, Stacked [𝒜 ATK] / [𝒟 DEF] on Right */}
                <div className="flex h-7 min-w-0 items-center justify-between gap-2 px-2.5 dotr-theme-bevel sm:h-9 sm:px-3.5 lg:h-[42px]">
                  <span className="truncate font-sans text-sm font-extrabold tracking-[0.07em] text-white dotr-text-shadow sm:text-[20px] lg:text-[24px]">
                    {leaderDef?.name ?? (room?.seats[leader.index]?.name || "Deck Leader")}
                  </span>
                  <span className="shrink-0 whitespace-nowrap font-sans text-xs font-extrabold text-amber-300 dotr-text-shadow sm:text-sm">
                    RANK {leader.rank ?? 1}
                  </span>
                </div>

                <div className="inspect-stat flex h-7 min-w-0 items-center gap-0.5 max-sm:order-2 sm:gap-1.5 sm:h-9 lg:h-[42px]">
                  <img
                    src={statusEffectAUrl}
                    alt="ATK"
                    title="Leader Card Attack"
                    draggable={false}
                    className="size-6 shrink-0 select-none sm:size-9 lg:size-[42px]"
                  />
                  <div className="flex h-full min-w-0 flex-1 items-center justify-end px-1.5 dotr-theme-bevel sm:px-5">
                    <span className="font-sans text-sm font-extrabold tracking-normal tabular-nums sm:tracking-[0.18em] text-white dotr-text-shadow sm:text-[21px] lg:text-[25px]">
                      {leaderDef?.atk ?? "—"}
                    </span>
                  </div>
                </div>

                <div className="inspect-type flex h-7 min-w-0 items-center gap-1 max-sm:order-1 sm:h-9 sm:gap-1.5 lg:h-[42px]">
                  <DotrTypeIcon
                    kind="monster"
                    monsterType={leaderDef?.type}
                    className="size-7 sm:size-9 lg:size-[42px]"
                    title={leaderDef?.type ? titleCase(leaderDef.type) : "Deck Leader"}
                  />
                  <div className="flex h-full min-w-0 flex-1 items-center justify-between gap-2 overflow-hidden px-2.5 dotr-theme-accent-bevel sm:px-3.5">
                    <span className="truncate font-sans text-xs font-extrabold uppercase tracking-[0.1em] text-white dotr-text-shadow sm:text-[18px] lg:text-[21px]">
                      {(leaderDef?.type ?? "LEADER").replace(/-/g, " ")}
                    </span>
                    <span className="shrink-0 whitespace-nowrap font-sans text-xs font-extrabold text-amber-200 dotr-text-shadow sm:text-sm">
                      LP {leader.lp}
                    </span>
                  </div>
                  <DotrAttrOrb
                    attribute={leaderDef?.attribute}
                    className="size-7 sm:size-9 lg:size-[42px]"
                    title={leaderDef?.attribute ? titleCase(leaderDef.attribute) : undefined}
                  />
                </div>

                <div className="inspect-stat flex h-7 min-w-0 items-center gap-0.5 max-sm:order-2 sm:gap-1.5 sm:h-9 lg:h-[42px]">
                  <img
                    src={statusDefenseUrl}
                    alt="DEF"
                    title="Leader Card Defense"
                    draggable={false}
                    className="size-6 shrink-0 select-none sm:size-9 lg:size-[42px]"
                  />
                  <div className="flex h-full min-w-0 flex-1 items-center justify-end px-1.5 dotr-theme-bevel sm:px-5">
                    <span className="font-sans text-sm font-extrabold tracking-normal tabular-nums sm:tracking-[0.18em] text-white dotr-text-shadow sm:text-[21px] lg:text-[25px]">
                      {leaderDef?.def ?? "—"}
                    </span>
                  </div>
                </div>
              </>
            ) : (
              <>
                {/* EMPTY TILE */}
                <div className="flex h-7 min-w-0 items-center justify-between gap-2 px-2.5 dotr-theme-bevel sm:h-9 sm:px-3.5 lg:h-[42px]">
                  <span className="truncate font-sans text-sm font-extrabold tracking-[0.1em] text-amber-100 dotr-text-shadow sm:text-[20px] lg:text-[24px]">
                    {terrainLabel}
                  </span>
                  <span className="shrink-0 whitespace-nowrap font-mono text-xs text-white/75 sm:text-sm">
                    ({cursor.x}, {cursor.y})
                  </span>
                </div>
                <div className="hidden sm:block" aria-hidden />

                <div className="flex h-7 min-w-0 items-center gap-1.5 sm:col-span-2 sm:h-9 lg:h-[42px]">
                  <span className="inline-block size-7 shrink-0 dotr-icon-slot sm:size-9 lg:size-[42px]" aria-hidden />
                  <div className="flex h-full min-w-0 flex-1 items-center px-2.5 dotr-theme-accent-bevel sm:px-3.5">
                    <span className="truncate font-sans text-xs font-bold text-white/95 dotr-text-shadow sm:text-sm lg:text-base">
                      {terrainNote(terrain.type)}
                    </span>
                  </div>
                </div>
              </>
            )}
          </div>
        </div>

        {/* RIGHT BOX: Ornate Gold & Rose-Themed Continuously Rotating 3D Terrain Window + Nameplate */}
        <button
          type="button"
          onClick={inspectCursorTile}
          aria-label={`${terrainLabel} terrain: details`}
          title={`${terrainLabel} (${terrain.name}): ${terrainNote(terrain.type)}`}
          className="pointer-events-auto relative flex h-[6.5rem] w-[4.85rem] shrink-0 cursor-pointer flex-col justify-between dotr-theme-surface transition-transform hover:brightness-110 active:scale-95 sm:h-[9.2rem] sm:w-[7.25rem] lg:h-[10.25rem] lg:w-[8.25rem]"
        >
          <img
            src={crestArchMdUrl}
            alt=""
            aria-hidden
            draggable={false}
            className="pointer-events-none absolute left-1/2 top-0 z-30 h-3.5 w-[78%] -translate-x-1/2 -translate-y-[72%] select-none object-contain drop-shadow-[0_2px_3px_#000] sm:h-5"
          />
          <OrnateGoldFrame borderPx={11} />

          {/* Continuously Rotating 3D Extruded Terrain Tile Slab */}
          <div className="relative z-10 flex min-h-0 flex-1 w-full items-center justify-center overflow-visible px-2 pt-1.5 sm:px-3 sm:pt-2">
            <SpinningTerrainTile textureUrl={terrain.textureUrl} className="w-[64%]" />
          </div>

          {/* Bottom Terrain Nameplate ("MEADOW", "FOREST", "SEA", etc.) */}
          <span className="relative z-10 mx-[5px] mb-[5px] flex h-4 items-center justify-center px-1 dotr-terrain-plate sm:mx-[7px] sm:mb-[7px] sm:h-6">
            <span className="inline-block origin-center scale-x-90 truncate font-sans text-[10px] font-extrabold uppercase tracking-[0.14em] text-white dotr-text-shadow sm:text-[15px]">
              {terrainLabel}
            </span>
          </span>
        </button>
      </div>
    </div>
  );
}

/** What each button does right now, integrated inside the center box of the 3-panel Duelists of the Roses bottom bar. */
export function ActionBar() {
  const mode = useInteraction((s) => s.mode);
  const device = useInteraction((s) => s.device);
  const busy = useInteraction((s) => s.busy);
  const view = useGameStore((s) => s.view);
  const seat = useGameStore((s) => s.seat);
  const logOpen = useLogOpen((s) => s.open);
  const logWide = useLogOpen((s) => s.wide);
  const replaying = useReplaying();
  if (!view || (view.phase !== "playing" && !replaying)) return null;

  const knockedOut = seat >= 0 && view.seats[seat] && !view.seats[seat].alive;
  const choosing = view.pending?.seat === seat;
  const myTurn = view.turn === seat && !view.pending;
  const enemyTurn = seat >= 0 && !myTurn && !choosing;
  const label = (action: Hint[0]) =>
    action === "COMMIT" ? "" : device === "gamepad" ? GLYPHS.gamepad[action] : keyFor(action).toUpperCase();
  const hints = hintsFor(mode, choosing, stagedDefense(view, mode), myTurn);
  const staged = mode.kind === "card" && (mode.flip || mode.switchPosition);

  // Small utility buttons (chat log on phones + voice mic) sit unobtrusively at top-right of Row 1.
  const headerTools = (
    <>
      <button
        type="button"
        onClick={() => useLogOpen.setState({ open: !logOpen })}
        className="flex h-5 w-5 shrink-0 items-center justify-center border border-amber-500/45 bg-black/80 text-[11px] leading-none text-amber-100 hover:border-amber-300 sm:hidden"
        aria-label={logOpen ? (replaying ? "Hide the log" : "Hide the log and chat") : (replaying ? "Show the log" : "Show the log and chat")}
        title={logOpen ? "Hide log" : "Show log & chat"}
      >
        {logOpen ? "✕" : replaying ? "📜" : "💬"}
      </button>
      {!replaying && (
        <VoiceButton className="pointer-events-auto !h-5 !w-5 !border-amber-500/45 !bg-black/80 !text-[11px] leading-none hover:!border-amber-300 sm:!h-6 sm:!w-6" />
      )}
    </>
  );

  // Phones: chat, mic and End turn sit in the gap between the two previews, sized for a thumb.
  // From sm up the log follows `wide` (an upright tablet shows these tools too).
  const smUp = typeof window !== "undefined" && window.matchMedia("(min-width: 640px)").matches;
  const shown = smUp ? logWide : logOpen;
  // One row: chat on the left of End turn, the mic on its right.
  const phoneTools = (
    <div className="flex w-full items-center justify-center gap-2">
      <button
        type="button"
        onClick={() => (smUp ? setWideOpen(!logWide) : useLogOpen.setState({ open: !logOpen }))}
        className="flex size-10 shrink-0 items-center justify-center border border-amber-500/45 bg-black/80 text-base leading-none text-amber-100 active:border-amber-300"
        aria-label={shown ? (replaying ? "Hide the log" : "Hide the log and chat") : (replaying ? "Show the log" : "Show the log and chat")}
      >
        {shown ? "✕" : replaying ? "📜" : "💬"}
      </button>
      {myTurn && !knockedOut && (
        <button
          type="button"
          onClick={() => press("END_TURN")}
          disabled={busy}
          className="flex h-11 min-w-0 max-w-[11rem] flex-1 items-center justify-center border px-3 font-sans text-sm font-extrabold tracking-wide text-white shadow-sm shadow-black/80 dotr-theme-action-bevel dotr-text-shadow active:brightness-125 disabled:opacity-50"
        >
          End turn
        </button>
      )}
      {!replaying && <VoiceButton className="pointer-events-auto shrink-0 !border-amber-500/45" />}
    </div>
  );

  // While Hand or Graveyard modal sits over the board, keep a compact Rose-themed command bar.
  if (mode.kind === "hand" || mode.kind === "grave") {
    // Phones: two columns, so four actions make a 2x2 grid.
    const columns = Math.min(hints.length, 2);
    return (
      <div
        ref={trackBarHeight}
        className={`absolute inset-x-[max(0.375rem,env(safe-area-inset-left))] bottom-(--hud-bottom) z-40 mx-auto grid grid-cols-(--cols) gap-1.5 border border-amber-500/60 p-1.5 font-sans text-[11px] font-bold text-white dotr-theme-surface transition-opacity sm:max-w-2xl sm:flex sm:flex-wrap sm:justify-center sm:gap-1.5 sm:text-xs ${
          busy ? "opacity-50" : ""
        }`}
        style={{ "--cols": `repeat(${columns}, minmax(0, 1fr))` } as React.CSSProperties}
      >
        <OrnateGoldFrame borderPx={8} />
        {hints.map(([action, text]) => (
          <button
            key={action}
            type="button"
            disabled={enemyTurn || (action === "COMMIT" && !staged)}
            onClick={() => (action === "COMMIT" ? commitPicked() : press(action))}
            className={`relative z-10 flex h-10 min-w-0 items-center justify-center gap-1.5 border px-2.5 dotr-text-shadow sm:h-7 disabled:cursor-not-allowed disabled:opacity-40 sm:shrink-0 sm:px-3 ${dotrCommandStyle(action, text)}`}
          >
            {label(action) && (
              <kbd className={`border border-amber-300/30 bg-black/55 px-1 py-px font-mono text-[9px] font-bold text-amber-200 ${device === "gamepad" ? "" : "pointer-coarse:hidden max-md:hidden"}`}>
                {label(action)}
              </kbd>
            )}
            <span className="truncate">{text}</span>
          </button>
        ))}
      </div>
    );
  }

  const commandRow = knockedOut ? (
    <>
      <span className="font-sans text-[11px] font-bold tracking-wide dotr-hud-stat-text">
        Out of the duel · Spectating until it ends
      </span>
      <div className="ml-auto flex shrink-0 items-center gap-1 stacked:hidden">{headerTools}</div>
    </>
  ) : (
    <>
      <KeyboardHelpButton />
      {hints.map(([action, text]) => {
        const shortText = SHORT_ACTION_TEXT[text] ?? text;
        return (
          <button
            key={action}
            type="button"
            disabled={enemyTurn || (action === "COMMIT" && !staged)}
            onClick={() => (action === "COMMIT" ? commitPicked() : press(action))}
            className={`flex h-[22px] min-w-0 flex-1 items-center justify-center gap-1 whitespace-nowrap border px-1.5 font-sans text-[10px] font-extrabold tracking-wide shadow-sm shadow-black/80 dotr-text-shadow transition-[filter,border-color] disabled:cursor-not-allowed disabled:opacity-35 sm:h-[25px] sm:flex-none sm:px-2.5 sm:text-[11px] ${dotrCommandStyle(action, text)} ${
              busy ? "opacity-50" : ""
            }`}
          >
            {label(action) && (
              <kbd
                className={`border border-amber-300/30 bg-black/55 px-1 py-px font-mono text-[9px] font-bold leading-none text-amber-200 ${
                  device === "gamepad" ? "" : "pointer-coarse:hidden max-lg:hidden"
                }`}
              >
                {label(action)}
              </kbd>
            )}
            <span className="truncate sm:hidden">{shortText}</span>
            <span className="hidden truncate sm:inline">{text}</span>
          </button>
        );
      })}
      <div className="ml-auto flex shrink-0 items-center gap-1 stacked:hidden">
        {headerTools}
        {myTurn && (
          <button
            type="button"
            onClick={() => press("END_TURN")}
            disabled={busy}
            className="flex h-[22px] shrink-0 items-center justify-center gap-1 whitespace-nowrap border px-2 font-sans text-[10px] font-extrabold tracking-wide text-white shadow-sm shadow-black/80 dotr-theme-action-bevel dotr-text-shadow hover:brightness-125 active:brightness-110 disabled:opacity-50 sm:h-[25px] sm:px-3 sm:text-[11px]"
          >
            {device !== "gamepad" && (
              <kbd className="border border-emerald-300/30 bg-black/55 px-1 py-px font-mono text-[9px] font-bold leading-none text-emerald-200 pointer-coarse:hidden max-lg:hidden">
                SPACE
              </kbd>
            )}
            {device === "gamepad" && (
              <kbd className="border border-emerald-300/30 bg-black/55 px-1 py-px font-mono text-[9px] font-bold leading-none text-emerald-200">
                {GLYPHS.gamepad.END_TURN}
              </kbd>
            )}
            End turn
          </button>
        )}
      </div>
    </>
  );

  return <DotrBottomInspector mode={mode} commandRow={commandRow} phoneTools={phoneTools} />;
}

const WIDE_KEY = "duelist.logClosed";
function readWideOpen() {
  try { return localStorage.getItem(WIDE_KEY) !== "1"; } catch { return true; }
}

/**
 * Whether the log and chat are open: `open` on a phone (closed by default),
 * `wide` on larger screens (open by default, and remembered once closed).
 * `seen` is the newest entry shown before the panel was closed on a larger screen.
 */
const useLogOpen = create<{ open: boolean; wide: boolean; seen: number; }>(() => ({ open: false, wide: readWideOpen(), seen: 0 }));

function setWideOpen(wide: boolean) {
  const log = useGameStore.getState().log;
  useLogOpen.setState({ wide, seen: log.length ? log[log.length - 1].id : 0 });
  try { localStorage.setItem(WIDE_KEY, wide ? "0" : "1"); } catch { /* not remembered */ }
}

/**
 * End turn, Voice, and mobile Log controls are now integrated into ActionBar's
 * command strip above the center crimson inspector bar; kept exported for App.tsx.
 */
export function TurnRow() {
  return null;
}

/** The hand, fanned across the screen while it is open. */
export function HandView() {
  const mode = useInteraction((s) => s.mode);
  const handIndex = useInteraction((s) => s.handIndex);
  const handSeat = useInteraction((s) => s.handSeat);
  const view = useGameStore((s) => s.view);
  const seat = useGameStore((s) => s.seat);
  const watch = useGameStore((s) => s.watch);
  const players = useGameStore((s) => s.players);
  const room = useGameStore((s) => s.room);
  if (mode.kind !== "hand" || !view) return null;
  const hand = visibleHand(view, seat, watch, handSeat);
  const owner = handOwner(view, seat, watch, handSeat);
  const seatView = view.seats[owner];
  const watching = seat < 0;
  const ownerName = players[owner]?.name || `Seat ${owner + 1}`;
  // The sandbox tells which cards fuse: with the card in focus, and every recipe in reach.
  const hints = owner === seat ? view.fusionHints ?? [] : [];
  const focused = hand[handIndex]?.id;
  const partners = new Map<number, number>();
  const fusable = new Set<number>();
  for (const h of hints) {
    fusable.add(h.a);
    if (h.onField) continue;
    fusable.add(h.b);
    if (h.a === focused) partners.set(h.b, h.result);
    if (h.b === focused) partners.set(h.a, h.result);
  }
  const nameOf = (id: number) => catalogCard(hand.find((c) => c.id === id)?.num ?? HIDDEN_NUM)?.name ?? "?";

  return (
    <div data-rose={roseOf(room, view, owner)} className="absolute inset-x-0 bottom-[calc(var(--bar-h)+var(--hud-bottom))] z-40 flex flex-col items-center gap-2 bg-gradient-to-t from-black via-black/90 to-transparent px-2 pb-3 pt-6 font-sans text-xs text-white [@media(max-height:500px)]:pt-4">
      <div className="flex w-full max-w-3xl items-end justify-center gap-1 sm:gap-2">
        {hand.map((card, index) => {
          const def = catalogCard(card.num);
          const tooCostly = def?.kind === "monster" && (def.level ?? 0) > (seatView?.stars ?? 0);
          const picked = mode.picked.includes(card.id);
          return (
            <button
              key={card.id}
              onClick={() => pointHand(index)}
              className={`relative min-w-0 max-w-36 flex-1 basis-0 transition-transform [@media(max-height:500px)]:max-w-20 ${index === handIndex ? "-translate-y-4" : "opacity-80"}`}
            >
              <CardFace num={card.num} rarity={card.rarity} className={`w-full ${index === handIndex ? "ring-4 ring-amber-300 shadow-[0_0_14px_rgba(255,214,102,0.75)]" : partners.has(card.id) ? "ring-4 ring-fuchsia-400" : ""} ${picked ? "ring-4 ring-emerald-400" : ""} ${tooCostly ? "grayscale" : ""}`} />
              {picked && <FuseBadge order={mode.picked.indexOf(card.id) + 1} />}
              {tooCostly && <span className="absolute inset-x-0 bottom-1 mx-auto w-fit border border-[#d4af52]/80 px-1.5 py-px text-[10px] font-extrabold text-white dotr-bevel-crimson dotr-text-shadow">needs ★{def?.level}</span>}
              {fusable.has(card.id) && !picked && <span className="absolute -top-2 left-0 bg-fuchsia-500 px-1 text-[10px] font-bold text-black" title="Fuses with something in reach">⚗</span>}
              {partners.has(card.id) && (
                <span className="absolute inset-x-0 top-1/3 mx-auto w-fit max-w-full truncate bg-fuchsia-950/90 px-1 text-[10px] text-fuchsia-100 ring-1 ring-fuchsia-400">
                  ⚗ → {catalogCard(partners.get(card.id)!)?.name ?? "?"}
                </span>
              )}
            </button>
          );
        })}
      </div>
      {hints.length > 0 && (
        <ul className="flex max-h-16 w-full max-w-3xl flex-wrap justify-center gap-x-3 overflow-y-auto text-[11px] text-fuchsia-200">
          {hints.map((h, i) => (
            <li key={i}>
              ⚗ {nameOf(h.a)} + {h.onField ? `${catalogCard(view.cards.find((c) => c.x === h.x && c.y === h.y)?.num ?? HIDDEN_NUM)?.name ?? "your monster"} (${h.x}, ${h.y})` : nameOf(h.b)} → <span className="font-bold">{catalogCard(h.result)?.name ?? `#${h.result}`}</span>
            </li>
          ))}
        </ul>
      )}
      {watching && view.reveal && (
        <div className="flex flex-wrap items-center justify-center gap-1.5">
          {view.reveal.hands.map((h, i) => (
            <DotrStoneButton
              key={i}
              compact
              tone={i === owner ? "gold" : "blue"}
              onClick={() => showHandOf(i)}
              aria-pressed={i === owner}
              className={`text-[11px] font-extrabold ${i === owner ? "" : "opacity-75"}`}
            >
              <span className="dotr-text-shadow">{players[i]?.name || `Seat ${i + 1}`} ({h.length})</span>
            </DotrStoneButton>
          ))}
        </div>
      )}
      {watching && view.reveal && hand.length === 0 && <p className="font-bold text-white/70 dotr-text-shadow">{ownerName}'s hand is empty.</p>}
      {watching && !view.reveal && <p className="font-bold text-white/80 dotr-text-shadow">You are watching: this is the hand of the duelist you are spectating.</p>}
      {/* The summoning stars, on a gold-framed plaque like the HUD's counters. */}
      <div className="relative flex items-center gap-2 px-4 py-1.5 dotr-theme-surface">
        <OrnateGoldFrame borderPx={6} />
        <img src={iconStarsUrl} alt="Summoning stars" draggable={false} className="relative z-10 size-4 shrink-0 sm:size-5" />
        <span className="relative z-10 text-sm font-extrabold tabular-nums dotr-hud-stat-text sm:text-base">{seatView?.stars}</span>
        <span className="relative z-10 text-[11px] font-bold text-white/85 dotr-text-shadow sm:text-xs">
          {seatView?.playsLeft ? "1 card may be played this turn" : "no card play left this turn"}
        </span>
      </div>
    </div>
  );
}


/**
 * The graveyards: browsed at any time (a tab per seat, newest card first), and
 * where a monster to revive is chosen. While choosing, the cards that can be
 * revived are lit and the rest dimmed.
 */
export function GraveyardView({ inline = false }: { inline?: boolean; }) {
  const mode = useInteraction((s) => s.mode);
  const choiceIndex = useInteraction((s) => s.choiceIndex);
  const view = useGameStore((s) => s.view);
  const room = useGameStore((s) => s.room);
  const seat = useGameStore((s) => s.seat);
  const selectedRef = useRef<HTMLButtonElement>(null);

  const pending = view?.pending;
  const choosing = !!pending && pending.seat === seat && isGraveChoice(pending);
  const options = choosing ? pending.options ?? [] : [];
  const option = options[choiceIndex];
  // While choosing, the tab shown follows the highlighted option.
  const shown = choosing ? option?.from ?? 0 : mode.kind === "grave" ? mode.seat : -1;
  const cards = view && shown >= 0 ? graveyardOf(view, shown) : [];
  const total = cards.length;
  // Display index of the highlighted card (cards are shown newest first; slots count from the oldest).
  const selected = choosing ? (option?.slot !== undefined ? total - 1 - option.slot : -1) : mode.kind === "grave" ? mode.index : -1;

  useEffect(() => { selectedRef.current?.scrollIntoView({ block: "nearest", inline: "nearest" }); }, [selected, shown]);

  if (!view || shown < 0) return null;
  const optionAt = (index: number) => options.findIndex((o) => o.from === shown && o.slot === total - 1 - index);
  const current = cards[selected];

  return (
    // `inline`: a phone controller's, filling its screen in place of the d-pad, scrolled and tapped by touch.
    <div data-rose={roseOf(room, view, shown)} className={inline
      ? "relative flex min-h-0 flex-1 flex-col items-center gap-2 px-3 pb-4 pt-4 font-sans text-xs text-white dotr-theme-surface"
      : "absolute inset-x-[max(0.375rem,env(safe-area-inset-left))] bottom-[calc(var(--bar-h)+var(--hud-bottom)+0.375rem)] z-50 mx-auto flex max-w-3xl flex-col items-center gap-2 px-3 pb-4 pt-4 font-sans text-xs text-white dotr-theme-surface sm:px-4"}>
      <OrnateGoldFrame borderPx={8} />
      <div className="relative z-10 flex w-full items-center justify-center gap-2">
        {choosing
          ? <p className="text-center text-sm font-extrabold text-white dotr-text-shadow">{pending.prompt}</p>
          : <p className="text-base tracking-[0.18em] dotr-gold-digits sm:text-lg">GRAVEYARD</p>}
      </div>
      {/* One stone banner per seat, with its rose; the shown graveyard is the gold one. */}
      <div className="relative z-10 flex max-w-full items-center gap-1.5 overflow-x-auto px-0.5 py-0.5 [scrollbar-width:none]">
        {view.seats.map((s) => {
          const firstOption = options.findIndex((o) => o.from === s.index);
          const disabled = choosing && firstOption < 0;
          return (
            <DotrStoneButton
              key={s.index}
              compact
              tone={s.index === shown ? "gold" : ({ red: "crimson", white: "blue", green: "green" } as const)[roseOf(room, view, s.index)]}
              disabled={disabled}
              aria-pressed={s.index === shown}
              onClick={() => (choosing ? selectChoice(firstOption) : pointGraveyard(s.index))}
              className={`shrink-0 ${s.index === shown ? "" : "opacity-75"}`}
            >
              <span className="flex items-center gap-1.5 text-[11px] font-extrabold dotr-text-shadow sm:text-xs">
                <DotrRoseCrest rose={roseOf(room, view, s.index)} className="size-4" />
                {room?.seats[s.index]?.name || `Seat ${s.index + 1}`}{s.index === seat && " (you)"}
                <img src={iconGraveUrl} alt="" aria-hidden draggable={false} className="size-3.5" />
                {s.graveyard.length}
              </span>
            </DotrStoneButton>
          );
        })}
        {!choosing && (
          <DotrStoneButton compact tone="crimson" onClick={() => press("CANCEL")} aria-label="Close the graveyard" className="shrink-0">
            <span className="text-xs font-extrabold dotr-text-shadow">✕</span>
          </DotrStoneButton>
        )}
      </div>
      {current !== undefined && (
        <div className="relative z-10 w-full max-w-xl border border-[#d4af52]/70 px-2.5 py-1.5 text-center dotr-theme-bevel">
          <CardText num={current} />
        </div>
      )}
      {total === 0 ? (
        <p className="relative z-10 py-6 font-bold text-white/70 dotr-text-shadow">Empty.</p>
      ) : (
        <div className={inline
          ? "relative z-10 grid min-h-0 w-full flex-1 grid-cols-4 content-start gap-1.5 overflow-y-auto overscroll-contain border border-black/80 bg-black/45 p-1.5 shadow-[inset_0_2px_6px_rgba(0,0,0,0.8)]"
          : "relative z-10 grid max-h-[40dvh] w-full grid-cols-5 gap-1.5 overflow-y-auto border border-black/80 bg-black/45 p-1.5 shadow-[inset_0_2px_6px_rgba(0,0,0,0.8)] sm:grid-cols-7 md:grid-cols-8 [@media(max-height:500px)]:max-h-[28dvh] [@media(max-height:500px)]:grid-cols-10"}>
          {cards.map((num, index) => {
            const choice = choosing ? optionAt(index) : -1;
            const off = choosing && choice < 0;
            return (
              <button
                key={`${shown}:${total - index}`}
                ref={index === selected ? selectedRef : undefined}
                disabled={off}
                onClick={() => (choosing ? (choice === choiceIndex ? press("CONFIRM") : selectChoice(choice)) : pointGraveCard(index))}
                className={`relative ${index === selected ? "z-10 ring-4 ring-amber-300 shadow-[0_0_14px_rgba(255,214,102,0.75)]" : ""} ${off ? "opacity-30 grayscale" : ""}`}
              >
                <CardFace num={num} rarity={graveRarity(view, shown, total - 1 - index)} className="w-full" />
              </button>
            );
          })}
        </div>
      )}
      {choosing && current !== undefined && (
        <DotrStoneButton tone="gold" onClick={() => press("CONFIRM")} className="relative z-10">
          <span className="text-sm font-extrabold dotr-text-shadow">Revive {catalogCard(current)?.name ?? "this card"}</span>
        </DotrStoneButton>
      )}
      {!choosing && <p className="relative z-10 text-[11px] font-bold text-white/70 dotr-text-shadow">Newest first · tap a card twice to inspect it</p>}
    </div>
  );
}

/** A decision the server is waiting on, e.g. which card to take control of. */
export function ChoiceDialog() {
  const pending = useGameStore((s) => s.view?.pending);
  const seat = useGameStore((s) => s.seat);
  const room = useGameStore((s) => s.room);
  const choiceIndex = useInteraction((s) => s.choiceIndex);
  if (!pending) return null;

  if (pending.seat !== seat) {
    return (
      <div className="absolute left-1/2 top-24 z-40 -translate-x-1/2 border border-white/20 bg-black/80 px-4 py-2 font-mono text-xs text-white">
        {room?.seats[pending.seat]?.name || "Opponent"} is choosing…
      </div>
    );
  }
  // Reviving is chosen in the graveyard view.
  if (isGraveChoice(pending)) return null;
  const options = pending.options ?? [];

  // Picking a card on the field: the board stays in view, the options are lit
  // on it (see ChoiceSquares in GameBoard), and this strip at the bottom names
  // them. A first tap highlights a card, on the field and here; a second tap,
  // or Confirm, chooses it. Tapping the lit cards on the board works too.
  if (options.length > 0 && options.every((o) => o.x !== undefined && o.y !== undefined)) {
    const current = options[choiceIndex];
    return (
      <div className="pointer-events-none absolute inset-x-0 bottom-[max(0.5rem,env(safe-area-inset-bottom))] z-50 flex justify-center px-2 font-mono text-sm text-white">
        <div className="pointer-events-auto w-[min(96vw,40rem)] border border-yellow-500/70 bg-zinc-900/95 p-3 shadow-[0_0_24px_rgba(0,0,0,0.8)]">
          <p className="font-bold text-yellow-200">{pending.prompt}</p>
          <p className="mb-2 text-[11px] text-white/60">Tap a card here or on the field to light it up, then confirm.</p>
          <div className="flex gap-2 overflow-x-auto pb-1">
            {options.map((option, index) => (
              <button
                key={index}
                type="button"
                onClick={() => (index === choiceIndex ? press("CONFIRM") : selectChoice(index))}
                className={`w-20 shrink-0 border p-1 text-left text-[10px] leading-tight sm:w-24 ${index === choiceIndex ? "border-yellow-400 bg-yellow-900/50 ring-2 ring-yellow-400" : "border-white/15 hover:border-white/50"}`}
              >
                <CardFace num={option.num ?? HIDDEN_NUM} className="mb-1 w-full" />
                {option.label}
              </button>
            ))}
          </div>
          <button
            type="button"
            disabled={!current}
            onClick={() => press("CONFIRM")}
            className="mt-2 h-10 w-full border border-yellow-400 bg-yellow-600/80 font-bold text-black hover:bg-yellow-500 disabled:opacity-40"
          >
            Confirm{current ? `: ${current.label}` : ""}
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className="absolute inset-0 z-50 flex items-center justify-center bg-black/70 font-mono text-sm text-white">
      <div className="max-h-[80dvh] w-[min(92vw,34rem)] overflow-y-auto border border-yellow-500/60 bg-zinc-900 p-4">
        <p className="mb-3 font-bold text-yellow-200">{pending.prompt}</p>
        <div className="grid grid-cols-3 gap-2 sm:grid-cols-4">
          {options.map((option, index) => (
            <button
              key={index}
              onClick={() => pointChoice(index)}
              className={`border p-1.5 text-left text-[10px] ${index === choiceIndex ? "border-yellow-400 bg-yellow-900/40" : "border-white/15 hover:border-white/50"}`}
            >
              <CardFace num={option.num ?? HIDDEN_NUM} className="mb-1 w-full" />
              {option.seat !== undefined && option.seat !== seat && room?.seats[option.seat]?.name && (
                <span className="block font-bold">{room.seats[option.seat].name}</span>
              )}
              {option.label}
            </button>
          ))}
        </div>
      </div>
    </div>
  );
}

const TONES = { info: "text-white/75", good: "text-emerald-300", bad: "text-rose-300", say: "text-sky-200 italic", chat: "text-yellow-100" };

/**
 * What just happened and what people are saying, newest at the bottom, with
 * the room's chat box underneath.
 */
export function EventLog() {
  const log = useGameStore((s) => s.log);
  const seat = useGameStore((s) => s.seat);
  const muted = useGameStore((s) => s.room?.spectatorsMuted ?? false);
  const [text, setText] = useState("");
  const open = useLogOpen((s) => s.open);
  const wide = useLogOpen((s) => s.wide);
  const seen = useLogOpen((s) => s.seen);
  const end = useRef<HTMLDivElement>(null);
  useEffect(() => { end.current?.scrollIntoView({ block: "end" }); }, [log, wide]);
  const unread = !wide && log.some((entry) => entry.id > seen && (entry.tone === "chat" || entry.tone === "say"));

  const player = seat >= 0;
  const silenced = !player && muted;
  // Watching a replay: the log is there to read, with no chat or voice (there is no room to reach).
  const replaying = useReplaying();
  const what = replaying ? "the log" : "the log and chat";
  return (
    <>
      {/* Phones: the log opens over the board from the chat button (TurnRow); larger screens show it until it is closed. */}
      {!wide && (
        <button
          onClick={() => setWideOpen(true)}
          className="absolute bottom-[calc(var(--bar-h)+0.9rem+var(--hud-bottom))] left-[max(0.5rem,env(safe-area-inset-left))] z-30 hidden h-9 w-9 items-center justify-center border border-amber-500/45 bg-black/85 text-base hover:border-amber-400 sm:flex"
          aria-label={`Show ${what}`}
          title={`Show ${what}`}
        >
          {replaying ? "📜" : "💬"}
          {unread && <span className="absolute right-0.5 top-0.5 h-2.5 w-2.5 bg-yellow-300" />}
        </button>
      )}
    <div className={`absolute bottom-[calc(var(--bar-h)+0.9rem+var(--hud-bottom))] left-[max(0.5rem,env(safe-area-inset-left))] z-30 w-[min(20rem,calc(100vw-1rem))] border border-amber-500/25 bg-black/85 p-2 font-mono text-[11px] leading-snug sm:w-56 md:w-64 lg:w-72 sm:bg-black/70 ${open ? "block" : "hidden"} ${wide ? "sm:block" : "sm:hidden"}`}>
      <button
        onClick={() => setWideOpen(false)}
        className="absolute right-1 top-1 z-10 hidden h-5 w-5 items-center justify-center text-white/50 hover:bg-white/10 hover:text-white sm:flex"
        aria-label={`Hide ${what}`}
        title={`Hide ${what}`}
      >
        ✕
      </button>
      <div className="max-h-40 overflow-y-auto sm:pr-5">
        {log.slice(-30).map((entry) => <p key={entry.id} className={TONES[entry.tone]}>{entry.text}</p>)}
        <div ref={end} />
      </div>
      {!replaying && <VoicePanel />}
      {!replaying && <form
        className="mt-1 flex gap-1 border-t border-white/10 pt-1"
        onSubmit={(e) => { e.preventDefault(); if (text.trim()) { session.chat(text); setText(""); } }}
      >
        <input
          className="min-w-0 flex-1 border border-white/15 bg-black/60 px-1.5 py-0.5 text-white outline-none pointer-coarse:py-1.5 focus:border-yellow-400 disabled:opacity-50"
          placeholder={silenced ? "The players have muted spectators" : player ? "Say something to the room" : "Chat with the side you are watching"}
          value={text}
          maxLength={300}
          disabled={silenced}
          onChange={(e) => setText(e.target.value)}
          // Keys typed here are chat, not game input; Escape gives the keyboard back to the board.
          onKeyDown={(e) => { if (e.key === "Escape") e.currentTarget.blur(); }}
        />
        {player && (
          <button
            type="button"
            title={muted ? "Let spectators chat again" : "Stop spectators from chatting"}
            className={`border px-1.5 ${muted ? "border-rose-400 text-rose-300" : "border-white/20 text-white/60 hover:border-white"}`}
            onClick={() => session.muteSpectators(!muted)}
          >
            {muted ? "Spectators muted" : "Mute spectators"}
          </button>
        )}
      </form>}
    </div>
    </>
  );
}

/**
 * What each Claude thought before its moves, newest first. It only appears
 * once the server has sent a thought, which it does to administrators, and to
 * everyone watching a duel between Claudes (nobody there has a hand to hide).
 */
export function ThinkingPanel() {
  const thoughts = useGameStore((s) => s.thoughts);
  // While the test tools are on, the thinking is a tab in them instead.
  const inTools = useGameStore((s) => s.tools && s.view?.phase === "playing");
  const [open, setOpen] = useState(false);
  if (thoughts.length === 0 || inTools) return null;
  return (
    <div className="absolute right-[max(0.5rem,env(safe-area-inset-right))] top-24 z-30 flex flex-col items-end font-mono text-[11px] text-white">
      <button
        className="border border-fuchsia-400/60 bg-black/80 px-2 py-1 font-bold text-fuchsia-300 pointer-coarse:min-h-11 pointer-coarse:px-3"
        onClick={() => setOpen(!open)}
        aria-expanded={open}
      >
        🧠 Claude's thinking {open ? "−" : `+ (${thoughts.length})`}
      </button>
      {open && (
        <div className="mt-1 flex max-h-[60dvh] w-[min(24rem,calc(100vw-1rem))] flex-col overflow-y-auto overscroll-contain border border-fuchsia-400/50 bg-black/85 p-2">
          <ThoughtList />
        </div>
      )}
    </div>
  );
}

/** What each Claude player thought before its moves, newest first. */
export function ThoughtList() {
  const thoughts = useGameStore((s) => s.thoughts);
  const room = useGameStore((s) => s.room);
  const color = (seat: number) => (room?.seats[seat]?.team === 1 ? "text-sky-200" : "text-rose-300");
  if (thoughts.length === 0) return <p className="text-white/50">No thinking yet.</p>;
  return (
    <div className="flex flex-col gap-2">
      {[...thoughts].reverse().map((t) => (
        <div key={t.id} className="border-t border-white/10 pt-1.5 first:border-t-0 first:pt-0">
          <p className={`font-bold ${color(t.seat)}`}>{t.name}{t.action && <span className="font-normal text-yellow-200"> → {t.action}</span>}</p>
          <p className="whitespace-pre-wrap text-white/80 select-text">{t.text}</p>
        </div>
      ))}
    </div>
  );
}

/** Every hand and what is left of every deck: for administrators, and for watchers of a Claude-only duel. */
export function AdminPanel() {
  const reveal = useGameStore((s) => s.view?.reveal);
  const admin = useSessionStore((s) => !!s.user?.admin);
  // An administrator with the test tools finds this in them (see TestTools), all in one place.
  const inTools = useGameStore((s) => s.tools && s.view?.phase === "playing");
  const [open, setOpen] = useState(true);
  const [decks, setDecks] = useState(false);
  if (!reveal || inTools) return null;
  return (
    <div className="absolute left-2 top-24 z-30 max-h-[55dvh] w-[min(20rem,calc(100vw-1rem))] overflow-y-auto border max-lg:hidden border-fuchsia-400/50 bg-black/80 p-2 font-mono text-[11px] text-white">
      <p className="flex items-center justify-between font-bold text-fuchsia-300">
        {admin ? "Admin view: nothing is hidden" : "Nothing is hidden"}
        <span className="flex gap-1 font-normal">
          <button className="border border-white/20 px-1" onClick={() => setDecks(!decks)}>{decks ? "Hide decks" : "Show decks"}</button>
          <button className="border border-white/20 px-1" onClick={() => setOpen(!open)}>{open ? "−" : "+"}</button>
        </span>
      </p>
      {open && <RevealList decks={decks} />}
    </div>
  );
}

/** The same "nothing is hidden" view in the Settings panel on phones and tablets, instead of a box over the board. */
export function AdminRevealSection() {
  const reveal = useGameStore((s) => s.view?.reveal);
  const admin = useSessionStore((s) => !!s.user?.admin);
  const inTools = useGameStore((s) => s.tools && s.view?.phase === "playing");
  const [decks, setDecks] = useState(false);
  if (!reveal || inTools) return null;
  return (
    <div className="space-y-2 border border-fuchsia-400/50 bg-black/60 p-3 font-mono text-[11px] text-white lg:hidden">
      <p className="flex items-center justify-between font-bold text-fuchsia-300">
        {admin ? "Admin view: nothing is hidden" : "Nothing is hidden"}
        <button className="border border-white/20 px-2 py-1 font-normal pointer-coarse:min-h-9" onClick={() => setDecks(!decks)}>{decks ? "Hide decks" : "Show decks"}</button>
      </p>
      <RevealList decks={decks} />
    </div>
  );
}

/** Every seat's hand and, with `decks`, what is left of its deck in draw order. Needs a view with nothing hidden. */
export function RevealList({ decks }: { decks: boolean; }) {
  const reveal = useGameStore((s) => s.view?.reveal);
  const room = useGameStore((s) => s.room);
  if (!reveal) return null;
  const names = (nums: number[]) => nums.map((num) => catalogCard(num)?.name ?? `#${num}`);
  return (
    <>
      {reveal.hands.map((hand, seat) => (
        <div key={seat} className="mt-1 border-t border-white/10 pt-1">
          <p className="text-yellow-200">{room?.seats[seat]?.name || `Seat ${seat + 1}`} · hand</p>
          <p className="text-white/80">{names(hand.map((card) => card.num)).join(", ") || "empty"}</p>
          {decks && (
            <>
              <p className="mt-1 text-yellow-200/70">deck, next draw first ({reveal.decks[seat].length})</p>
              <ol className="list-decimal pl-5 text-white/60">{names(reveal.decks[seat]).map((name, i) => <li key={i}>{name}</li>)}</ol>
            </>
          )}
        </div>
      ))}
    </>
  );
}

/**
 * Dims the board while the duel is paused: the clock and the computer players
 * are stopped and nothing can be played. It sits under the HUD, whose clock
 * card is the button that resumes it.
 */
export function PausedOverlay() {
  const paused = useGameStore((s) => !!s.room?.paused && s.view?.phase === "playing");
  const user = useSessionStore((s) => s.user);
  const canPause = useGameStore((s) => selectCanPause(s, user));
  if (!paused) return null;
  return (
    <div className="absolute inset-0 z-20 flex items-center justify-center bg-black/60 font-mono text-white">
      <div className="flex flex-col items-center text-center">
        <p className="text-4xl font-bold text-yellow-300">Paused</p>
        <p className="mt-1 text-xs text-white/60">{canPause ? "Tap the clock to play" : "The player has paused the duel"}</p>
        <SurrenderButton className="mt-6" />
      </div>
    </div>
  );
}

/** Whether this screen may surrender: a seated player still in the duel. */
export function useCanSurrender() {
  const replaying = useReplaying();
  const live = useGameStore((s) => s.seat >= 0 && !!s.view?.seats[s.seat]?.alive && s.view?.phase === "playing");
  return live && !replaying;
}

/** Gives up the duel, after asking. Shown on the pause screen, and in the settings when the duel cannot be paused. */
export function SurrenderButton({ className = "" }: { className?: string; }) {
  const canSurrender = useCanSurrender();
  if (!canSurrender) return null;
  return (
    <button
      type="button"
      className={`border border-red-500/60 bg-black/80 px-4 py-2 font-mono text-sm text-red-300 hover:border-red-400 hover:text-red-200 pointer-coarse:min-h-11 ${className}`}
      onClick={() => {
        if (confirm("Surrender this duel?")) session.send({ type: "concede" });
      }}
    >
      ⚑ Surrender
    </button>
  );
}


export function GameOver({ onLeave }: { onLeave: () => void; }) {
  const view = useGameStore((s) => s.view);
  const seat = useGameStore((s) => s.seat);
  const sandbox = useGameStore((s) => s.sandbox);
  const perspective = useGameStore(selectPerspective);
  const room = useGameStore((s) => s.room);
  const user = useSessionStore((s) => s.user);
  // Exodia's win plays out on the board first.
  const exodia = useExodiaStore((s) => s.stage !== "idle");
  // The last play is shown before the result: the final blow lands (its blade, hurt.wav, the leader
  // reeling) and everything else it set off plays out first (see game/director).
  const finished = view?.phase === "finished";
  const [shownFor, setShownFor] = useState<typeof view>(null);
  useEffect(() => {
    if (!finished) { setShownFor(null); return; }
    let live = true;
    void director.whenIdle().then(() => { if (live) setShownFor(view); });
    return () => { live = false; };
  }, [finished, view]);
  if (exodia) return <ExodiaOverlay />;
  if (!view || !finished || shownFor !== view) return null;
  // A duel between computer players is restarted by whoever set it up.
  const canRematch = seat >= 0 || (!!room && !!user && room.seats.every((s) => s.kind === "bot") && (room.hostId === user.id || !!user.admin));
  const myTeam = view.seats[perspective]?.team;
  const draw = view.winnerTeam === -1;
  const won = !draw && perspective >= 0 && view.winnerTeam === myTeam;
  const title = draw ? "Draw" : perspective < 0 ? `Team ${view.winnerTeam + 1} wins` : won ? "You win" : "You lose";
  // The portrait: our own leader when we won (or drew), else the winning side's.
  const shown =
    (won || draw ? view.seats[perspective] : undefined) ??
    view.seats.find((s) => s.team === view.winnerTeam && s.alive) ??
    view.seats.find((s) => s.team === view.winnerTeam) ??
    view.seats[perspective];
  const portrait = shown && shown.leaderNum >= 0 && catalogCard(shown.leaderNum)
    ? cardArt(shown.leaderNum).art
    : ROSE_EMBLEM[roseOf(room, view, shown?.index ?? 0)];
  const rounds = view.round ?? view.turnCount;
  const history = sandbox?.history;
  const cursor = history?.cursor ?? -1;
  const pin = history?.pin ?? -1;
  const total = history?.steps.length ?? 0;
  const hasPin = pin >= 0 && pin < total && pin !== cursor;

  return (
    // Sits high on the screen rather than centred: the free space
    // splits 1:4 above and below, so it never runs off a short screen.
    <div className="absolute inset-0 z-50 flex flex-col items-center bg-black/55 font-sans text-white">
      <div className="flex-1" />
      {/* The result panel: a dark window in a bronze frame with jewelled corners, over the board. */}
      <div className="result-panel-in relative mx-3 w-[min(46rem,calc(100vw-1.5rem))] border-[3px] border-[#7a4a22] bg-black/90 px-4 pb-5 pt-6 text-center shadow-[0_0_0_1px_#2a1406,inset_0_0_0_1px_#c08a4a,0_12px_40px_rgba(0,0,0,0.9)] sm:px-10 sm:pb-7 sm:pt-8">
        {(["-left-2 -top-2 [--a:#7fd3cf]", "-right-2 -top-2 [--a:#7fd3cf]", "-left-2 -bottom-2 [--a:#e0553e]", "-right-2 -bottom-2 [--a:#e0553e]"] as const).map((pos) => (
          <span key={pos} aria-hidden className={`absolute ${pos} size-5 border-2 border-[#b98a3e] bg-[#3a2410] shadow-[0_1px_3px_#000] sm:size-6`}>
            <span className="absolute inset-1 rotate-45 bg-(--a) shadow-[inset_0_0_3px_rgba(0,0,0,0.6)]" />
          </span>
        ))}

        {/* Title plaque */}
        <div className="relative mx-auto inline-block px-6 py-1.5 dotr-bevel-teal sm:px-12 sm:py-2.5">
          <OrnateGoldFrame borderPx={7} />
          <h2 className={`relative z-10 whitespace-nowrap text-3xl uppercase leading-none tracking-[0.08em] sm:text-5xl ${title === "You lose" ? "result-title-lose" : "dotr-gold-digits"}`}>
            {title}
          </h2>
        </div>

        {/* The leader's portrait in a gold frame */}
        <div className="relative mx-auto mt-5 aspect-[5/4] w-28 overflow-hidden bg-black shadow-[0_4px_14px_rgba(0,0,0,0.9)] sm:mt-7 sm:w-36">
          <img src={portrait} alt="" draggable={false} className={`size-full object-cover ${title === "You lose" ? "grayscale-[0.6] brightness-75" : ""}`} />
          <img src={portraitFrameUrl} alt="" aria-hidden draggable={false} className="pointer-events-none absolute inset-0 size-full select-none" />
        </div>

        <p className="mt-3 font-mono text-[11px] text-white/55">
          after {rounds} {rounds === 1 ? "round" : "rounds"} · LP {view.seats.map((s) => s.lp).join(" / ")}
        </p>

        {/* Bobbing "continue" arrow over its pad */}
        <div aria-hidden className="mx-auto mt-3 flex flex-col items-center sm:mt-4">
          <span className="result-arrow block h-0 w-0 border-x-[9px] border-t-[11px] border-x-transparent border-t-[#e5482e] drop-shadow-[0_1px_1px_#000]" />
          <span className="mt-1 block h-[3px] w-8 rounded-full bg-white/70" />
          <span className="mt-[2px] block h-[2px] w-6 rounded-full bg-white/35" />
        </div>

        {history && (
          <div className="mt-4 flex flex-wrap justify-center gap-2 font-mono text-xs">
            {cursor > 0 && (
              <button
                className="border border-fuchsia-400/60 bg-fuchsia-950/60 px-3 py-2 font-bold text-fuchsia-100 hover:border-fuchsia-300 pointer-coarse:py-2.5"
                onClick={() => session.adminTool({ op: "rewind", num: cursor - 1 })}
              >
                ↩ Undo last step
              </button>
            )}
            {hasPin && (
              <button
                className="border border-amber-400/70 bg-amber-950/60 px-3 py-2 font-bold text-amber-200 hover:border-amber-300 pointer-coarse:py-2.5"
                onClick={() => session.adminTool({ op: "rewind", num: pin })}
              >
                ⏮ Back to pin (#{pin + 1})
              </button>
            )}
            {total > 1 && (
              <button
                className="border border-white/30 bg-white/5 px-3 py-2 hover:border-white pointer-coarse:py-2.5"
                onClick={() => void openSandboxReplay({ start: pin >= 0 && pin < total - 1 ? pin : 0, play: true })}
              >
                ▶ Replay events
              </button>
            )}
          </div>
        )}
        <div className="mt-4 flex justify-center gap-3 text-sm font-extrabold tracking-wide">
          {canRematch && (
            <button className="border border-amber-400/80 bg-[linear-gradient(180deg,#175036,#0a2619)] px-5 py-2 text-emerald-100 dotr-text-shadow hover:brightness-125 pointer-coarse:py-3" onClick={() => session.rematch()}>
              Rematch
            </button>
          )}
          <button className="border border-amber-500/60 bg-[linear-gradient(180deg,#2c0b08,#150403)] px-5 py-2 text-amber-100 dotr-text-shadow hover:border-amber-300 pointer-coarse:py-3" onClick={onLeave}>
            Leave
          </button>
        </div>
      </div>
      <div className="flex-[4]" />
    </div>
  );
}
