import type { AnimationPreview, PreviewKit } from './kit';

/**
 * The sandbox animation tester's entries for spells effects (see game/animationPreview).
 * One entry per new animation; build boards and events with the kit's helpers.
 */
export function spellsPreviews(kit: PreviewKit): AnimationPreview[] {
  return [
    // ── Sweeps over a side ──
    {
      id: 'darknessapproaches', label: 'Darkness Approaches: the field goes dark',
      note: 'Cast on the cursor: a wave of darkness rolls out across the whole field and a shadow veil draws over each card as it turns face down. Plays when Darkness Approaches resolves.',
      beats: (ctx) => {
        const mine = kit.emptyNear(ctx.view, ctx.cursor, 2).map((p) => kit.fakeCard(kit.sampleMonster(), ctx.me, p));
        const withMine = mine.reduce(kit.withCard, ctx.view);
        const theirs = kit.emptyNear(withMine, kit.leaderOf(ctx.view, ctx.foe), 2).map((p) => kit.fakeCard(kit.sampleMonster(), ctx.foe, p));
        const before = theirs.reduce(kit.withCard, withMine);
        const after = { ...before, cards: before.cards.map((c) => ({ ...c, faceDown: true })) };
        return [
          { view: before, wait: 600 },
          { view: after, events: [kit.named(kit.ev({ type: 'spell', seat: ctx.me, cardId: kit.nextId(), num: kit.ofOp('hideAll'), ...ctx.cursor }))], wait: 2600 },
        ];
      },
    },
    {
      id: 'darkpiercinglight', label: 'Dark-Piercing Light: enemy cards revealed',
      note: 'A white-gold beam sweeps from the cast square across the enemy side; a glint lands on each face-down enemy card as the beam passes and it flips. Plays when Dark-Piercing Light resolves.',
      beats: (ctx) => {
        const theirs = kit.emptyNear(ctx.view, kit.leaderOf(ctx.view, ctx.foe), 3).map((p) => kit.fakeCard(kit.sampleMonster(), ctx.foe, p, true));
        const before = theirs.reduce(kit.withCard, ctx.view);
        const after = theirs.reduce((v, c) => kit.changed(v, c.id, { faceDown: false }), before);
        return [
          { view: before, wait: 600 },
          {
            view: after,
            events: [
              kit.named(kit.ev({ type: 'spell', seat: ctx.me, cardId: kit.nextId(), num: kit.ofOp('revealEnemy'), ...ctx.cursor })),
              ...theirs.map((c) => kit.ev({ type: 'reveal', seat: ctx.foe, cardId: c.id, num: c.num, x: c.x, y: c.y })),
            ],
            wait: 2400,
          },
        ];
      },
    },
    {
      id: 'stopdefense', label: 'Stop Defense: enemy monsters forced to attack',
      note: 'One red shockwave rolls out from the cast square; red chevrons slam down on each enemy monster that was in defense as it snaps to attack. Plays when Stop Defense resolves.',
      beats: (ctx) => {
        const theirs = kit.emptyNear(ctx.view, kit.leaderOf(ctx.view, ctx.foe), 3).map((p) => ({ ...kit.fakeCard(kit.sampleMonster(), ctx.foe, p), defense: true }));
        const before = theirs.reduce(kit.withCard, ctx.view);
        const after = theirs.reduce((v, c) => kit.changed(v, c.id, { defense: false }), before);
        return [
          { view: before, wait: 600 },
          { view: after, events: [kit.named(kit.ev({ type: 'spell', seat: ctx.me, cardId: kit.nextId(), num: kit.ofOp('stopDefense'), ...ctx.cursor }))], wait: 2200 },
        ];
      },
    },
    {
      id: 'inexperiencedspy', label: 'The Inexperienced Spy: spyglass sweep',
      note: 'A cyan spyglass glint sweeps the enemy side and a lens ring focuses on each hidden card, as SpyMarks shows their types. Plays when The Inexperienced Spy resolves (types show only to the caster).',
      beats: (ctx) => {
        const kinds = [{ type: 'Dragon' }, { type: 'Warrior' }, { class: 'trap' as const }];
        const theirs = kit.emptyNear(ctx.view, kit.leaderOf(ctx.view, ctx.foe), 3)
          .map((p, i) => ({ ...kit.fakeCard(kit.sampleMonster(), ctx.foe, p, true), hidden: true, ...kinds[i % kinds.length] }));
        const board = theirs.reduce(kit.withCard, ctx.view);
        return [
          { view: board, wait: 500 },
          {
            view: board,
            events: [
              kit.named(kit.ev({ type: 'spell', seat: ctx.me, cardId: kit.nextId(), num: kit.ofOp('spyTypes'), ...ctx.cursor })),
              kit.ev({ type: 'peek', seat: ctx.me, text: 'types' }),
            ],
            wait: 2000,
          },
        ];
      },
    },

    // ── Field-wide ──
    {
      id: 'earthshaker', label: 'Earthshaker: field quake',
      note: 'Tremor bands roll out from the cast square and the ground haze shudders; dust bursts off each card\'s old square, then again where it lands. Played when Earthshaker resolves (terrain shuffled, every card moved).',
      beats: (ctx) => {
        const spots = kit.emptyNear(ctx.view, ctx.cursor, 4);
        const cards = spots.map((p, i) => kit.fakeCard(kit.sampleMonster(), i % 2 ? ctx.foe : ctx.me, p));
        const before = cards.reduce(kit.withCard, ctx.view);
        const dest = kit.emptyNear(before, { x: -ctx.cursor.x, y: -ctx.cursor.y }, cards.length);
        const moved = cards.slice(0, dest.length).map((c, i) => ({ ...c, x: dest[i].x, y: dest[i].y }));
        const after = moved.reduce(kit.withCard, kit.without(before, ...moved.map((c) => c.id)));
        return [
          { view: before, wait: 500 },
          {
            view: after,
            events: [
              kit.named(kit.ev({ type: 'spell', seat: ctx.me, cardId: kit.nextId(), num: kit.ofOp('earthshaker'), ...ctx.cursor })),
              ...moved.map((c) => kit.ev({ type: 'move', seat: c.owner, cardId: c.id, x: c.x, y: c.y })),
            ],
            wait: 2600,
          },
        ];
      },
    },
    {
      id: 'creatureswap', label: 'Creature Swap: diagonal crossing',
      note: 'A swirl opens at the field\'s centre and each card leaves a streak of light as it crosses to the square diagonally opposite. Played when Creature Swap resolves.',
      beats: (ctx) => {
        const leaders = new Set(ctx.view.seats.map((s) => `${s.leaderX},${s.leaderY}`));
        const spots = kit.emptyNear(ctx.view, ctx.cursor, 6)
          .filter((p) => (p.x !== 0 || p.y !== 0) && !leaders.has(`${-p.x},${-p.y}`) && !(p.x === -ctx.cursor.x && p.y === -ctx.cursor.y))
          .slice(0, 3);
        const cards = spots.map((p, i) => kit.fakeCard(kit.sampleMonster(), i % 2 ? ctx.foe : ctx.me, p));
        const before = cards.reduce(kit.withCard, ctx.view);
        const moved = cards.map((c) => ({ ...c, x: -c.x, y: -c.y }));
        const after = moved.reduce(kit.withCard, kit.without(before, ...cards.map((c) => c.id)));
        return [
          { view: before, wait: 500 },
          {
            view: after,
            events: [
              kit.named(kit.ev({ type: 'spell', seat: ctx.me, cardId: kit.nextId(), num: kit.ofOp('creatureSwap'), ...ctx.cursor })),
              ...moved.map((c) => kit.ev({ type: 'move', seat: c.owner, cardId: c.id, x: c.x, y: c.y })),
            ],
            wait: 2400,
          },
        ];
      },
    },
    {
      id: 'shieldsword', label: 'Shield & Sword: ATK/DEF swap',
      note: 'Over every monster a sword and a shield cross and trade places, flashing as they pass, while an ATK / DEF sign above the card flips to the swapped numbers. Played when Shield & Sword resolves (one swapStats event per monster).',
      beats: (ctx) => {
        const cards = kit.emptyNear(ctx.view, ctx.cursor, 3).map((p, i) => kit.fakeCard(kit.sampleMonster(), i % 2 ? ctx.foe : ctx.me, p));
        const before = cards.reduce(kit.withCard, ctx.view);
        const after = cards.reduce((v, c) => kit.changed(v, c.id, { atk: c.def, def: c.atk }), before);
        return [
          { view: before, wait: 500 },
          {
            view: after,
            events: [
              kit.named(kit.ev({ type: 'spell', seat: ctx.me, cardId: kit.nextId(), num: kit.ofOp('swapStats'), ...ctx.cursor })),
              ...cards.map((c) => kit.ev({ type: 'swapStats', seat: c.owner, cardId: c.id, num: c.num, x: c.x, y: c.y })),
            ],
            wait: 2400,
          },
        ];
      },
    },
    {
      id: 'cleanse', label: 'Neutralizing Force Field / Cursebreaker: cleanse',
      note: 'A ring of clean light expands from the cast square over the field; chain links round a spellbound card and gold motes round a powered-up one shatter off as it passes. Played when a cleanse spell resolves.',
      beats: (ctx) => {
        const [a, b] = kit.emptyNear(ctx.view, ctx.cursor, 2);
        const bound = kit.fakeCard(kit.sampleMonster(), ctx.foe, a);
        const buffed = kit.fakeCard(kit.sampleMonster(), ctx.me, b);
        let before = [bound, buffed].reduce(kit.withCard, ctx.view);
        before = kit.changed(kit.changed(before, bound.id, { spellbound: 2 }), buffed.id, { atk: buffed.atk + 500, atkMod: 500 });
        const after = kit.changed(kit.changed(before, bound.id, { spellbound: 0 }), buffed.id, { atk: buffed.atk, atkMod: 0 });
        return [
          { view: before, wait: 600 },
          {
            view: after,
            events: [
              kit.named(kit.ev({ type: 'spell', seat: ctx.me, cardId: kit.nextId(), num: kit.ofOp('cleanse'), ...ctx.cursor })),
              kit.ev({ type: 'cleansed', seat: bound.owner, cardId: bound.id, num: bound.num, x: bound.x, y: bound.y, text: 'bind' }),
              kit.ev({ type: 'cleansed', seat: buffed.owner, cardId: buffed.id, num: buffed.num, x: buffed.x, y: buffed.y, text: 'mods' }),
            ],
            wait: 2600,
          },
        ];
      },
    },

    // ── Leader-centred ──
    {
      id: 'magicdrain', label: 'Magic Drain: stars drained',
      note: 'Blue star motes are pulled out of every enemy deck leader and stream along arcs into yours, which flares as they land. Plays when Magic Drain resolves (one "drain" event per enemy).',
      beats: (ctx) => {
        const team = ctx.view.seats.find((s) => s.index === ctx.me)?.team;
        const foes = ctx.view.seats.filter((s) => s.alive && s.team !== team);
        const taken = foes.map((s) => ({ seat: s.index, amount: s.stars || 3, at: kit.leaderOf(ctx.view, s.index) }));
        const total = taken.reduce((n, t) => n + t.amount, 0);
        const drained = foes.map((s) => s.index);
        return [{
          view: { ...ctx.view, seats: ctx.view.seats.map((s) => (s.index === ctx.me ? { ...s, stars: Math.min(ctx.view.maxStars, s.stars + total) } : drained.includes(s.index) ? { ...s, stars: 0 } : s)) },
          events: [
            kit.named(kit.ev({ type: 'spell', seat: ctx.me, cardId: kit.nextId(), num: kit.ofOp('drainStars'), ...ctx.cursor })),
            ...taken.map((t) => kit.ev({ type: 'drain', seat: t.seat, target: ctx.me, amount: t.amount, ...t.at })),
          ],
          wait: 2800,
        }];
      },
    },
    {
      id: 'lawbook', label: "Solomon's Lawbook: +1 play",
      note: 'A golden tome appears over your deck leader and falls open, a page lights up, and a "+1 PLAY" glyph rises out of it. Plays when an extraPlay spell resolves.',
      beats: (ctx) => [{
        view: { ...ctx.view, seats: ctx.view.seats.map((s) => (s.index === ctx.me ? { ...s, playsLeft: s.playsLeft + 1 } : s)) },
        events: [kit.named(kit.ev({ type: 'spell', seat: ctx.me, cardId: kit.nextId(), num: kit.ofOp('extraPlay'), ...ctx.cursor }))],
        wait: 3000,
      }],
    },
    {
      id: 'eyeoftruth', label: 'The Eye of Truth: hand peek',
      note: 'A great eye opens over each enemy deck leader and a beam sweeps back and forth round it, then the eye closes. Plays when The Eye of Truth resolves; the hand reveal itself is the existing UI.',
      beats: (ctx) => [{
        events: [
          kit.named(kit.ev({ type: 'spell', seat: ctx.me, cardId: kit.nextId(), num: kit.ofOp('peekHand'), ...ctx.cursor })),
          kit.ev({ type: 'peek', seat: ctx.me, text: 'hands' }),
        ],
        wait: 2700,
      }],
    },
    {
      id: 'monsterrecovery', label: 'Monster Recovery: back to the deck',
      note: 'Each of your monsters glows white, melts into a ball of light, and the light arcs back into your deck leader. Plays when Monster Recovery resolves (each card is destroyed/"returned", not torn up).',
      beats: (ctx) => {
        const cards = kit.emptyNear(ctx.view, ctx.cursor, 3).map((p) => kit.fakeCard(kit.sampleMonster(), ctx.me, p));
        const before = cards.reduce(kit.withCard, ctx.view);
        return [
          { view: before, events: [], wait: 400 },
          {
            view: kit.without(before, ...cards.map((c) => c.id)),
            events: [
              kit.named(kit.ev({ type: 'spell', seat: ctx.me, cardId: kit.nextId(), num: kit.ofOp('recall'), ...ctx.cursor })),
              ...cards.map((c) => kit.ev({ type: 'destroyed', seat: ctx.me, cardId: c.id, num: c.num, x: c.x, y: c.y, text: 'returned' })),
            ],
            wait: 2800,
          },
        ];
      },
    },

    // ── Moves and terrain ──
    {
      id: 'shift', label: 'Shift: spatial fold',
      note: 'A monster is folded across the board: a teal vortex opens under it, another opens on the cast square, and a streak of light runs between them as the card moves. Plays when Shift resolves.',
      beats: (ctx) => {
        const { view, me, cursor } = ctx;
        const to = view.cards.some((c) => c.x === cursor.x && c.y === cursor.y) ? kit.emptyNear(view, cursor, 1)[0] ?? cursor : cursor;
        const from = kit.emptyNear(view, to, 6)[5] ?? kit.emptyNear(view, to, 1)[0] ?? to;
        const monster = kit.fakeCard(kit.sampleMonster(), me, from);
        const before = kit.withCard(view, monster);
        return [
          { view: before, wait: 220 },
          {
            view: kit.changed(before, monster.id, { x: to.x, y: to.y }),
            events: [
              kit.named(kit.ev({ type: 'spell', seat: me, cardId: kit.nextId(), num: kit.ofOp('shift'), ...to })),
              kit.ev({ type: 'move', seat: me, cardId: monster.id, ...to }),
            ],
            wait: 2400,
          },
        ];
      },
    },
    {
      id: 'labyrinthwall', label: 'Labyrinth Wall: walls rise',
      note: 'Stone slabs grind up out of the cast square one by one with a ring of dust, shudder, and settle as the square turns to labyrinth (the terrain swap animates on its own).',
      beats: (ctx) => {
        const { view, me, cursor } = ctx;
        const half = Math.floor(view.size / 2);
        const tiles = [...view.tiles];
        tiles[(cursor.y + half) * view.size + (cursor.x + half)] = 'labyrinth';
        return [{
          view: { ...view, tiles },
          events: [
            kit.named(kit.ev({ type: 'spell', seat: me, cardId: kit.nextId(), num: kit.ofOp('terrainHere'), ...cursor })),
            kit.ev({ type: 'terrain', seat: me, ...cursor, text: 'labyrinth' }),
          ],
          wait: 2200,
        }];
      },
    },
    {
      id: 'magiclabyrinth', label: 'Magical Labyrinth: rune trace',
      note: 'A rune circle flares on the labyrinth square that opens, a beam of runes traces across to the cast square, and a second circle flares there as it closes into labyrinth.',
      beats: (ctx) => {
        const { view, me, cursor } = ctx;
        const half = Math.floor(view.size / 2);
        const at = (p: { x: number; y: number; }) => (p.y + half) * view.size + (p.x + half);
        const open = kit.emptyNear(view, cursor, 5)[4] ?? { x: cursor.x + 2, y: cursor.y };
        const seeded = [...view.tiles];
        seeded[at(open)] = 'labyrinth';
        const after = [...seeded];
        after[at(open)] = 'normal';
        after[at(cursor)] = 'labyrinth';
        return [
          { view: { ...view, tiles: seeded }, wait: 300 },
          {
            view: { ...view, tiles: after },
            events: [
              kit.named(kit.ev({ type: 'spell', seat: me, cardId: kit.nextId(), num: kit.ofOp('magicLabyrinth'), ...cursor })),
              kit.ev({ type: 'terrain', seat: me, ...open, text: 'normal' }),
              kit.ev({ type: 'terrain', seat: me, ...cursor, text: 'labyrinth' }),
            ],
            wait: 2200,
          },
        ];
      },
    },
    {
      id: 'callofthehaunted', label: 'Call Of The Haunted: zombie fog',
      note: 'Sickly green fog wells up at your deck leader, drifts to each of your monsters, coils round it, and each card flashes zombie green as it turns Zombie. Plays from the server\'s per-card "retype" events.',
      beats: (ctx) => {
        const { view, me, cursor } = ctx;
        const mine = view.cards.filter((c) => c.owner === me && !c.faceDown && c.atk > 0).slice(0, 4);
        const standIns = mine.length ? [] : kit.emptyNear(view, cursor, 3).map((p) => kit.fakeCard(kit.sampleMonster(), me, p));
        const board = standIns.reduce(kit.withCard, view);
        const spell = kit.ofOp('convert');
        const spellId = kit.nextId();
        return [{
          view: board,
          events: [
            kit.named(kit.ev({ type: 'spell', seat: me, cardId: spellId, num: spell, ...cursor })),
            ...[...mine, ...standIns].map((c) => kit.ev({ type: 'retype', seat: c.owner, cardId: c.id, num: c.num, x: c.x, y: c.y, text: 'zombie' })),
            kit.ev({ type: 'ability', seat: me, cardId: spellId, num: spell, ...cursor, op: 'convert' }),
          ],
          wait: 2600,
        }];
      },
    },
  ];
}

/** Spell effect ops (CardDef.effect.op) that now have their own animation: the tester's generic "Spell activated" never picks these. */
export const ANIMATED_SPELL_OPS: string[] = [
  'hideAll', 'revealEnemy', 'stopDefense', 'spyTypes',
  'earthshaker', 'creatureSwap', 'swapStats', 'cleanse',
  'drainStars', 'extraPlay', 'peekHand', 'recall',
  'shift', 'terrainHere', 'magicLabyrinth', 'convert',
];
