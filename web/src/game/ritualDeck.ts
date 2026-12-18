import { allCards, catalogCard } from '@/game/catalog';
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

let ritualMade: Set<number> | undefined;
let ritualMadeFrom: CatalogCard[] | undefined;

/**
 * Whether a monster is summoned by a ritual card (content.IsRitualMonster):
 * it never goes in a deck, its ritual card brings it. It may still lead one.
 */
export function isRitualMonster(num: number): boolean {
  const card = catalogCard(num);
  if (!card || card.kind !== 'monster') return false;
  const all = allCards();
  if (!ritualMade || ritualMadeFrom?.length !== all.length) {
    ritualMade = new Set(all.flatMap((c) => {
      const summon = (c.effect as RitualEffect | undefined)?.summon;
      return c.kind === 'ritual' && summon !== undefined ? [summon] : [];
    }));
    ritualMadeFrom = all;
  }
  return ritualMade.has(num);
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

/** The ritual spell that summons a ritual monster: a working one, if any does. */
export function ritualSpellFor(summonNum: number): CatalogCard | undefined {
  const spells = allCards().filter((c) => c.kind === 'ritual' && (c.effect as RitualEffect | undefined)?.summon === summonNum && !c.locked);
  return spells.find((c) => c.implemented !== false) ?? spells[0];
}

/**
 * What putting a ritual monster "in" a deck really adds: its ritual spell, and
 * a monster for each sacrifice the deck cannot pay yet. Cards already in the
 * deck pay first (each copy once). A named sacrifice adds that card; any other
 * adds another copy of a fitting card the deck has, else the strongest fitting
 * card that may go in a deck. `fits(num, copies)` says whether one more copy
 * of a card may go in, with `copies` already in the deck plus the plan.
 * Undefined when no ritual spell summons it or a sacrifice cannot be found.
 */
export function ritualPlan(summonNum: number, deck: number[], fits: (card: CatalogCard, copies: number) => boolean): { spell: CatalogCard; add: number[]; } | undefined {
  const spell = ritualSpellFor(summonNum);
  const tributes = (spell?.effect as RitualEffect | undefined)?.tributes ?? [];
  if (!spell) return undefined;
  const add = [spell.num];
  const copies = (num: number) => deck.filter((n) => n === num).length + add.filter((n) => n === num).length;
  if (!fits(spell, copies(spell.num) - 1)) return undefined;
  // Named sacrifices first: they have only one answer.
  const order = [...tributes].sort((a, b) => Number(!a.name) - Number(!b.name));
  const unused = deck.map(catalogCard).filter((c): c is CatalogCard => !!c);
  const pool = allCards().filter((c) => c.kind === 'monster' && !c.locked && c.implemented !== false);
  for (const t of order) {
    const paid = unused.findIndex((c) => acceptsTribute(t, c));
    if (paid >= 0) { unused.splice(paid, 1); continue; }
    const candidates = pool
      .filter((c) => acceptsTribute(t, c) && fits(c, copies(c.num)))
      .sort((a, b) => Number(!deck.includes(b.num)) - Number(!deck.includes(a.num)) || (b.atk ?? 0) - (a.atk ?? 0));
    const pick = candidates[0];
    if (!pick) return undefined;
    add.push(pick.num);
  }
  return { spell, add };
}
