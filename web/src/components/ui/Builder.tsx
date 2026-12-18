import { useCallback, useDeferredValue, useEffect, useMemo, useRef, useState } from "react";
import { playSfx } from "@/game/sfx";
import { ASSET_URL, rarityProgress } from "@/const";
import { allCards, catalogCard, ensureCatalog } from "@/game/catalog";
import {
  decksMadeByMe, deleteDeck, deleteMap, friendsList, listMaps, loadRarity, myDecks, saveDeck, saveMap, starterDecks,
  type CatalogCard, type DeckSummary, type MapSummary,
} from "@/net/api";
import { useSessionStore } from "@/stores/sessionStore";
import { useMenuStore, type MenuScreen } from "@/stores/menuStore";
import CardFace from "./CardFace";
import { CardInspector } from "./CardPreview";
import DeckAssistant from "./DeckAssistant";
import { candidates, fuse, isFusionCard, makeable, MAX_FUSION_DECK, recipesFor } from "@/game/fusionDeck";
import type { FusionMatcher } from "@/net/api";
import { deckRituals, isRitualMonster, ritualOf, ritualPlan, tributeLabel, type Ritual } from "@/game/ritualDeck";

const DECK_SIZE = 40;
// The deck leader has its own slot on top of the 40: 41 in all.
const CAPACITY = DECK_SIZE + 1;
/** Cards the grid adds per "Show more". */
const PAGE = 240;
const MAX_COPIES = 3;
const TERRAINS = ["normal", "sogen", "forest", "wasteland", "mountain", "umi", "yami", "toon", "crush", "labyrinth"];
const terrainUrl = (name: string) => `${ASSET_URL}/terrains/${name}.png`;
// The classic card back, for the deck stack.
const CARD_BACK = `${ASSET_URL}/textures/cardBack.jpg`;

const field = "min-w-0  border border-white/20 bg-black/60 px-3 py-2 text-sm text-white outline-none focus:border-yellow-400";
// The card filters: small on phones so the cards get the screen.
const filter = "min-w-0  border border-white/20 bg-black/60 px-1.5 py-1 text-[11px] text-white outline-none focus:border-yellow-400  lg:px-3 lg:py-2 lg:text-sm";
const button = " bg-yellow-600 px-4 py-2 text-sm font-bold text-black hover:bg-yellow-500 disabled:opacity-40 pointer-coarse:min-h-11";
const ghost = " border border-white/25 px-3 py-2 text-sm hover:border-white active:border-yellow-400 disabled:opacity-40 pointer-coarse:min-h-11";
const danger = " border border-rose-400/50 px-3 py-2 text-sm text-rose-300 hover:border-rose-300 disabled:opacity-40 pointer-coarse:min-h-11";
// The deck's own actions (save, preview, clear, delete): small, to leave the card list the room.
const small = " px-2.5 py-1 text-xs disabled:opacity-40 pointer-coarse:min-h-9";
const mini = " border border-white/25 px-2 text-xs hover:border-yellow-400 pointer-coarse:min-h-9 pointer-coarse:px-3";

/** Deck-list row colours, after each card type's frame: light yellow normal monsters, darker
 *  effect monsters, blue rituals, violet fusions, green spells and pink traps. */
const ROW_TONES = {
  normal: "bg-[#e6c97a]",
  effect: "bg-[#c8763a]",
  ritual: "bg-[#5b86d1]",
  fusion: "bg-[#9a6cc8]",
  spell: "bg-[#1f9e83]",
  trap: "bg-[#c95a9c]",
} as const;

function rowTone(card: { kind: string; frame?: string; }): string {
  if (card.kind === "spell") return ROW_TONES.spell;
  if (card.kind === "trap") return ROW_TONES.trap;
  if (card.kind === "ritual" || card.frame === "ritual") return ROW_TONES.ritual;
  if (card.frame === "fusion") return ROW_TONES.fusion;
  if (card.frame === "normal") return ROW_TONES.normal;
  return ROW_TONES.effect;
}
const panel = "flex min-h-0 flex-col gap-3  border border-white/15 bg-black/80 p-3 sm:p-4 md:backdrop-blur";

type Notice = { text: string; bad?: boolean; } | null;
type Notify = (notice: Notice) => void;

// --- decks -----------------------------------------------------------------

/** ownerId/ownerName are set when the deck already belongs to someone: an administrator may edit anyone's. */
/** `fusions` is the fusion deck: fusion monsters, apart from the 40 cards (see game/fusionDeck.ts). */
interface Draft { id?: string; name: string; leaderNum: number; cards: number[]; fusions: number[]; isPublic: boolean; ownerId?: string; ownerName?: string; }
const emptyDraft = (): Draft => ({ name: "New deck", leaderNum: -1, cards: [], fusions: [], isPublic: false });
const draftOf = (deck: DeckSummary, asCopy: boolean): Draft => ({
  id: asCopy ? undefined : deck.id,
  name: asCopy ? `${deck.name} (copy)`.slice(0, 40) : deck.name,
  leaderNum: deck.leaderNum,
  cards: [...deck.cards],
  fusions: [...(deck.fusions ?? [])],
  isPublic: asCopy ? false : !!deck.isPublic,
  ownerId: asCopy ? undefined : deck.ownerId,
  ownerName: asCopy ? undefined : deck.ownerName,
});
const KIND_ORDER = ["monster", "ritual", "spell", "trap"];

/**
 * The fusion deck after the main deck went from `before` to `after`: the
 * fusions the new cards make possible are added, strongest first, while
 * there is room. Ones the player took out stay out until a card added makes
 * them possible again.
 */
function withNewFusions(before: number[], after: number[], fusions: number[]): { fusions: number[]; added: number[]; } {
  const had = new Set(makeable(before));
  const added = makeable(after).filter((n) => !had.has(n) && !fusions.includes(n)).slice(0, Math.max(0, MAX_FUSION_DECK - fusions.length));
  return { fusions: [...fusions, ...added], added };
}
const names = (nums: number[]) => nums.map((n) => catalogCard(n)?.name ?? `#${n}`).join(", ");

/** Where the quick-add choice is remembered (see DeckBuilder). */
const QUICK_ADD_KEY = "duelist-builder-quick-add";

function DeckBuilder({ token, notify }: { token: string; notify: Notify; }) {
  const setDeckId = useSessionStore((s) => s.setDeckId);
  const userId = useSessionStore((s) => s.user?.id);
  const guest = useSessionStore((s) => s.user?.guest ?? true);
  const showProfile = useMenuStore((s) => s.showProfile);
  const [cards, setCards] = useState<CatalogCard[]>(allCards);
  const [mine, setMine] = useState<DeckSummary[]>([]);
  // Decks we built for friends, and the friends we can build for.
  const [made, setMade] = useState<DeckSummary[]>([]);
  const [friends, setFriends] = useState<{ id: string; name: string; }[]>([]);
  const [starters, setStarters] = useState<DeckSummary[]>([]);
  // A deck sent here from a profile page opens straight away; so does a new
  // deck for the person whose page sent us.
  const [draft, setDraft] = useState<Draft>(() => {
    const { editDeck, buildFor } = useMenuStore.getState();
    if (editDeck) return draftOf(editDeck, false);
    return buildFor ? { ...emptyDraft(), ownerId: buildFor.id, ownerName: buildFor.name } : emptyDraft();
  });
  useEffect(() => { useMenuStore.getState().clearEditDeck(); }, []);
  // Someone else's deck (a friend's, or anyone's for an administrator): saving keeps it theirs.
  const foreign = !!draft.ownerId && draft.ownerId !== userId;
  // Who the deck can be built for: us, our friends, and whoever it is already for.
  const targets = useMemo(() => {
    const list = [...friends];
    if (foreign && !list.some((f) => f.id === draft.ownerId)) list.unshift({ id: draft.ownerId!, name: draft.ownerName ?? "?" });
    return list;
  }, [friends, foreign, draft.ownerId, draft.ownerName]);
  const [focus, setFocus] = useState<number | null>(null);
  // The card open in the preview modal, and the list its ‹ › buttons step through.
  const [inspect, setInspect] = useState<{ num: number; list: number[]; } | null>(null);
  const [deckOpen, setDeckOpen] = useState(false);
  // The fusion monster whose materials are being picked (see FusionPicker).
  const [picking, setPicking] = useState<number | null>(null);
  const [previewOpen, setPreviewOpen] = useState(false);
  const [assistantOpen, setAssistantOpen] = useState(false);
  const closeAssistant = useCallback(() => setAssistantOpen(false), []);
  const [busy, setBusy] = useState(false);

  const [search, setSearch] = useState("");
  const [kind, setKind] = useState("");
  const [type, setType] = useState("");
  const [maxLevel, setMaxLevel] = useState(12);
  const [workingOnly, setWorkingOnly] = useState(true);

  const reload = useCallback(() => {
    myDecks(token).then(setMine).catch((e: Error) => notify({ text: e.message, bad: true }));
    decksMadeByMe(token).then(setMade).catch(() => { });
  }, [token, notify]);
  // Our cards' rarity points, shown in the card preview (a guest's cards earn none).
  const [rarityPoints, setRarityPoints] = useState<Record<string, number> | null>(null);
  useEffect(() => {
    if (guest) return;
    loadRarity(token).then(setRarityPoints).catch(() => { });
  }, [token, guest]);
  useEffect(() => {
    if (guest) return;
    friendsList(token).then((list) => setFriends(list.friends.map(({ id, name }) => ({ id, name })))).catch(() => { });
  }, [token, guest]);
  useEffect(() => {
    ensureCatalog().then(() => setCards(allCards())).catch((e: Error) => notify({ text: e.message, bad: true }));
    starterDecks().then(setStarters).catch(() => { });
    reload();
  }, [reload, notify]);

  const types = useMemo(() => [...new Set(cards.map((card) => card.type).filter(Boolean) as string[])].sort(), [cards]);
  const counts = useMemo(() => {
    const map = new Map<number, number>();
    for (const num of draft.cards) map.set(num, (map.get(num) ?? 0) + 1);
    return map;
  }, [draft.cards]);

  // The grid draws this many cards at a time (each is a few images); "Show more" adds a page.
  const [limit, setLimit] = useState(PAGE);
  // New filters start again from the first page.
  const [filters, setFilters] = useState("");
  const filterKey = `${search}|${kind}|${type}|${maxLevel}|${workingOnly}`;
  if (filters !== filterKey) { setFilters(filterKey); setLimit(PAGE); }
  // Lowercased once per catalog, not once per card on every keystroke.
  const searchText = useMemo(() => new Map(cards.map((card) => [card.num, `${card.name}\n${card.text ?? ""}`.toLowerCase()])), [cards]);
  // Typing stays responsive: the grid catches up with the search box when React has time.
  const deferredSearch = useDeferredValue(search);
  const matching = useMemo(() => {
    const term = deferredSearch.trim().toLowerCase();
    return cards.filter((card) =>
      (!term || searchText.get(card.num)!.includes(term)) &&
      (!kind || card.kind === kind) &&
      (!type || card.type === type) &&
      (card.kind !== "monster" || (card.level ?? 0) <= maxLevel) &&
      // Locked cards (the Gods) are always shown, so players see what they can earn.
      (!workingOnly || card.implemented !== false || card.locked)
    );
  }, [cards, searchText, deferredSearch, kind, type, maxLevel, workingOnly]);
  const shown = useMemo(() => matching.slice(0, limit), [matching, limit]);

  /** How many more copies of a card fit, or why none do. */
  const room = (card: CatalogCard): { free: number; why?: string; } => {
    if (card.locked) return { free: 0, why: `${card.name} is locked.` };
    // A ritual monster never goes in itself: picking it adds its ritual card and the sacrifices the deck lacks.
    if (isRitualMonster(card.num)) {
      const plan = planRitual(card);
      if (!plan) return { free: 0, why: `${card.name} is a ritual monster, and its ritual card or sacrifices cannot go in this deck.` };
      const space = DECK_SIZE - draft.cards.length;
      if (plan.add.length > space) return { free: 0, why: `${card.name} needs ${plan.add.length} free slots: ${plan.spell.name} and its sacrifices.` };
      return { free: 1 };
    }
    if (isFusionCard(card.num)) {
      if (draft.fusions.includes(card.num)) return { free: 0, why: `${card.name} is in the fusion deck.` };
      if (draft.fusions.length >= MAX_FUSION_DECK) return { free: 0, why: `The fusion deck is full (${MAX_FUSION_DECK}).` };
      return { free: 1 };
    }
    const space = DECK_SIZE - draft.cards.length;
    const copies = MAX_COPIES - (counts.get(card.num) ?? 0);
    if (space <= 0) return { free: 0, why: `The deck is full (${DECK_SIZE} cards).` };
    if (copies <= 0) return { free: 0, why: `At most ${MAX_COPIES} copies of ${card.name}.` };
    return { free: Math.min(space, copies) };
  };

  /** Puts cards in the main deck, and the fusions they make possible in the fusion deck. */
  const addCards = (nums: number[]) => {
    const cards = [...draft.cards, ...nums];
    const { fusions, added } = withNewFusions(draft.cards, cards, draft.fusions);
    setDraft((d) => ({ ...d, cards, fusions }));
    const newRituals = [...new Set(nums)].filter((n) => !draft.cards.includes(n)).map(ritualOf).filter((r) => !!r);
    const said = [
      ...(added.length ? [`Fusion deck: added ${names(added)}.`] : []),
      ...newRituals.map((r) => `Rituals: ${r.spell.name} summons ${r.summon.name}.`),
    ];
    notify(said.length ? { text: said.join(" ") } : null);
  };

  /** What picking a ritual monster adds: its ritual card and the sacrifices the deck lacks (see ritualPlan). */
  const planRitual = (card: CatalogCard) => ritualPlan(card.num, draft.cards, (c, copies) =>
    !c.locked && copies < MAX_COPIES && !isFusionCard(c.num) && !isRitualMonster(c.num));

  const add = (card: CatalogCard, copies = 1) => {
    if (isRitualMonster(card.num)) {
      const plan = room(card).free > 0 ? planRitual(card) : undefined;
      if (!plan) return;
      const [, ...sacrifices] = plan.add;
      addCards(plan.add); // as any cards: the fusions they make join the fusion deck
      notify({ text: `${card.name} is a ritual monster: added ${plan.spell.name}${sacrifices.length ? ` and ${names(sacrifices)} for its sacrifices` : ""}. The ritual summons it.` });
      return;
    }
    // A fusion monster goes in the fusion deck, once its materials are picked.
    if (isFusionCard(card.num)) {
      if (room(card).free > 0) setPicking(card.num);
      return;
    }
    const n = Math.min(copies, room(card).free);
    if (n <= 0) return;
    addCards(Array<number>(n).fill(card.num));
  };

  /** The picker's answer: the fusion goes in the fusion deck, the materials picked into the main deck. */
  const addFusion = (fusion: number, materials: number[]) => {
    const cards = [...draft.cards, ...materials];
    const { fusions, added } = withNewFusions(draft.cards, cards, draft.fusions.includes(fusion) ? draft.fusions : [...draft.fusions, fusion]);
    setDraft((d) => ({ ...d, cards, fusions }));
    setPicking(null);
    const also = added.filter((n) => n !== fusion);
    notify({ text: `${catalogCard(fusion)?.name} is in the fusion deck${materials.length ? `; added ${names(materials)} to the deck` : ""}.${also.length ? ` They also make ${names(also)}.` : ""}` });
  };

  const open = (num: number, list: number[]) => { playSfx("infoUp", 0.4); setFocus(num); setInspect({ num, list }); };
  // Quick add: a tap on a card in the list puts a copy in the deck instead of
  // opening it (its ⓘ corner still does). Remembered on this device.
  const [quickAdd, setQuickAddState] = useState(() => localStorage.getItem(QUICK_ADD_KEY) === "1");
  const setQuickAdd = (on: boolean) => { setQuickAddState(on); localStorage.setItem(QUICK_ADD_KEY, on ? "1" : "0"); };
  const tapCard = (card: CatalogCard, list: number[]) => {
    if (!quickAdd) { open(card.num, list); return; }
    setFocus(card.num);
    const fits = room(card);
    if (fits.free < 1) { playSfx("cant", 0.4); notify({ text: fits.why ?? `${card.name} cannot go in the deck.`, bad: true }); return; }
    playSfx("cardIn", 0.35);
    add(card);
  };
  const step = useCallback((by: number) => setInspect((cur) => {
    if (!cur) return cur;
    const at = cur.list.indexOf(cur.num);
    if (at < 0 || cur.list.length < 2) return cur;
    const num = cur.list[(at + by + cur.list.length) % cur.list.length];
    setFocus(num);
    return { ...cur, num };
  }), []);

  useEffect(() => {
    if (!inspect) return;
    const onKey = (e: KeyboardEvent) => {
      if ((e.target as HTMLElement | null)?.closest("input, select, textarea")) return;
      if (e.key === "Escape") setInspect(null);
      else if (e.key === "ArrowLeft") step(-1);
      else if (e.key === "ArrowRight") step(1);
      else return;
      e.preventDefault();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [inspect, step]);

  const remove = (num: number) => setDraft((d) => {
    if (isFusionCard(num)) return { ...d, fusions: d.fusions.filter((n) => n !== num) };
    const index = d.cards.lastIndexOf(num);
    const next = d.cards.filter((_, i) => i !== index);
    return { ...d, cards: next };
  });

  // A copy goes to whoever a new deck is being built for.
  const load = (deck: DeckSummary, asCopy: boolean) => {
    const next = draftOf(deck, asCopy);
    if (asCopy && !draft.id) Object.assign(next, { ownerId: draft.ownerId, ownerName: draft.ownerName });
    setDraft(next);
    notify(null);
  };
  // Unsaved edits: the draft differs from the saved deck (or, for a new one, holds anything).
  const savedDeck = draft.id ? [...mine, ...made].find((d) => d.id === draft.id) : undefined;
  const dirty = draft.id
    ? !!savedDeck && (savedDeck.name !== draft.name || savedDeck.leaderNum !== draft.leaderNum
      || !!savedDeck.isPublic !== draft.isPublic || savedDeck.cards.join() !== draft.cards.join()
      || (savedDeck.fusions ?? []).join() !== draft.fusions.join())
    : draft.cards.length > 0 || draft.fusions.length > 0 || draft.leaderNum >= 0;
  /** The quick deck picker: "" starts a new deck; anything else opens that saved deck. */
  const pick = (id: string) => {
    if (id === (draft.id ?? "")) return;
    if (dirty && !confirm(`"${draft.name}" has unsaved changes. Switch decks and lose them?`)) return;
    const deck = [...mine, ...made].find((d) => d.id === id);
    if (deck) load(deck, false);
    else { setDraft({ ...emptyDraft(), ownerId: foreign ? undefined : draft.ownerId, ownerName: foreign ? undefined : draft.ownerName }); notify(null); }
  };
  /** A new, empty deck, for whoever this one is for (unsaved changes asked about first). */
  const startNew = () => {
    if (dirty && !confirm(`"${draft.name}" has unsaved changes. Start a new deck and lose them?`)) return;
    setDraft({ ...emptyDraft(), ownerId: draft.ownerId, ownerName: draft.ownerName });
    notify(null);
  };
  /** Starts a new deck for someone: "" is ourselves. */
  const startFor = (id: string) => {
    const person = targets.find((t) => t.id === id);
    setDraft((d) => ({ ...d, id: undefined, ownerId: person?.id, ownerName: person?.name }));
    notify(null);
  };

  const save = async () => {
    setBusy(true);
    try {
      const saved = await saveDeck(token, {
        name: draft.name, leaderNum: draft.leaderNum, cards: draft.cards, fusions: draft.fusions, isPublic: draft.isPublic,
        ownerId: draft.id ? undefined : draft.ownerId,
      }, draft.id);
      setDraft((d) => ({ ...d, id: saved.id }));
      if (foreign) {
        notify({ text: `Saved "${saved.name}" for ${draft.ownerName ?? "its owner"}.` });
      } else {
        setDeckId(saved.id); // the lobby picks it next time
        notify({ text: `Saved "${saved.name}". It's now your selected deck.` });
      }
      reload();
    } catch (e) {
      notify({ text: (e as Error).message, bad: true });
    } finally {
      setBusy(false);
    }
  };

  const destroy = async () => {
    if (!draft.id || !confirm(`Delete "${draft.name}"?`)) return;
    try {
      await deleteDeck(token, draft.id);
      if (useSessionStore.getState().deckId === draft.id) setDeckId("");
      setDraft(emptyDraft());
      notify(null);
      reload();
    } catch (e) {
      notify({ text: (e as Error).message, bad: true });
    }
  };

  const cost = draft.cards.reduce((sum, num) => sum + (catalogCard(num)?.deckCost ?? 0), 0);
  const entries = [...counts.entries()]
    .map(([num, count]) => ({ card: catalogCard(num)!, count }))
    .filter((entry) => entry.card)
    .sort((a, b) => KIND_ORDER.indexOf(a.card.kind) - KIND_ORDER.indexOf(b.card.kind) || (b.card.level ?? 0) - (a.card.level ?? 0) || a.card.name.localeCompare(b.card.name));
  const problem = draft.cards.length !== DECK_SIZE ? `${DECK_SIZE - draft.cards.length} more card(s) needed` : draft.leaderNum < 0 ? "choose a deck leader" : "";
  const leaderCard = draft.leaderNum >= 0 ? catalogCard(draft.leaderNum) : undefined;
  // The fusion deck, and which of its fusions the main deck can make now.
  const canMake = useMemo(() => new Set(makeable(draft.cards)), [draft.cards]);
  const fusionEntries = draft.fusions.map((num) => catalogCard(num)).filter((card): card is CatalogCard => !!card);
  // The rituals: filled by the ritual spells in the main deck, saved with nothing.
  const rituals = useMemo(() => deckRituals(draft.cards), [draft.cards]);
  // Everything in the deck, the leader's slot included: out of CAPACITY.
  const filled = draft.cards.length + (leaderCard ? 1 : 0);
  const focused = focus !== null ? catalogCard(focus) : undefined;
  const inspected = inspect ? catalogCard(inspect.num) : undefined;

  // The deck being built: beside the cards on wide screens, in a sheet on phones.
  const deckPanel = (
    <>
        {/* Who the deck is for. A saved deck stays whoever's it is; a new one can go to a friend. */}
        {(targets.length > 0 || foreign) && (
          <label className="flex items-center gap-2 text-xs text-white/60">
            Build for
            <select
              className={`${field} flex-1 py-1 text-xs`}
              value={draft.ownerId && foreign ? draft.ownerId : ""}
              disabled={!!draft.id}
              title={draft.id ? "A saved deck stays with its owner. Press New to start one for someone else." : undefined}
              onChange={(e) => startFor(e.target.value)}
            >
              <option value="">Me</option>
              {targets.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
            </select>
          </label>
        )}
        {foreign && (
          <div className="flex flex-wrap items-center gap-2 border border-fuchsia-400/50 bg-fuchsia-950/40 p-2 text-xs text-fuchsia-100">
            <span className="flex-1">
              {draft.id ? <>Editing <b>{draft.ownerName}</b>'s deck. Saving changes it for them; it stays theirs.</>
                : <>Building a deck for <b>{draft.ownerName}</b>. When you save, it goes into their decks.</>}
            </span>
            <button className={mini} onClick={() => showProfile(draft.ownerName)}>← Their page</button>
          </div>
        )}
        <div className="flex items-start gap-2">
          <DeckCombo
            name={draft.name}
            onName={(name) => setDraft({ ...draft, name })}
            currentId={draft.id}
            mine={mine}
            made={made}
            onPick={pick}
            onNew={startNew}
          />
          {/* In the phone's deck sheet: closes it. */}
          <button className={`${mini} self-stretch lg:hidden`} onClick={() => setDeckOpen(false)} aria-label="Close the deck">✕</button>
        </div>
        <div className="flex flex-wrap items-center gap-3 text-xs">
          <b className={filled === CAPACITY ? "text-emerald-300" : "text-yellow-300"}>{filled}/{CAPACITY}</b>
          <span className="text-white/60">{draft.cards.length}/{DECK_SIZE} cards + leader</span>
          <span className="text-white/60">deck cost {cost}</span>
          <label className="flex items-center gap-1.5 text-white/70"><input type="checkbox" checked={draft.isPublic} onChange={(e) => setDraft({ ...draft, isPublic: e.target.checked })} /> public</label>
        </div>

        {/* The leader's own slot: any monster, apart from the 40 cards. */}
        <div className="flex items-center gap-2 border border-dashed border-yellow-400/50 bg-yellow-950/20 p-1.5 text-xs">
          {leaderCard ? (
            <>
              <button onClick={() => open(leaderCard.num, [leaderCard.num])} className="shrink-0" title="Preview">
                <CardFace num={leaderCard.num} className="w-10" />
              </button>
              <div className="min-w-0 flex-1">
                <p className="text-[10px] uppercase tracking-wide text-yellow-300/80">♛ Deck leader</p>
                <p className="truncate font-bold text-yellow-200">{leaderCard.name}</p>
                <p className="text-white/50">★{leaderCard.level} {leaderCard.atk}/{leaderCard.def}</p>
              </div>
              <button className={mini} title="Clear the leader slot" onClick={() => setDraft({ ...draft, leaderNum: -1 })}>✕</button>
            </>
          ) : (
            <>
              <div className="grid aspect-[68/98] w-10 shrink-0 place-items-center border border-dashed border-white/30 text-lg text-white/40">♛</div>
              <p className="text-white/60"><b className="text-yellow-200">Deck leader</b> — open any monster and tap <i>Set as leader</i>. It does not take one of the 40 slots.</p>
            </>
          )}
        </div>

        <div className="min-h-20 flex-1 overflow-y-auto overscroll-contain">
          {entries.length === 0 && <p className="text-xs text-white/50">Empty. Add cards from the list, or start from a deck below.</p>}
          {entries.map(({ card, count }) => (
            <div key={card.num} className={`mb-px flex items-center gap-2 border border-black/20 px-2 py-1 text-xs text-black ${rowTone(card)}`} onMouseEnter={() => setFocus(card.num)}>
              <span className="text-black/70">{count}×</span>
              <button
                className="flex-1 truncate text-left font-semibold hover:underline"
                title="Preview"
                onClick={() => open(card.num, entries.map((e) => e.card.num))}
              >{card.name}</button>
              <span className="text-black/70">{card.kind === "monster" ? `★${card.level}` : card.kind}</span>
              <button className="border border-current/30 px-2 text-xs hover:border-current pointer-coarse:min-h-9 pointer-coarse:px-3" title="Remove one" onClick={() => remove(card.num)}>−</button>
            </div>
          ))}

          {/* The fusion deck: apart from the 40, filled as materials go in. */}
          <p className="mt-3 flex items-baseline justify-between text-xs text-white/60">
            <span><b className="text-violet-300">Fusion deck</b> · takes no deck slots</span>
            <span className={draft.fusions.length >= MAX_FUSION_DECK ? "text-yellow-300" : ""}>{draft.fusions.length}/{MAX_FUSION_DECK}</span>
          </p>
          {fusionEntries.length === 0 && (
            <p className="mt-1 text-[11px] text-white/45">Open a fusion monster and tap <i>Add to fusion deck</i> to pick its materials. Adding materials adds the fusions they make.</p>
          )}
          {fusionEntries.map((card) => (
            <div key={card.num} className={`mb-px flex items-center gap-2 border border-black/20 px-2 py-1 text-xs text-black ${ROW_TONES.fusion}`} onMouseEnter={() => setFocus(card.num)}>
              <button
                className="flex-1 truncate text-left font-semibold hover:underline"
                title="Preview"
                onClick={() => open(card.num, fusionEntries.map((c) => c.num))}
              >{card.name}</button>
              {!canMake.has(card.num) && <span className="bg-black/70 px-1 text-[10px] text-yellow-300" title="No pair of cards in the main deck fuses into this">no materials</span>}
              <span className="text-black/70">{card.atk}/{card.def}</span>
              <button className="border border-current/30 px-2 text-xs hover:border-current pointer-coarse:min-h-9 pointer-coarse:px-3" title="Take out of the fusion deck" onClick={() => remove(card.num)}>−</button>
            </div>
          ))}

          {/* Rituals: each ritual spell in the deck brings its monster, which takes no slot. */}
          <p className="mt-3 flex items-baseline justify-between text-xs text-white/60">
            <span><b className="text-sky-300">Rituals</b> · from the ritual spells in the deck</span>
            <span>{rituals.length}</span>
          </p>
          {rituals.length === 0 && (
            <p className="mt-1 text-[11px] text-white/45">Add a ritual spell to the deck and the monster it summons shows here. Rituals take no extra slots.</p>
          )}
          {rituals.map((r) => (
            <RitualRow key={r.spell.num} ritual={r} onFocus={() => setFocus(r.summon.num)}
              onOpen={(num) => open(num, rituals.flatMap((x) => [x.summon.num, x.spell.num]))} />
          ))}
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button className={`bg-yellow-600 font-bold text-black hover:bg-yellow-500 ${small}`} disabled={!!problem || busy} onClick={save}>Save</button>
          <button className={`border border-white/25 hover:border-white ${small}`} disabled={filled === 0} onClick={() => setPreviewOpen(true)}>👁 Preview</button>
          <button
            className={`border border-white/25 hover:border-white ${small}`}
            disabled={filled === 0}
            title="Take every card, the fusion deck and the leader out of this deck"
            onClick={() => {
              if (confirm(`Clear all ${filled} card${filled === 1 ? "" : "s"} from "${draft.name}"? ${draft.id ? "The saved deck stays as it was until you save." : "This can't be undone."}`)) {
                setDraft((d) => ({ ...d, cards: [], fusions: [], leaderNum: -1 }));
              }
            }}
          >🗑 Clear</button>
          {draft.id && <button className={`border border-rose-400/50 text-rose-300 hover:border-rose-300 ${small}`} onClick={destroy}>Delete</button>}
          {problem && <span className="text-xs text-white/50">{problem}</span>}
        </div>

        <div className="max-h-[30%] shrink-0 overflow-y-auto overscroll-contain text-xs lg:max-h-56">
          {/* Your own decks are in the name's dropdown (see DeckCombo); the starters are copied from here. */}
          <p className="text-white/60">Starter decks</p>
          {starters.map((deck) => (
            <div key={deck.id} className="flex items-center gap-2 border-t border-white/10 py-1" title={deck.description}>
              <span className="flex-1 truncate">{deck.name}</span><span className="text-white/50">{deck.deckCost}</span>
              <button className={mini} onClick={() => load(deck, true)}>Copy</button>
            </div>
          ))}
        </div>
    </>
  );

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-2 lg:grid lg:grid-cols-[minmax(0,1fr)_22rem] lg:gap-3">
      <section className={`${panel} min-h-0 flex-1 gap-2 p-2 sm:p-3 lg:gap-3 lg:p-4`}>
        {/* Quick deck switch: open any of your decks without going through the deck panel.
            Phones keep the search beside it, on one row. */}
        <div className="flex items-center gap-1.5 lg:contents">
        {!guest && (
          // flex-1 only shares the phone's row with the search: on large screens the row is gone
          // (lg:contents) and it would stretch down the panel's column instead.
          <label className="flex min-w-0 flex-1 items-center gap-2 text-xs text-white/60 lg:flex-none">
            <span className="shrink-0 max-lg:hidden">Deck</span>
            <select
              className={`${filter} min-w-0 flex-1 font-semibold text-yellow-200 lg:flex-none lg:min-w-64`}
              value={draft.id && savedDeck ? draft.id : ""}
              onChange={(e) => pick(e.target.value)}
              aria-label="Switch deck"
            >
              <option value="">{draft.id ? "＋ New deck" : `${draft.name || "New deck"} (unsaved)`}</option>
              {mine.length > 0 && (
                <optgroup label="Your decks">
                  {mine.map((d) => <option key={d.id} value={d.id}>{d.name} · {d.deckCost}</option>)}
                </optgroup>
              )}
              {made.length > 0 && (
                <optgroup label="Made for friends">
                  {made.map((d) => <option key={d.id} value={d.id}>{d.name} · for {d.ownerName}</option>)}
                </optgroup>
              )}
            </select>
            {dirty && <span className="shrink-0 text-yellow-300/80" title="Unsaved changes">●<span className="max-lg:hidden"> unsaved</span></span>}
          </label>
        )}
          <input className={`${filter} min-w-0 flex-1 lg:hidden`} placeholder="Search…" aria-label="Search name or effect" value={search} onChange={(e) => setSearch(e.target.value)} />
        </div>
        <div className="flex flex-wrap gap-1 lg:gap-2">
          <input className={`${filter} max-lg:hidden lg:flex-[1_1_10rem]`} placeholder="Search name or effect…" value={search} onChange={(e) => setSearch(e.target.value)} />
          <select className={`${filter} flex-1 lg:flex-none`} value={kind} onChange={(e) => setKind(e.target.value)}>
            <option value="">All kinds</option>
            {KIND_ORDER.map((k) => <option key={k} value={k}>{k}</option>)}
          </select>
          <select className={`${filter} flex-1 lg:flex-none`} value={type} onChange={(e) => setType(e.target.value)}>
            <option value="">All types</option>
            {types.map((t) => <option key={t} value={t}>{t}</option>)}
          </select>
          <select className={`${filter} flex-1 lg:flex-none`} value={maxLevel} onChange={(e) => setMaxLevel(Number(e.target.value))} title="Highest monster level">
            {[12, 8, 6, 4, 3].map((level) => <option key={level} value={level}>level ≤ {level}</option>)}
          </select>
          <label className="flex items-center gap-1 text-[11px] text-white/70 lg:gap-1.5 lg:text-xs">
            <input type="checkbox" checked={workingOnly} onChange={(e) => setWorkingOnly(e.target.checked)} /> working only
          </label>
          <label className="flex items-center gap-1 text-[11px] text-white/70 lg:gap-1.5 lg:text-xs" title="Tap a card to add it to the deck; its ⓘ corner opens it">
            <input type="checkbox" checked={quickAdd} onChange={(e) => setQuickAdd(e.target.checked)} /> quick add
          </label>
        </div>

        <div className="grid min-h-0 flex-1 grid-cols-[repeat(auto-fill,minmax(5.25rem,1fr))] content-start gap-1.5 overflow-y-auto overscroll-contain pb-28 sm:grid-cols-[repeat(auto-fill,minmax(6.5rem,1fr))] lg:gap-2 lg:pb-0">
          {cards.length === 0 && <p className="col-span-full text-sm text-white/50">Loading cards…</p>}
          {shown.map((card) => (
            <button
              key={card.num}
              onClick={() => tapCard(card, shown.map((c) => c.num))}
              onMouseEnter={() => setFocus(card.num)}
              title={card.text}
              // Off-screen tiles skip layout and painting until scrolled near (12rem: a tile's height, about).
              className={`group relative border border-white/15 bg-black/50 p-1 text-left [contain-intrinsic-size:auto_10rem] [content-visibility:auto] hover:border-yellow-400 active:border-yellow-400 ${card.implemented === false && !card.locked ? "opacity-50 grayscale" : ""}`}
            >
              <CardFace num={card.num} className="w-full" />
              {card.locked && <span className="absolute inset-x-1 top-1 flex aspect-[68/98] items-center justify-center bg-black/55 text-2xl" title="Locked">🔒</span>}
              {card.num === draft.leaderNum && <span className="absolute left-1.5 top-1.5 bg-black/80 px-1 text-[11px] text-yellow-300 shadow" title="Deck leader">♛</span>}
              <span className="absolute right-1.5 top-1.5 flex flex-col items-end gap-0.5">
                <span className="min-w-[1.25rem] bg-yellow-400 px-1 text-center text-[10px] font-bold text-black shadow" title="Deck cost">{card.deckCost ?? 0}</span>
                {counts.has(card.num) && <span className="min-w-[1.25rem] bg-yellow-400 px-1 text-center text-[11px] font-bold text-black shadow" title="Copies in deck">×{counts.get(card.num)}</span>}
                {draft.fusions.includes(card.num) && <span className="min-w-[1.25rem] bg-violet-400 px-1 text-center text-[11px] font-bold text-black shadow" title="In the fusion deck">F</span>}
              </span>
              {quickAdd && (
                <span
                  role="button"
                  tabIndex={0}
                  aria-label={`Inspect ${card.name}`}
                  title="Inspect"
                  className="absolute bottom-1.5 left-1.5 z-10 flex size-6 items-center justify-center rounded-full border border-yellow-300/80 bg-black/85 text-[12px] font-bold italic text-yellow-200 shadow hover:bg-yellow-900 pointer-coarse:size-8"
                  onClick={(e) => { e.stopPropagation(); open(card.num, shown.map((c) => c.num)); }}
                  onKeyDown={(e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); e.stopPropagation(); open(card.num, shown.map((c) => c.num)); } }}
                >
                  i
                </span>
              )}
              <span className="pointer-events-none absolute inset-x-1 bottom-1 bg-black/85 px-1 py-0.5 text-[10px] leading-tight text-white opacity-0 transition-opacity group-hover:opacity-100 lg:text-[11px]">{card.name}</span>
            </button>
          ))}
          {matching.length > shown.length && (
            <div className="col-span-full flex flex-col items-center gap-1 py-2 text-xs text-white/50">
              Showing {shown.length} of {matching.length} cards
              <button className={ghost} onClick={() => setLimit((n) => n + PAGE)}>Show more</button>
            </div>
          )}
        </div>

        <div className="hidden min-h-24 gap-3 border-t border-white/10 pt-2 text-xs lg:flex">
          {focused ? (
            <>
              <CardFace num={focused.num} className="w-24 shrink-0" />
              <div className="min-w-0">
                <b className="text-yellow-200">{focused.name}</b>{" "}
                <span className="text-white/50">#{focused.num} · {focused.kind === "monster" ? `${focused.type} · ${focused.attribute} · level ${focused.level} · ${focused.atk}/${focused.def}` : focused.kind} · deck cost {focused.deckCost ?? 0}</span>
                <p className="mt-1">{focused.text || <span className="text-white/50">No effect.</span>}</p>
                {focused.locked ? <p className="text-yellow-300/80">🔒 Locked: this card cannot be added to a deck yet.</p>
                  : focused.implemented === false && <p className="text-white/50">This card's effect is not available in the game yet.</p>}
                {focused.abilityPending && <p className="text-white/50">The monster plays normally; its special ability is not active yet.</p>}
              </div>
            </>
          ) : <span className="text-white/50">Tap a card to preview it and add it to the deck. Hover to read it.</span>}
        </div>
      </section>

      {/* Wide screens: the deck sits beside the cards. */}
      <aside className={`${panel} hidden lg:flex lg:min-h-0`}>
        {deckPanel}
      </aside>

      {/* Claude builds decks on request: above the deck stack on phones, beside the deck panel on wide screens. */}
      <button
        onClick={() => setAssistantOpen(true)}
        className={`${assistantOpen ? "hidden" : ""} fixed bottom-[calc(max(0.75rem,env(safe-area-inset-bottom))+7rem)] right-[max(0.75rem,env(safe-area-inset-right))] z-50 border border-yellow-400/60 bg-black/85 px-3 py-2 text-xs font-bold text-yellow-200 shadow-lg hover:border-yellow-300 hover:bg-black pointer-coarse:min-h-11 lg:bottom-4 lg:right-[calc(22rem+1.75rem)]`}
        aria-label="Ask Claude to build a deck"
      >✨ Ask Claude</button>
      <DeckAssistant
        token={token}
        guest={guest}
        draft={draft}
        open={assistantOpen}
        onClose={closeAssistant}
        onUse={(p, asNew) => {
          setDraft((d) => asNew
            ? { ...emptyDraft(), name: p.name.slice(0, 40), leaderNum: p.leaderNum, cards: [...p.cards], fusions: p.fusionDeck ?? makeable(p.cards).slice(0, MAX_FUSION_DECK), ownerId: d.ownerId, ownerName: d.ownerName }
            : { ...d, name: d.id ? d.name : p.name.slice(0, 40), leaderNum: p.leaderNum, cards: [...p.cards], fusions: p.fusionDeck ?? makeable(p.cards).slice(0, MAX_FUSION_DECK) });
          setAssistantOpen(false);
          notify({ text: `Loaded "${p.name}". Save it to keep it.` });
        }}
      />

      {/* Phones and tablets: the deck is a stack of card backs at the right; tap it for the deck. */}
      <button
        onClick={() => setDeckOpen(true)}
        className="fixed bottom-[max(0.75rem,env(safe-area-inset-bottom))] right-[max(0.75rem,env(safe-area-inset-right))] z-50 h-24 w-[4.25rem] lg:hidden"
        aria-label={`Your deck: ${filled} of ${CAPACITY} slots filled (${DECK_SIZE} cards and the leader)`}
      >
        {[2, 1, 0].map((i) => (
          <img
            key={i}
            src={CARD_BACK}
            alt=""
            draggable={false}
            className="absolute bottom-0 left-0 w-14 shadow-[0_2px_8px_rgba(0,0,0,0.8)]"
            style={{ transform: `translate(${i * 4}px, ${-i * 4}px)`, opacity: draft.cards.length > i || i === 0 ? 1 : 0.35 }}
          />
        ))}
        <span className={`absolute -right-1 -top-1 px-1.5 py-0.5 font-mono text-[11px] font-bold text-black shadow ${filled === CAPACITY ? "bg-emerald-400" : "bg-yellow-400"}`}>
          {filled}/{CAPACITY}
        </span>
      </button>

      {deckOpen && (
        <div
          className="fixed inset-0 z-[60] flex flex-col bg-black/80 px-[max(0.5rem,env(safe-area-inset-left))] pb-[max(0.5rem,env(safe-area-inset-bottom))] pt-[calc(var(--hud-top)+3rem)] lg:hidden"
          onClick={() => setDeckOpen(false)}
        >
          <div className={`${panel} min-h-0 flex-1`} onClick={(e) => e.stopPropagation()}>
            {deckPanel}
          </div>
        </div>
      )}

      {previewOpen && (
        <DeckPreview
          name={draft.name}
          leader={leaderCard?.num}
          cards={entries.flatMap(({ card, count }) => Array<number>(count).fill(card.num))}
          fusions={draft.fusions}
          rituals={rituals}
          filled={filled}
          cost={cost}
          onOpen={(num, list) => open(num, list)}
          onClose={() => setPreviewOpen(false)}
        />
      )}

      {inspected && (
        <CardInspector
          num={inspected.num}
          onClose={() => setInspect(null)}
          // Only monsters earn rarity, by destroying monsters and finishing off deck leaders.
          {...(rarityPoints && inspected.kind === "monster" ? {
            points: rarityPoints[inspected.num] ?? 0,
            rarity: rarityProgress(rarityPoints[inspected.num] ?? 0).rarity.id,
          } : {})}
        >
          <DeckActions
            card={inspected}
            fusionDeck={isFusionCard(inspected.num) ? { has: draft.fusions.includes(inspected.num), size: draft.fusions.length } : undefined}
            count={counts.get(inspected.num) ?? 0}
            total={draft.cards.length}
            leader={draft.leaderNum === inspected.num}
            room={room(inspected)}
            position={inspect && inspect.list.length > 1 && inspect.list.includes(inspected.num) ? `${inspect.list.indexOf(inspected.num) + 1}/${inspect.list.length}` : ""}
            onAdd={(n) => { add(inspected, n); setInspect(null); }}
            onRemove={() => remove(inspected.num)}
            onLeader={(on) => { setDraft((d) => ({ ...d, leaderNum: on ? inspected.num : -1 })); if (on) setInspect(null); }}
            onStep={step}
            onClose={() => setInspect(null)}
          />
        </CardInspector>
      )}

      {picking !== null && (
        <FusionPicker
          num={picking}
          deck={draft.cards}
          onAdd={(materials) => addFusion(picking, materials)}
          onClose={() => setPicking(null)}
        />
      )}
    </div>
  );
}

/**
 * The deck being built, every card laid out on one full screen: the leader
 * first, then each copy of each card in the deck list's order. Tapping a card
 * opens it in the inspector, which sits above this.
 */
/**
 * The deck's name, typed in place, with a dropdown beside it: switch to any
 * saved deck, or start a new one. The list opens below, in the flow of the
 * panel, so a scrolling sheet never clips it.
 */
function DeckCombo({ name, onName, currentId, mine, made, onPick, onNew }: {
  name: string; onName: (name: string) => void; currentId?: string;
  mine: DeckSummary[]; made: DeckSummary[];
  onPick: (id: string) => void; onNew: () => void;
}) {
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  // A tap or click anywhere else, or Escape, closes the list.
  useEffect(() => {
    if (!open) return;
    const away = (e: PointerEvent) => { if (!box.current?.contains(e.target as Node)) setOpen(false); };
    const esc = (e: KeyboardEvent) => { if (e.key === "Escape") setOpen(false); };
    document.addEventListener("pointerdown", away);
    document.addEventListener("keydown", esc);
    return () => { document.removeEventListener("pointerdown", away); document.removeEventListener("keydown", esc); };
  }, [open]);
  const choose = (act: () => void) => { setOpen(false); act(); };
  const row = "flex w-full items-center gap-2 px-3 py-1.5 text-left text-sm hover:bg-yellow-600/20 pointer-coarse:min-h-10";
  const option = (d: DeckSummary, note: string) => (
    <li key={d.id} role="option" aria-selected={d.id === currentId}>
      <button type="button" className={`${row} ${d.id === currentId ? "text-yellow-200" : ""}`} onClick={() => choose(() => onPick(d.id))}>
        <span className="w-3 shrink-0 text-yellow-300">{d.id === currentId ? "✓" : ""}</span>
        <span className="min-w-0 flex-1 truncate">{d.name}</span>
        <span className="shrink-0 text-xs text-white/50">{note}</span>
      </button>
    </li>
  );
  return (
    <div ref={box} className="min-w-0 flex-1">
      <div className="flex">
        <input
          className={`${field} min-w-0 flex-1`}
          value={name}
          maxLength={40}
          placeholder="Deck name"
          onChange={(e) => onName(e.target.value)}
          role="combobox"
          aria-label="Deck name"
          aria-expanded={open}
          aria-controls="deck-combo-list"
          aria-autocomplete="none"
          onKeyDown={(e) => { if (e.key === "ArrowDown" && e.altKey) setOpen(true); }}
        />
        <button
          type="button"
          className="shrink-0 border border-l-0 border-white/20 bg-black/60 px-3 text-yellow-300 hover:bg-yellow-600/20"
          onClick={() => setOpen((o) => !o)}
          aria-label={open ? "Close the deck list" : "Open the deck list"}
          aria-expanded={open}
        >
          <span aria-hidden className={`inline-block transition-transform ${open ? "rotate-180" : ""}`}>▾</span>
        </button>
      </div>
      {open && (
        <ul id="deck-combo-list" role="listbox" aria-label="Decks" className="max-h-60 overflow-y-auto overscroll-contain border border-t-0 border-white/20 bg-black/95">
          <li role="option" aria-selected={false}>
            <button type="button" className={`${row} font-bold text-yellow-300`} onClick={() => choose(onNew)}>
              <span className="w-3 shrink-0">＋</span>New deck
            </button>
          </li>
          {mine.length > 0 && <li role="presentation" className="border-t border-white/10 px-3 pt-1.5 text-[11px] uppercase tracking-wider text-white/40">Your decks</li>}
          {mine.map((d) => option(d, `${d.deckCost}`))}
          {made.length > 0 && <li role="presentation" className="border-t border-white/10 px-3 pt-1.5 text-[11px] uppercase tracking-wider text-white/40">Made for friends</li>}
          {made.map((d) => option(d, `for ${d.ownerName}`))}
        </ul>
      )}
    </div>
  );
}

function DeckPreview({ name, leader, cards, fusions, rituals, filled, cost, onOpen, onClose }: {
  name: string; leader?: number; cards: number[]; fusions: number[]; rituals: Ritual[]; filled: number; cost: number;
  onOpen: (num: number, list: number[]) => void; onClose: () => void;
}) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") onClose(); };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);
  const summoned = rituals.map((r) => r.summon.num);
  const list = [...new Set(leader != null ? [leader, ...cards, ...fusions, ...summoned] : [...cards, ...fusions, ...summoned])];
  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label={`Preview of ${name}`}
      className="fixed inset-0 z-[70] flex flex-col gap-3 bg-black/95 px-[max(0.75rem,env(safe-area-inset-left))] pb-[max(0.75rem,env(safe-area-inset-bottom))] pt-[max(0.75rem,env(safe-area-inset-top))] font-mono text-white md:backdrop-blur"
    >
      <div className="flex items-center gap-3">
        <div className="min-w-0 flex-1">
          <p className="truncate text-lg font-bold text-yellow-300">{name}</p>
          <p className="text-xs text-white/60">{filled}/{CAPACITY} cards · deck cost {cost}</p>
        </div>
        <button className={ghost} onClick={onClose} aria-label="Close the preview">✕ Close</button>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain">
        <div className="grid grid-cols-[repeat(auto-fill,minmax(5.5rem,1fr))] gap-2 sm:grid-cols-[repeat(auto-fill,minmax(7rem,1fr))] lg:grid-cols-[repeat(auto-fill,minmax(8.5rem,1fr))]">
          {leader != null && (
            <button className="relative ring-2 ring-yellow-400" title="Deck leader" onClick={() => onOpen(leader, list)}>
              <CardFace num={leader} className="w-full" />
              <span className="absolute left-1 top-1 bg-yellow-400 px-1 text-[10px] font-bold text-black">♛ Leader</span>
            </button>
          )}
          {cards.map((num, i) => (
            <button key={i} className="hover:ring-2 hover:ring-yellow-300" onClick={() => onOpen(num, list)}>
              <CardFace num={num} className="w-full" />
            </button>
          ))}
        </div>
        {fusions.length > 0 && (
          <>
            <p className="mb-2 mt-4 text-sm font-bold text-violet-300">Fusion deck <span className="font-normal text-white/50">· {fusions.length}/{MAX_FUSION_DECK}</span></p>
            <div className="grid grid-cols-[repeat(auto-fill,minmax(5.5rem,1fr))] gap-2 sm:grid-cols-[repeat(auto-fill,minmax(7rem,1fr))] lg:grid-cols-[repeat(auto-fill,minmax(8.5rem,1fr))]">
              {fusions.map((num) => (
                <button key={num} className="hover:ring-2 hover:ring-violet-300" onClick={() => onOpen(num, list)}>
                  <CardFace num={num} className="w-full" />
                </button>
              ))}
            </div>
          </>
        )}
        {rituals.length > 0 && (
          <>
            <p className="mb-2 mt-4 text-sm font-bold text-sky-300">Rituals <span className="font-normal text-white/50">· summoned by the ritual spells</span></p>
            <div className="grid grid-cols-[repeat(auto-fill,minmax(5.5rem,1fr))] gap-2 sm:grid-cols-[repeat(auto-fill,minmax(7rem,1fr))] lg:grid-cols-[repeat(auto-fill,minmax(8.5rem,1fr))]">
              {rituals.map((r) => (
                <button key={r.spell.num} className="flex flex-col gap-1 text-left hover:ring-2 hover:ring-sky-300" onClick={() => onOpen(r.summon.num, list)}
                  title={`${r.spell.name}: sacrifice ${r.tributes.map(tributeLabel).join(", ")}`}>
                  <CardFace num={r.summon.num} className="w-full" />
                  <span className="truncate text-[10px] text-white/60">via {r.spell.name}</span>
                  {!r.met && <span className="bg-black/70 px-1 text-[10px] text-yellow-300">no tributes in deck</span>}
                </button>
              ))}
            </div>
          </>
        )}
      </div>
    </div>
  );
}

interface DeckActionsProps {
  card: CatalogCard;
  /** Set for a fusion monster: whether it is in the fusion deck, and how full that is. */
  fusionDeck?: { has: boolean; size: number; };
  count: number;
  total: number;
  leader: boolean;
  room: { free: number; why?: string; };
  position: string;
  onAdd: (copies: number) => void;
  onRemove: () => void;
  /** Put this card in the leader slot (true), or empty the slot (false). */
  onLeader: (on: boolean) => void;
  onStep: (by: number) => void;
  onClose: () => void;
}

/** The deck controls under the previewed card. */
function DeckActions({ card, fusionDeck, count, total, leader, room, position, onAdd, onRemove, onLeader, onStep, onClose }: DeckActionsProps) {
  const monster = card.kind === "monster";
  const ritual = ritualOf(card.num);
  return (
    <div className="mt-4 flex flex-col gap-3 border-t border-white/10 pt-3 text-xs">
      <div className="flex flex-wrap gap-x-3 gap-y-1 text-white/70">
        {fusionDeck ? (
          <>
            <span className="text-violet-300">Fusion monster: goes in the fusion deck, not the 40</span>
            <span>Fusion deck <b className="text-white">{fusionDeck.size}/{MAX_FUSION_DECK}</b></span>
          </>
        ) : (
          <>
            <span>In deck <b className="text-white">{count}/{MAX_COPIES}</b></span>
            <span>Deck <b className={total === DECK_SIZE ? "text-emerald-300" : "text-white"}>{total}/{DECK_SIZE}</b></span>
          </>
        )}
        <span>Deck cost <b className="text-white">{card.deckCost ?? 0}</b></span>
        {leader && <span className="text-yellow-300">♛ Deck leader</span>}
      </div>
      {ritual && (
        <p className="text-sky-200/80">
          Ritual: summons <b className="text-sky-200">{ritual.summon.name}</b> ({ritual.summon.atk}/{ritual.summon.def}) by sacrificing {ritual.tributes.map(tributeLabel).join(" + ")}. It shows in the deck's Rituals and takes no extra slot.
        </p>
      )}
      {card.locked ? <p className="text-yellow-300/80">🔒 Locked: this card cannot be added to a deck yet.</p>
        : card.implemented === false && <p className="text-white/50">This card's effect is not available in the game yet.</p>}

      <div className="flex flex-wrap gap-2">
        <button className={button} disabled={room.free < 1} onClick={() => onAdd(1)} autoFocus>{fusionDeck ? "Add to fusion deck…" : "Add to deck"}</button>
        {!fusionDeck && room.free > 1 && <button className={ghost} onClick={() => onAdd(room.free)}>Add ×{room.free}</button>}
        {/* The leader has its own slot: setting one never uses up a deck slot. */}
        {monster && !leader && !card.locked && <button className={ghost} onClick={() => onLeader(true)}>Set as leader ♛</button>}
        {leader && <button className={ghost} onClick={() => onLeader(false)}>Remove as leader</button>}
        {count > 0 && <button className={danger} onClick={onRemove}>Remove one</button>}
        {fusionDeck?.has && <button className={danger} onClick={onRemove}>Remove from fusion deck</button>}
      </div>
      {room.why && <p className="text-yellow-300/80">{room.why}</p>}

      <div className="flex items-center gap-2">
        {position && (
          <>
            <button className={ghost} onClick={() => onStep(-1)} aria-label="Previous card">‹</button>
            <span className="text-white/50">{position}</span>
            <button className={ghost} onClick={() => onStep(1)} aria-label="Next card">›</button>
          </>
        )}
        <button className={`${ghost} ml-auto`} onClick={() => { playSfx("cancel", 0.4); onClose(); }}>Cancel</button>
      </div>
    </div>
  );
}

/** One ritual in the deck list: the monster summoned, the spell, and what it sacrifices. */
function RitualRow({ ritual: r, onOpen, onFocus }: { ritual: Ritual; onOpen: (num: number) => void; onFocus: () => void; }) {
  return (
    <div className={`mb-px flex flex-col border border-black/20 px-2 py-1 text-xs text-black ${ROW_TONES.ritual}`} onMouseEnter={onFocus}>
      <div className="flex items-center gap-2">
        <button className="flex-1 truncate text-left font-semibold hover:underline" title="Preview" onClick={() => onOpen(r.summon.num)}>{r.summon.name}</button>
        {!r.met && <span className="bg-black/70 px-1 text-[10px] text-yellow-300" title="The deck has no monsters for every tribute this ritual needs">no tributes</span>}
        <span className="text-black/70">{r.summon.atk}/{r.summon.def}</span>
      </div>
      <p className="truncate text-[11px] text-black/75">
        <button className="hover:underline" title="Preview the ritual spell" onClick={() => onOpen(r.spell.num)}>{r.spell.name}</button>
        {" · sacrifice "}{r.tributes.map(tributeLabel).join(" + ")}
      </p>
    </div>
  );
}

// --- fusion materials ----------------------------------------------------------

/** One side of a recipe in words: a card's name, a type, or how many cards it takes. */
function sideLabel(m: FusionMatcher): string {
  if (m.num !== undefined) return catalogCard(m.num)?.name ?? `#${m.num}`;
  if (m.nums?.length === 1) return catalogCard(m.nums[0])?.name ?? `#${m.nums[0]}`;
  if (m.type) return `any ${m.type}`;
  return `one of ${m.nums?.length ?? 0} cards`;
}

/**
 * Picking the materials for a fusion monster going into the fusion deck: one
 * card for each side of its recipe, cards already in the deck first. Once one
 * side is picked, the other offers only cards that make this fusion with it.
 * Whatever the deck does not hold yet is added to it.
 */
function FusionPicker({ num, deck, onAdd, onClose }: {
  num: number; deck: number[]; onAdd: (materials: number[]) => void; onClose: () => void;
}) {
  const fusion = catalogCard(num);
  const recipes = useMemo(() => recipesFor(num), [num]);
  const [which, setWhich] = useState(0);
  const recipe = recipes[which];
  const [a, setA] = useState<number | null>(null);
  const [b, setB] = useState<number | null>(null);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") onClose(); };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  const counts = useMemo(() => {
    const map = new Map<number, number>();
    for (const n of deck) map.set(n, (map.get(n) ?? 0) + 1);
    return map;
  }, [deck]);
  // Cards already in the deck lead; the rest stay cheapest first.
  const inDeckFirst = useCallback((list: CatalogCard[]) => [...list].sort((x, y) => Number(counts.has(y.num)) - Number(counts.has(x.num))), [counts]);
  const sideA = useMemo(() => (recipe ? inDeckFirst(candidates(recipe.a)) : []), [recipe, inDeckFirst]);
  const sideB = useMemo(() => (recipe ? inDeckFirst(candidates(recipe.b)) : []), [recipe, inDeckFirst]);
  const makes = (x: number, y: number) => fuse(catalogCard(x)!, catalogCard(y)!)?.num === num;
  const optionsA = b === null ? sideA : sideA.filter((c) => makes(c.num, b));
  const optionsB = a === null ? sideB : sideB.filter((c) => makes(a, c.num));
  const alreadyMakes = useMemo(() => makeable(deck).includes(num), [deck, num]);

  // What the pair needs added: a card the deck lacks (or a second copy, for a pair of the same card).
  const adds: number[] = [];
  if (a !== null && b !== null) {
    const used = new Map<number, number>();
    for (const n of [a, b]) {
      if ((counts.get(n) ?? 0) - (used.get(n) ?? 0) > 0) used.set(n, (used.get(n) ?? 0) + 1);
      else adds.push(n);
    }
  }
  const free = DECK_SIZE - deck.length;
  const tooMany = adds.find((n) => (counts.get(n) ?? 0) + adds.filter((x) => x === n).length > MAX_COPIES);
  const problem = adds.length > free ? `The deck has room for ${free} more card${free === 1 ? "" : "s"}; take some out first.`
    : tooMany !== undefined ? `At most ${MAX_COPIES} copies of ${catalogCard(tooMany)?.name}.` : "";

  const pickRecipe = (i: number) => { setWhich(i); setA(null); setB(null); };
  const column = (title: string, options: CatalogCard[], picked: number | null, pick: (n: number | null) => void) => (
    <div className="flex min-h-0 flex-1 flex-col gap-1.5">
      <p className="text-xs text-white/60">{title} <span className="text-white/40">· {options.length}</span></p>
      <div className="grid min-h-0 flex-1 grid-cols-[repeat(auto-fill,minmax(4.5rem,1fr))] content-start gap-1.5 overflow-y-auto overscroll-contain sm:grid-cols-[repeat(auto-fill,minmax(5.5rem,1fr))]">
        {options.length === 0 && <p className="col-span-full text-xs text-white/40">Nothing here makes {fusion?.name} with that pick.</p>}
        {options.map((card) => (
          <button
            key={card.num}
            onClick={() => pick(picked === card.num ? null : card.num)}
            title={card.name}
            className={`relative border p-0.5 text-left [contain-intrinsic-size:auto_8rem] [content-visibility:auto] ${picked === card.num ? "border-violet-300 bg-violet-500/30 ring-2 ring-violet-300" : "border-white/15 bg-black/50 hover:border-violet-300"}`}
          >
            <CardFace num={card.num} className="w-full" />
            {counts.has(card.num) && <span className="absolute right-1 top-1 bg-yellow-400 px-1 text-[10px] font-bold text-black shadow" title="Already in the deck">×{counts.get(card.num)}</span>}
            <span className="block truncate text-[10px]">{card.name}</span>
            <span className="block truncate text-[9px] text-white/50">{card.atk ?? 0}/{card.def ?? 0} · {card.deckCost ?? 0}</span>
          </button>
        ))}
      </div>
    </div>
  );

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label={`Materials for ${fusion?.name}`}
      className="fixed inset-0 z-[80] flex items-stretch justify-center bg-black/85 px-[max(0.5rem,env(safe-area-inset-left))] pb-[max(0.5rem,env(safe-area-inset-bottom))] pt-[max(0.5rem,env(safe-area-inset-top))] md:items-center md:p-6"
      onClick={onClose}
    >
      <div className={`${panel} w-full max-w-4xl md:max-h-[90vh]`} onClick={(e) => e.stopPropagation()}>
        <div className="flex items-start gap-3">
          <CardFace num={num} className="w-16 shrink-0 sm:w-20" />
          <div className="min-w-0 flex-1 text-xs">
            <p className="text-[10px] uppercase tracking-wide text-violet-300">Add to the fusion deck</p>
            <p className="truncate text-base font-bold text-yellow-200">{fusion?.name}</p>
            <p className="text-white/50">{fusion?.atk}/{fusion?.def} · takes no deck slot</p>
            <p className="mt-1 text-white/70">
              {alreadyMakes ? "Your deck can already make it. Pick a pair to add more materials, or just add it."
                : "Pick one card for each side. Cards your deck lacks are added to it."}
            </p>
          </div>
          <button className={mini} onClick={onClose} aria-label="Close">✕</button>
        </div>

        {/* A fusion several recipes make: one tab each. */}
        {recipes.length > 1 && (
          <div className="flex flex-wrap gap-1">
            {recipes.map((r, i) => (
              <button key={i} className={`${mini} ${i === which ? "border-violet-300 text-violet-200" : ""}`} onClick={() => pickRecipe(i)}>
                {r.rule ?? `${sideLabel(r.a)} + ${sideLabel(r.b)}`}
              </button>
            ))}
          </div>
        )}

        {recipe ? (
          <div className="flex min-h-0 flex-1 flex-col gap-3 sm:flex-row">
            {column(sideLabel(recipe.a), optionsA, a, setA)}
            <div className="hidden self-center text-2xl text-violet-300 sm:block">+</div>
            {column(sideLabel(recipe.b), optionsB, b, setB)}
          </div>
        ) : <p className="text-sm text-white/50">No recipe makes this card.</p>}

        <div className="flex flex-wrap items-center gap-2 border-t border-white/10 pt-2 text-xs">
          <span className="min-w-0 flex-1 text-white/70">
            {problem ? <span className="text-yellow-300">{problem}</span>
              : a === null || b === null ? "Pick both materials."
              : adds.length ? <>Adds <b className="text-white">{names(adds)}</b> to the deck ({free} free).</>
              : "Both are already in the deck."}
          </span>
          {alreadyMakes && <button className={ghost} onClick={() => onAdd([])}>Just add it</button>}
          <button className={button} disabled={a === null || b === null || !!problem} onClick={() => onAdd(adds)}>
            {adds.length ? `Add fusion + ${adds.length} card${adds.length === 1 ? "" : "s"}` : "Add fusion"}
          </button>
        </div>
      </div>
    </div>
  );
}

// --- maps ------------------------------------------------------------------

function MapEditor({ token, userId, notify }: { token: string; userId: string; notify: Notify; }) {
  const [maps, setMaps] = useState<MapSummary[]>([]);
  const [id, setId] = useState<string | undefined>();
  const [name, setName] = useState("New map");
  const [size, setSize] = useState(7);
  const [tiles, setTiles] = useState<string[]>(() => Array(49).fill("normal"));
  const [brush, setBrush] = useState("forest");
  const [mirror, setMirror] = useState(true);
  const [isPublic, setIsPublic] = useState(true);
  const [painting, setPainting] = useState(false);
  const [busy, setBusy] = useState(false);
  const board = useRef<HTMLElement>(null);

  const reload = useCallback(() => listMaps(token).then(setMaps).catch((e: Error) => notify({ text: e.message, bad: true })), [token, notify]);
  useEffect(() => { reload(); }, [reload]);
  useEffect(() => {
    const stop = () => setPainting(false);
    window.addEventListener("pointerup", stop);
    window.addEventListener("pointercancel", stop);
    return () => { window.removeEventListener("pointerup", stop); window.removeEventListener("pointercancel", stop); };
  }, []);

  const resize = (next: number) => { setSize(next); setTiles(Array(next * next).fill("normal")); };

  const paint = (index: number) => setTiles((current) => {
    const next = [...current];
    next[index] = brush;
    // Mirroring through the centre keeps the map fair for both sides.
    if (mirror) next[current.length - 1 - index] = brush;
    return next;
  });

  // Touch dragging keeps firing on the square it started on, so find the square under the finger.
  const paintAt = (x: number, y: number) => {
    const index = (document.elementFromPoint(x, y) as HTMLElement | null)?.dataset.tile;
    if (index !== undefined) paint(Number(index));
  };

  // Tiles are stored from the south-west corner; draw the north row first.
  const half = Math.floor(size / 2);
  const rows = Array.from({ length: size }, (_, row) => size - 1 - row);
  const isStart = (x: number, y: number) => (x === half && (y === 0 || y === size - 1)) || (y === half && (x === 0 || x === size - 1));

  const save = async () => {
    setBusy(true);
    try {
      const saved = await saveMap(token, { name, size, tiles, isPublic }, id);
      setId(saved.id);
      notify({ text: `Saved "${saved.name}". Pick it from the map list in the menu.` });
      reload();
    } catch (e) {
      notify({ text: (e as Error).message, bad: true });
    } finally {
      setBusy(false);
    }
  };

  const load = (map: MapSummary) => {
    // Default maps are read-only: loading one starts a copy.
    const own = !map.preset && map.ownerId === userId;
    setId(own ? map.id : undefined);
    setName(own ? map.name : `${map.name} (copy)`.slice(0, 40));
    setSize(map.size);
    setTiles([...map.tiles]);
    setIsPublic(own ? !!map.isPublic : false);
    notify(null);
    // On phones the map list is below the board: bring the loaded map into view.
    if (window.matchMedia("(max-width: 1023px)").matches) board.current?.scrollIntoView({ behavior: "smooth", block: "start" });
  };

  const destroy = async () => {
    if (!id || !confirm(`Delete "${name}"?`)) return;
    try {
      await deleteMap(token, id);
      setId(undefined);
      notify(null);
      reload();
    } catch (e) {
      notify({ text: (e as Error).message, bad: true });
    }
  };

  return (
    // Phones: the screen scrolls, so neither panel may shrink below its content
    // (panels are min-h-0), or the settings would be drawn over the board.
    <div className="flex flex-col gap-3 max-lg:flex-none lg:min-h-0 lg:flex-1 lg:grid lg:grid-cols-[minmax(0,1fr)_22rem]">
      <section ref={board} className={`${panel} scroll-mt-2 items-center max-lg:shrink-0 max-lg:min-h-fit lg:min-h-0`}>
        <div className="flex flex-wrap justify-center gap-1.5">
          {TERRAINS.map((terrain) => (
            <button key={terrain} className={`flex items-center gap-1.5 border px-2 py-1 text-xs capitalize pointer-coarse:min-h-10 ${brush === terrain ? "border-yellow-400 text-yellow-200" : "border-white/20"}`} onClick={() => setBrush(terrain)}>
              <i className="inline-block h-4 w-4 bg-cover" style={{ backgroundImage: `url(${terrainUrl(terrain)})` }} />{terrain}
            </button>
          ))}
        </div>
        <div
          className="grid aspect-square w-full max-w-[min(100%,70dvh)] shrink-0 touch-none select-none gap-0.5"
          style={{ gridTemplateColumns: `repeat(${size}, 1fr)` }}
          onPointerMove={(e) => painting && e.pointerType !== "mouse" && paintAt(e.clientX, e.clientY)}
        >
          {rows.flatMap((y) => Array.from({ length: size }, (_, x) => {
            const index = y * size + x;
            return (
              <div
                key={index}
                data-tile={index}
                className="relative bg-cover"
                style={{ backgroundImage: `url(${terrainUrl(tiles[index])})` }}
                onPointerDown={(e) => { (e.target as HTMLElement).releasePointerCapture?.(e.pointerId); setPainting(true); paint(index); }}
                onPointerEnter={(e) => painting && e.pointerType === "mouse" && paint(index)}
              >
                {isStart(x, y) && <span className="pointer-events-none absolute inset-0 grid place-items-center text-white [text-shadow:0_0_4px_#000]">★</span>}
              </div>
            );
          }))}
        </div>
        <p className="text-xs text-white/50">Tap or drag to paint. ★ marks where deck leaders start (south and north; east and west too in 2v2). A leader's own square is cleared to normal ground when a duel begins.</p>
      </section>

      <aside className={`${panel} max-lg:shrink-0 max-lg:min-h-fit lg:min-h-0`}>
        <input className={field} value={name} maxLength={40} onChange={(e) => setName(e.target.value)} />
        <div className="flex flex-wrap items-center gap-3 text-xs text-white/70">
          <label className="flex items-center gap-1.5">size
            <select className={field} value={size} onChange={(e) => resize(Number(e.target.value))}>
              {[5, 7, 9, 11, 13].map((n) => <option key={n} value={n}>{n}×{n}</option>)}
            </select>
          </label>
          <label className="flex items-center gap-1.5"><input type="checkbox" checked={mirror} onChange={(e) => setMirror(e.target.checked)} /> mirror</label>
          <label className="flex items-center gap-1.5"><input type="checkbox" checked={isPublic} onChange={(e) => setIsPublic(e.target.checked)} /> public</label>
        </div>
        <div className="flex flex-wrap gap-2">
          <button className={button} disabled={busy} onClick={save}>{id ? "Save changes" : "Save map"}</button>
          <button className={ghost} onClick={() => { setId(undefined); setName("New map"); setTiles(Array(size * size).fill("normal")); notify(null); }}>New</button>
          {id && <button className={danger} onClick={destroy}>Delete</button>}
        </div>
        {/* Phones: the whole list, scrolled with the page; wide screens: it scrolls on its own. */}
        <div className="text-xs lg:min-h-20 lg:flex-1 lg:overflow-y-auto lg:overscroll-contain">
          <p className="text-white/60">Maps</p>
          {maps.length === 0 && <p className="text-white/40">None yet.</p>}
          {maps.map((map) => (
            <div key={map.id} className="flex items-center gap-2 border-t border-white/10 py-1">
              <span className="flex-1 truncate">{map.name}</span>
              <span className="text-white/50">{map.size}×{map.size} · {map.preset ? <span className="text-yellow-300">Default</span> : map.ownerName}</span>
              <button className={mini} onClick={() => load(map)}>{!map.preset && map.ownerId === userId ? "Edit" : "Copy"}</button>
            </div>
          ))}
        </div>
      </aside>
    </div>
  );
}

/** The deck builder and map editor, reached from the menu. */
export default function Builder() {
  const { token, user } = useSessionStore();
  const screen = useMenuStore((s) => s.screen);
  const setScreen = useMenuStore((s) => s.setScreen);
  // A notice belongs to the screen it was raised on: switching between the deck builder
  // and the map editor (from the menu's tab bar) leaves it behind.
  const [raised, setRaised] = useState<{ notice: Notice; on: MenuScreen; }>({ notice: null, on: screen });
  const notice = raised.on === screen ? raised.notice : null;
  const setNotice = useCallback((next: Notice) => setRaised({ notice: next, on: screen }), [screen]);

  // Signed out (or the session expired): back to the menu to sign in.
  useEffect(() => { if (!token || !user) setScreen("lobby"); }, [token, user, setScreen]);
  // Good news fades on its own; problems stay until dismissed or replaced.
  useEffect(() => {
    if (!notice || notice.bad) return;
    const timer = setTimeout(() => setNotice(null), 4000);
    return () => clearTimeout(timer);
  }, [notice, setNotice]);
  if (!token || !user) return null;

  return (
    <div className={`pointer-events-auto absolute inset-0 flex flex-col gap-2 overscroll-contain bg-black/40 p-2 pb-[max(0.5rem,env(safe-area-inset-bottom))] pl-[max(0.5rem,env(safe-area-inset-left))] pr-[max(0.5rem,env(safe-area-inset-right))] pt-(--menu-top) font-mono text-white lg:gap-3 lg:overflow-hidden lg:p-3 lg:pt-(--menu-top) lg:pr-[max(0.75rem,env(safe-area-inset-right))] ${screen === "maps" ? "overflow-y-auto" : "overflow-hidden"}`}>
      {/* Large screens only: on phones the title and who is signed in would only take room from the cards. */}
      <header className="flex flex-col gap-1.5 max-lg:hidden lg:flex-row lg:flex-wrap lg:items-center lg:gap-2">
        <h1 className="max-lg:hidden text-lg font-bold leading-tight text-yellow-300 lg:order-2 lg:mr-2 lg:pr-0 lg:text-xl">{screen === "maps" ? "Map editor" : "Deck builder"}</h1>
        <div className="flex items-center gap-1.5 lg:contents">
          <span className="ml-auto truncate text-[11px] text-white/60 lg:order-4 lg:text-xs">{user.name}{user.guest && " (guest)"}</span>
        </div>
      </header>
      {/* Phones: a toast above everything (the deck sheet included); tap to dismiss. */}
      {notice && (
        <p
          onClick={() => setNotice(null)}
          className={`text-sm max-lg:fixed max-lg:inset-x-2 max-lg:top-[calc(var(--hud-top)+3rem)] max-lg:z-[70] max-lg:border max-lg:border-white/20 max-lg:bg-black/95 max-lg:px-3 max-lg:py-2 max-lg:text-xs ${notice.bad ? "text-rose-300" : "text-emerald-300"}`}
        >
          {notice.text}
        </p>
      )}
      {screen === "maps"
        ? <MapEditor token={token} userId={user.id} notify={setNotice} />
        : <DeckBuilder token={token} notify={setNotice} />}
    </div>
  );
}
