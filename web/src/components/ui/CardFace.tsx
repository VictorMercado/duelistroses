import { cardArt, catalogCard } from "@/game/catalog";
import { ASSET_URL, rarityInfo } from "@/const";
import { terrainTone } from "@/game/terrain";
import type { Rarity } from "@/types";

/**
 * A card drawn with plain DOM elements, laid out to match the 3D card. Used
 * wherever a card is shown off the board (hand, focus panel, choices): it
 * costs nothing next to a WebGL canvas. `terrain` is what the card's square
 * adds to its ATK and DEF, shown in green or red. `rarity` (common when
 * unset) puts a foil sheen in the rarity's colour over the art and its badge
 * in the corner, as the 3D card's foil shows it on the board.
 */
export default function CardFace({ num, atk, def, terrain, rarity, className = "" }: { num: number; atk?: number; def?: number; terrain?: number; rarity?: Rarity; className?: string; }) {
  const card = catalogCard(num);
  const art = cardArt(num);

  if (!card) {
    return (
      <div className={`relative aspect-[68/98] overflow-hidden bg-[#513224] ${className}`}>
        <img src={ASSET_URL + "/cards/mysteryCard.png"} alt="Face-down card" className="h-full w-full object-cover" loading="lazy" draggable={false} />
      </div>
    );
  }

  const monster = card.kind === "monster";
  const rare = rarity && rarity !== "common" ? rarityInfo(rarity) : null;
  return (
    <div
      className={`relative aspect-[68/98] overflow-hidden bg-black select-none [container-type:inline-size] ${rare ? "rarity-face" : ""} ${className}`}
      style={rare ? { "--rarity": rare.color } as React.CSSProperties : undefined}
    >
      <img src={art.templateSmall} alt="" className="absolute inset-0 h-full w-full" loading="lazy" draggable={false} />
      <img src={art.art} alt={card.name} className="absolute left-[2.2%] top-[1.6%] h-[71.4%] w-[95.6%] object-cover [image-rendering:auto]" loading="lazy" draggable={false} />
      {rare && (
        <>
          {/* The foil: a rainbow film tinted with the rarity's colour, and now and then a glint across it. */}
          <div className={`rarity-foil rarity-foil-${rarity} pointer-events-none absolute left-[2.2%] top-[1.6%] h-[71.4%] w-[95.6%] overflow-hidden`}>
            <div className="rarity-glint absolute inset-y-[-10%] left-0 w-1/2" />
          </div>
          <span
            className="absolute right-[4%] top-[3%] border px-[2.5cqw] py-[0.6cqw] font-mono text-[7cqw] font-black leading-none text-black"
            style={{ background: rare.color, borderColor: "rgba(0,0,0,0.6)", boxShadow: `0 0 6px ${rare.color}` }}
            title={rare.name}
          >
            {rare.short}
          </span>
        </>
      )}
      {monster && (
        <>
          <div className="absolute left-0 top-[78.5%] flex h-[4.2%] w-[84%] items-center justify-center">
            {(card.level ?? 0) > 0 && <LevelStars level={card.level ?? 0} />}
          </div>
          <img src={art.attribute} alt={card.attribute} className="absolute left-[81.5%] top-[77.6%] w-[10.2%]" loading="lazy" draggable={false} />
          <span className={`absolute left-[27.2%] top-[91.3%] -translate-x-1/2 -translate-y-1/2 font-serif text-[8.5cqw] font-bold leading-none ${terrainTone(terrain, true)}`}>{atk ?? card.atk}</span>
          <span className={`absolute left-[72.8%] top-[91.3%] -translate-x-1/2 -translate-y-1/2 font-serif text-[8.5cqw] font-bold leading-none ${terrainTone(terrain, true)}`}>{def ?? card.def}</span>
        </>
      )}
    </div>
  );
}

/**
 * A row of level stars as one element: the star image repeated across a box
 * sized for `level` stars and the small gaps between them. One element per
 * card instead of one image per star keeps big grids of cards cheap to draw.
 */
const STAR_GAP = 0.06; // between stars, as a share of a star's width
function LevelStars({ level }: { level: number; }) {
  return (
    <span
      role="img"
      aria-label={`Level ${level}`}
      className="block h-full bg-no-repeat"
      style={{
        aspectRatio: `${level + (level - 1) * STAR_GAP} / 1`,
        backgroundImage: `url(${ASSET_URL}/textures/levelStar.png)`,
        backgroundSize: "auto 100%",
        backgroundRepeat: "space no-repeat",
      }}
    />
  );
}
