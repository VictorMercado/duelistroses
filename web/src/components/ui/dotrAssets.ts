import crestEnemyUrl from "@/assets/ui/crest-enemy.png";
import crestPlayerUrl from "@/assets/ui/crest-player.png";
import crestArchMdUrl from "@/assets/ui/crest-arch-md.png";
import crestArchSmUrl from "@/assets/ui/crest-arch-sm.png";
import crestStuddedWideUrl from "@/assets/ui/crest-studded-wide.png";
import turnEarLeftUrl from "@/assets/ui/turn-ear-left.png";
import turnEarRightUrl from "@/assets/ui/turn-ear-right.png";
import ornateFrameUrl from "@/assets/ui/ornate-frame.png";
import portraitFrameUrl from "@/assets/ui/portrait-frame.png";
import swordLeftUrl from "@/assets/ui/sword-left.png";
import swordMidUrl from "@/assets/ui/sword-mid.png";
import swordRightUrl from "@/assets/ui/sword-right.png";
import plaquePlayerRedUrl from "@/assets/ui/plaque-player-red.png";
import plaqueEnemyRedUrl from "@/assets/ui/plaque-enemy-red.png";
import plaquePlayerLightUrl from "@/assets/ui/plaque-player-light.png";
import plaqueEnemyLightUrl from "@/assets/ui/plaque-enemy-light.png";
import plaqueEffectUrl from "@/assets/ui/plaque-effect.png";
import labelLpUrl from "@/assets/ui/label-lp.png";
import iconStarsUrl from "@/assets/ui/icon-stars.png";
import iconDeckUrl from "@/assets/ui/icon-deck.png";
import iconGraveUrl from "@/assets/ui/icon-grave.png";
import iconMonstersUrl from "@/assets/ui/icon-monsters.png";
import iconSpellsUrl from "@/assets/ui/icon-spells.png";
import iconAtkUrl from "@/assets/ui/icon-atk.png";
import iconDefUrl from "@/assets/ui/icon-def.png";
import statusTerrainUpUrl from "@/assets/ui/status-terrain-up.png";
import statusTerrainDownUrl from "@/assets/ui/status-terrain-down.png";
import statusSpellboundUrl from "@/assets/ui/status-spellbound.png";
import statusDefenseUrl from "@/assets/ui/status-defense.png";
import statusEffectAUrl from "@/assets/ui/status-effect-a.png";
import statusMoveUrl from "@/assets/ui/status-move.png";
import typeIconsGridUrl from "@/assets/ui/type-icons-grid.png";
import attrOrbsGridUrl from "@/assets/ui/attr-orbs-grid.png";
import crestRoseRedUrl from "@/assets/ui/crest-rose-red.png";
import crestRoseWhiteUrl from "@/assets/ui/crest-rose-white.png";
import crestRoseGreenUrl from "@/assets/ui/crest-rose-green.png";
import stoneBannerBlueUrl from "@/assets/ui/stone-banner-blue.webp";
import stoneBannerGoldUrl from "@/assets/ui/stone-banner-gold.webp";
import stoneBannerCrimsonUrl from "@/assets/ui/stone-banner-crimson.webp";
import stoneBannerGreenUrl from "@/assets/ui/stone-banner-green.webp";

export {
  crestEnemyUrl,
  crestPlayerUrl,
  crestArchMdUrl,
  crestArchSmUrl,
  crestStuddedWideUrl,
  turnEarLeftUrl,
  turnEarRightUrl,
  ornateFrameUrl,
  portraitFrameUrl,
  swordLeftUrl,
  swordMidUrl,
  swordRightUrl,
  plaquePlayerRedUrl,
  plaqueEnemyRedUrl,
  plaquePlayerLightUrl,
  plaqueEnemyLightUrl,
  plaqueEffectUrl,
  labelLpUrl,
  iconStarsUrl,
  iconDeckUrl,
  iconGraveUrl,
  iconMonstersUrl,
  iconSpellsUrl,
  iconAtkUrl,
  iconDefUrl,
  statusTerrainUpUrl,
  statusTerrainDownUrl,
  statusSpellboundUrl,
  statusDefenseUrl,
  statusEffectAUrl,
  statusMoveUrl,
  typeIconsGridUrl,
  attrOrbsGridUrl,
  crestRoseRedUrl,
  crestRoseWhiteUrl,
  crestRoseGreenUrl,
  stoneBannerBlueUrl,
  stoneBannerGoldUrl,
  stoneBannerCrimsonUrl,
  stoneBannerGreenUrl,
};

/** Authentic Duelists of the Roses terrain display names (e.g. Sogen -> MEADOW). */
export const DOTR_TERRAIN_LABELS: Record<string, string> = {
  sogen: "MEADOW",
  forest: "FOREST",
  wasteland: "WASTELAND",
  mountain: "MOUNTAIN",
  umi: "SEA",
  yami: "DARK",
  toon: "TOON",
  normal: "NORMAL",
  crush: "CRUSH",
  labyrinth: "LABYRINTH",
};

export function dotrTerrainLabel(type: string, fallbackName?: string): string {
  return DOTR_TERRAIN_LABELS[type.toLowerCase()] ?? (fallbackName ?? type).toUpperCase();
}
