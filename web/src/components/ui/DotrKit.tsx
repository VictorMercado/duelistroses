import type { ButtonHTMLAttributes, CSSProperties, HTMLAttributes, ReactNode } from "react";
import { ASSET_URL } from "@/const";
import {
  attrOrbsGridUrl,
  crestArchMdUrl,
  crestEnemyUrl,
  crestPlayerUrl,
  crestRoseGreenUrl,
  crestRoseRedUrl,
  crestRoseWhiteUrl,
  crestStuddedWideUrl,
  ornateFrameUrl,
  stoneBannerBlueUrl,
  stoneBannerCrimsonUrl,
  stoneBannerGoldUrl,
  stoneBannerGreenUrl,
  swordLeftUrl,
  swordMidUrl,
  swordRightUrl,
  typeIconsGridUrl,
} from "./dotrAssets";

/**
 * 9-slice ornate gold filigree frame overlay (corners + straight gold borders)
 * from gameIcons.png, rendered cleanly above a crimson or black surface.
 */
export function OrnateGoldFrame({
  borderPx = 14,
  className = "",
}: {
  borderPx?: number;
  className?: string;
}) {
  const style: CSSProperties = {
    borderStyle: "solid",
    borderWidth: `${borderPx}px`,
    borderImageSource: `url(${ornateFrameUrl})`,
    borderImageSlice: "38",
    borderImageRepeat: "stretch",
  };
  return <span aria-hidden className={`pointer-events-none absolute inset-0 z-20 ${className}`} style={style} />;
}

/**
 * The iconic Duelists of the Roses top duelist panel:
 * - Red-hilted sword & pedestal on the left, green-hilted sword & pedestal on the right,
 *   connected by top golden crossbar & bottom brown-gold rail without horizontal distortion.
 * - Crowned at top-center by the Ruby Cross Eye Crest (enemy) or Teal Medallion Eye Crest (player).
 */
export function SwordDuelistFrame({
  variant,
  surfaceClass,
  crestOverride,
  active,
  alive = true,
  className = "",
  children,
  onClick,
  role,
  tabIndex,
  onKeyDown,
  title,
  ariaLabel,
}: {
  variant: "enemy" | "player";
  surfaceClass?: string;
  crestOverride?: "enemy" | "player";
  active: boolean;
  alive?: boolean;
  className?: string;
  children: ReactNode;
  onClick?: (e: React.MouseEvent<HTMLDivElement>) => void;
  role?: string;
  tabIndex?: number;
  onKeyDown?: (e: React.KeyboardEvent<HTMLDivElement>) => void;
  title?: string;
  ariaLabel?: string;
}) {
  const surface = surfaceClass ?? (variant === "enemy" ? "dotr-crimson-surface" : "dotr-teal-surface");
  const whichCrest = crestOverride ?? variant;
  const crest = whichCrest === "enemy" ? crestEnemyUrl : crestPlayerUrl;

  return (
    <div
      onClick={onClick}
      role={role}
      tabIndex={tabIndex}
      onKeyDown={onKeyDown}
      title={title}
      aria-label={ariaLabel}
      className={`relative select-none ${!alive ? "opacity-45 grayscale-[45%]" : ""} ${className}`}
    >
      {/* Colored panel interior tucked cleanly behind the sword blades, top crossbar, and bottom pedestal rail */}
      <div
        className={`relative z-10 flex h-[78px] items-stretch border border-black/90 px-2.5 py-1.5 sm:h-[92px] sm:px-3.5 sm:py-2 lg:h-[108px] lg:px-4 lg:py-2.5 ${surface} ${
          active && alive ? "ring-1 ring-amber-300/60 shadow-[0_0_18px_rgba(251,191,36,0.3)]" : ""
        }`}
      >
        {children}
      </div>

      {/* 3-slice Sword Pillars + Top Crossbar + Bottom Pedestal Rail */}
      {/* Calibrated at 78px, 92px, and 108px heights so each silver blade straddles the panel's outer edge dead-center */}
      <div
        aria-hidden
        className="pointer-events-none absolute inset-x-0 z-20 flex"
        style={{ top: "-40.27%", height: "169.8%" }}
      >
        <img
          src={swordLeftUrl}
          alt=""
          draggable={false}
          className="-ml-[27px] h-full w-auto shrink-0 select-none sm:-ml-[32px] lg:-ml-[37.5px]"
        />
        <div
          className="h-full min-w-0 flex-1 bg-repeat-x"
          style={{
            backgroundImage: `url(${swordMidUrl})`,
            backgroundSize: "100% 100%",
          }}
        />
        <img
          src={swordRightUrl}
          alt=""
          draggable={false}
          className="-mr-[20.5px] h-full w-auto shrink-0 select-none sm:-mr-[24px] lg:-mr-[28px]"
        />
      </div>

      {/* Top Center Eye Crest */}
      <img
        src={crest}
        alt=""
        aria-hidden
        draggable={false}
        className="pointer-events-none absolute left-1/2 top-0 z-30 h-6 w-auto -translate-x-1/2 -translate-y-[56%] select-none drop-shadow-[0_2px_3px_rgba(0,0,0,0.85)] sm:h-8 lg:h-9"
      />
    </div>
  );
}

// 5x5 grid in type-icons-grid.png (480x480, 96x96 per cell):
const TYPE_COORDS: Record<string, [number, number]> = {
  dragon: [0, 0],
  warrior: [1, 0],
  thunder: [2, 0],
  fairy: [3, 0],
  insect: [4, 0],
  "beast-warrior": [0, 1],
  reptile: [1, 1],
  beast: [2, 1],
  "winged-beast": [3, 1],
  "winged beast": [3, 1],
  fiend: [4, 1],
  spellcaster: [0, 2],
  dinosaur: [1, 2],
  fish: [2, 2],
  "sea-serpent": [3, 2],
  "sea serpent": [3, 2],
  machine: [4, 2],
  zombie: [0, 3],
  aqua: [1, 3],
  pyro: [2, 3],
  rock: [3, 3],
  plant: [4, 3],
  // Row 4: non-monster categories + Immortal
  spell: [0, 4],
  magic: [0, 4],
  "power-up": [1, 4],
  equip: [1, 4],
  trap: [2, 4],
  immortal: [3, 4],
  toon: [3, 0],
  ritual: [4, 4],
};

/** Renders the authentic 96x96 monster type or card category icon from gameAssets.png. */
export function DotrTypeIcon({
  kind,
  category,
  monsterType,
  className = "size-7 sm:size-8",
  title,
}: {
  kind?: string;
  category?: string;
  monsterType?: string;
  className?: string;
  title?: string;
}) {
  const catKey = category?.toLowerCase().trim();
  const typeKey = monsterType?.toLowerCase().trim();
  const kindKey = kind?.toLowerCase().trim();

  let coords: [number, number] | undefined;
  if (catKey && TYPE_COORDS[catKey]) coords = TYPE_COORDS[catKey];
  else if (typeKey && TYPE_COORDS[typeKey]) coords = TYPE_COORDS[typeKey];
  else if (kindKey && TYPE_COORDS[kindKey]) coords = TYPE_COORDS[kindKey];

  if (!coords) {
    return <span className={`inline-block shrink-0 dotr-icon-slot ${className}`} title={title} />;
  }

  const [col, row] = coords;
  const xPct = (col / 4) * 100;
  const yPct = (row / 4) * 100;

  return (
    <span
      role={title ? "img" : undefined}
      aria-label={title}
      title={title}
      className={`inline-block shrink-0 bg-no-repeat shadow-[0_1px_3px_rgba(0,0,0,0.85)] ${className}`}
      style={{
        backgroundImage: `url(${typeIconsGridUrl})`,
        backgroundSize: "500% 500%",
        backgroundPosition: `${xPct}% ${yPct}%`,
      }}
    />
  );
}

// 5x2 grid in attr-orbs-grid.png (480x192, 96x96 per cell):
const ATTR_COORDS: Record<string, [number, number]> = {
  light: [0, 0],
  water: [1, 0],
  fire: [2, 0],
  earth: [3, 0],
  wind: [4, 0],
  dark: [0, 1],
  spell: [1, 1],
  magic: [1, 1],
  trap: [2, 1],
};

/** Renders the authentic 96x96 PS2 HD Kanji+English attribute sphere from gameAssets.png. */
export function DotrAttrOrb({
  attribute,
  className = "size-7 sm:size-8",
  title,
}: {
  attribute?: string;
  className?: string;
  title?: string;
}) {
  const key = attribute?.toLowerCase().trim();
  if (key === "divine") {
    return (
      <span className={`inline-flex shrink-0 items-center justify-center dotr-icon-slot p-0.5 ${className}`} title={title ?? "DIVINE"}>
        <img src={`${ASSET_URL}/attributes/divine_attribute.png`} alt={title ?? "DIVINE"} className="size-full object-contain" draggable={false} />
      </span>
    );
  }
  const coords = key ? ATTR_COORDS[key] : undefined;
  if (!coords) {
    return <span className={`inline-block shrink-0 dotr-icon-slot ${className}`} title={title} />;
  }
  const [col, row] = coords;
  const xPct = (col / 4) * 100;
  const yPct = row * 100;

  return (
    <span
      role={title ? "img" : undefined}
      aria-label={title}
      title={title}
      className={`inline-flex shrink-0 items-center justify-center dotr-icon-slot ${className}`}
    >
      <span
        className="size-[92%] bg-no-repeat"
        style={{
          backgroundImage: `url(${attrOrbsGridUrl})`,
          backgroundSize: "500% 200%",
          backgroundPosition: `${xPct}% ${yPct}%`,
        }}
      />
    </span>
  );
}

/**
 * Extruded 3D terrain tile slab (top terrain face + 4 stone bevel edges + underside shadow)
 * that continuously rotates 360° in 3D perspective like PS2 Duelists of the Roses.
 */
export function SpinningTerrainTile({
  textureUrl,
  className = "w-[66%]",
}: {
  textureUrl: string;
  className?: string;
}) {
  return (
    <div className={`relative aspect-square select-none ${className}`}>
      {/* Grounded oval shadow resting on the crimson floor underneath the spinning slab */}
      <div
        aria-hidden
        className="pointer-events-none absolute inset-x-[6%] bottom-[10%] h-[38%] rounded-full bg-black/80 blur-[5px]"
      />

      {/* 3D extruded spinning tile prism (single combined transform so WebKit/Blink never flattens it) */}
      <div className="relative size-full dotr-tile-3d">
        {/* Underside stone base */}
        <div
          aria-hidden
          className="absolute inset-0 bg-[#180e07]"
          style={{ transform: "translateZ(-3px)" }}
        />
        {/* South stone edge */}
        <div
          aria-hidden
          className="absolute inset-x-0 bottom-0 h-[6px] bg-[linear-gradient(90deg,#6e5331,#3b2915)]"
          style={{ transformOrigin: "bottom center", transform: "translateZ(3px) rotateX(90deg)" }}
        />
        {/* North stone edge */}
        <div
          aria-hidden
          className="absolute inset-x-0 top-0 h-[6px] bg-[linear-gradient(90deg,#4f3a20,#2a1c0e)]"
          style={{ transformOrigin: "top center", transform: "translateZ(3px) rotateX(-90deg)" }}
        />
        {/* East stone edge */}
        <div
          aria-hidden
          className="absolute inset-y-0 right-0 w-[6px] bg-[linear-gradient(180deg,#755834,#352412)]"
          style={{ transformOrigin: "right center", transform: "translateZ(3px) rotateY(-90deg)" }}
        />
        {/* West stone edge */}
        <div
          aria-hidden
          className="absolute inset-y-0 left-0 w-[6px] bg-[linear-gradient(180deg,#594225,#2c1d0e)]"
          style={{ transformOrigin: "left center", transform: "translateZ(3px) rotateY(90deg)" }}
        />
        {/* Top terrain surface */}
        <img
          src={textureUrl}
          alt=""
          draggable={false}
          className="absolute inset-0 size-full object-cover ring-1 ring-amber-200/45"
          style={{ transform: "translateZ(3px)" }}
        />
      </div>
    </div>
  );
}

const STONE_BANNER_URLS = {
  blue: stoneBannerBlueUrl,
  gold: stoneBannerGoldUrl,
  crimson: stoneBannerCrimsonUrl,
  green: stoneBannerGreenUrl,
} as const;

/**
 * Authentic PS2 Duelists of the Roses crenellated castle-stone banner button
 * (from gameMenu.png: NEW GAME slate-blue, CONTINUE golden-ochre,
 * CUSTOM DUEL crimson-rose, TRADE emerald-sage), 9-sliced so the battlements
 * stay crisp and undistorted at any button size.
 */
export function DotrStoneButton({
  tone = "gold",
  compact = false,
  className = "",
  children,
  style,
  ...rest
}: ButtonHTMLAttributes<HTMLButtonElement> & {
  tone?: keyof typeof STONE_BANNER_URLS;
  compact?: boolean;
}) {
  const bannerStyle: CSSProperties = {
    borderStyle: "solid",
    borderWidth: compact ? "7px 10px" : "10px 13px",
    borderImageSource: `url(${STONE_BANNER_URLS[tone]})`,
    borderImageSlice: "30 34 30 34 fill",
    borderImageRepeat: "round",
    ...style,
  };
  const overlayClass =
    tone === "gold"
      ? "bg-[linear-gradient(180deg,rgba(14,9,2,0.56)_0%,rgba(14,9,2,0.68)_50%,rgba(14,9,2,0.56)_100%)]"
      : "bg-[linear-gradient(180deg,rgba(0,0,0,0.22)_0%,rgba(0,0,0,0.38)_50%,rgba(0,0,0,0.22)_100%)]";
  return (
    <button
      {...rest}
      style={bannerStyle}
      className={`relative select-none bg-transparent text-white drop-shadow-[0_3px_5px_rgba(0,0,0,0.85)] transition-[filter,transform,opacity] hover:brightness-115 active:translate-y-[1px] active:brightness-95 disabled:pointer-events-none disabled:opacity-45 disabled:saturate-50 pointer-coarse:min-h-11 [&>*]:relative [&>*]:z-10 ${
        compact ? "px-3 py-1" : "px-3.5 py-1.5"
      } ${className}`}
    >
      <span aria-hidden className={`pointer-events-none !absolute inset-0 !z-0 ${overlayClass}`} />
      {children}
    </button>
  );
}

/**
 * Ornate gold-framed Duelists of the Roses war-room menu panel,
 * optionally crowned at top-center with a studded gold crest.
 */
export function DotrPanel({
  crown,
  borderPx = 12,
  className = "",
  children,
  ...rest
}: HTMLAttributes<HTMLElement> & {
  as?: "section" | "div" | "aside";
  crown?: "wide" | "arch";
  borderPx?: number;
}) {
  const { as: Tag = "div", ...htmlProps } = rest;
  const crownSrc = crown === "wide" ? crestStuddedWideUrl : crown === "arch" ? crestArchMdUrl : null;
  return (
    <Tag
      {...htmlProps}
      className={`relative dotr-menu-surface ${className}`}
    >
      <OrnateGoldFrame borderPx={borderPx} />
      {crownSrc && (
        <img
          src={crownSrc}
          alt=""
          aria-hidden
          draggable={false}
          className="pointer-events-none absolute left-1/2 top-0 z-30 h-3.5 w-auto max-w-[68%] -translate-x-1/2 -translate-y-[58%] select-none drop-shadow-[0_2px_3px_rgba(0,0,0,0.9)] sm:h-4"
        />
      )}
      {children}
    </Tag>
  );
}

/** Lancastrian Red Rose Shield, Yorkist White Rose Medallion, or Order of the Green Rose Crest in a gold-rimmed slot. */
export function DotrRoseCrest({
  team,
  rose,
  className = "size-7",
}: {
  team?: 0 | 1 | 2;
  rose?: "red" | "white" | "green";
  className?: string;
}) {
  const resolved: "red" | "white" | "green" =
    rose ?? (team === 1 ? "white" : team === 2 ? "green" : "red");
  const src =
    resolved === "white"
      ? crestRoseWhiteUrl
      : resolved === "green"
        ? crestRoseGreenUrl
        : crestRoseRedUrl;
  const alt =
    resolved === "white"
      ? "White Rose crest"
      : resolved === "green"
        ? "Green Rose crest"
        : "Red Rose crest";
  return (
    <span className={`inline-flex shrink-0 overflow-hidden dotr-icon-slot ${className}`}>
      <img
        src={src}
        alt={alt}
        draggable={false}
        className="size-full object-cover"
      />
    </span>
  );
}

const ROSE_NAMES = { red: "Red Rose", white: "White Rose", green: "Green Rose" } as const;

/**
 * Picks an allegiance: a crest button per rose, the chosen one ringed in gold.
 * With `auto`, a first button leaves the choice to the game ("" as the value).
 */
export function DotrRosePicker({
  value,
  onChange,
  auto = false,
  label = "Allegiance",
}: {
  value: "" | "red" | "white" | "green";
  onChange: (rose: "" | "red" | "white" | "green") => void;
  auto?: boolean;
  label?: string;
}) {
  const choices: ("" | "red" | "white" | "green")[] = auto ? ["", "red", "white", "green"] : ["red", "white", "green"];
  return (
    <div role="radiogroup" aria-label={label} className="flex items-center gap-1.5">
      <span className="mr-0.5 text-[10px] font-bold uppercase tracking-wider text-amber-200/75">{label}</span>
      {choices.map((rose) => {
        const on = rose === value;
        return (
          <button
            key={rose || "auto"}
            type="button"
            role="radio"
            aria-checked={on}
            title={rose ? ROSE_NAMES[rose] : "Pick one for me"}
            onClick={() => onChange(rose)}
            className={`grid size-8 place-items-center transition-[filter,box-shadow] pointer-coarse:size-10 ${
              on ? "ring-2 ring-amber-300 shadow-[0_0_10px_rgba(255,214,102,0.7)]" : "opacity-60 hover:opacity-100"
            }`}
          >
            {rose ? (
              <DotrRoseCrest rose={rose} className="size-full" />
            ) : (
              <span className="grid size-full place-items-center bg-black/70 text-[9px] font-extrabold uppercase text-amber-100 dotr-icon-slot">Auto</span>
            )}
          </button>
        );
      })}
    </div>
  );
}
