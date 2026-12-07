import { catalogCard } from '@/game/catalog';
import type { CatalogCard } from '@/net/api';

/**
 * A deck's rituals, as the server's content/ritualdeck.go has them: each
 * ritual spell in the main deck summons its ritual monster from outside the
 * deck by sacrificing monsters on the field. Nothing about them is saved; they
 * follow from the ritual spells among the 40 cards.
 */
export interface Tribute { name?: string; type?: string; maxAtk?: number; minDef?: number; }
export interface Ritual { spell: CatalogCard; summon: CatalogCard; tributes: Tribute[]; /** The deck holds monsters for every tribute. */ met: boolean; }

type RitualEffect = { op: string; summon?: number; tributes?: Tribute[]; };

/** Whether a card meets one of a ritual's requirements (engine Tribute.accepts). */
export function acceptsTribute(t: Tribute, card: CatalogCard): boolean {
  return card.kind === 'monster'
    && (!t.name || card.name.toLowerCase() === t.name.toLowerCase())
    && (!t.type || card.type === t.type)
    && (!t.maxAtk || (card.atk ?? 0) <= t.maxAtk)
    && (!t.minDef || (card.def ?? 0) >= t.minDef);
}

/** A requirement in words: "Dark Magician", "Spellcaster", "ATK ≤ 1500". */
export function tributeLabel(t: Tribute): string {
  if (t.name) return t.name;
  const parts: string[] = [];
  if (t.type) parts.push(t.type.replace(/(^|-)\w/g, (s) => s.toUpperCase()));
  if (t.maxAtk) parts.push(`ATK ≤ ${t.maxAtk}`);
  if (t.minDef) parts.push(`DEF ≥ ${t.minDef}`);
  return parts.length ? parts.join(" ") : "any monster";
}

/** What a ritual spell summons and sacrifices, or undefined for any other card. */
export function ritualOf(num: number): Omit<Ritual, 'met'> | undefined {
  const spell = catalogCard(num);
  const effect = spell?.effect as RitualEffect | undefined;
  if (!spell || spell.kind !== 'ritual' || effect?.summon === undefined) return undefined;
  const summon = catalogCard(effect.summon);
  return summon ? { spell, summon, tributes: effect.tributes ?? [] } : undefined;
}

/** Whether distinct cards of the deck meet every requirement. */
function tributesMet(tributes: Tribute[], cards: CatalogCard[]): boolean {
  const used = new Array<boolean>(cards.length).fill(false);
  const tryFrom = (i: number): boolean => {
    if (i === tributes.length) return true;
    for (let j = 0; j < cards.length; j++) {
      if (used[j] || !acceptsTribute(tributes[i], cards[j])) continue;
      used[j] = true;
      if (tryFrom(i + 1)) return true;
      used[j] = false;
    }
    return false;
  };
  return tryFrom(0);
}

/** The rituals among a main deck's cards, once per ritual spell, in deck order. */
export function deckRituals(cards: number[]): Ritual[] {
  const defs = cards.map(catalogCard).filter((c): c is CatalogCard => !!c);
  const out: Ritual[] = [];
  for (const num of new Set(cards)) {
    const r = ritualOf(num);
    if (r) out.push({ ...r, met: tributesMet(r.tributes, defs) });
  }
  return out;
}
