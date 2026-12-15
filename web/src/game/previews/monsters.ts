import type { AnimationPreview, PreviewKit } from './kit';

/**
 * The sandbox animation tester's entries for monsters effects (see game/animationPreview).
 * One entry per new animation; build boards and events with the kit's helpers.
 */
export function monstersPreviews(kit: PreviewKit): AnimationPreview[] {
  return [
    {
      id: 'monsterTeleport',
      label: 'Leghul: monster teleport',
      note: 'A quick cyan-lavender blink-out puff at the old square and a crisp arrival ring at the new square (Leghul, Ooguchi, Turtle Raccoon).',
      beats: (ctx) => {
        const num = kit.pick((c) => c.num === 410);
        const spots = kit.emptyNear(ctx.view, ctx.cursor, 4);
        const to = spots[spots.length - 1] ?? ctx.cursor;
        const mon = kit.fakeCard(num, ctx.me, ctx.cursor);
        const before = kit.withCard(ctx.view, mon);
        const after = kit.changed(before, mon.id, { x: to.x, y: to.y });
        return [
          { view: before, events: [], wait: 350 },
          {
            view: after,
            events: [
              kit.named(kit.ev({ type: 'ability', op: 'teleport', seat: ctx.me, cardId: mon.id, num, ...ctx.cursor })),
              kit.ev({ type: 'move', seat: ctx.me, cardId: mon.id, ...to }),
            ],
            wait: 1400,
          },
        ];
      },
    },
    {
      id: 'caratPull',
      label: 'Carat Idol: gem magnet pull',
      note: 'Concentric hex gem rings contract into Carat Idol while glowing trails pull nearby cards one square toward it.',
      beats: (ctx) => {
        const idolNum = kit.pick((c) => c.num === 676);
        const idol = kit.fakeCard(idolNum, ctx.me, ctx.cursor);
        const half = Math.floor(ctx.view.size / 2);
        const inBounds = (x: number, y: number) => Math.abs(x) <= half && Math.abs(y) <= half;
        const candidates = [
          { from: { x: ctx.cursor.x + 2, y: ctx.cursor.y }, to: { x: ctx.cursor.x + 1, y: ctx.cursor.y } },
          { from: { x: ctx.cursor.x - 2, y: ctx.cursor.y }, to: { x: ctx.cursor.x - 1, y: ctx.cursor.y } },
          { from: { x: ctx.cursor.x, y: ctx.cursor.y + 2 }, to: { x: ctx.cursor.x, y: ctx.cursor.y + 1 } },
          { from: { x: ctx.cursor.x, y: ctx.cursor.y - 2 }, to: { x: ctx.cursor.x, y: ctx.cursor.y - 1 } },
        ].filter(({ from, to }) => inBounds(from.x, from.y) && inBounds(to.x, to.y)).slice(0, 2);
        const pulled = candidates.map((pair, i) => ({
          card: kit.fakeCard(kit.sampleMonster(), i % 2 === 0 ? ctx.foe : ctx.me, pair.from),
          to: pair.to,
        }));
        const before = pulled.reduce((v, p) => kit.withCard(v, p.card), kit.withCard(ctx.view, idol));
        const after = pulled.reduce((v, p) => kit.changed(v, p.card.id, { x: p.to.x, y: p.to.y }), before);
        return [
          { view: before, events: [], wait: 350 },
          {
            view: after,
            events: [
              kit.named(kit.ev({ type: 'ability', op: 'caratPull', seat: ctx.me, cardId: idol.id, num: idolNum, ...ctx.cursor })),
              ...pulled.map((p) => kit.ev({ type: 'move', seat: p.card.owner, cardId: p.card.id, ...p.to })),
            ],
            wait: 1650,
          },
        ];
      },
    },
    {
      id: 'moveTerrain',
      label: 'Dokurorider: tyre-track dust',
      note: 'Tyre tracks and wasteland dust puffs trail behind Dokurorider as it converts the square it steps onto.',
      beats: (ctx) => {
        const num = kit.pick((c) => c.num === 128);
        const to = kit.emptyNear(ctx.view, ctx.cursor, 1)[0] ?? ctx.cursor;
        const rider = kit.fakeCard(num, ctx.me, ctx.cursor);
        const before = kit.withCard(ctx.view, rider);
        const after = kit.changed(before, rider.id, { x: to.x, y: to.y });
        return [
          { view: before, events: [], wait: 350 },
          {
            view: after,
            events: [
              kit.named(kit.ev({ type: 'ability', op: 'moveTerrain', seat: ctx.me, cardId: rider.id, num, ...to })),
              kit.ev({ type: 'terrain', seat: ctx.me, ...to, text: 'wasteland' }),
              kit.ev({ type: 'move', seat: ctx.me, cardId: rider.id, ...to }),
            ],
            wait: 1650,
          },
        ];
      },
    },
    {
      id: 'returnToHand',
      label: 'Wall of Illusion / Hane-Hane: return to hand',
      note: 'The returned card lifts in a recall ring, spins in a high arc with a sparkle trail, and flies back to its owner\'s leader.',
      beats: (ctx) => {
        const wallNum = kit.pick((c) => c.num === 361);
        const wall = kit.fakeCard(wallNum, ctx.me, ctx.cursor);
        const foePos = kit.emptyNear(ctx.view, ctx.cursor, 1)[0] ?? ctx.cursor;
        const victim = kit.fakeCard(kit.sampleMonster(), ctx.foe, foePos);
        const before = kit.withCard(kit.withCard(ctx.view, wall), victim);
        const after = kit.without(before, victim.id);
        return [
          { view: before, events: [], wait: 350 },
          {
            view: after,
            events: [
              kit.named(kit.ev({ type: 'ability', op: 'returnFoe', seat: ctx.me, cardId: wall.id, num: wallNum, ...ctx.cursor })),
              kit.ev({ type: 'destroyed', seat: victim.owner, cardId: victim.id, num: victim.num, ...foePos, text: 'returned' }),
            ],
            wait: 1800,
          },
        ];
      },
    },
    {
      id: 'positionShift',
      label: 'The Drdek / Key Mace: position shift',
      note: 'A magnetic pulse radiates from the source monster and affected monsters spin into their new battle position.',
      beats: (ctx) => {
        const drdekNum = kit.pick((c) => c.num === 325);
        const drdek = kit.fakeCard(drdekNum, ctx.me, ctx.cursor);
        const spots = kit.emptyNear(ctx.view, ctx.cursor, 3);
        const foes = spots.slice(0, 3).map((p) => ({ ...kit.fakeCard(kit.sampleMonster(), ctx.foe, p), defense: false }));
        const before = foes.reduce((v, f) => kit.withCard(v, f), kit.withCard(ctx.view, drdek));
        const after = foes.reduce((v, f) => kit.changed(v, f.id, { defense: true }), before);
        return [
          { view: before, events: [], wait: 350 },
          {
            view: after,
            events: [
              kit.named(kit.ev({ type: 'ability', op: 'position', seat: ctx.me, cardId: drdek.id, num: drdekNum, ...ctx.cursor })),
              ...foes.map((f) => kit.ev({ type: 'position', seat: f.owner, cardId: f.id, x: f.x, y: f.y })),
            ],
            wait: 1750,
          },
        ];
      },
    },
    {
      id: 'mimicry',
      label: 'Mimics: Change Slime, Greenkappa, Shapesnatch',
      note: 'A silver-iridescent mirror-shimmer beam streams from the copied monster (or leader) to the copier, whose surface ripples like liquid mercury as it takes on the new stats.',
      beats: (ctx) => {
        const { view, cursor, me, foe } = ctx;
        const spot = kit.emptyNear(view, cursor, 1)[0] ?? { x: cursor.x, y: cursor.y + 1 };
        const slime = kit.fakeCard(kit.pick((c) => c.num === 570), me, cursor);
        const strongest = kit.fakeCard(kit.sampleMonster(), foe, spot);
        const kappa = kit.fakeCard(kit.pick((c) => c.num === 149), me, cursor);
        const snatcher = kit.fakeCard(kit.pick((c) => c.num === 675), me, cursor);
        const boardSlime = kit.withCard(kit.withCard(view, slime), strongest);
        const boardKappa = kit.withCard(kit.withCard(view, kappa), strongest);
        const boardSnatch = kit.withCard(view, snatcher);
        return [
          {
            view: boardSlime,
            events: [
              kit.named(kit.ev({ type: 'ability', seat: me, cardId: slime.id, num: slime.num, target: strongest.id, x: slime.x, y: slime.y, op: 'copyFoe' })),
            ],
            wait: 1900,
          },
          {
            view: boardKappa,
            events: [
              kit.named(kit.ev({ type: 'ability', seat: me, cardId: kappa.id, num: kappa.num, target: strongest.id, x: kappa.x, y: kappa.y, op: 'copyStrongest' })),
            ],
            wait: 1900,
          },
          {
            view: boardSnatch,
            events: [
              kit.named(kit.ev({ type: 'ability', seat: me, cardId: snatcher.id, num: snatcher.num, x: snatcher.x, y: snatcher.y, op: 'shapesnatch' })),
            ],
            wait: 1900,
          },
        ];
      },
    },
    {
      id: 'imitate',
      label: 'Imitate: Monster Egg hatch',
      note: 'Glowing fractures crack across the egg card (Ryu-Ran, Monster Egg, Gorgon Egg, Wing Egg Elf), then it bursts open in a flash and tumbling shell shards.',
      beats: (ctx) => {
        const { view, cursor, me } = ctx;
        const egg = kit.fakeCard(kit.pick((c) => c.num === 167), me, cursor);
        const hatchedNum = kit.sampleMonster();
        const before = kit.withCard(view, egg);
        const after = kit.changed(before, egg.id, { num: hatchedNum });
        return [
          { view: before, events: [], wait: 350 },
          {
            view: after,
            events: [
              kit.named(kit.ev({ type: 'ability', seat: me, cardId: egg.id, num: egg.num, x: egg.x, y: egg.y, op: 'imitate' })),
              kit.named(kit.ev({ type: 'transform', seat: me, cardId: egg.id, num: hatchedNum, x: egg.x, y: egg.y })),
            ],
            wait: 1850,
          },
        ];
      },
    },
    {
      id: 'timewizard',
      label: 'Time Wizard: temporal transform',
      note: 'A golden clock face spins over the card while its hands whirl forward rapidly, then a bright flash sweeps across the transformed monster.',
      beats: (ctx) => {
        const { view, cursor, me } = ctx;
        const wizardSpot = kit.emptyNear(view, cursor, 1)[0] ?? { x: cursor.x, y: cursor.y - 1 };
        const wizard = kit.fakeCard(kit.pick((c) => c.num === 36), me, wizardSpot);
        const subject = kit.fakeCard(kit.sampleMonster(), me, cursor);
        const evolvedNum = kit.pick((c) => c.num === 405 || c.num === 36);
        const before = kit.withCard(kit.withCard(view, wizard), subject);
        const after = kit.changed(before, subject.id, { num: evolvedNum });
        return [
          { view: before, events: [], wait: 350 },
          {
            view: after,
            events: [
              kit.named(kit.ev({ type: 'ability', seat: me, cardId: wizard.id, num: wizard.num, x: wizard.x, y: wizard.y, op: 'transform' })),
              kit.named(kit.ev({ type: 'transform', seat: me, cardId: subject.id, num: evolvedNum, x: subject.x, y: subject.y })),
            ],
            wait: 2100,
          },
        ];
      },
    },
    {
      id: 'evolve',
      label: 'Evolve: Larva of Moth',
      note: 'The card glows with emerald-gold energy and swells larger (Yamatano Dragon Scroll, Embryonic Beast, Larva of Moth, Pupa of Moth), then flashes as the new form takes over.',
      beats: (ctx) => {
        const { view, cursor, me } = ctx;
        const larva = kit.fakeCard(kit.pick((c) => c.num === 427), me, cursor);
        const pupaNum = kit.pick((c) => c.num === 428);
        const before = kit.withCard(view, larva);
        const after = kit.changed(before, larva.id, { num: pupaNum });
        return [
          { view: before, events: [], wait: 350 },
          {
            view: after,
            events: [
              kit.named(kit.ev({ type: 'ability', seat: me, cardId: larva.id, num: larva.num, x: larva.x, y: larva.y, op: 'evolve' })),
              kit.named(kit.ev({ type: 'transform', seat: me, cardId: larva.id, num: pupaNum, x: larva.x, y: larva.y })),
            ],
            wait: 2000,
          },
        ];
      },
    },
    {
      id: 'camouflagehide',
      label: 'Hide: Mechaleon camouflage',
      note: 'A shimmering aqua-silver camouflage ripple and refraction scan sweep across each card as it turns face down (Mechaleon, Water Element, Prisman).',
      beats: (ctx) => {
        const { view, cursor, me } = ctx;
        const mech = kit.fakeCard(kit.pick((c) => c.num === 457), me, cursor);
        const allySpot = kit.emptyNear(view, cursor, 1)[0] ?? { x: cursor.x + 1, y: cursor.y };
        const ally = kit.fakeCard(kit.sampleMonster(), me, allySpot);
        const before = kit.withCard(kit.withCard(view, mech), ally);
        const after = kit.changed(before, ally.id, { faceDown: true });
        return [
          { view: before, events: [], wait: 350 },
          {
            view: after,
            events: [
              kit.named(kit.ev({ type: 'ability', seat: me, cardId: mech.id, num: mech.num, x: mech.x, y: mech.y, op: 'hide' })),
            ],
            wait: 1650,
          },
        ];
      },
    },
    {
      id: 'jigen',
      label: 'Horn Imp: dimensional crack',
      note: 'A jagged violet tear opens beneath an adjacent target and pulls it through to an enemy summoning square.',
      beats: (ctx) => {
        const caster = kit.fakeCard(kit.pick((c) => c.num === 295), ctx.me, ctx.cursor);
        const adj = kit.emptyNear(ctx.view, ctx.cursor, 1)[0] ?? { x: ctx.cursor.x + 1, y: ctx.cursor.y };
        const victim = kit.fakeCard(kit.sampleMonster(), ctx.foe, adj);
        const foeLeader = kit.leaderOf(ctx.view, ctx.foe);
        const dest = kit.emptyNear(ctx.view, foeLeader, 1)[0] ?? foeLeader;
        const before = kit.withCard(kit.withCard(ctx.view, caster), victim);
        const after = kit.changed(before, victim.id, { x: dest.x, y: dest.y });
        return [
          { view: before, events: [], wait: 350 },
          {
            view: after,
            events: [
              kit.ev({ type: 'ability', op: 'jigen', seat: ctx.me, cardId: caster.id, num: caster.num, x: caster.x, y: caster.y, text: 'Horn Imp' }),
              kit.ev({ type: 'move', seat: victim.owner, cardId: victim.id, x: dest.x, y: dest.y }),
            ],
            wait: 2200,
          },
        ];
      },
    },
    {
      id: 'jigenblast',
      label: 'Jigen Bakudan: dimensional implosion',
      note: 'A charge glows and compresses on Jigen Bakudan, then detonates as a violet implosion ring across the 3x3 area.',
      beats: (ctx) => {
        const bomb = kit.fakeCard(kit.pick((c) => c.num === 621), ctx.me, ctx.cursor);
        const foes = kit.emptyNear(ctx.view, ctx.cursor, 3).map((p) => kit.fakeCard(kit.sampleMonster(), ctx.foe, p));
        const all = [bomb, ...foes];
        const before = all.reduce(kit.withCard, ctx.view);
        const after = all.reduce((v, c) => kit.without(v, c.id), before);
        return [
          { view: before, events: [], wait: 300 },
          {
            view: after,
            events: [
              kit.ev({ type: 'blast', seat: ctx.me, cardId: bomb.id, num: bomb.num, x: bomb.x, y: bomb.y, text: 'Jigen Bakudan' }),
              ...all.map((c) => kit.ev({ type: 'destroyed', seat: c.owner, cardId: c.id, num: c.num, x: c.x, y: c.y, text: 'blast' })),
            ],
            wait: 2600,
          },
        ];
      },
    },
    {
      id: 'banish',
      label: 'Dimensional Warrior: banish rift',
      note: 'A pitch-black void rift tears open beneath the defeated foe and sucks it out of existence.',
      beats: (ctx) => {
        const warrior = kit.fakeCard(kit.pick((c) => c.num === 183), ctx.me, ctx.cursor);
        const adj = kit.emptyNear(ctx.view, ctx.cursor, 1)[0] ?? { x: ctx.cursor.x + 1, y: ctx.cursor.y };
        const victim = kit.fakeCard(kit.sampleMonster(), ctx.foe, adj);
        return [{
          view: kit.withCard(ctx.view, warrior),
          events: [
            kit.ev({ type: 'destroyed', seat: victim.owner, cardId: victim.id, num: victim.num, x: victim.x, y: victim.y, text: 'banished' }),
          ],
          wait: 2100,
        }];
      },
    },
    {
      id: 'absorb',
      label: 'Relinquished: dark eye absorb',
      note: 'A dark eye opens on Relinquished and draws the enemy monster into it, overlaying its silhouette on Relinquished.',
      beats: (ctx) => {
        const rel = kit.fakeCard(kit.pick((c) => c.num === 905), ctx.me, ctx.cursor);
        const adj = kit.emptyNear(ctx.view, ctx.cursor, 1)[0] ?? { x: ctx.cursor.x + 1, y: ctx.cursor.y };
        const victim = kit.fakeCard(kit.sampleMonster(), ctx.foe, adj);
        return [{
          view: kit.withCard(ctx.view, rel),
          events: [
            kit.ev({ type: 'destroyed', seat: victim.owner, cardId: victim.id, num: victim.num, x: victim.x, y: victim.y, text: 'absorbed' }),
            kit.ev({ type: 'ability', op: 'absorb', seat: ctx.me, cardId: rel.id, num: rel.num, x: rel.x, y: rel.y, amount: victim.atk, text: 'Relinquished' }),
          ],
          wait: 2500,
        }];
      },
    },
    {
      id: 'souleater',
      label: 'Souleater: graveyard soul drain',
      note: 'Ghostly souls stream from the graveyards across the board and converge into Souleater.',
      beats: (ctx) => {
        const eater = kit.fakeCard(kit.pick((c) => c.num === 673), ctx.me, ctx.cursor);
        const mNum = kit.sampleMonster();
        const base = kit.withCard(ctx.view, eater);
        const before = { ...base, seats: base.seats.map((s) => ({ ...s, graveyard: [...s.graveyard, mNum, mNum] })) };
        const after = { ...base, seats: base.seats.map((s) => ({ ...s, graveyard: [] })) };
        return [
          { view: before, events: [], wait: 300 },
          {
            view: after,
            events: [
              kit.ev({ type: 'ability', op: 'souleater', seat: ctx.me, cardId: eater.id, num: eater.num, x: eater.x, y: eater.y, amount: 400, text: 'Souleater' }),
            ],
            wait: 2200,
          },
        ];
      },
    },
    {
      id: 'weaken',
      label: 'Weaken: Sectarian of Secrets & Korogashi',
      note: 'weakenFoe siphons crimson orbs from the weakened foe with sinking red chevrons; weakenCross fires a 4-way crimson cross wave with sinking chevrons on adjacent targets.',
      beats: (ctx) => {
        const { view, cursor, me, foe } = ctx;
        const near = kit.emptyNear(view, cursor, 3);
        const foePos = near[0] ?? { x: cursor.x, y: cursor.y + 1 };
        const foe2Pos = near[1] ?? { x: cursor.x + 1, y: cursor.y };
        const sectarian = kit.fakeCard(kit.pick((c) => c.num === 72), me, cursor);
        const korogashi = kit.fakeCard(kit.pick((c) => c.num === 415), me, cursor);
        const victim1 = kit.fakeCard(kit.sampleMonster(), foe, foePos);
        const victim2 = kit.fakeCard(kit.sampleMonster(), foe, foe2Pos);
        const beforeFoe = kit.withCard(kit.withCard(view, sectarian), victim1);
        const afterFoe = kit.changed(beforeFoe, victim1.id, { atkMod: (victim1.atkMod ?? 0) - 500, defMod: (victim1.defMod ?? 0) - 500 });
        const beforeCross = kit.withCard(kit.withCard(kit.withCard(view, korogashi), victim1), victim2);
        const afterCross = kit.changed(
          kit.changed(beforeCross, victim1.id, { atkMod: (victim1.atkMod ?? 0) - 300, defMod: (victim1.defMod ?? 0) - 300 }),
          victim2.id,
          { atkMod: (victim2.atkMod ?? 0) - 300, defMod: (victim2.defMod ?? 0) - 300 },
        );
        return [
          { view: beforeFoe, events: [], wait: 250 },
          {
            view: afterFoe,
            events: [kit.named(kit.ev({ type: 'ability', op: 'weakenFoe', seat: me, cardId: sectarian.id, num: sectarian.num, target: victim1.id, x: sectarian.x, y: sectarian.y, amount: -500 }))],
            wait: 1700,
          },
          { view: beforeCross, events: [], wait: 250 },
          {
            view: afterCross,
            events: [kit.named(kit.ev({ type: 'ability', op: 'weakenCross', seat: me, cardId: korogashi.id, num: korogashi.num, x: korogashi.x, y: korogashi.y, amount: -300 }))],
            wait: 1700,
          },
        ];
      },
    },
    {
      id: 'unbind',
      label: 'Unbind: Dragon Piper & Pot the Trick',
      note: 'Musical notes (Dragon Piper) or iridescent bubbles (Pot the Trick) float out while crossed iron chains snap apart on every freed card.',
      beats: (ctx) => {
        const { view, cursor, me } = ctx;
        const spots = kit.emptyNear(view, cursor, 2);
        const bound1 = { ...kit.fakeCard(kit.sampleMonster(), me, spots[0] ?? { x: cursor.x - 1, y: cursor.y }), spellbound: 2 };
        const bound2 = { ...kit.fakeCard(kit.sampleMonster(), me, spots[1] ?? { x: cursor.x + 1, y: cursor.y }), spellbound: 1 };
        const piper = kit.fakeCard(kit.pick((c) => c.num === 613), me, cursor);
        const pot = kit.fakeCard(kit.pick((c) => c.num === 642), me, cursor);
        const beforePiper = kit.withCard(kit.withCard(kit.withCard(view, piper), bound1), bound2);
        const afterPiper = kit.changed(kit.changed(beforePiper, bound1.id, { spellbound: 0 }), bound2.id, { spellbound: 0 });
        const beforePot = kit.withCard(kit.withCard(kit.withCard(view, pot), bound1), bound2);
        const afterPot = kit.changed(kit.changed(beforePot, bound1.id, { spellbound: 0 }), bound2.id, { spellbound: 0 });
        return [
          { view: beforePiper, events: [], wait: 250 },
          {
            view: afterPiper,
            events: [kit.named(kit.ev({ type: 'ability', op: 'unbind', seat: me, cardId: piper.id, num: piper.num, x: piper.x, y: piper.y }))],
            wait: 1900,
          },
          { view: beforePot, events: [], wait: 250 },
          {
            view: afterPot,
            events: [kit.named(kit.ev({ type: 'ability', op: 'unbind', seat: me, cardId: pot.id, num: pot.num, x: pot.x, y: pot.y }))],
            wait: 1900,
          },
        ];
      },
    },
    {
      id: 'rally',
      label: 'Hourglass of Courage: rally',
      note: 'A golden hourglass rises and flips, cascading sand outward as each rallied ally pulses gold.',
      beats: (ctx) => {
        const { view, cursor, me } = ctx;
        const hourglass = kit.fakeCard(kit.pick((c) => c.num === 390), me, cursor);
        const spots = kit.emptyNear(view, cursor, 2);
        const allies = [
          hourglass,
          kit.fakeCard(kit.sampleMonster(), me, spots[0] ?? { x: cursor.x - 1, y: cursor.y }),
          kit.fakeCard(kit.sampleMonster(), me, spots[1] ?? { x: cursor.x + 1, y: cursor.y }),
        ];
        const board = allies.reduce(kit.withCard, view);
        return [{
          view: board,
          events: [
            kit.named(kit.ev({ type: 'ability', op: 'rally', seat: me, cardId: hourglass.id, num: hourglass.num, x: hourglass.x, y: hourglass.y, amount: 500 })),
            ...allies.map((a) => kit.ev({ type: 'boost', seat: me, cardId: a.id, num: a.num, x: a.x, y: a.y, amount: 500, text: 'Hourglass of Courage' })),
          ],
          wait: 2200,
        }];
      },
    },
    {
      id: 'starmotes',
      label: 'Star Motes: Servant, Fiend\'s Mirror, Gate Deeg & Sinister Serpent',
      note: 'Golden star motes added to your leader (starsPlus, maxStars) and violet-crimson star motes drained from the enemy leader (starsMinus, zeroStars).',
      beats: (ctx) => {
        const { view, cursor, me, foe } = ctx;
        const myLeader = kit.leaderOf(view, me);
        const foeLeader = kit.leaderOf(view, foe);
        const servant = kit.fakeCard(kit.pick((c) => c.num === 680), me, cursor);
        const mirror = kit.fakeCard(kit.pick((c) => c.num === 338), me, cursor);
        const gateDeeg = kit.fakeCard(kit.pick((c) => c.num === 224), me, cursor);
        const serpent = kit.fakeCard(kit.pick((c) => c.num === 456), me, cursor);
        return [
          {
            view: kit.withCard(view, servant),
            events: [kit.named(kit.ev({ type: 'stars', op: 'starsPlus', seat: me, cardId: servant.id, num: servant.num, ...myLeader, amount: 1 }))],
            wait: 1600,
          },
          {
            view: kit.withCard(view, mirror),
            events: [kit.named(kit.ev({ type: 'stars', op: 'starsMinus', seat: foe, cardId: mirror.id, num: mirror.num, ...foeLeader, amount: -1 }))],
            wait: 1600,
          },
          {
            view: kit.withCard(view, gateDeeg),
            events: [kit.named(kit.ev({ type: 'ability', op: 'maxStars', seat: me, cardId: gateDeeg.id, num: gateDeeg.num, x: gateDeeg.x, y: gateDeeg.y }))],
            wait: 1600,
          },
          {
            view: kit.withCard(view, serpent),
            events: [kit.named(kit.ev({ type: 'ability', op: 'zeroStars', seat: me, cardId: serpent.id, num: serpent.num, x: serpent.x, y: serpent.y }))],
            wait: 1600,
          },
        ];
      },
    },
    {
      id: 'machineking',
      label: 'Machine King: flipBoostMachines',
      note: 'Interlocking gears spin up on Machine King while crackling electric bolts arc in from every other face-up Machine on the field, finishing with a power-up surge.',
      beats: (ctx) => {
        const { view, cursor, me, foe } = ctx;
        const king = kit.fakeCard(kit.pick((c) => c.num === 514), me, cursor);
        const spots = kit.emptyNear(view, cursor, 3);
        const machineNum = kit.pick((c) => c.kind === 'monster' && c.type === 'machine' && c.num !== 514);
        const m1 = kit.fakeCard(machineNum, me, spots[0] ?? { x: cursor.x - 1, y: cursor.y });
        const m2 = kit.fakeCard(machineNum, foe, spots[1] ?? { x: cursor.x + 1, y: cursor.y + 1 });
        const board = [king, m1, m2].reduce(kit.withCard, view);
        return [{
          view: board,
          events: [kit.named(kit.ev({ type: 'flipBoost', seat: me, cardId: king.id, num: king.num, x: king.x, y: king.y, amount: 300 }))],
          wait: 2100,
        }];
      },
    },
    {
      id: 'revealscan',
      label: 'Reveal / Monster Eye / Shadow Scout: scan beams',
      note: 'Cyan beams from Stern Mystic scan revealed enemy cards; emerald beam from Monster Eye scans the enemy graveyard area; amber beam from Hiro\'s Shadow Scout scans the enemy hand area.',
      beats: (ctx) => {
        const { view, cursor, me, foe } = ctx;
        const mystic = kit.fakeCard(kit.pick((c) => c.num === 51), me, cursor);
        const eye = kit.fakeCard(kit.pick((c) => c.num === 344), me, cursor);
        const scout = kit.fakeCard(kit.pick((c) => c.num === 357), me, cursor);
        const foeSpots = kit.emptyNear(view, kit.leaderOf(view, foe), 2);
        const hidden = foeSpots.map((p) => ({ ...kit.fakeCard(kit.sampleMonster(), foe, p), faceDown: true }));
        const revealedView = hidden.reduce(kit.withCard, kit.withCard(view, mystic));
        const revealedAfter = hidden.reduce((v, c) => kit.changed(v, c.id, { faceDown: false }), revealedView);
        return [
          {
            view: revealedAfter,
            events: [
              kit.named(kit.ev({ type: 'ability', op: 'reveal', seat: me, cardId: mystic.id, num: mystic.num, x: mystic.x, y: mystic.y })),
              ...hidden.map((c) => kit.ev({ type: 'reveal', seat: foe, cardId: c.id, num: c.num, x: c.x, y: c.y })),
            ],
            wait: 1800,
          },
          {
            view: kit.withCard(view, eye),
            events: [
              kit.named(kit.ev({ type: 'ability', op: 'revealLast', seat: me, cardId: eye.id, num: eye.num, x: eye.x, y: eye.y })),
            ],
            wait: 1800,
          },
          {
            view: kit.withCard(view, scout),
            events: [
              kit.named(kit.ev({ type: 'ability', op: 'identify', seat: me, cardId: scout.id, num: scout.num, x: scout.x, y: scout.y })),
            ],
            wait: 1800,
          },
        ];
      },
    },
    {
      id: 'discardhands',
      label: 'Rigras Leever: discard all hands',
      note: 'A fiery pulse ripples from Rigras Leever while cards burst out of every leader\'s hand area, ignite, and burn away into embers.',
      beats: (ctx) => {
        const { view, cursor, me, foe } = ctx;
        const leever = kit.fakeCard(kit.pick((c) => c.num === 681), me, cursor);
        const myLeader = kit.leaderOf(view, me);
        const foeLeader = kit.leaderOf(view, foe);
        const discards = [
          ...Array.from({ length: 4 }, () => kit.ev({ type: 'destroyed', seat: me, cardId: kit.nextId(), num: kit.sampleMonster(), ...myLeader, text: 'discarded' })),
          ...Array.from({ length: 4 }, () => kit.ev({ type: 'destroyed', seat: foe, cardId: kit.nextId(), num: kit.sampleMonster(), ...foeLeader, text: 'discarded' })),
        ];
        return [{
          view: kit.withCard(view, leever),
          events: [
            kit.named(kit.ev({ type: 'ability', op: 'discardHands', seat: me, cardId: leever.id, num: leever.num, x: leever.x, y: leever.y })),
            ...discards,
          ],
          wait: 2000,
        }];
      },
    },
    {
      id: 'monstersummon',
      label: 'Kageningen: monster summon circle',
      note: 'A golden-azure arcane summoning circle and rising light column open on the summoned card\'s square.',
      beats: (ctx) => {
        const { view, cursor, me } = ctx;
        const summoner = kit.fakeCard(kit.pick((c) => c.num === 137), me, cursor);
        const spot = kit.emptyNear(view, kit.leaderOf(view, me), 1)[0] ?? cursor;
        const spawned = kit.fakeCard(kit.sampleMonster(), me, spot);
        return [{
          view: kit.withCard(kit.withCard(view, summoner), spawned),
          events: [
            kit.named(kit.ev({ type: 'ability', op: 'summon', seat: me, cardId: summoner.id, num: summoner.num, x: summoner.x, y: summoner.y })),
            kit.ev({ type: 'summon', seat: me, cardId: spawned.id, num: spawned.num, x: spawned.x, y: spawned.y }),
          ],
          wait: 1800,
        }];
      },
    },
    {
      id: 'valkyrionunfuse',
      label: 'Valkyrion the Magna Warrior: unfuse',
      note: 'An electromagnetic split flash erupts on Valkyrion\'s square and three colored comet trails (cyan, gold, coral) fly out to the Magnet Warriors\' squares.',
      beats: (ctx) => {
        const { view, cursor, me } = ctx;
        const valk = kit.fakeCard(kit.pick((c) => c.num === 912), me, cursor);
        const spots = kit.emptyNear(view, kit.leaderOf(view, me), 3);
        const warriors = spots.map((p) => kit.fakeCard(kit.sampleMonster(), me, p));
        const after = warriors.reduce(kit.withCard, view);
        return [{
          view: after,
          events: [
            kit.named(kit.ev({ type: 'ability', op: 'unfuse', seat: me, cardId: valk.id, num: valk.num, x: valk.x, y: valk.y })),
            ...warriors.map((w) => kit.ev({ type: 'summon', seat: me, cardId: w.id, num: w.num, x: w.x, y: w.y, text: 'revived' })),
          ],
          wait: 1900,
        }];
      },
    },
    {
      id: 'goddesswhim',
      label: 'Goddess of Whim: coin flip',
      note: 'A golden coin launches and spins over Goddess of Whim, landing on Heads (+500) in the first beat and Tails (-500) in the second.',
      beats: (ctx) => {
        const { view, cursor, me } = ctx;
        const goddess = kit.fakeCard(kit.pick((c) => c.num === 382), me, cursor);
        const board = kit.withCard(view, goddess);
        return [
          {
            view: board,
            events: [
              kit.named(kit.ev({ type: 'ability', op: 'whim', seat: me, cardId: goddess.id, num: goddess.num, x: goddess.x, y: goddess.y, amount: 500 })),
            ],
            wait: 2100,
          },
          {
            view: board,
            events: [
              kit.named(kit.ev({ type: 'ability', op: 'whim', seat: me, cardId: goddess.id, num: goddess.num, x: goddess.x, y: goddess.y, amount: -500 })),
            ],
            wait: 2100,
          },
        ];
      },
    },
    {
      id: 'blastondestroy',
      label: 'Blast Sphere: 3×3 blast on destroy',
      note: 'A white-hot core overload detonates in a 3×3 orange-white explosion flash with shockwaves and fire plumes; caught cards tear apart as the blast hits their square.',
      beats: (ctx) => {
        const { view, cursor, me, foe } = ctx;
        const sphere = kit.fakeCard(kit.pick((c) => c.num === 506), me, cursor);
        const near = kit.emptyNear(view, cursor, 8).filter(
          (p) => Math.abs(p.x - cursor.x) <= 1 && Math.abs(p.y - cursor.y) <= 1 && (p.x !== cursor.x || p.y !== cursor.y),
        ).slice(0, 3);
        const victims = near.map((p, i) => kit.fakeCard(kit.sampleMonster(), i % 2 ? me : foe, p));
        const before = [sphere, ...victims].reduce(kit.withCard, view);
        const after = [sphere, ...victims].reduce((v, c) => kit.without(v, c.id), before);
        return [
          { view: before, events: [], wait: 350 },
          {
            view: after,
            events: [
              kit.named(kit.ev({ type: 'blast', seat: me, cardId: sphere.id, num: sphere.num, x: sphere.x, y: sphere.y })),
              ...victims.map((v) => kit.ev({ type: 'destroyed', seat: v.owner, cardId: v.id, num: v.num, x: v.x, y: v.y, text: 'blast' })),
            ],
            wait: 2200,
          },
        ];
      },
    },
    {
      id: 'breaklabyrinth',
      label: 'Cannon Soldier: break labyrinth',
      note: 'A cannon blast shatters a labyrinth wall with billowing dust and tumbling stone rubble as the monster enters and clears the tile to normal terrain.',
      beats: (ctx) => {
        const { view, cursor, me } = ctx;
        const cannon = kit.fakeCard(kit.pick((c) => c.num === 498), me, cursor);
        const half = Math.floor(view.size / 2);
        const idx = (cursor.y + half) * view.size + (cursor.x + half);
        const withWall = { ...view, tiles: view.tiles.map((t, i) => (i === idx ? 'labyrinth' : t)) };
        const cleared = kit.withCard({ ...view, tiles: view.tiles.map((t, i) => (i === idx ? 'normal' : t)) }, cannon);
        return [
          { view: withWall, events: [], wait: 350 },
          {
            view: cleared,
            events: [
              kit.named(kit.ev({ type: 'ability', seat: me, cardId: cannon.id, num: cannon.num, x: cannon.x, y: cannon.y, op: 'breakLabyrinth' })),
              kit.ev({ type: 'terrain', seat: me, cardId: cannon.id, x: cannon.x, y: cannon.y, text: 'normal' }),
            ],
            wait: 1800,
          },
        ];
      },
    },
    {
      id: 'zombiemist',
      label: 'Blue-Eyed Silver Zombie / Mech Mole Zombie: zombie mist',
      note: 'Green necrotic mist coils around each converted monster as it flashes zombie-green and rising wisps drift away. Plays convert first, then convertFoe.',
      beats: (ctx) => {
        const { view, cursor, me, foe } = ctx;
        const silver = kit.fakeCard(kit.pick((c) => c.num === 112), me, cursor);
        const spots = kit.emptyNear(view, cursor, 2);
        const targets = (spots.length ? spots : [cursor]).map((p) => kit.fakeCard(kit.sampleMonster(), foe, p));
        const boardA = [silver, ...targets].reduce(kit.withCard, view);

        const mole = kit.fakeCard(kit.pick((c) => c.num === 116), me, cursor);
        const foeSpot = spots[0] ?? cursor;
        const foeCard = kit.fakeCard(kit.sampleMonster(), foe, foeSpot);
        const boardB = [mole, foeCard].reduce(kit.withCard, view);

        return [
          {
            view: boardA,
            events: [
              ...targets.map((t) => kit.ev({ type: 'retype', seat: t.owner, cardId: t.id, num: t.num, x: t.x, y: t.y, text: 'Zombie' })),
              kit.named(kit.ev({ type: 'ability', seat: me, cardId: silver.id, num: silver.num, x: silver.x, y: silver.y, op: 'convert' })),
            ],
            wait: 2100,
          },
          {
            view: boardB,
            events: [
              kit.ev({ type: 'retype', seat: foeCard.owner, cardId: foeCard.id, num: foeCard.num, x: foeCard.x, y: foeCard.y, text: 'Zombie' }),
              kit.named(kit.ev({ type: 'ability', seat: me, cardId: mole.id, num: mole.num, x: mole.x, y: mole.y, op: 'convertFoe' })),
            ],
            wait: 2000,
          },
        ];
      },
    },
    {
      id: 'battlebonus',
      label: 'Kinetic Soldier: battle bonus badge',
      note: 'Shows the "+2000 vs WARRIOR" badge flash on Kinetic Soldier inside the battle overlay when fighting a Warrior.',
      beats: (ctx) => {
        const { view, cursor, me, foe } = ctx;
        const kinetic = kit.fakeCard(kit.pick((c) => c.num === 528), me, cursor);
        const adj = kit.emptyNear(view, cursor, 1)[0] ?? { x: cursor.x, y: cursor.y + 1 };
        const warriorNum = kit.pick((c) => c.kind === 'monster' && c.type === 'warrior');
        const warrior = kit.fakeCard(warriorNum, foe, adj);
        const before = kit.withCard(kit.withCard(view, kinetic), warrior);
        const after = kit.without(before, warrior.id);
        const boostedAtk = kinetic.atk + 2000;
        return [
          { view: before, events: [], wait: 300 },
          {
            view: after,
            events: [
              kit.ev({
                type: 'attack',
                seat: me,
                cardId: kinetic.id,
                num: kinetic.num,
                target: warrior.id,
                targetNum: warrior.num,
                targetAmount: warrior.atk,
                targetDefense: false,
                x: warrior.x,
                y: warrior.y,
                amount: boostedAtk,
              }),
              kit.ev({
                type: 'battleBonus',
                seat: me,
                cardId: kinetic.id,
                num: kinetic.num,
                x: kinetic.x,
                y: kinetic.y,
                amount: 2000,
                text: 'warrior',
              }),
              kit.ev({ type: 'destroyed', seat: foe, cardId: warrior.id, num: warrior.num, x: warrior.x, y: warrior.y, text: 'battle' }),
            ],
            wait: 3200,
          },
        ];
      },
    },
  ];
}
