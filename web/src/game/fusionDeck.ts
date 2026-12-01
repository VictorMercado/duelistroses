import { allCards, catalogCard, fusionRecipes } from '@/game/catalog';
import type { CatalogCard, FusionMatcher, FusionRecipe } from '@/net/api';

/**
 * The fusion deck, as the server's content/fusiondeck.go has it: fusion
 * monsters never take one of the 40 slots. They sit in a fusion deck of
 * their own, and the main deck holds their materials.
 */
export const MAX_FUSION_DECK = 15;

/** Whether a matcher (one side of a recipe) takes this card. */
export function accepts(m: FusionMatcher, card: CatalogCard): boolean {
  if (m.num !== undefined) return card.num === m.num;
  if (m.nums) return m.nums.includes(card.num);
  return !!m.type && card.type === m.type;
}

/** What two cards fuse into, as in a duel: the first recipe that matches. */
export function fuse(a: CatalogCard, b: CatalogCard): CatalogCard | undefined {
  for (const r of fusionRecipes()) {
    if (!(accepts(r.a, a) && accepts(r.b, b)) && !(accepts(r.a, b) && accepts(r.b, a))) continue;
    const result = catalogCard(r.result);
    if (!result || result.num === a.num || result.num === b.num) continue;
    // A recipe by type only makes something stronger than both materials.
    const byType = !!(r.a.type || r.b.type);
    if (byType && ((result.atk ?? 0) <= (a.atk ?? 0) || (result.atk ?? 0) <= (b.atk ?? 0))) continue;
    return result;
  }
  return undefined;
}

let made: Set<number> | null = null;
let madeFrom: FusionRecipe[] | null = null;

/** A card that goes in the fusion deck: a fusion monster that some recipe makes. */
export function isFusionCard(num: number): boolean {
  const recipes = fusionRecipes();
  if (madeFrom !== recipes) { made = new Set(recipes.map((r) => r.result)); madeFrom = recipes; }
  return !!catalogCard(num)?.fusion && made!.has(num);
}

/** The fusion monsters a main deck's cards can fuse into, strongest first. */
export function makeable(cards: number[]): number[] {
  const copies = new Map<number, number>();
  for (const n of cards) copies.set(n, (copies.get(n) ?? 0) + 1);
  const set = [...copies.keys()].sort((x, y) => x - y);
  const out = new Set<number>();
  for (let i = 0; i < set.length; i++) {
    for (let j = i; j < set.length; j++) {
      if (i === j && copies.get(set[i])! < 2) continue;
      const a = catalogCard(set[i]), b = catalogCard(set[j]);
      const r = a && b ? fuse(a, b) : undefined;
      if (r && isFusionCard(r.num)) out.add(r.num);
    }
  }
  return [...out].sort((x, y) => (catalogCard(y)?.atk ?? 0) - (catalogCard(x)?.atk ?? 0) || x - y);
}

/** The recipes that make this fusion. */
export const recipesFor = (num: number) => fusionRecipes().filter((r) => r.result === num);

/** The cards a deck may use as one side of a recipe: no fusion monsters, Gods or locked cards. */
export function candidates(m: FusionMatcher): CatalogCard[] {
  return allCards()
    .filter((card) => accepts(m, card) && !isFusionCard(card.num) && !card.locked && card.type !== 'divine-beast')
    .sort((x, y) => (x.deckCost ?? 0) - (y.deckCost ?? 0) || x.num - y.num);
}
