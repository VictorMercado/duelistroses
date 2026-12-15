# Plan: spell effect animations

Read [README.md](README.md) first: it covers the pattern, where code goes, timing, the checks and how to run subagents.

- **Hub:** `web/src/components/game/effects/SpellEffects.tsx`
- **Tester:** `web/src/game/previews/spells.ts`. Add every op you animate to `ANIMATED_SPELL_OPS`.
- **Detect a cast:** `castOf(events, "spell", OPS, opOf)` with `opOf = (n) => catalogCard(n)?.effect?.op`. The cast event's x/y is the square the spell was activated on.
- **Engine:** handlers are in `game/engine/effects.go`, in the `case` lines listed below. Read about 30 lines from each pointer; don't read the whole file.

"Sends today" is my read of the handler, so confirm it in the code before relying on it. If it isn't enough to aim the visuals, add an event (see README, "When the server doesn't say enough").

## Cards

| # | Card | op | Handler | Sends today | Animation to build |
|---|---|---|---|---|---|
| 717 | Darkness Approaches | hideAll | effects.go:318 | `flip`/`position` changes, maybe nothing per card (check) | A wave of darkness rolls out from the cast square across the field. Each card goes under a shadow veil just before it turns face down. |
| 716 | Dark-Piercing Light | revealEnemy | effects.go:312 | `reveal` per card | A beam of white-gold light sweeps across the enemy side, and a glint lands on each card as it flips. Stagger the glints by distance from the cast square. |
| 743 | Stop Defense | stopDefense | effects.go:324 | `position` per card (check) | Red chevrons slam down on each enemy defense card, and it snaps to attack. One shared shockwave from the cast square. |
| 736 | Shield & Sword | swapStats | effects.go:339 | probably no per-card event | A sword and shield icon cross over each monster and swap places, with a quick ATK↔DEF number flip-flash above each card. **Likely needs an event** listing the affected cards. |
| 734, 796 | Magical Neutralizing Force Field, Cursebreaker | cleanse | effects.go:344 | unbind / mod clears, maybe silent | A cleansing ring expands from the cast square. Chains, seals and aura motes shatter off every affected card as the ring passes. Face-up traps destroyed by 734 tear in the destruction layer; just `registerStrikes` them at the moment the ring passes. |
| 697 | Labyrinth Wall | terrainHere | effects.go:379 | `terrain` (the field-shift animation already plays) | Stone walls rise out of the square before the terrain swap: a short pre-beat on that square only. Don't duplicate the terrain shift. |
| 748 | Magic Drain | drainStars | effects.go:384 | star change, probably no event | Blue star motes are sucked out of the enemy leader(s) and stream into the caster's leader. **Needs an event** with the amount per seat, e.g. `Type:"drain", Seat: from, Target: to, Amount`. Use `leaderAt`. |
| 747 | Solomon's Lawbook | extraPlay | effects.go:392 | probably nothing | A golden tome opens above the caster's leader, a page glows, and a "+1 PLAY" glyph rises. Needs only the cast and the caster's seat. |
| 746 | Shift | shift | effects.go:398 | `move` of the monster | A spatial-fold portal opens at the monster's old square and another at the cast square, and the monster streaks between them. Reuse the vortex idea from `Dimensionhole.tsx` but in green/teal so it reads as a different card. |
| 744 | Monster Recovery | recall | effects.go:405 | cards leave (check the event: `returned`?) | Each of the caster's monsters dissolves into light that arcs back to their leader (the deck). Not a destruction, so draw it yourself; check how the handler marks it (`NOT_TO_GRAVEYARD` in session.ts:863 lists `returned`). |
| 698 | Magical Labyrinth | magicLabyrinth | effects.go:428 | `terrain` | Runes trace a path from the removed labyrinth square to the cast square before the terrain shift: a short beam between the two squares. |
| 718 | The Eye of Truth | peekHand | effects.go:445 | `peek` | A large eye opens over the enemy leader and a beam sweeps their hand area. The hand reveal UI already exists, so this is only the cast moment. |
| 719 | The Inexperienced Spy | spyTypes | effects.go:448 | `peek` text `types` (SpyMarks shows the icons) | A spyglass glint sweeps the enemy side just before `SpyMarks` shows the type icons. Start before them; don't change `SpyMarks.tsx`. |
| 750 | Earthshaker | earthshaker | effects.go:466 | `move`s and `terrain` | A board-wide quake: everything shudders, then dust bursts on each moved card's old and new squares. **No camera shake:** the camera is locked during announcements. |
| 751 | Creature Swap | creatureSwap | effects.go:468, `creatureSwap()` emits `move` at effects.go:551 | `move` per card | A swirl at the field's centre, with motion trails on each card as it crosses to the diagonal square. |
| 745 | Call Of The Haunted | convert | abilities.go:680 (through `doAbility`) | maybe nothing per card | A sickly green fog rises from the caster's graveyard side and wraps each of their monsters, with a zombie-green flash as it changes type. **Likely needs an event per converted card.** |
| 800 | Insect Imitation | imitation | effects.go:116 / rules.go:166 | works through a merge (fusion/equip path) | It plays inside the fusion sequence as a merge step. First check how `FusionSequence.tsx` shows an `equip` step. If it already shows the result, add only a chitin-shimmer accent; otherwise skip and report back. |
| 797, 798, 799 | Elegant Egotist, Cocoon of Evolution, Metalmorph | morph | effects.go:116 / rules.go:553 | works through a merge | Same as 800: these resolve as fusion-chain merges. Check the fusion sequence first; add a per-card accent at most (a metal sheen for Metalmorph, a cocoon wrap for Cocoon, a mirror split for Egotist). |

## Suggested batches for subagents

1. **Sweeps over a side:** Darkness Approaches, Dark-Piercing Light, Stop Defense, Inexperienced Spy (shared "sweep across a side" helper).
2. **Field-wide:** Earthshaker, Creature Swap, Shield & Sword, Cleanse ×2.
3. **Leader-to-leader and leader glyphs:** Magic Drain, Solomon's Lawbook, Eye of Truth, Monster Recovery.
4. **Moves and terrain:** Shift, Labyrinth Wall, Magical Labyrinth, Call Of The Haunted.
5. **Merges (investigate first, likely small):** Insect Imitation and the three morphs.

**Template per batch:** batch 1 uses `Dimensionhole.tsx` (plus `SwordsOfRevealingLight.tsx` lines 200–260 for a sweep); batch 2 uses `DarkHole.tsx` (field-wide); batch 3 uses `HealingLight.tsx` (leader-centred); batch 4 uses `Dimensionhole.tsx`.
