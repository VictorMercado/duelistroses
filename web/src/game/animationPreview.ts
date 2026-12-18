import { create } from 'zustand';
import { allCards, catalogCard } from '@/game/catalog';
import { useInteraction } from '@/game/interaction';
import { CROSS_STRIKES, VOIDS, session } from '@/net/session';
import { useGameStore } from '@/stores/gameStore';
import { director } from './director';
import { terrainAt } from './terrain';
import type { CardView, ChainStep, GameEvent, GameView } from '@/net/protocol';
import type { CatalogCard } from '@/net/api';
import { monstersPreviews } from './previews/monsters';
import { spellsPreviews, ANIMATED_SPELL_OPS } from './previews/spells';
import { trapsPreviews, ANIMATED_TRAP_OPS } from './previews/traps';

/*
 * The sandbox's animation tester. Every animation the board plays is set off
 * by events from the server (see session.handle), so each preview here makes
 * up the events (and, where the animation needs it, a board to go with them),
 * plays them through the same path a real update takes, then puts back the
 * board the server last sent. Nothing is sent to the server: the duel itself
 * never changes.
 */

type Pos = { x: number; y: number; };
/** One beat of a preview: a board (or the real one) with events, then a wait before the next. */
interface Beat { view?: GameView; events?: GameEvent[]; wait: number; }

export interface PreviewContext {
  /** The board the server last sent. */
  view: GameView;
  /** The seat we play, and an opponent's. */
  me: number;
  foe: number;
  cursor: Pos;
  /** The card under the board cursor, if any. */
  target?: CardView;
}

export interface AnimationPreview {
  id: string;
  label: string;
  /** What it is, and when the game plays it. */
  note: string;
  /** It plays on the card under the cursor (and cannot run without one). */
  needsTarget?: boolean;
  beats: (ctx: PreviewContext) => Beat[];
}

// --- made-up cards and boards ------------------------------------------------

let fakeId = 900000;
const nextId = () => ++fakeId;

const pick = (test: (c: CatalogCard) => boolean, fallback = 1) =>
  allCards().find((c) => c.implemented !== false && !c.locked && test(c))?.num ?? fallback;
const sampleMonster = () => pick((c) => c.kind === 'monster' && (c.atk ?? 0) >= 1800 && c.frame !== 'fusion');
const otherMonster = (not: number) => pick((c) => c.kind === 'monster' && c.num !== not && (c.atk ?? 0) >= 1000 && c.frame !== 'fusion');
const sampleFusion = () => pick((c) => c.kind === 'monster' && c.frame === 'fusion', sampleMonster());
const SPECIAL_SPELL_OPS = new Set(['destroySpellsCross', 'destroySpells', 'destroyWeakest', 'swords', 'spellbindExcept', 'spellbindType', 'spellbindStrongest', 'meteor', 'equip', 'terrain', 'burn', 'burnPerEnemy', 'heal', 'healTo', 'destroyType', 'control', 'controlStrongest', 'revive', 'reviveCard', 'draw', 'teleportLeader', 'boost', 'boostOwnDef', 'halveLP', ...ANIMATED_SPELL_OPS]);
const SPECIAL_TRAP_OPS = new Set(['trapMirrorForce', 'trapWeaken', 'trapRuin', 'trapBind', 'trapDestroy', 'trapNegate', ...ANIMATED_TRAP_OPS]);
const sampleSpell = () => pick((c) => c.kind === 'spell' && !!c.effect && !CROSS_STRIKES.has(c.effect.op) && !VOIDS.has(c.effect.op) && !SPECIAL_SPELL_OPS.has(c.effect.op));
const sampleTrap = () => pick((c) => c.kind === 'trap' && !SPECIAL_TRAP_OPS.has(c.effect?.op ?? ''), 800);
const sampleEquip = () => pick((c) => c.effect?.op === 'equip', sampleSpell());
const darkHole = () => pick((c) => VOIDS.has(c.effect?.op ?? ''));
const meteorCrush = () => pick((c) => c.effect?.op === 'meteor');
const raigeki = () => (catalogCard(700) ? 700 : pick((c) => CROSS_STRIKES.has(c.effect?.op ?? '')));
const featherDuster = () => (catalogCard(702) ? 702 : pick((c) => c.effect?.op === 'destroySpellsCross'));
const swordsOfLight = () => (catalogCard(715) ? 715 : pick((c) => c.effect?.op === 'swords'));
const heavyStorm = () => (catalogCard(701) ? 701 : pick((c) => c.effect?.op === 'destroySpells'));
const widespreadRuin = () => (catalogCard(812) ? 812 : pick((c) => c.effect?.op === 'trapRuin'));
const fissureSpell = () => (catalogCard(726) ? 726 : pick((c) => c.effect?.op === 'destroyWeakest'));
const ofOp = (op: string) => pick((c) => c.effect?.op === op, sampleSpell());
const burnSpell = () => ofOp('burn');
const healSpell = () => ofOp('heal');
const typePurge = () => ofOp('destroyType');
const controlSpell = () => ofOp('controlStrongest');
const negateTrap = () => pick((c) => c.effect?.op === 'trapNegate', sampleTrap());
const catchTrap = () => pick((c) => c.effect?.op === 'trapDestroy', sampleTrap());
const spellbindingCircle = () => (catalogCard(801) ? 801 : pick((c) => c.effect?.op === 'trapBind'));

const fieldSpell = (not?: string) => pick((c) => c.effect?.op === 'terrain' && !!c.effect.terrain && c.effect.terrain !== not, sampleSpell());
const mirrorForce = () => pick((c) => c.effect?.op === 'trapMirrorForce', sampleTrap());
const mirrorWall = () => pick((c) => c.effect?.op === 'trapWeaken', sampleTrap());
const sampleRitual = () => pick((c) => c.kind === 'ritual', sampleSpell());
const sampleRitualMonster = () => pick((c) => c.kind === 'monster' && c.frame === 'ritual', sampleMonster());

/** Empty squares nearest p, leaders' squares left out. */
function emptyNear(view: GameView, p: Pos, count: number): Pos[] {
  const half = Math.floor(view.size / 2);
  const taken = new Set([...view.cards.map((c) => `${c.x},${c.y}`), ...view.seats.map((s) => `${s.leaderX},${s.leaderY}`), `${p.x},${p.y}`]);
  const free: Pos[] = [];
  for (let x = -half; x <= half; x++) for (let y = -half; y <= half; y++) if (!taken.has(`${x},${y}`)) free.push({ x, y });
  return free.sort((a, b) => Math.hypot(a.x - p.x, a.y - p.y) - Math.hypot(b.x - p.x, b.y - p.y)).slice(0, count);
}

const isMonster = (num: number) => catalogCard(num)?.kind === 'monster' || catalogCard(num)?.kind === 'ritual';
/** The card under the cursor if it is a known monster, else a stand-in. */
const monsterNum = (ctx: PreviewContext) => (ctx.target && ctx.target.num >= 0 && isMonster(ctx.target.num) ? ctx.target.num : sampleMonster());

function fakeCard(num: number, owner: number, p: Pos, faceDown = false): CardView {
  const def = catalogCard(num);
  return { id: nextId(), num, owner, x: p.x, y: p.y, faceDown, defense: false, acted: false, atk: def?.atk ?? 0, def: def?.def ?? 0 };
}
const without = (view: GameView, ...ids: (number | undefined)[]): GameView =>
  ({ ...view, cards: view.cards.filter((c) => !ids.includes(c.id)) });
const withCard = (view: GameView, card: CardView): GameView =>
  ({ ...view, cards: [...view.cards.filter((c) => !(c.x === card.x && c.y === card.y)), card] });
const changed = (view: GameView, id: number, patch: Partial<CardView>): GameView =>
  ({ ...view, cards: view.cards.map((c) => (c.id === id ? { ...c, ...patch } : c)) });
const leaderOf = (view: GameView, seat: number): Pos => ({ x: view.seats[seat]?.leaderX ?? 0, y: view.seats[seat]?.leaderY ?? 0 });
const ev = (e: Partial<GameEvent> & Pick<GameEvent, 'type' | 'seat'>): GameEvent => ({ x: 0, y: 0, ...e });
/** The server names the card in a spell or trap event (the log reads it). */
const named = (e: GameEvent): GameEvent => ({ ...e, text: catalogCard(e.num ?? -1)?.name });

/** A fusion chain played from the hand onto the cursor's square, as the server reports one. */
function chain(ctx: PreviewContext, steps: ChainStep[]): Beat[] {
  const result = steps[steps.length - 1].result;
  const card = fakeCard(result, ctx.me, ctx.cursor);
  return [{
    view: withCard(without(ctx.view, ctx.target?.id), card),
    events: [
      ev({ type: 'fusionChain', seat: ctx.me, steps }),
      ev({ type: 'summon', seat: ctx.me, cardId: card.id, num: result, x: card.x, y: card.y }),
    ],
    wait: 400,
  }];
}

/**
 * The helpers the per-kind preview files (game/previews) build their entries
 * with: made-up cards and boards, events as the server sends them.
 */
export interface PreviewKit {
  ev: typeof ev;
  named: typeof named;
  nextId: typeof nextId;
  fakeCard: typeof fakeCard;
  withCard: typeof withCard;
  without: typeof without;
  changed: typeof changed;
  leaderOf: typeof leaderOf;
  emptyNear: typeof emptyNear;
  pick: typeof pick;
  ofOp: typeof ofOp;
  sampleMonster: typeof sampleMonster;
  monsterNum: typeof monsterNum;
}
const KIT: PreviewKit = { ev, named, nextId, fakeCard, withCard, without, changed, leaderOf, emptyNear, pick, ofOp, sampleMonster, monsterNum };

// --- the previews --------------------------------------------------------------

export const ANIMATIONS: AnimationPreview[] = [
  {
    id: 'ritual', label: 'Ritual summoning',
    note: 'The field darkens and a magic circle opens; three tributes orbit the board\'s centre around the ritual card, collapse into it in a flash, and the ritual monster comes down onto the square.',
    beats: (ctx) => {
      const { view, me, cursor } = ctx;
      const spell = fakeCard(sampleRitual(), me, cursor);
      let tributeNum = sampleMonster();
      const tributes = emptyNear(view, cursor, 3).map((p) => {
        const card = fakeCard(tributeNum, me, p);
        tributeNum = otherMonster(tributeNum);
        return card;
      });
      const result = fakeCard(sampleRitualMonster(), me, cursor);
      const base = without(view, ctx.target?.id);
      const set = [spell, ...tributes].reduce(withCard, base);
      return [
        { view: set, wait: 700 },
        {
          view: withCard(base, result),
          events: [
            named(ev({ type: 'spell', seat: me, cardId: spell.id, num: spell.num, ...cursor })),
            ...tributes.map((c) => ev({ type: 'destroyed', seat: me, cardId: c.id, num: c.num, x: c.x, y: c.y, text: 'sacrificed' })),
            ev({ type: 'destroyed', seat: me, cardId: spell.id, num: spell.num, ...cursor, text: 'used' }),
            ev({ type: 'summon', seat: me, cardId: result.id, num: result.num, ...cursor, text: 'ritual' }),
          ],
          wait: 7000,
        },
      ];
    },
  },
  {
    id: 'exodia', label: 'Exodia: obliterate',
    note: 'The duel won by Exodia: the four limbs and the head rise off the field and assemble into the Forbidden One over the board, the seals break, and a beam obliterates every enemy deck leader. Plays at the start of the Exodia-led seat\'s turn with all four limbs face up on the field; the Game Over screen waits for it.',
    beats: (ctx) => {
      const { view, me } = ctx;
      const exodia = pick((c) => c.name.startsWith('Exodia'), 58);
      const limbs = allCards().filter((c) => c.name.includes('of the Forbidden One')).map((c) => c.num);
      const home = leaderOf(view, me);
      const set = emptyNear(view, home, limbs.length).map((p, i) => fakeCard(limbs[i], me, p)).reduce(withCard, view);
      const led = { ...set, seats: set.seats.map((s) => (s.index === me ? { ...s, leaderNum: exodia } : s)) };
      return [
        { view: led, wait: 700 },
        { view: led, events: [ev({ type: 'leaderWin', seat: me, num: exodia, ...home, text: catalogCard(exodia)?.name })], wait: 8800 },
      ];
    },
  },
  {
    id: 'crushed', label: 'Crushed by crush terrain',
    note: 'A monster steps onto crush terrain and is torn apart there. Uses the card under the cursor if there is one, stepping one square towards the middle; otherwise a stand-in steps in from the next square.',
    beats: (ctx) => {
      const half = Math.floor(ctx.view.size / 2);
      const t = ctx.target && ctx.target.num >= 0 && isMonster(ctx.target.num) ? ctx.target : fakeCard(sampleMonster(), ctx.me, ctx.cursor);
      // The card starts where it is; the crush square is one step on (or, for a stand-in, the cursor's square).
      const start = ctx.target ? t : { x: t.x, y: t.y + (t.y < half ? 1 : -1) };
      const to = ctx.target ? { x: t.x, y: t.y + (t.y > -half ? -1 : 1) } : ctx.cursor;
      const before = withCard(ctx.view, { ...t, x: start.x, y: start.y });
      return [
        { view: before, wait: 80 },
        {
          view: without(before, t.id),
          events: [
            ev({ type: 'move', seat: t.owner, cardId: t.id, num: t.num, ...to }),
            ev({ type: 'destroyed', seat: t.owner, cardId: t.id, num: t.num, ...to, text: 'crushed' }),
          ],
          wait: 3200,
        },
      ];
    },
  },
  {
    id: 'destroyed', label: 'Destroyed: torn apart',
    note: 'The card slams down, spins up, and rips apart pixel by pixel. Played for every card the server marks destroyed: battle, spells, traps, monster effects, crush terrain, a full field (see game/destruction).',
    beats: (ctx) => {
      const num = ctx.target && ctx.target.num >= 0 ? ctx.target.num : sampleMonster();
      return [{
        view: without(ctx.view, ctx.target?.id),
        events: [ev({ type: 'destroyed', seat: ctx.target?.owner ?? ctx.me, cardId: ctx.target?.id, num, ...ctx.cursor, text: 'overflow' })],
        wait: 3200,
      }];
    },
  },
  {
    id: 'raigeki', label: 'Raigeki: lightning',
    note: 'Lightning strikes down every square of the row and column, outwards from the square. Monsters on those lines stand until their bolt strikes, then are destroyed; with none there, two stand-ins take the hits.',
    beats: (ctx) => {
      const { view, cursor, me } = ctx;
      const half = Math.floor(view.size / 2);
      const struck = view.cards.filter((c) => (c.x === cursor.x || c.y === cursor.y) && c.num >= 0 && isMonster(c.num));
      const events: GameEvent[] = [ev({ type: 'spell', seat: me, cardId: nextId(), num: raigeki(), ...cursor, text: 'Raigeki' })];
      if (struck.length) {
        for (const c of struck) events.push(ev({ type: 'destroyed', seat: c.owner, cardId: c.id, num: c.num, x: c.x, y: c.y, text: 'spell' }));
      } else {
        const along = [{ x: cursor.x, y: cursor.y + 2 > half ? cursor.y - 2 : cursor.y + 2 }, { x: cursor.x + 2 > half ? cursor.x - 2 : cursor.x + 2, y: cursor.y }];
        along.forEach((p, i) => events.push(ev({ type: 'destroyed', seat: ctx.foe, cardId: nextId(), num: i ? otherMonster(sampleMonster()) : sampleMonster(), ...p, text: 'spell' })));
      }
      return [{ view: without(view, ...struck.map((c) => c.id)), events, wait: 3000 }];
    },
  },
  {
    id: 'featherduster', label: "Harpie's Feather Duster: feather storm",
    note: 'A swirling gale and fluttering Harpie feathers sweep down every square of the row and column, outwards from the spell. Spells and traps on those lines stand until the gust reaches them, then are destroyed; with none there, two stand-ins take the hits.',
    beats: (ctx) => {
      const { view, cursor, me } = ctx;
      const half = Math.floor(view.size / 2);
      const struck = view.cards.filter((c) => (c.x === cursor.x || c.y === cursor.y) && c.num >= 0 && !isMonster(c.num));
      const spellId = nextId();
      const events: GameEvent[] = [ev({ type: 'spell', seat: me, cardId: spellId, num: featherDuster(), ...cursor, text: "Harpie's Feather Duster" })];
      if (struck.length) {
        for (const c of struck) events.push(ev({ type: 'destroyed', seat: c.owner, cardId: c.id, num: c.num, x: c.x, y: c.y, text: 'spell' }));
      } else {
        const along = [
          { x: cursor.x, y: cursor.y + 2 > half ? cursor.y - 2 : cursor.y + 2 },
          { x: cursor.x + 2 > half ? cursor.x - 2 : cursor.x + 2, y: cursor.y },
        ];
        along.forEach((p, i) => events.push(ev({
          type: 'destroyed', seat: ctx.foe, cardId: nextId(), num: i ? sampleTrap() : sampleSpell(), ...p, text: 'spell',
        })));
      }
      return [{ view: without(view, ...struck.map((c) => c.id)), events, wait: 3100 }];
    },
  },
  {
    id: 'swordsoflight', label: 'Swords of Revealing Light: sealing blades',
    note: 'Hidden enemy cards flip face-up as trios of radiant golden-white light swords descend from above onto every enemy monster, locking into glowing hilt rings and vertical shafts of light.',
    beats: (ctx) => {
      const { view, cursor, me, foe } = ctx;
      const num = swordsOfLight();
      let foes = view.cards.filter((c) => c.owner !== me);
      let base = view;
      if (!foes.some((c) => c.num >= 0 && isMonster(c.num))) {
        let mNum = sampleMonster();
        const standIns = emptyNear(view, { x: 0, y: 0 }, 3).map((p, i) => {
          const card = fakeCard(mNum, foe, p, i === 0);
          mNum = otherMonster(mNum);
          return card;
        });
        base = standIns.reduce(withCard, view);
        foes = standIns;
      }
      const afterCards = base.cards.map((c) => {
        if (c.owner === me) return c;
        const isMon = c.num >= 0 && isMonster(c.num);
        return { ...c, faceDown: false, spellbound: isMon ? 3 : c.spellbound };
      });
      const events: GameEvent[] = [named(ev({ type: 'spell', seat: me, cardId: nextId(), num, ...cursor }))];
      for (const c of foes) {
        if (c.faceDown) events.push(ev({ type: 'reveal', seat: c.owner, cardId: c.id, num: c.num, x: c.x, y: c.y }));
        if (c.num >= 0 && isMonster(c.num)) {
          events.push(ev({ type: 'spellbound', seat: c.owner, cardId: c.id, x: c.x, y: c.y, amount: 3 }));
        }
      }
      return [
        { view: base, wait: 180 },
        { view: { ...base, cards: afterCards }, events, wait: 3400 },
      ];
    },
  },
  {
    id: 'heavystorm', label: 'Heavy Storm: cyclone tempest',
    note: 'Dark slate storm clouds and diagonal cyclone gusts sweep across the entire board as expanding wind rings blast and tear apart every spell and trap in radial wave order.',
    beats: (ctx) => {
      const { view, cursor, me, foe } = ctx;
      const num = heavyStorm();
      const spellId = nextId();
      const existing = view.cards.filter((c) => c.num >= 0 && !isMonster(c.num));
      const events: GameEvent[] = [named(ev({ type: 'spell', seat: me, cardId: spellId, num, ...cursor }))];
      if (existing.length) {
        for (const c of existing) events.push(ev({ type: 'destroyed', seat: c.owner, cardId: c.id, num: c.num, x: c.x, y: c.y, text: 'spell' }));
      } else {
        emptyNear(view, cursor, 4).filter((_, i) => i !== 0).slice(0, 3).forEach((p, i) => {
          events.push(ev({ type: 'destroyed', seat: i % 2 ? foe : me, cardId: nextId(), num: i % 2 ? sampleTrap() : sampleSpell(), ...p, text: 'spell' }));
        });
      }
      return [{ view: without(view, ...existing.map((c) => c.id)), events, wait: 3500 }];
    },
  },
  {
    id: 'widespreadruin', label: 'Widespread Ruin: 3×3 fire blast',
    note: 'A red/amber hazard rune perimeter flashes around the 3×3 zone, followed by a booming crimson shockwave and erupting PS2 fire plumes across all nine squares, tearing apart every caught card.',
    beats: (ctx) => {
      const { view, cursor, me, foe } = ctx;
      const trap = widespreadRuin();
      const trapId = nextId();
      const caught = view.cards.filter(
        (c) => (c.x !== cursor.x || c.y !== cursor.y) && Math.max(Math.abs(c.x - cursor.x), Math.abs(c.y - cursor.y)) <= 1,
      );
      const events: GameEvent[] = [named(ev({ type: 'trap', seat: me, cardId: trapId, num: trap, ...cursor }))];
      if (caught.length) {
        for (const c of caught) events.push(ev({ type: 'destroyed', seat: c.owner, cardId: c.id, num: c.num, x: c.x, y: c.y, text: 'trap' }));
      } else {
        const half = Math.floor(view.size / 2);
        const spots = [
          { x: Math.min(half, cursor.x + 1), y: cursor.y },
          { x: cursor.x, y: Math.max(-half, cursor.y - 1) },
        ].filter((p) => p.x !== cursor.x || p.y !== cursor.y);
        spots.forEach((p, i) => {
          events.push(ev({ type: 'destroyed', seat: foe, cardId: nextId(), num: i ? otherMonster(sampleMonster()) : sampleMonster(), ...p, text: 'trap' }));
        });
      }
      events.push(ev({ type: 'destroyed', seat: me, cardId: trapId, num: trap, ...cursor, text: 'used' }));
      return [{ view: without(view, ctx.target?.id, ...caught.map((c) => c.id)), events, wait: 3600 }];
    },
  },
  {
    id: 'fireball', label: 'Burn spell: fireball',
    note: "A fireball leaps from the spell's square in an arc, trailing embers, and bursts on the enemy deck leader. The leader's flash, reel, the red glow and the LP number all wait for the burst.",
    beats: (ctx) => {
      const num = burnSpell();
      const cast = named(ev({ type: 'spell', seat: ctx.me, cardId: nextId(), num, ...ctx.cursor }));
      return [{ events: [cast, ev({ type: 'damage', seat: ctx.foe, ...leaderOf(ctx.view, ctx.foe), amount: 500, text: cast.text })], wait: 2400 }];
    },
  },
  {
    id: 'healinglight', label: 'Recovery spell: healing light',
    note: "A ring opens on your deck leader's square and a column of green-gold light rises, with motes spiralling up it. Played for every LP recovery: spells and monster abilities.",
    beats: (ctx) => [{
      events: [
        named(ev({ type: 'spell', seat: ctx.me, cardId: nextId(), num: healSpell(), ...ctx.cursor })),
        ev({ type: 'heal', seat: ctx.me, ...leaderOf(ctx.view, ctx.me), amount: 1000 }),
      ],
      wait: 2600,
    }],
  },
  {
    id: 'typepurge', label: 'Type elimination: beams of judgement',
    note: "A violet rune seal turns on the spell's square, then a beam drives down on every monster of the type, nearest first, each in its own rune circle. A monster stands until its beam lands. With none on the field, three stand-ins take the beams.",
    beats: (ctx) => {
      const { view, cursor, me, foe } = ctx;
      const monsters = view.cards.filter((c) => c.num >= 0 && isMonster(c.num) && (c.x !== cursor.x || c.y !== cursor.y)).slice(0, 4);
      const spots = monsters.length ? [] : emptyNear(view, cursor, 4).slice(1);
      const standIns = spots.map((p, i) => fakeCard(i % 2 ? otherMonster(sampleMonster()) : sampleMonster(), foe, p));
      const before = standIns.reduce(withCard, view);
      const doomed = [...monsters, ...standIns];
      const events: GameEvent[] = [named(ev({ type: 'spell', seat: me, cardId: nextId(), num: typePurge(), ...cursor }))];
      for (const c of doomed) events.push(ev({ type: 'destroyed', seat: c.owner, cardId: c.id, num: c.num, x: c.x, y: c.y, text: 'spell' }));
      return [
        { view: before, wait: standIns.length ? 220 : 60 },
        { view: without(before, ...doomed.map((c) => c.id)), events, wait: 3600 },
      ];
    },
  },
  {
    id: 'trapjaws', label: 'Bear Trap: steel jaws',
    note: 'A monster steps next to a hidden trap: two toothed steel jaws flip up out of its square, wind back, and snap shut with a flash and sparks. The monster stands until they bite.',
    beats: (ctx) => {
      const { view, cursor, me, foe } = ctx;
      const mover = ctx.target && ctx.target.num >= 0 && isMonster(ctx.target.num) ? ctx.target : fakeCard(sampleMonster(), foe, cursor);
      const trapAt = emptyNear(view, cursor, 2)[0] ?? { x: 0, y: 0 };
      const trap = catchTrap();
      const trapId = nextId();
      const before = withCard(view, mover);
      return [
        { view: before, wait: ctx.target ? 60 : 220 },
        {
          view: without(before, mover.id),
          events: [
            named(ev({ type: 'trap', seat: me, cardId: trapId, num: trap, ...trapAt })),
            ev({ type: 'destroyed', seat: mover.owner, cardId: mover.id, num: mover.num, x: mover.x, y: mover.y, text: 'trap' }),
            ev({ type: 'destroyed', seat: me, cardId: trapId, num: trap, ...trapAt, text: 'used' }),
          ],
          wait: 2600,
        },
      ];
    },
  },
  {
    id: 'mindcontrol', label: 'Change of Heart: mind control',
    note: "A stream of rose-pink light arcs from your deck leader to the monster, rings coil in round it, and it pulses as it changes sides. Plays on the card under the cursor, or a stand-in enemy monster.",
    beats: (ctx) => {
      const { view, cursor, me, foe } = ctx;
      const target = ctx.target && ctx.target.num >= 0 && isMonster(ctx.target.num) ? ctx.target : fakeCard(sampleMonster(), foe, cursor);
      const before = withCard(view, target);
      return [
        { view: before, wait: ctx.target ? 60 : 220 },
        {
          view: changed(before, target.id, { owner: me }),
          events: [
            named(ev({ type: 'spell', seat: me, cardId: nextId(), num: controlSpell(), ...emptyNear(view, leaderOf(view, me), 1)[0] ?? cursor })),
            ev({ type: 'control', seat: me, cardId: target.id, x: target.x, y: target.y }),
          ],
          wait: 2600,
        },
      ];
    },
  },
  {
    id: 'revival', label: 'Monster Reborn: grave light',
    note: 'A pale grave-light circle tears open on the square, a spectral column rises, and souls drift up as the card comes back. Played for every revived card: spells, Call of the Haunted, reviving abilities.',
    beats: (ctx) => {
      const { view, cursor, me } = ctx;
      const spot = ctx.target ? emptyNear(view, cursor, 1)[0] ?? cursor : cursor;
      const card = fakeCard(sampleMonster(), me, spot);
      return [{
        view: withCard(view, card),
        events: [
          named(ev({ type: 'spell', seat: me, cardId: nextId(), num: ofOp('revive'), ...spot })),
          ev({ type: 'summon', seat: me, cardId: card.id, num: card.num, ...spot, text: 'revived' }),
        ],
        wait: 2200,
      }];
    },
  },
  {
    id: 'potofgreed', label: 'Pot of Greed: cards drawn',
    note: "A golden burst on the spell's square, and a card for every draw springs up spinning, hangs a moment, then flies to your deck leader and into the hand.",
    beats: (ctx) => {
      const leader = leaderOf(ctx.view, ctx.me);
      return [{
        events: [
          named(ev({ type: 'spell', seat: ctx.me, cardId: nextId(), num: ofOp('draw'), ...ctx.cursor })),
          ev({ type: 'draw', seat: ctx.me, cardId: nextId(), ...leader }),
          ev({ type: 'draw', seat: ctx.me, cardId: nextId(), ...leader }),
        ],
        wait: 2400,
      }];
    },
  },
  {
    id: 'negate', label: 'Negate Attack: barrier',
    note: 'A trap stops an attack dead: a dome of hexagonal light slams down over the attacker, rings and ripples, then breaks into shards. Plays on the monster under the cursor, or a stand-in.',
    beats: (ctx) => {
      const { view, cursor, me, foe } = ctx;
      const attacker = ctx.target && ctx.target.num >= 0 && isMonster(ctx.target.num) ? ctx.target : fakeCard(sampleMonster(), foe, cursor);
      const trapAt = emptyNear(view, cursor, 1)[0] ?? { x: 0, y: 0 };
      const trap = negateTrap();
      const trapId = nextId();
      const before = withCard(view, attacker);
      return [
        { view: before, wait: ctx.target ? 60 : 220 },
        {
          events: [
            named(ev({ type: 'trap', seat: me, cardId: trapId, num: trap, ...trapAt })),
            ev({ type: 'negate', seat: attacker.owner, cardId: attacker.id, num: attacker.num, x: attacker.x, y: attacker.y, text: catalogCard(trap)?.name }),
            ev({ type: 'destroyed', seat: me, cardId: trapId, num: trap, ...trapAt, text: 'used' }),
          ],
          wait: 2200,
        },
      ];
    },
  },
  {
    id: 'dimensionhole', label: 'Dimensionhole: leader teleport',
    note: 'A violet vortex swirls open under your deck leader and swallows it as it glides off; another opens on the square the spell was cast on and the leader comes out of it.',
    beats: (ctx) => {
      const { view, cursor, me } = ctx;
      const to = view.cards.some((c) => c.x === cursor.x && c.y === cursor.y) ? emptyNear(view, cursor, 1)[0] ?? cursor : cursor;
      const moved: GameView = { ...view, seats: view.seats.map((s) => (s.index === me ? { ...s, leaderX: to.x, leaderY: to.y } : s)) };
      return [{
        view: moved,
        events: [
          named(ev({ type: 'spell', seat: me, cardId: nextId(), num: ofOp('teleportLeader'), ...to })),
          ev({ type: 'leader', seat: me, ...to }),
        ],
        wait: 2400,
      }];
    },
  },
  {
    id: 'powersurge', label: 'Limiter Removal: power surge',
    note: 'A gold ring bursts under every monster the spell powers up, light streaks flare round it and chevrons climb through it. Then the same turned into a loss by a Reverse Trap: red, the chevrons sinking.',
    beats: (ctx) => {
      const { view, cursor, me } = ctx;
      const mine = view.cards.filter((c) => c.owner === me && c.num >= 0 && isMonster(c.num)).slice(0, 4);
      const standIns = mine.length ? [] : emptyNear(view, cursor, 3).map((p, i) => fakeCard(i % 2 ? otherMonster(sampleMonster()) : sampleMonster(), me, p));
      const before = standIns.reduce(withCard, view);
      const powered = [...mine, ...standIns];
      const spell = ofOp('boost');
      const name = catalogCard(spell)?.name;
      const surge = (amount: number) => powered.map((c) => ev({ type: 'boost', seat: c.owner, cardId: c.id, num: c.num, x: c.x, y: c.y, amount, text: name }));
      return [
        { view: before, events: [named(ev({ type: 'spell', seat: me, cardId: nextId(), num: spell, ...cursor })), ...surge(500)], wait: 2000 },
        { events: surge(-500), wait: 1800 },
      ];
    },
  },
  {
    id: 'fissure', label: 'Fissure: seismic chasm',
    note: 'Cracked stone shudders and tears open into a jagged magma-and-violet chasm beneath the weakest face-up monster on the field, holding it until the fault splits wide open.',
    beats: (ctx) => {
      const { view, cursor, me, foe } = ctx;
      const num = fissureSpell();
      const faceUpMonsters = view.cards.filter((c) => !c.faceDown && c.num >= 0 && isMonster(c.num));
      const weakest = faceUpMonsters.sort((a, b) => a.atk - b.atk)[0];
      const standIn = weakest ?? fakeCard(sampleMonster(), foe, emptyNear(view, cursor, 2)[1] ?? { x: 0, y: 0 });
      const before = weakest ? view : withCard(view, standIn);
      const spellId = nextId();
      return [
        { view: before, wait: weakest ? 60 : 220 },
        {
          view: without(before, standIn.id),
          events: [
            named(ev({ type: 'spell', seat: me, cardId: spellId, num, ...cursor })),
            ev({ type: 'destroyed', seat: standIn.owner, cardId: standIn.id, num: standIn.num, x: standIn.x, y: standIn.y, text: 'spell' }),
          ],
          wait: 3500,
        },
      ];
    },
  },
  {
    id: 'spellbinding', label: 'Spellbinding Circle: arcane seal',
    note: 'Concentric glowing magenta/violet arcane hexagram rings slam down onto the bound monster with six constricting chain pillars, synced with paralyzepotion.wav + effect.wav.',
    beats: (ctx) => {
      const { view, cursor, me, foe } = ctx;
      const trap = spellbindingCircle();
      const trapId = nextId();
      const victim = view.cards.find((c) => c.owner !== me && c.num >= 0 && isMonster(c.num))
        ?? fakeCard(sampleMonster(), foe, emptyNear(view, cursor, 1)[0] ?? { x: cursor.x, y: cursor.y });
      const before = withCard(view, { ...victim, faceDown: false });
      const after = changed(before, victim.id, { spellbound: 3, atk: Math.max(0, victim.atk - 600), def: Math.max(0, victim.def - 600) });
      return [
        { view: before, wait: 160 },
        {
          view: after,
          events: [
            named(ev({ type: 'trap', seat: me, cardId: trapId, num: trap, ...cursor })),
            ev({ type: 'spellbound', seat: victim.owner, cardId: victim.id, x: victim.x, y: victim.y, amount: 3 }),
            ev({ type: 'destroyed', seat: me, cardId: trapId, num: trap, ...cursor, text: 'used' }),
          ],
          wait: 3100,
        },
      ];
    },
  },
  {
    id: 'meteor', label: 'Fairy Meteor Crush: meteor shower',
    note: 'Meteors streak in at a slant and slam into ten random squares, one after another. Monsters on a struck square stand until their meteor lands, then are destroyed; empty squares still take the hit. With no monsters on the field, two stand-ins are struck.',
    beats: (ctx) => {
      const { view, cursor, me } = ctx;
      const half = Math.floor(view.size / 2);
      const all: Pos[] = [];
      for (let x = -half; x <= half; x++) for (let y = -half; y <= half; y++) all.push({ x, y });
      for (let i = all.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [all[i], all[j]] = [all[j], all[i]]; }
      const monsters = view.cards.filter((c) => c.num >= 0 && isMonster(c.num));
      // Make sure some monsters are under the shower when there are any.
      const squares = [...monsters.slice(0, 3).map((c) => ({ x: c.x, y: c.y })), ...all].filter((p, i, list) => list.findIndex((q) => q.x === p.x && q.y === p.y) === i).slice(0, 10);
      for (let i = squares.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [squares[i], squares[j]] = [squares[j], squares[i]]; }
      const cardId = nextId();
      const events: GameEvent[] = [named(ev({ type: 'spell', seat: me, cardId, num: meteorCrush(), ...cursor }))];
      const struck = monsters.filter((c) => squares.some((p) => p.x === c.x && p.y === c.y));
      for (const p of squares) {
        events.push(ev({ type: 'meteor', seat: me, cardId, ...p }));
        const c = struck.find((m) => m.x === p.x && m.y === p.y);
        if (c) events.push(ev({ type: 'destroyed', seat: c.owner, cardId: c.id, num: c.num, x: c.x, y: c.y, text: 'spell' }));
      }
      if (!struck.length) {
        squares.slice(0, 2).forEach((p, i) => events.push(ev({ type: 'destroyed', seat: ctx.foe, cardId: nextId(), num: i ? otherMonster(sampleMonster()) : sampleMonster(), ...p, text: 'spell' })));
      }
      return [{ view: without(view, ...struck.map((c) => c.id)), events, wait: 3600 }];
    },
  },
  {
    id: 'darkhole', label: 'Dark Hole: black hole',
    note: 'A black hole opens in the middle of the board; every card on the field is torn up, whirls round the centre and is swallowed (that is its destruction: no tear after), then the hole snaps shut in a shockwave. With the field empty, stand-ins are swallowed.',
    beats: (ctx) => {
      const { view, cursor, me } = ctx;
      const taken = view.cards.filter((c) => c.num >= 0 || c.faceDown);
      const events: GameEvent[] = [named(ev({ type: 'spell', seat: me, cardId: nextId(), num: darkHole(), ...cursor }))];
      if (taken.length) {
        for (const c of taken) events.push(ev({ type: 'destroyed', seat: c.owner, cardId: c.id, num: c.num, x: c.x, y: c.y, text: 'spell' }));
      } else {
        let num = sampleMonster();
        emptyNear(view, { x: 0, y: 0 }, 6).forEach((p, i) => {
          events.push(ev({ type: 'destroyed', seat: i % 2 ? ctx.foe : me, cardId: nextId(), num, ...p, text: 'spell' }));
          num = otherMonster(num);
        });
      }
      return [{ view: without(view, ...taken.map((c) => c.id)), events, wait: 3400 }];
    },
  },
  {
    id: 'field', label: 'Field spell: terrain shift',
    note: 'A field spell reshapes the ground around the square: the old squares drop down through the board one after another, outwards from the spell, and the new terrain rises up out of each hole into place. Each play picks a terrain other than the one on the square.',
    beats: (ctx) => {
      const { view, cursor, me } = ctx;
      const num = fieldSpell(terrainAt(view, cursor.x, cursor.y));
      const effect = catalogCard(num)?.effect;
      const terrain = effect?.terrain ?? 'forest';
      const radius = effect?.radius ?? 2;
      const half = Math.floor(view.size / 2);
      const leaders = new Set(view.seats.map((s) => `${s.leaderX},${s.leaderY}`));
      const tiles = view.tiles.map((t, i) => {
        const x = (i % view.size) - half, y = Math.floor(i / view.size) - half;
        return Math.abs(x - cursor.x) + Math.abs(y - cursor.y) <= radius && !leaders.has(`${x},${y}`) ? terrain : t;
      });
      return [{ view: { ...view, tiles }, events: [
        named(ev({ type: 'spell', seat: me, cardId: nextId(), num, ...cursor })),
        ev({ type: 'terrain', seat: me, ...cursor, text: terrain, amount: radius }),
      ], wait: 2600 }];
    },
  },
  {
    id: 'spell', label: 'Spell activated',
    note: 'The card lifts, glows, turns to light and fades, with the activation popup.',
    beats: (ctx) => [{
      view: without(ctx.view, ctx.target?.id),
      events: [named(ev({ type: 'spell', seat: ctx.me, cardId: nextId(), num: ctx.target && catalogCard(ctx.target.num)?.kind === 'spell' ? ctx.target.num : sampleSpell(), ...ctx.cursor }))],
      wait: 2000,
    }],
  },
  {
    id: 'trap', label: 'Trap sprung',
    note: 'The same glow as a spell, in pink, with the activation popup.',
    beats: (ctx) => [{
      view: without(ctx.view, ctx.target?.id),
      events: [named(ev({ type: 'trap', seat: ctx.me, cardId: nextId(), num: ctx.target && catalogCard(ctx.target.num)?.kind === 'trap' ? ctx.target.num : sampleTrap(), ...ctx.cursor }))],
      wait: 2000,
    }],
  },
  {
    id: 'mirrorforce', label: 'Mirror Force: wind slash',
    note: 'The trap springs on an attack: its square flashes like a mirror, and a curved blade of wind flies at each enemy monster in attack position, face down or not, nearest first, cutting a cross through it as it is destroyed. Then the destroyed cards are shown. With no such enemy monsters, three stand-ins take the blades.',
    beats: (ctx) => {
      const { view, cursor, me, foe } = ctx;
      const trap = mirrorForce();
      const hit = view.cards.filter((c) => c.owner !== me && !c.defense && c.num >= 0 && isMonster(c.num));
      const events: GameEvent[] = [named(ev({ type: 'trap', seat: me, cardId: nextId(), num: trap, ...cursor }))];
      if (hit.length) {
        for (const c of hit) events.push(ev({ type: 'destroyed', seat: c.owner, cardId: c.id, num: c.num, x: c.x, y: c.y, text: 'trap' }));
      } else {
        let num = sampleMonster();
        emptyNear(view, cursor, 6).filter((_, i) => i % 2 === 1).slice(0, 3).forEach((p) => {
          events.push(ev({ type: 'destroyed', seat: foe, cardId: nextId(), num, ...p, text: 'trap' }));
          num = otherMonster(num);
        });
      }
      events.push(ev({ type: 'destroyed', seat: me, cardId: events[0].cardId, num: trap, ...cursor, text: 'used' }));
      return [{ view: without(view, ctx.target?.id, ...hit.map((c) => c.id)), events, wait: 3500 }];
    },
  },
  {
    id: 'mirrorwall', label: 'Mirror Wall: wind slash & ATK drop',
    note: 'The trap springs on an attack: its square flashes like a mirror, a wind blade slashes the attacking monster with hurt.wav, and the halved ATK loss floats in red without a screen aura.',
    beats: (ctx) => {
      const { view, cursor, me, foe } = ctx;
      const trap = mirrorWall();
      const attacker = view.cards.find((c) => c.owner !== me && c.num >= 0 && isMonster(c.num))
        ?? fakeCard(sampleMonster(), foe, emptyNear(view, cursor, 1)[0] ?? { x: cursor.x, y: cursor.y + 1 });
      const drop = Math.max(500, Math.floor(attacker.atk / 2));
      const events: GameEvent[] = [
        named(ev({ type: 'trap', seat: me, cardId: nextId(), num: trap, ...cursor })),
        ev({ type: 'weaken', seat: attacker.owner, cardId: attacker.id, num: attacker.num, x: attacker.x, y: attacker.y, amount: drop, text: catalogCard(trap)?.name ?? 'Mirror Wall' }),
      ];
      return [{ view, events, wait: 3400 }];
    },
  },
  {
    id: 'summon', label: 'Played from the hand',
    note: 'The card shows where the hand is, then flies to its square and turns onto its back.',
    beats: (ctx) => {
      const card = ctx.target ? { ...ctx.target, owner: ctx.me } : fakeCard(sampleMonster(), ctx.me, ctx.cursor, true);
      return [
        { view: without(ctx.view, card.id), wait: 60 },
        { view: withCard(ctx.view, card), events: [ev({ type: 'summon', seat: ctx.me, cardId: card.id, num: card.num, x: card.x, y: card.y })], wait: 1400 },
      ];
    },
  },
  {
    id: 'fusion', label: 'Fusion',
    note: 'Two cards orbit each other in front of the camera and become the fusion, which then lands on the square.',
    beats: (ctx) => {
      const a = monsterNum(ctx);
      return chain(ctx, [{ base: a, add: otherMonster(a), result: sampleFusion(), kind: 'fuse' }]);
    },
  },
  {
    id: 'bonk', label: 'Failed fusion (bonk)',
    note: 'Two cards that do not fuse: the newcomer knocks the held card away.',
    beats: (ctx) => {
      const a = monsterNum(ctx);
      const b = otherMonster(a);
      return chain(ctx, [{ base: a, add: b, result: b, kind: 'bonk' }]);
    },
  },
  {
    id: 'equip', label: 'Power-up (equip)',
    note: 'A power-up glows into its monster.',
    beats: (ctx) => {
      const a = monsterNum(ctx);
      return chain(ctx, [{ base: a, add: sampleEquip(), result: a, kind: 'equip', amount: 500 }]);
    },
  },
  {
    id: 'boardFusion', label: 'Fusion with a card on the field',
    note: 'A card from the hand fuses with one already standing on the board, which rises from the board into the held place on the left.',
    beats: (ctx) => {
      const a = monsterNum(ctx);
      return chain(ctx, [{ base: a, add: otherMonster(a), result: sampleFusion(), kind: 'fuse', board: true }]);
    },
  },
  {
    id: 'boardFusionChain', label: 'Fusion chain onto a face-down card',
    note: 'Three marked cards played onto a face-down card of ours: it rises from the board on the left, turning face up, and the hand\'s cards slide in one by one, in the order marked.',
    beats: (ctx) => {
      const a = monsterNum(ctx);
      const b = otherMonster(a);
      const fused = sampleFusion();
      const c = otherMonster(b);
      return chain(ctx, [
        { base: a, add: b, result: fused, kind: 'fuse', board: true, faceDown: true },
        { base: fused, add: c, result: c, kind: 'bonk', board: true },
        { base: c, add: sampleEquip(), result: c, kind: 'equip', amount: 500, board: true },
      ]);
    },
  },
  {
    id: 'fusionCrushed', label: 'Opponent fuses onto crush terrain',
    note: 'The whole chain in order, as an opponent sees it: "FUSION" is announced, mystery cards merge with the card on the square, the fusion lands, the materials go to the graveyard, then crush terrain destroys it. Uses the card under the cursor as the one on the field, if there is one.',
    beats: (ctx) => {
      const base = ctx.target && ctx.target.num >= 0 && isMonster(ctx.target.num) ? ctx.target : fakeCard(sampleMonster(), ctx.foe, ctx.cursor);
      const add = otherMonster(base.num);
      const fused = sampleFusion();
      const resultId = nextId();
      const at = { x: base.x, y: base.y };
      const before = withCard(ctx.view, base);
      // Numbered steps, as the server sends them (see game/beats).
      return [
        { view: before, wait: 80 },
        {
          view: without(before, base.id),
          events: [
            ev({ type: 'destroyed', seat: ctx.foe, cardId: base.id, num: base.num, ...at, text: 'fusion', beat: 1 }),
            ev({ type: 'destroyed', seat: ctx.foe, cardId: nextId(), num: add, ...at, text: 'fusion', beat: 1 }),
            ev({ type: 'fusion', seat: ctx.foe, cardId: resultId, num: fused, ...at, beat: 1 }),
            ev({ type: 'fusionChain', seat: ctx.foe, ...at, steps: [{ base: base.faceDown ? -1 : base.num, add: -1, result: -1, kind: 'fuse', board: true }], beat: 1 }),
            ev({ type: 'summon', seat: ctx.foe, cardId: resultId, num: fused, ...at, beat: 2 }),
            ev({ type: 'destroyed', seat: ctx.foe, cardId: resultId, num: fused, ...at, text: 'crushed', beat: 3 }),
          ],
          wait: 400,
        },
      ];
    },
  },
  {
    id: 'chain', label: 'Chain of three',
    note: 'Fuse, then power up the result, then a card that will not fuse bonks it away.',
    beats: (ctx) => {
      const a = monsterNum(ctx);
      const fused = sampleFusion();
      const last = otherMonster(a);
      return chain(ctx, [
        { base: a, add: otherMonster(a), result: fused, kind: 'fuse' },
        { base: fused, add: sampleEquip(), result: fused, kind: 'equip', amount: 500 },
        { base: fused, add: last, result: last, kind: 'bonk' },
      ]);
    },
  },
  {
    id: 'battle', label: 'Attack: wind slash',
    note: 'A monster attacks another: a blade of wind flies from the attacker and cuts a cross through the monster it attacks, with hurt.wav as it lands; the beaten monster is then destroyed (destroyed.wav as it starts to go). This one plays twice: the attacker wins, then the attacker loses and the blade flies back at it.',
    beats: (ctx) => {
      const { view, cursor, me, foe } = ctx;
      const [near, far] = emptyNear(view, cursor, 2);
      // Each fight: the two monsters face each other a moment, then the attack.
      const fight = (winner: 'attacker' | 'defender'): Beat[] => {
        const attacker = fakeCard(sampleMonster(), me, near ?? cursor);
        const defender = fakeCard(otherMonster(attacker.num), foe, far ?? cursor);
        const loser = winner === 'attacker' ? defender : attacker;
        const facing = withCard(withCard(view, attacker), defender);
        return [{ view: facing, wait: 500 }, {
          view: without(facing, loser.id),
          events: [
            ev({ type: 'attack', seat: me, cardId: attacker.id, num: attacker.num, x: defender.x, y: defender.y, target: defender.id, amount: attacker.atk }),
            ev({ type: 'destroyed', seat: loser.owner, cardId: loser.id, num: loser.num, x: loser.x, y: loser.y, text: 'battle' }),
          ],
          wait: 2800,
        }];
      };
      return [...fight('attacker'), ...fight('defender')];
    },
  },
  {
    id: 'direct', label: 'Direct attack',
    note: 'A blade of wind flies from the monster and cuts a cross through the enemy deck leader, with hurt.wav as it lands; the leader flashes red and shakes. The LP lost is told by the battle overlay alone: no screen aura, no number on the board.',
    beats: (ctx) => {
      const attacker = ctx.target && ctx.target.num >= 0 && isMonster(ctx.target.num) ? ctx.target : fakeCard(sampleMonster(), ctx.me, ctx.cursor);
      const leader = leaderOf(ctx.view, ctx.foe);
      return [{
        view: withCard(ctx.view, attacker),
        events: [
          ev({ type: 'attack', seat: attacker.owner, cardId: attacker.id, num: attacker.num, ...leader, target: -1, amount: attacker.atk }),
          ev({ type: 'damage', seat: ctx.foe, ...leader, amount: 1200, text: 'direct attack' }),
        ],
        wait: 2000,
      }];
    },
  },
  {
    id: 'blocked', label: 'Direct attack stopped',
    note: 'The streak and flash, but nothing gets through (a trap or an ability stopped it).',
    beats: (ctx) => {
      const attacker = ctx.target && ctx.target.num >= 0 && isMonster(ctx.target.num) ? ctx.target : fakeCard(sampleMonster(), ctx.me, ctx.cursor);
      const leader = leaderOf(ctx.view, ctx.foe);
      return [{ view: withCard(ctx.view, attacker), events: [ev({ type: 'attack', seat: attacker.owner, cardId: attacker.id, num: attacker.num, ...leader, target: -1, amount: attacker.atk })], wait: 1800 }];
    },
  },
  {
    id: 'burn', label: 'Burn damage',
    note: 'LP lost to an effect rather than an attack: the leader flashes and the number rises, with no streak.',
    beats: (ctx) => [{ events: [ev({ type: 'damage', seat: ctx.foe, ...leaderOf(ctx.view, ctx.foe), amount: 500, text: 'burn' })], wait: 1600 }],
  },
  {
    id: 'heal', label: 'LP recovered',
    note: 'A player gains LP: a white aura glows in from the edges of the screen, and as it fades the LP gained (+500) rises in green in the middle.',
    beats: (ctx) => [{ events: [ev({ type: 'heal', seat: ctx.me, ...leaderOf(ctx.view, ctx.me), amount: 500 })], wait: 1600 }],
  },
  {
    id: 'hurt', label: 'Your leader is hit',
    note: 'The same hit, on your own deck leader.',
    beats: (ctx) => [{ events: [ev({ type: 'damage', seat: ctx.me, ...leaderOf(ctx.view, ctx.me), amount: 800, text: 'battle' })], wait: 1600 }],
  },
  {
    id: 'shadowrealm', label: 'Sent to the shadow realm',
    note: "A duelist is knocked out: the camera closes in on their deck leader, centred on screen; it reels from the last blow, the ground under it tears open into a violet abyss ringed by a turning seal, shadow tendrils climb out, wrap the piece and drag it down spinning into the dark, and the abyss snaps shut in a burst of light. The banner reads SHADOW REALM and the camera eases back. Plays for every seat eliminated (LP gone or conceded), after the battle overlay and before the result.",
    beats: (ctx) => {
      const leader = leaderOf(ctx.view, ctx.foe);
      const gone: GameView = { ...ctx.view, seats: ctx.view.seats.map((s) => (s.index === ctx.foe ? { ...s, alive: false, lp: 0 } : s)) };
      return [{
        view: gone,
        events: [
          ev({ type: 'damage', seat: ctx.foe, ...leader, amount: ctx.view.seats[ctx.foe]?.lp ?? 1000, text: 'battle' }),
          ev({ type: 'eliminated', seat: ctx.foe, text: 'life points reached 0' }),
        ],
        wait: 5600,
      }];
    },
  },
  {
    id: 'flip', label: 'Flip face up / down',
    note: 'The card under the cursor turns over, and back.',
    needsTarget: true,
    beats: (ctx) => [
      { view: changed(ctx.view, ctx.target!.id, { faceDown: !ctx.target!.faceDown }), events: [ev({ type: 'flip', seat: ctx.target!.owner, cardId: ctx.target!.id, num: ctx.target!.num, ...ctx.cursor })], wait: 1100 },
    ],
  },
  {
    id: 'position', label: 'Attack / defense position',
    note: 'The card under the cursor turns sideways into defense, and back.',
    needsTarget: true,
    beats: (ctx) => [{ view: changed(ctx.view, ctx.target!.id, { defense: !ctx.target!.defense }), wait: 1100 }],
  },
  {
    id: 'move', label: 'Move',
    note: 'The card under the cursor glides one square towards the middle, and back.',
    needsTarget: true,
    beats: (ctx) => {
      const t = ctx.target!;
      const to = Math.abs(t.y) >= Math.abs(t.x) ? { x: t.x, y: t.y - Math.sign(t.y || 1) } : { x: t.x - Math.sign(t.x), y: t.y };
      return [{ view: changed(ctx.view, t.id, to), events: [ev({ type: 'move', seat: t.owner, cardId: t.id, num: t.num, ...to })], wait: 1000 }];
    },
  },
  {
    id: 'ability', label: 'Effect popup',
    note: 'The banner in the middle of the screen when a card’s ability goes off.',
    beats: (ctx) => [{ events: [ev({ type: 'ability', seat: ctx.me, num: monsterNum(ctx), ...ctx.cursor, amount: 300 })], wait: 2200 }],
  },
  {
    id: 'destiny', label: 'Destiny Draw',
    note: 'The Destiny Draw banner, with the card drawn.',
    beats: (ctx) => {
      const card = ctx.view.hand[0];
      return [{ events: [ev({ type: 'destinyDraw', seat: ctx.me, cardId: card?.id })], wait: 2600 }];
    },
  },
  {
    id: 'rarity', label: 'Rarity up',
    note: 'A monster of yours that reaches a new rarity: only the log line plays here; the card rises at its new rarity with rays and sparks once you return to the lobby. Each play queues the next rarity.',
    beats: (ctx) => {
      const rarity = RARITY_STEPS[rarityStep++ % RARITY_STEPS.length];
      return [{ events: [ev({ type: 'rarity', seat: ctx.me, num: monsterNum(ctx), ...ctx.cursor, text: rarity })], wait: 3400 }];
    },
  },
  ...monstersPreviews(KIT),
  ...spellsPreviews(KIT),
  ...trapsPreviews(KIT),
];

const RARITY_STEPS = ['rare', 'secret', 'ultra', 'ultimate', 'cosmic'] as const;
let rarityStep = 0;

// --- playing them ----------------------------------------------------------------

/** Which preview is playing, for the menu. */
export const usePreviewStore = create<{ playing: string; }>(() => ({ playing: '' }));

let seq = 2_000_000_000;
let run = 0;
const sleep = (ms: number) => new Promise((done) => setTimeout(done, ms));

function context(): PreviewContext | null {
  const game = useGameStore.getState();
  const view = session.lastServed ?? game.serverView;
  if (!view) return null;
  const me = Math.max(0, game.seat);
  const myTeam = view.seats[me]?.team;
  const foe = view.seats.find((s) => s.team !== myTeam)?.index ?? (me === 0 ? 1 : 0);
  const cursor = useInteraction.getState().cursor;
  const target = view.cards.find((c) => c.x === cursor.x && c.y === cursor.y);
  return { view, me, foe, cursor, target };
}

/** Whether a preview can play now. */
export function canPreview(preview: AnimationPreview, ctx = context()) {
  return !!ctx && (!preview.needsTarget || !!ctx.target);
}

/** Plays one preview, then gives the board back to the server's last state. */
export function playPreview(preview: AnimationPreview) {
  allRun++; // a preview picked by hand ends "play all"
  return play(preview);
}

async function play(preview: AnimationPreview) {
  const ctx = context();
  if (!ctx || !canPreview(preview, ctx)) return;
  const mine = ++run;
  usePreviewStore.setState({ playing: preview.id });
  for (const beat of preview.beats(ctx)) {
    if (mine !== run) return;
    session.playback(seq++, beat.view ?? ctx.view, beat.events ?? []);
    await sleep(beat.wait);
  }
  // A show (a fusion chain, its card landing...) plays as long as it takes: let it finish first.
  while (director.busy && mine === run) await sleep(100);
  if (mine !== run) return;
  restore();
  usePreviewStore.setState({ playing: '' });
}

let allRun = 0;

/** Plays every preview, one after another. */
export async function playAll() {
  const mine = ++allRun;
  for (const preview of ANIMATIONS) {
    if (mine !== allRun) return;
    if (!canPreview(preview)) continue;
    await play(preview);
    await sleep(500);
  }
}

/** Stops whatever is playing and shows the real board. */
export function stopPreview() {
  run++;
  allRun++;
  restore();
  usePreviewStore.setState({ playing: '' });
}

function restore() {
  const real = session.lastServed ?? useGameStore.getState().serverView;
  if (real) session.playback(seq++, real, []);
}
