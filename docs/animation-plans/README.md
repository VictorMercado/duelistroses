# Effect animation plans: shared guide

Three plans, one per agent: [monsters.md](monsters.md), [spells.md](spells.md), [traps.md](traps.md).
Each agent reads **this file and its own plan only**. Everything needed to start is here, so don't explore the codebase broadly.

## Ground rules

- **The server owns game state.** An animation only *shows* events the Go engine already sent. It never decides an outcome, and it never moves, hides or destroys a real card.
- **Destroyed cards are not yours to animate.** One layer tears up every destroyed card and plays its sound: `web/src/game/destruction.ts` and `components/game/Destructions.tsx`. If your blow should land later than the step starts, call `registerStrikes(name, timer)` from `game/destruction.ts` so the card stands until your hit lands (see `MirrorForce.tsx` or `AttackSlashes.tsx`). Never draw a destroyed card yourself, hide one, or play `destroyed`/`hurt` for one.
- **No tap may cancel an animation, and no animation is skipped for being behind.** When the client falls behind, everything plays faster instead (`game/pace.ts`). You get this for free as long as you follow the timing rules below.
- **Mobile first.** The canvas renders on demand. Keep geometry small: planes, rings and a few dozen points, with no post-processing, no lights and no new textures heavier than a 256px canvas. Every effect must also read clearly at phone size.
- **Don't commit.** Leave changes in the working tree; the user reviews and commits.

## The pattern (copy it; don't reinvent it)

Template to copy: `web/src/components/game/Dimensionhole.tsx` (96 lines, the smallest complete effect). Read it plus `components/game/effectQueue.ts` (51 lines) and you know the whole pattern.

```tsx
// components/game/effects/<Name>.tsx
const OPS = new Set(["theOp"]);
const opOf = (num: number) => catalogCard(num)?.effect?.op;

function make(events: GameEvent[], view: GameView, prior: GameView | null, key: string): Thing | null {
  const cast = castOf(events, "spell", OPS, opOf);   // or "trap"; returns undefined if it was countered
  if (!cast) return null;
  return { key, x: cast.x, y: cast.y, ... };          // everything the visuals need, worked out once
}

function Visual({ thing, liftAt, onDone }) {
  const clock = useRef(0);
  const done = useRef(false);
  useFrame((state, delta) => {
    if (done.current) return;
    clock.current += Math.min(delta, 0.05);           // ALWAYS from delta (it is paced); never performance.now()/Date
    if (clock.current >= END) { done.current = true; onDone(); return; }
    // ...set positions, scales and opacities on refs...
    state.invalidate();                               // on-demand canvas: keep frames coming while you play
  });
  return <group position={[thing.x, thing.y, liftAt(thing.x, thing.y) + 0.11]}>...</group>;
}

export default function Name({ liftAt }: EffectProps) {
  const [items, finish] = useEffectQueue(make);       // holds the card popup until finish(); hold capped at 6s
  return <>{items.map((t) => <Visual key={t.key} thing={t} liftAt={liftAt} onDone={() => finish(t.key)} />)}</>;
}
```

- `useEffectQueue(make)` calls `make` once per step (beat) with that step's events, the view after it, and the view before it (`prior`). It holds the spell/trap popup until you call `finish`.
- `castOf(events, "spell" | "trap", ops, opOf)` finds the cast event and returns undefined when a counter trap negated it.
- `leaderAt(seat, view, prior)` gives a leader's square.
- For monster abilities, match the event with `e.type === "ability" && <op check>`. Its Num is the monster's, its X/Y is where the monster stands, and Text is its name. The ability event comes from `g.announce` (`game/engine/abilities.go:484`); not every ability emits one, so check the handler.
- **Timing:** a spell's card lights up first (`SpellCasts.tsx`), so start your visuals about **0.5s** after the step (`const AFTER_CAST = 0.5`, as in `HealingLight.tsx`). Aim for **1.2–2.5s** in total; 3.5s at most.
- **Sound:** the spell/trap cast sound already plays from `SpellCasts`. Only add *extra* sounds with `playSfx(name, volume)` from `game/sfx.ts`. Available names: `move select blip cant cancel infoUp destroyed spell trap powerup fusion bind effect terrain endTurn cardIn bonk flip lifePoints lifeAttack hurt featherDuster swordsLight heavyStorm widespreadRuin fissure`. Don't add audio files.
- **Shared helpers** (copy these one-liners into your file rather than hunting for them): `const reducedMotion = () => window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;` and `raycast={() => null}` on every mesh, so taps still reach the board. `clamp01`, `easeIn` and `easeOut` are exported from `effectQueue.ts`.
- **Materials:** glows use `meshBasicMaterial` with `transparent depthWrite={false} toneMapped={false} blending={AdditiveBlending}`. Shadows and darkness use normal blending. Set `renderOrder` 10–14 so effects draw over cards. Paint a canvas texture once and cache it in a module-level variable (as `swirl()` does in `DarkHole.tsx`).
- **Board space:**
  - Units are squares: a tile is 1×1 and a card is 0.68×0.98.
  - z is up. Cards rest at `0.11 + liftAt(x, y)` and leaders at `0.1 + liftAt(x, y)`.
  - x and y are the server's square coordinates (−size/2 … size/2).
  - Text that must read upright gets `rotation={[0, 0, upright]}`.
  - Cards of seat `s` face `facingFor(s)`.
- **Drawing a card in an effect:** `<YugiohCard card={{ ...previewRenderCard(num), isFaceDown: false, position: new Vector3() }} isPreview />`, wrapped in `<Suspense fallback={null}>`. Examples are in `Destructions.tsx:216` and `SpellCasts.tsx:59`.
- **Drawing a leader piece:** `<LeaderPiece seat team num facing />` from `components/game/LeaderPiece.tsx` (example: `ShadowRealm.tsx`).
- **Hiding a real card while yours stands in for it:** don't. If you truly must, follow how `RitualRites.tsx` uses `useRitualStore` and ask the lead first.

## Where your code goes (pre-built so the three agents never edit the same lines)

| What | File | How |
|---|---|---|
| The effect | `web/src/components/game/effects/<Name>.tsx` (new) | One effect per file. Props type: `EffectProps` from `./types` (`size, liftAt, facingFor, isEnemy, upright`). |
| Mount it | `effects/MonsterEffects.tsx`, `SpellEffects.tsx` or `TrapEffects.tsx` | One import plus one `<Name {...props} />` line. These hubs are already mounted in `GameBoard.tsx`, so **don't touch GameBoard.tsx**. |
| Tester entry | `web/src/game/previews/monsters.ts`, `spells.ts` or `traps.ts` | Append to the returned array. **Don't touch `animationPreview.ts`.** |
| Generic-preview exclusion | `ANIMATED_SPELL_OPS` / `ANIMATED_TRAP_OPS` in those files | Add your op so the generic "Spell activated" or "Trap sprung" tester never picks your card. |

**Preview entries** use the `kit` argument:

```ts
{
  id: 'stopdefense', label: 'Stop Defense: ...', note: 'What plays, and when the game plays it.',
  beats: (ctx) => [{
    view: /* board after the effect, e.g. kit.changed(ctx.view, id, { defense: false }) */ ctx.view,
    events: [
      kit.named(kit.ev({ type: 'spell', seat: ctx.me, cardId: kit.nextId(), num: kit.ofOp('stopDefense'), ...ctx.cursor })),
      kit.ev({ type: 'position', seat: ctx.foe, cardId: someId, x, y }),
    ],
    wait: 2400,
  }],
}
```

- `ctx` holds `view`, `me`, `foe`, `cursor` and `target` (the card under the cursor).
- Kit helpers: `ev named nextId fakeCard withCard without changed leaderOf emptyNear pick ofOp sampleMonster monsterNum`.
- More examples: `game/animationPreview.ts`, the `dimensionhole` entry at around line 493 and the `direct` entry at around line 809. Read only those ranges.

## When the server doesn't say enough

If the client can't tell *what happened to whom* from the existing events, add a small Go event rather than guessing on the client (for example, `boost` and `negate` were added this way).

- Emit it inside the op's handler with `g.emit(Event{Type: "yourType", Seat, CardID, Num, X, Y, Amount, Text})`. The struct is in `game/engine/types.go:410`, and `g.emit` stamps the beat itself.
- **Never leak a hidden card.** Use `publicNum(c)` (`rules.go:368`) for a card that may be face-down, not `cardNum`.
- Only edit **your op's** `case` block. The three agents share `effects.go` and `abilities.go`, so make small, local additions, never reformat or reorder, and run `gofmt -w` on just the files you touched.
- Client: `GameEvent.type` is a plain string, so there's nothing to register. Add a field to `web/src/net/protocol.ts` `GameEvent` (around line 123) only if you need a new one. A log line is optional; the switch is in `net/session.ts` near `case 'eliminated'` (around line 834).

## Checks (run before reporting done)

```bash
cd web && npx tsc -b && npx eslint src/components/game/effects src/game/previews
cd .. && go test ./game/...            # only if you touched Go
```

Two lint errors already exist and aren't yours: the GameOver effect in `GameOverlays.tsx` and the reduced-motion branch in `BattleOverlay.tsx`. Then play your entry in the sandbox's animation tester (the admin test tools, animations tab).

## Running subagents (token budget)

- The **lead** splits the plan's table into batches of 2–4 cards with similar visuals, and gives each subagent: this README, its rows of the table (with the file:line pointers), and the exact new file name(s).
- **Subagents only create their own new files** under `components/game/effects/`. They **return** the hub mount line(s) and the preview entry as text, and the lead pastes them into the hub and preview files. This avoids edit races on shared files. Go edits: one subagent per op, only in that op's `case`.
- Tell subagents **not** to read: `GameBoard.tsx` (1,300 lines), `animationPreview.ts` beyond the ranges above, `session.ts` beyond the named lines, or any other effect except the one template named for their batch.
- Reuse within a batch: if two cards share a look (a pulse ring, a beam), build it once in the batch's file and export it.
