# Plan: monster effect animations

Read [README.md](README.md) first: it covers the pattern, where code goes, timing, the checks and how to run subagents.

- **Hub:** `web/src/components/game/effects/MonsterEffects.tsx`
- **Tester:** `web/src/game/previews/monsters.ts`
- **Engine:** abilities are carried out by `doAbility` (`game/engine/abilities.go:490`), one `case "<op>":` per ability, at the lines listed below. Read about 25 lines from each pointer. Abilities that fire visibly call `g.announce(c, amount)` (`abilities.go:484`), which emits `{type:"ability", cardId, num, x, y, text: name}` and shows the card popup.
- **Detect an ability:** don't look the op up from the card catalog (a monster can have several abilities). Instead:
  1. Take the `ability` event for the monster and match the specific events that follow it in the same step, or
  2. **Better:** add the op to the event, e.g. `Text` stays the name and you add the op in a new field. That's a one-line change in `announce` plus one field in `GameEvent` (`web/src/net/protocol.ts:123`). Do it once, first, in the lead agent, before any subagent starts. Every batch below then matches `e.type === "ability" && e.op === "<op>"`.
- **Templates:** `Revival.tsx` (effect centred on one square), `MindControl.tsx` (from one card to another), `PowerSurge.tsx` (stat change on cards).

## Already animated through shared events: skip these

`boost`, `auraBoost`, `boostPerField`, `boostPerGrave`, `boostIfLeader` (PowerSurge on `boost`); `heal` and `healDouble` (HealingLight); `controlFoe`, `controlAll` (MindControl on `control`); `spellbindFoe`, `auraBind`, `bind` (Spellbinding); the `destroy*` ops (destruction layer); `terrain`, `destroyTerrain` (terrain shift); `reviveSelf`, `reviveSpell`, `massRevive` (Revival on `revived`); `burn` (leader strike). Passive rules with nothing to show: `noBattleDamage`, `trapImmune`, `noSpells`, `noTraps`, `noControl`, `noLeader`, `immobile`, `fastMove`, `moveCost`, `noMoveBonus`, `dragonWard`, `damagePlus`, `equipPlus`, `cancelMods`, `battleCost`, `autoDestroy`, `fastCountdown`, `freezeCountdown`, `seeClass`.

## Cards

The card numbers matter for the tester (`kit.pick((c) => c.num === N)`).

| op | Cards (#) | Handler | Animation to build |
|---|---|---|---|
| teleport | Leghul 410, Ooguchi 575, Turtle Raccoon 591 | abilities.go:668 | The monster blinks out in a puff and reappears with a ring, using the `move` event's old and new squares. Shorter and lighter than Dimensionhole. |
| jigen | Horn Imp 295, Mystery Hand 310, Bat 530 | abilities.go:640 | A dimensional crack (a jagged violet tear) opens under the target and it is pulled through. Check what jigen does to the target (return? destroy?) and animate only the non-destruction part. |
| jigenBlast | Jigen Bakudan 621 | abilities.go:783 | A charge glows, then a dimensional implosion ring. Its destroyed cards tear in the destruction layer, so `registerStrikes` them at the ring's arrival. |
| banish | Dimensional Warrior 183, One Who Hunts Souls 217 | rules.go:782–789 | The foe is sucked into a black rift (it isn't a graveyard destruction). Check the event text the destroyed/removed card gets; if it isn't in `DESTROYING`, draw it yourself. |
| returnFoe / returnSelf | Wall of Illusion 361 / Wicked Worm Beast 228, Hane-Hane 257 | abilities.go:616 / :614 | The card lifts, spins and flies back toward its owner's leader (to the hand). One shared "return to hand" component. |
| convert / convertFoe | Tao the Chanter 90, Graveyard and the Hand of Invitation 109, Blue-Eyed Silver Zombie 112 / Mech Mole Zombie 116 | abilities.go:680 / :685 | Green necrotic mist wraps the target and it flashes zombie-green. Share this with the Spells agent's Call Of The Haunted if they built it first: check `effects/` for an existing `ZombieMist`-style export before writing one. |
| copyFoe / copyStrongest / imitate / shapesnatch | Change Slime 570 / Greenkappa 149, Eyearmor 175 / Ryu-Ran 16, Monster Egg 167, Gorgon Egg 332, Wing Egg Elf 379 / Shapesnatch 675 | abilities.go:536 / :532 / :865 / :229 | **One shared "mimic" effect:** a mirror-shimmer beam from the copied monster to the copier, and the copier's surface ripples like liquid. Imitate (the eggs) hatches: a crack-and-burst on the card. |
| transform / evolve | Time Wizard 36 / Yamatano Dragon Scroll 25, Embryonic Beast 328, Larva of Moth 427, Pupa of Moth 428 | abilities.go:689 (+:857) / :779 | Time Wizard: a clock face spins over the card, its hands whirl, then a flash. Evolve: the card glows and grows, then flashes as the new form takes over. |
| weakenFoe / weakenCross | Sectarian of Secrets 72, Skull Stalker 140, Fungi of the Musk 349, Tongyo 470 / Korogashi 415 | abilities.go:705 / :711 | Red down-chevrons drain from the target; for cross, along the 4 directions from the source. Check whether a `boost` event with a negative amount is emitted. If it is, PowerSurge may already draw something, so add only the source-to-target link. |
| unbind | Dragon Piper 613, Pot the Trick 642 | abilities.go:568 | Notes or bubbles float out and the chains on bound cards snap apart. |
| unfuse | Valkyrion the Magna Warrior 912 | abilities.go:726 | The card splits into its three Magnet Warriors flying out to their squares. Check the `summon` events it emits; the board places the real cards, so draw only the split flash and trails. |
| discardHands | Rigras Leever 681 | abilities.go:592 | Cards burst out of every leader's hand area and burn away. |
| starsPlus / starsMinus / zeroStars / maxStars | Servant of Catabolism 680 / Fiend's Mirror 338 / Sinister Serpent 456 / Gate Deeg 224, Berfomet 364 | game.go:552, :557 / abilities.go:721 / :602 | Star motes added to or drained from a leader. **Share with the Spells agent's Magic Drain** if built (check `effects/`). Needs a stars event if none exists (see README). |
| reveal / revealLast / identify | Stern Mystic 51, Droll Bird 276, Patrol Robo 523 / Monster Eye 344 / Hiro's Shadow Scout 357 | abilities.go:550 / :650 / :656 | A scanning beam from the monster across what it reveals. Monster Eye's beam goes to the enemy graveyard; Scout's goes to the enemy hand area. |
| summon | Kageningen 137, Doron 176, Spirit of the Books 274, Toad Master 554 | abilities.go:610 | A summoning circle on each new card's square as it appears (the matching `summon` events follow). |
| position | The Drdek 325, Key Mace 374 | abilities.go:573 | A magnetic pulse from the source and targets spin to the new position. Pair with the `position` events. |
| whim | Goddess of Whim 382 | abilities.go:247 | A coin or die spins over the card and lands heads or tails; the outcome is in the event that follows. |
| souleater | Souleater 673 | abilities.go:763 | Ghostly souls stream from the graveyard(s) into the monster. |
| absorb | Relinquished 905 | absorb.go:46–79 | A dark eye opens on Relinquished and the absorbed monster is drawn into it, its silhouette overlaying Relinquished. |
| caratPull | Carat Idol 676 | abilities.go:777 | A magnet or gem pulse pulling the target a square toward the idol, with trails. |
| hide | Mechaleon 457, Water Element 565, Prisman 624 | abilities.go:557 | A shimmering camouflage ripple as the card goes face down. |
| moveTerrain | Dokurorider 128 | rules.go:649 | Tyre-track dust trailing behind the move, plus the terrain swap that already plays. |
| rally | Hourglass of Courage 390 | abilities.go:748 | Sand from a spinning hourglass, with a gold pulse over each ally it rallies. |
| battleBonus (effect) | Kinetic Soldier 528 (+ 18 cards via abilities: Seiyaryu, Black Luster Soldier, Flame Swordsman...) | abilities.go:35, effects.go:739 | **Inside the battle overlay:** a "+N vs TYPE" badge flash on the attacker. That's DOM (`components/ui/BattleOverlay.tsx`), not the board, so coordinate with the lead. Lowest priority. |
| blastOnDestroy | Blast Sphere 506, Blast Juggler | abilities.go:386 | A 3×3 explosion flash centred on the destroyed card, with its victims `registerStrikes`'d at the flash. Look at `WidespreadRuin.tsx` (a 3×3 fire blast) and reuse its look in orange-white. |
| breakLabyrinth | Cannon Soldier 498 (+ Dharma Cannon, Catapult Turtle, Barrel Rock) | effects.go:755 | A cannon blast at a labyrinth wall as the card enters, with rubble, before the terrain shift to normal. |
| flipBoostMachines | Machine King 514 | abilities.go:347 | When it is flipped, gears spin up on Machine King and a bolt arcs from each machine on the field into it (`boost` follows). |

## Suggested batches for subagents

The lead first adds the op to the ability event (see "Detect an ability" above). Then:

1. **Movement:** teleport, caratPull, moveTerrain, returnFoe/returnSelf, position.
2. **Mimics and changes:** copyFoe, copyStrongest, imitate, shapesnatch, transform, evolve, hide.
3. **Dimensional:** jigen, jigenBlast, banish, absorb, souleater.
4. **Stats, stars and support:** weakenFoe/weakenCross, unbind, rally, starsPlus/Minus/zeroStars/maxStars, flipBoostMachines.
5. **Field and info:** reveal/revealLast/identify, discardHands, summon, unfuse, whim.
6. **Blasts:** blastOnDestroy, breakLabyrinth, convert/convertFoe. battleBonus goes last, after asking the lead.

Coordinate with the spells agent through the `effects/` folder: before writing a shared look (zombie mist, star drain), check whether a file for it already exists there and import it.
