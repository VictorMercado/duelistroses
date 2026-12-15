# Plan: trap effect animations

Read [README.md](README.md) first: it covers the pattern, where code goes, timing, the checks and how to run subagents.

- **Hub:** `web/src/components/game/effects/TrapEffects.tsx`
- **Tester:** `web/src/game/previews/traps.ts`. Add every op you animate to `ANIMATED_TRAP_OPS`.
- **Detect it:** `castOf(events, "trap", OPS, opOf)`. The trap event (`effects.go:796`, and `:823` for Royal Decree's chain) carries the trap's own square. What it answers is in the same step: the spell/trap event it counters, the moving card, or the LP event.
- **A countered card:** it gets a `destroyed` event with text `negated` (see `castOf` in `effectQueue.ts`). That tear belongs to the destruction layer; use `registerStrikes` so it lands when your counter hits.
- **Template:** `TrapJaws.tsx` (189 lines: a trap that springs on a target), with `NegateBarrier.tsx` for a "stop" look. Read one, not both.

## How traps go off (read once, ~40 lines)

- `game/engine/effects.go:180–200`: `trapShield`, `trapJam`, `trapReflect`, the counter-trap checks.
- `effects.go:790–830`: springing a trap, and Royal Decree.
- `effects.go:960–980`: the move-triggered traps (`trapForceAttack`, `trapGorgon`).
- `abilities.go:276`: `trapReverse` (inside power-ups).
- `game.go:380`: `trapBackfire` (LP recovery).

## Cards

| # | Card | op | Handler | Animation to build |
|---|---|---|---|---|
| 813, 820, 821, 822, 823, 826 | Type Zero Magic Crusher, Fake Trap, Anti Raigeki, Call of the Grave, Magic Jammer, Seal of the Ancients | trapJam | effects.go:189 | **One shared "counter seal" animation, with a colour per card.** A bolt flies from the trap's square to the countered card's square, then a seal (a ring with a slash) stamps over it, and the countered card's effect fizzles out as grey sparks. The spell's own animation must not play when countered (`castOf` already handles that), so only this plays. Call of the Grave answers a revive: target the revive's square (a `summon` event with text `revived`). |
| 825 | Royal Decree | trapDecree | effects.go:815 / :823 | A golden scroll unrolls over the trap and a crown seal stamps on the trap it nullifies. Same structure as trapJam; reuse its component with a gold variant. |
| 824 | White Hole | trapShield | effects.go:180 | A white dome blooms over each of the owner's cards while Dark Hole whirls, and light pushes back against the vortex. It must run **alongside** `DarkHole.tsx` without editing it. The shielded cards aren't destroyed, so Dark Hole leaves them. Check the events: `shield` appears in `DESTROYING` (`destruction.ts:24`), so look at what the shield emits. |
| 814 | Goblin Fan | trapReflect | effects.go:189–190 | A fan sweeps and the incoming burn (Riryoku) bounces back: an arc of fire from the target leader back to the caster's leader. Look at `Fireballs.tsx` and `fireballTiming.ts` for the flight timing, and land when the reflected `damage` event lands. |
| 816 | Reverse Trap | trapReverse | abilities.go:276 | Over the power-up's target, the rising green chevrons (`PowerSurge.tsx` shows `boost` events) turn upside down and go red. Hook the `boost` event in the same step as the trap, with a negative amount. Don't edit PowerSurge; draw the inversion flash on top. |
| 815 | Bad Reaction to Simochi | trapBackfire | game.go:380 | The healing light (`HealingLight.tsx`) curdles: the green motes turn sickly purple and fall as damage on the healer's leader. Pair the `heal` intent with the resulting `damage`. **Check what the engine sends:** if the heal never emits, key off the trap event plus the `damage` event. |
| 818 | Shadow of Eyes | trapForceAttack | effects.go:969 | Glowing eyes open on the trap, a shadow lashes to the moving card, and it is yanked out of defense (a `position` event follows). |
| 819 | Gorgon's Eye | trapGorgon | effects.go:972 | A serpent eye glares and a petrifying grey beam hits the moving card. It turns to stone: overlay a grey stone texture on the card that fades in and stays for the length of the effect. The permanent spellbind seal is drawn elsewhere (`Spellbinding.tsx` hears `spellbound`), so don't duplicate it. |

## Suggested batches for subagents

1. **Counter seals:** trapJam (6 cards) plus Royal Decree. One component with a colour/glyph per card number, built first because it covers 7 cards.
2. **Reactions on LP and power:** Goblin Fan, Reverse Trap, Bad Reaction to Simochi.
3. **Move-triggered:** Shadow of Eyes, Gorgon's Eye (shared "eyes open on the trap, beam to the mover" helper).
4. **White Hole** alone: it has to sync with Dark Hole's timeline. Read `DarkHole.tsx` lines 30–50 for its timing constants only.
