import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { playSfx } from "@/game/sfx";
import { deckRituals } from "@/game/ritualDeck";
import { useMenuStore, type LobbyTab } from "@/stores/menuStore";
import { useSessionStore, type BotStyle } from "@/stores/sessionStore";
import { useGameStore } from "@/stores/gameStore";
import { useUIStore } from "@/stores/uiStore";
import { session } from "@/net/session";
import {
  ApiError, createRoom, listBotDecks, listMaps, listRooms, myDecks, mySeatedRooms, serverConfig, signIn, starterDecks, whoAmI,
  type BotDeckSummary, type DeckSummary, type LlmModel, type MapSummary, type ServerConfig,
} from "@/net/api";
import type { RoomInfo } from "@/net/protocol";
import Friends from "./Friends";
import { BecomeDisplayButton, DisplayLobby } from "./ArenaDisplay";
import ProfileModal, { AvatarButton } from "./ProfileModal";
import { poll, POLL } from "@/net/poll";
import { ensureCatalog, mainMonsterType } from "@/game/catalog";
import { preloadCards } from "@/game/preload";
import { ReplayList } from "./Replays";
import { watchReplay } from "@/net/replay";
import RoomPeople from "./RoomPeople";
import { ClankerConfig } from "./Clanker";
import { clankerSeat } from "@/game/clanker";

// Map choices the server understands besides a map id. The picker's empty value means RANDOM_MAP.
const RANDOM_MAP = "random";
const GENERATE_MAP = "generate";

/** The map picker's choices: random, generated, then the default and player maps. */
function MapOptions({ maps }: { maps: MapSummary[] | null; }) {
  return (
    <>
      <option value="">Random</option>
      <option value={GENERATE_MAP}>Generate new</option>
      {(maps ?? []).some((map) => map.preset) && (
        <optgroup label="Default maps">
          {maps!.filter((map) => map.preset).map((map) => <option key={map.id} value={map.id} title={`${map.size}×${map.size}`}>{map.name}</option>)}
        </optgroup>
      )}
      {(maps ?? []).some((map) => !map.preset) && (
        <optgroup label="Player maps">
          {maps!.filter((map) => !map.preset).map((map) => <option key={map.id} value={map.id} title={`${map.size}×${map.size} by ${map.ownerName}`}>{map.name}</option>)}
        </optgroup>
      )}
    </>
  );
}

const field = "w-full  border border-white/20 bg-black/60 px-3 py-2 text-sm text-white outline-none focus:border-yellow-400";
const button = " bg-yellow-600 px-4 py-2 text-sm font-bold text-black hover:bg-yellow-500 disabled:opacity-40 pointer-coarse:min-h-11";
const leaveButton = "bg-rose-700 px-4 py-2 text-sm font-bold text-white hover:bg-rose-600 active:bg-rose-500 pointer-coarse:min-h-11";
const ghost = " border border-white/25 px-3 py-2 text-sm hover:border-white active:border-yellow-400 disabled:opacity-40 pointer-coarse:min-h-11";

function SignIn() {
  const setSession = useSessionStore((s) => s.setSession);
  const [name, setName] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  const go = async (kind: "guest" | "login" | "register") => {
    setBusy(true);
    setError("");
    try {
      const result = await signIn(kind, name.trim() || "Duelist", password);
      setSession(result.token, result.user);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    // A form, so Enter in either field signs in.
    <form className="flex flex-col gap-3" onSubmit={(e) => { e.preventDefault(); if (password && !busy) go("login"); }}>
      <input className={field} placeholder="Duelist name" autoComplete="username" value={name} maxLength={20} onChange={(e) => setName(e.target.value)} />
      <input className={field} placeholder="Password" type="password" autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} />
      <div className="flex items-center gap-2">
        {/* Signing in is the main way in; a guest seat is the quick alternative, on the right. */}
        <button type="submit" className={`${button} flex-1`} disabled={busy || !password}>Sign in</button>
        <button type="button" className={`${ghost} ml-auto`} disabled={busy} onClick={() => go("guest")}>Play as guest</button>
      </div>
      <p className="text-xs text-white/60">
        New here?{" "}
        <button
          type="button"
          className="font-semibold text-yellow-300 underline underline-offset-2 hover:text-yellow-200 disabled:cursor-not-allowed disabled:opacity-40"
          disabled={busy || !password}
          title={password ? undefined : "Pick a name and password first"}
          onClick={() => go("register")}
        >
          Create an account
        </button>
        {!password && <span className="text-white/40"> with the name and password above</span>}
      </p>
      {error && <p className="text-sm text-rose-300">{error}</p>}
      <p className="text-xs text-white/50">An account keeps your decks; a guest keeps them on this browser.</p>
    </form>
  );
}

/**
 * A way to play against (or watch) Clankers, the computer players. Each seat
 * is you or a Clanker; picking a mode opens its setup (ModeSetup), where every
 * Clanker is made the rule-based bot or Claude before the duel starts. With
 * no seat of yours, you watch with nothing hidden.
 */
type GameMode = { label: string; note: string; mode: "1v1" | "2v2"; seats: ("you" | "clanker")[]; };

const MODES: GameMode[] = [
  { label: "Duel a Clanker", note: "1v1 against a computer player", mode: "1v1", seats: ["you", "clanker"] },
  { label: "2v2 with a Clanker", note: "you and a Clanker partner against two Clankers", mode: "2v2", seats: ["you", "clanker", "clanker", "clanker"] },
  { label: "Clanker battle", note: "watch two Clankers duel 1v1", mode: "1v1", seats: ["clanker", "clanker"] },
  { label: "2v2 Clanker battle", note: "watch four Clankers fight 2v2", mode: "2v2", seats: ["clanker", "clanker", "clanker", "clanker"] },
];

/** The chosen model if the server still offers it, else the server's default. */
function useLlmModel(models: LlmModel[], fallback: string) {
  const chosen = useSessionStore((s) => s.llmModel);
  const id = models.some((m) => m.id === chosen) ? chosen : fallback;
  return models.find((m) => m.id === id) ?? null;
}

// Stacked on phones (the page scrolls); side by side, each scrolling on its own, on large screens.
const panel = "pointer-events-auto flex shrink-0 flex-col gap-4  border border-white/15 bg-black/75 p-4 sm:p-5 md:backdrop-blur lg:max-h-full lg:overflow-y-auto";
type DropdownOption = { value: string; label: string; title?: string; group?: string; };

function Dropdown({ label, value, options, onChange, disabled, title }: {
  label: string; value: string; options: DropdownOption[]; onChange: (value: string) => void; disabled?: boolean; title?: string;
}) {
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (e: PointerEvent) => {
      if (root.current && !root.current.contains(e.target as Node)) setOpen(false);
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") { e.stopPropagation(); setOpen(false); }
    };
    window.addEventListener("pointerdown", onPointerDown, true);
    window.addEventListener("keydown", onKeyDown, true);
    return () => {
      window.removeEventListener("pointerdown", onPointerDown, true);
      window.removeEventListener("keydown", onKeyDown, true);
    };
  }, [open]);

  const current = options.find((o) => o.value === value);
  return (
    <div ref={root} className="relative min-w-0 text-xs text-white/60">
      <span className="mb-1 block">{label}</span>
      <button
        type="button"
        disabled={disabled}
        title={title ?? current?.title}
        aria-haspopup="listbox"
        aria-expanded={open}
        onClick={() => setOpen((was) => !was)}
        className={`${field} flex items-center justify-between gap-2 text-left disabled:opacity-40`}
      >
        <span className="min-w-0 flex-1 truncate">{current?.label ?? "Random"}</span>
        <span aria-hidden className={`shrink-0 text-[10px] text-white/60 transition-transform ${open ? "rotate-180" : ""}`}>▾</span>
      </button>
      {open && (
        <div role="listbox" aria-label={label} className="absolute left-0 right-0 top-full z-[95] mt-1 max-h-60 overflow-y-auto border border-white/25 bg-black/95 py-1 shadow-xl">
          {options.map((opt, idx) => {
            const showGroup = opt.group && opt.group !== options[idx - 1]?.group;
            const selected = opt.value === value;
            return (
              <div key={`${opt.group ?? ""}:${opt.value}`}>
                {showGroup && <p className="px-3 py-1 text-[10px] font-bold uppercase tracking-wider text-white/40">{opt.group}</p>}
                <button
                  type="button"
                  role="option"
                  aria-selected={selected}
                  title={opt.title}
                  onClick={() => { onChange(opt.value); setOpen(false); }}
                  className={`block w-full px-3 py-1.5 text-left text-xs hover:bg-white/10 ${selected ? "bg-yellow-600/25 font-bold text-yellow-300" : "text-white/90"}`}
                >
                  {opt.label}
                </button>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}

/**
 * The standby screen between picking a game mode and the duel: how each
 * Clanker plays, grouped by team, with the deck and map, then start.
 */
function ModeSetup({ setup, models, llm, defaultModel, decks, botDeckList, deckLabels, maps, error, onStart, onCancel }: {
  setup: GameMode; models: LlmModel[]; llm: boolean; defaultModel: string;
  decks: DeckSummary[]; botDeckList: BotDeckSummary[]; deckLabels: Map<string, string>; maps: MapSummary[] | null; error: string;
  onStart: (seats: string[], seatDecks: string[]) => Promise<void>; onCancel: () => void;
}) {
  const admin = useSessionStore((s) => !!s.user?.admin);
  const { deckId, mapId, setDeckId, setMapId, botStyle, setBotStyle, setLlmModel } = useSessionStore();
  // Every Clanker starts as the rule-based bot, with the personality last picked (an administrator's).
  const [kinds, setKinds] = useState<string[]>(() => setup.seats.map(() => (admin ? botStyle : "")));
  const [botDecks, setBotDecks] = useState<string[]>(() => setup.seats.map(() => ""));
  const [busy, setBusy] = useState(false);
  const setKind = (seat: number, kind: string) => {
    // Remembered: the next Claude starts on this model, the next rules Clanker on this personality.
    if (kind.startsWith("llm:")) setLlmModel(kind.slice(4));
    else if (kind !== "llm" && admin) setBotStyle(kind as BotStyle);
    setKinds((old) => old.map((k, i) => (i === seat ? kind : k)));
  };
  const setBotDeck = (seat: number, id: string) => setBotDecks((old) => old.map((d, i) => (i === seat ? id : d)));
  const teams = [0, 1].map((team) => setup.seats.map((_, i) => i).filter((i) => i % 2 === team));
  const playing = setup.seats.includes("you");

  const deckOptions: DropdownOption[] = [
    { value: "", label: "Random", title: "Random starter deck" },
    ...decks.map((deck) => ({
      value: deck.id,
      label: deckLabels.get(deck.id) ?? deck.name,
      title: `${deck.name} (cost ${deck.deckCost})`,
    })),
  ];
  const clankerDeckOptions: DropdownOption[] = [
    { value: "", label: "Random boss deck", title: "Random bot-exclusive boss deck" },
    ...botDeckList.map((deck) => ({
      value: deck.id,
      label: `${deck.name} (${deck.deckCost} DC)`,
      title: deck.description ? `${deck.name} (${deck.deckCost} DC): ${deck.description}` : `${deck.name} (${deck.deckCost} DC)`,
      group: "Bot-only boss decks",
    })),
  ];
  const mapOptions: DropdownOption[] = [
    { value: "", label: "Random" },
    { value: GENERATE_MAP, label: "Generate new" },
    ...(maps ?? []).filter((m) => m.preset).map((m) => ({ value: m.id, label: m.name, title: `${m.size}×${m.size}`, group: "Default maps" })),
    ...(maps ?? []).filter((m) => !m.preset).map((m) => ({ value: m.id, label: m.name, title: `${m.size}×${m.size} by ${m.ownerName}`, group: "Player maps" })),
  ];

  const start = async () => {
    setBusy(true);
    try {
      await onStart(
        setup.seats.map((who, i) => (who === "you" ? "human" : clankerSeat(kinds[i]))),
        setup.seats.map((who, i) => (who === "clanker" ? botDecks[i] : "")),
      );
    } finally {
      setBusy(false);
    }
  };
  return (
    // On the page itself, not in the start panel: the panel's backdrop blur would hold a fixed
    // overlay inside it. Centred on the screen; a tall one scrolls from the top.
    createPortal(<div className="pointer-events-auto fixed inset-0 z-[80] flex overflow-y-auto overscroll-contain bg-black/70 px-3 pt-[max(1rem,env(safe-area-inset-top))] pb-[max(1rem,env(safe-area-inset-bottom))] font-mono text-white" role="dialog" aria-modal aria-label={setup.label}>
      <div className="m-auto flex w-full max-w-2xl flex-col gap-4 border border-white/15 bg-black/85 px-5 py-6 text-sm backdrop-blur">
        <div>
          <p className="text-xl font-bold text-yellow-300">{setup.label} <span className="text-sm font-normal text-white/50">· {setup.mode}</span></p>
          <p className="text-xs text-white/60">{setup.note}</p>
        </div>

        <div className="grid grid-cols-2 gap-2">
          <div className={playing ? "" : "invisible"}>
            <Dropdown label="Your deck" value={deckId} options={deckOptions} onChange={setDeckId}
              title={decks.find((d) => d.id === deckId)?.name ?? "Random starter deck"} />
          </div>
          <Dropdown label="Map" value={mapId} options={mapOptions} onChange={setMapId} />
        </div>

        <div className="grid gap-3 sm:grid-cols-2">
          {teams.map((seats, team) => (
            <div key={team} className={`flex flex-col gap-3 border p-3 ${team === 0 ? "border-rose-400/50 bg-rose-950/30" : "border-sky-300/50 bg-sky-950/30"}`}>
              <p className={`font-bold ${team === 0 ? "text-rose-300" : "text-sky-200"}`}>Team {TEAM_NAMES[team]}</p>
              {seats.map((seat) => (
                <div key={seat} className="flex flex-col gap-2 border-t border-white/10 pt-2">
                  <p className="text-xs">
                    <b>{setup.seats[seat] === "you" ? "You" : `Clanker ${setup.seats.slice(0, seat + 1).filter((w) => w === "clanker").length}`}</b>
                    <span className="text-white/40"> · seat {seat + 1}, {EDGES[seat]} edge</span>
                  </p>
                  {setup.seats[seat] === "clanker" && (
                    <>
                      <Dropdown
                        label="Bot deck"
                        value={botDecks[seat]}
                        options={clankerDeckOptions}
                        onChange={(id) => setBotDeck(seat, id)}
                        title={botDeckList.find((d) => d.id === botDecks[seat])?.description ?? "Random bot-exclusive boss deck"}
                      />
                      <ClankerConfig kind={kinds[seat]} onChange={(kind) => setKind(seat, kind)} models={models} llm={llm} admin={admin} defaultModel={defaultModel} />
                    </>
                  )}
                </div>
              ))}
            </div>
          ))}
        </div>

        {!playing && <p className="text-xs text-white/50">You watch with every hand visible and can read each Claude's thinking. The duel pauses while nobody is watching.</p>}

        {error && <p className="text-rose-300">{error}</p>}
        <div className="flex items-center gap-2 border-t border-white/10 pt-4">
          <button className={button} disabled={busy} onClick={start}>{playing ? "Start duel" : "Start the battle"}</button>
          <button className={`${leaveButton} ml-auto`} onClick={() => { playSfx("cancel", 0.4); onCancel(); }}>Back</button>
        </div>
      </div>
    </div>, document.body)
  );
}

/** One game in the list, with the choice of who to watch it through. */
function GameRow({ room, signedIn, admin }: { room: RoomInfo; signedIn: boolean; admin: boolean; }) {
  const [choosing, setChoosing] = useState(false);
  const joinable = room.seats.some((s) => s.open) && !room.started;
  const teams = [0, 1].map((team) => room.seats.filter((s) => s.team === team));
  const botsOnly = room.seats.every((s) => s.kind === "bot");
  const label = (seats: RoomInfo["seats"]) => seats.map((s) => s.name || (s.open ? "open" : s.kind)).join(" & ");

  return (
    <div className="border-t border-white/10 py-2 text-sm">
      <div className="flex items-center justify-between gap-2">
        <span>
          <span className="text-rose-300">{label(teams[0])}</span> <span className="text-white/40">vs</span> <span className="text-sky-200">{label(teams[1])}</span>
          <span className="block text-[11px] text-white/40">
            {room.id} · {room.mode} · {room.finished ? "finished" : room.started ? "in play" : "waiting for players"}{room.spectators > 0 && ` · ${room.spectators} watching`}
          </span>
        </span>
        <span className="flex shrink-0 gap-1">
          {joinable && <button className={ghost} disabled={!signedIn} onClick={() => session.connect(room.id)}>Join</button>}
          {/* Nobody plays a duel between computer players: watch it with nothing hidden, no choice to make. */}
          <button className={ghost} disabled={!signedIn} onClick={() => (botsOnly ? session.connect(room.id, "all") : setChoosing(!choosing))}>Spectate</button>
        </span>
      </div>
      {choosing && !botsOnly && (
        // Watching is from one side of the table: a team in 2v2, a player in 1v1.
        <div className="mt-2 flex flex-wrap items-center gap-1 bg-white/5 p-2 text-xs">
          <span className="text-white/60">Watch:</span>
          {room.mode === "2v2"
            ? teams.map((_, team) => (
              <button key={team} className={`${ghost} ${team === 0 ? "text-rose-300" : "text-sky-200"}`} onClick={() => session.connect(room.id, `team:${team}`)}>{TEAM_NAMES[team]}</button>
            ))
            : room.seats.filter((s) => !s.open).map((s) => (
              <button key={s.index} className={`${ghost} ${s.team === 0 ? "text-rose-300" : "text-sky-200"}`} onClick={() => session.connect(room.id, `seat:${s.index}`)}>{s.name}</button>
            ))}
          {admin && <button className={`${ghost} border-fuchsia-400/60 text-fuchsia-300`} onClick={() => session.connect(room.id, "admin")}>Everything (admin)</button>}
        </div>
      )}
    </div>
  );
}

/**
 * The menu. It floats over the empty game board: who you are and how to start
 * a duel on one side, every game being played on the other.
 */
/** The last token the server confirmed this page load (see Lobby). */
let vouched = "";

type ServerState = "checking" | "online" | "offline";

/**
 * Whether the game server answers, asked now and then while the menu is
 * open. Only a real answer from it counts: the dev proxy answers on its own
 * (with an error) when the Go server is down. Hidden tabs do not ask (see poll).
 */
function useServerStatus(onConfig: (config: ServerConfig) => void) {
  const [state, setState] = useState<ServerState>("checking");
  useEffect(() => {
    let live = true;
    const stop = poll(() => {
      serverConfig()
        .then((config) => { if (live) { setState("online"); onConfig(config); } })
        .catch(() => live && setState("offline"));
    }, POLL.config);
    return () => { live = false; stop(); };
  }, [onConfig]);
  return state;
}

const SERVER_LABEL: Record<ServerState, { text: string; dot: string; }> = {
  checking: { text: "Checking server…", dot: "bg-white/40 animate-pulse" },
  online: { text: "Server online", dot: "bg-emerald-400" },
  offline: { text: "Server offline", dot: "bg-rose-500" },
};

function ServerStatus({ state }: { state: ServerState; }) {
  const { text, dot } = SERVER_LABEL[state];
  return (
    <p className="mt-1 flex items-center gap-2 text-xs text-white/70" role="status" aria-live="polite">
      <span className={`inline-block size-2 ${dot}`} aria-hidden />
      {text}
      {state === "offline" && <span className="text-white/40">· start it with go run .</span>}
    </p>
  );
}

export default function Lobby() {
  const { token, user, deckId, mapId, setSession, setDeckId, setMapId } = useSessionStore();
  const setBackdrop = useMenuStore((s) => s.setBackdrop);
  const status = useGameStore((s) => s.status);
  const setScreen = useMenuStore((s) => s.setScreen);
  const { notice, setNotice } = useMenuStore();
  const [decks, setDecks] = useState<DeckSummary[]>([]);
  const [botDeckList, setBotDeckList] = useState<BotDeckSummary[]>([]);
  // The card catalog names each deck's main monster type in the picker.
  const [catalogReady, setCatalogReady] = useState(false);
  useEffect(() => { ensureCatalog().then(() => setCatalogReady(true)).catch(() => { }); }, []);
  const [maps, setMaps] = useState<MapSummary[] | null>(null);
  const [rooms, setRooms] = useState<RoomInfo[]>([]);
  const [seated, setSeated] = useState<RoomInfo[]>([]);
  const [joinId, setJoinId] = useState("");
  const [llm, setLlm] = useState(false);
  const [models, setModels] = useState<LlmModel[]>([]);
  const [defaultModel, setDefaultModel] = useState("");
  const [error, setError] = useState("");
  const onConfig = useCallback((config: ServerConfig) => {
    setLlm(config.llmBots);
    setModels((old) => (JSON.stringify(old) === JSON.stringify(config.llmModels ?? []) ? old : config.llmModels ?? []));
    setDefaultModel(config.llmDefault ?? "");
  }, []);
  const server = useServerStatus(onConfig);
  const model = useLlmModel(models, defaultModel);

  // A saved token may have expired, or belong to a server that was reset.
  // Asking also refreshes what the server says about us (such as admin access)
  // and renews the token. Only a refusal (401) signs us out: a server that is
  // restarting or unreachable for a moment must not throw the session away.
  useEffect(() => {
    // A token the server has just vouched for (or issued) needs no second check:
    // without this, storing the renewed token would ask again, forever.
    if (!token || token === vouched) return;
    whoAmI(token)
      .then(({ token: renewed, ...fresh }) => {
        vouched = renewed ?? token;
        setSession(vouched, fresh);
      })
      .catch((e) => { if (e instanceof ApiError && e.status === 401) setSession(null, null); });
  }, [token, setSession]);

  // The list of games is public: it is there before anyone signs in.
  useEffect(() => {
    let live = true;
    const stop = poll(() => listRooms().then((list) => live && setRooms(list)).catch(() => { }), POLL.rooms);
    return () => { live = false; stop(); };
  }, []);

  // Duels we still hold a seat in (after a reload, or leaving mid-game), to rejoin.
  useEffect(() => {
    if (!token) return;
    let live = true;
    const stop = poll(() => mySeatedRooms(token).then((list) => live && setSeated(Array.isArray(list) ? list : [])).catch(() => { }), POLL.rooms);
    // Forget them on sign out, so another account never sees them.
    return () => { live = false; stop(); setSeated([]); };
  }, [token]);

  useEffect(() => {
    if (!token) return;
    let live = true;
    Promise.all([starterDecks(), myDecks(token).catch(() => []), listBotDecks().catch(() => [])])
      .then(([starters, mine, bots]) => {
        if (!live) return;
        const all = [...mine, ...starters];
        setDecks(all);
        setBotDeckList(Array.isArray(bots) ? bots : []);
        // A remembered deck that was deleted, or is not ours, would get us
        // turned away from every room: fall back to a random starter.
        const chosen = useSessionStore.getState().deckId;
        if (chosen && !all.some((d) => d.id === chosen)) setDeckId("");
      })
      .catch((e: Error) => live && setError(e.message));
    listMaps(token).then((list) => live && setMaps(list)).catch(() => { });
    // Forget the maps on sign out, so another account never sees them.
    return () => { live = false; setMaps(null); };
  }, [token, setDeckId]);

  // Fetch the chosen deck's art while the lobby fills, so the first hand shows at once.
  useEffect(() => {
    const deck = decks.find((d) => d.id === deckId);
    if (deck) preloadCards([deck.leaderNum, ...deck.cards].filter((n) => n >= 0));
  }, [decks, deckId]);

  // The chosen deck's leader stands in the middle of the board behind the menu,
  // its cards laid out face up around it: the deck at a glance (none for a random deck).
  // The cards from outside the deck, its fusions and the monsters its ritual spells summon, line the far edge.
  const setBackdropLeader = useMenuStore((s) => s.setBackdropLeader);
  const setBackdropCards = useMenuStore((s) => s.setBackdropCards);
  useEffect(() => {
    const deck = token && catalogReady ? decks.find((d) => d.id === deckId) : undefined;
    setBackdropLeader(deck && deck.leaderNum >= 0 ? deck.leaderNum : null);
    const rituals = deck ? deckRituals(deck.cards).map((r) => r.summon.num) : [];
    setBackdropCards(deck?.cards ?? [], [...(deck?.fusions ?? []), ...rituals]);
  }, [token, catalogReady, decks, deckId, setBackdropLeader, setBackdropCards]);
  // Leaving the lobby (a duel, the deck builder) clears the board for it.
  useEffect(() => () => setBackdropCards([]), [setBackdropCards]);

  // The board behind the menu shows the chosen map; plain ground when the map is random or generated.
  useEffect(() => {
    if (!token) { setBackdrop(null); return; } // signed out: plain ground
    if (!maps) return; // not loaded yet: keep what is showing
    const map = maps.find((m) => m.id === mapId);
    // A remembered map that was deleted, or is no longer ours to use, goes back to random.
    if (mapId && mapId !== GENERATE_MAP && !map) setMapId("");
    setBackdrop(map ? { size: map.size, tiles: map.tiles } : null);
  }, [token, maps, mapId, setMapId, setBackdrop]);

  // Opening the page with ?replay=id plays that recorded duel; anyone may, signed in or not.
  useEffect(() => {
    const replay = new URLSearchParams(window.location.search).get("replay");
    if (replay) watchReplay(replay);
  }, []);

  // Opening the page with ?room=name joins that room straight away.
  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const room = params.get("room");
    // ?display=1: this screen is the room's arena display (see ArenaDisplay).
    if (token && room && status === "idle") session.connect(room, params.get("display") === "1" ? "display" : undefined);
  }, [token, status]);

  // The game mode being set up on its standby screen, if any.
  const [setup, setSetup] = useState<GameMode | null>(null);
  // The game modes section of the start panel, folded under its title.
  const [modesOpen, setModesOpen] = useState(false);
  // Phones and tablets can fold the start menu down to its title, to see the deck and map behind it.
  const [startFolded, setStartFolded] = useState(false);

  // Seats are "human" or a Clanker's ("bot", "bot:<personality>", "bot:llm:<model>").
  // A lobby waits for its host to start and is only reachable by invitation or link.
  const start = async (mode: "1v1" | "2v2", seats: string[], lobby = false, seatDecks?: string[]) => {
    if (!token) return;
    setError("");
    try {
      const room = await createRoom(token, { mode, seats, seatDecks, mapId: mapId || RANDOM_MAP, lobby, private: lobby });
      setSetup(null);
      // With no seat of ours, we watch the Clankers with nothing hidden.
      session.connect(room.id, seats.includes("human") ? undefined : "all");
    } catch (e) {
      setError((e as Error).message);
    }
  };

  // An administrator's test table: they play both seats, and nothing is recorded.
  const openSandbox = async () => {
    if (!token) return;
    setError("");
    try {
      const room = await createRoom(token, { mode: "1v1", seats: [], sandbox: true });
      session.connect(room.id);
    } catch (e) {
      setError((e as Error).message);
    }
  };

  // The player's own decks go by the names they gave them. A starter deck is named by
  // the monster type it leans on ("Dragon"); starters sharing a type add their name.
  const deckLabels = useMemo(() => {
    const type = (deck: DeckSummary) => (catalogReady ? mainMonsterType(deck.cards) : undefined) ?? deck.name;
    const counts = new Map<string, number>();
    for (const deck of decks) if (deck.starter) counts.set(type(deck), (counts.get(type(deck)) ?? 0) + 1);
    return new Map(decks.map((deck) => [deck.id, !deck.starter ? deck.name
      : counts.get(type(deck))! > 1 && type(deck) !== deck.name ? `${type(deck)} · ${deck.name}` : type(deck)]));
  }, [decks, catalogReady]);
  const signedIn = !!token && !!user;
  // Phones and tablets show one tab at a time; large screens show every panel.
  const tab = useMenuStore((s) => s.lobbyTab);
  const [profileOpen, setProfileOpen] = useState(false);
  const showMenuDeck = useUIStore((s) => s.showMenuDeck);
  const setShowMenuDeck = useUIStore((s) => s.setShowMenuDeck);
  const showMenuBoard = useUIStore((s) => s.showMenuBoard);
  const setShowMenuBoard = useUIStore((s) => s.setShowMenuBoard);
  const shownOn = (...tabs: LobbyTab[]) => (tabs.includes(tab) ? "" : "max-lg:hidden");
  return (
    <div className={`${startFolded && tab === "start" ? "max-lg:pointer-events-none" : ""} pointer-events-auto absolute inset-0 flex flex-col gap-3 overflow-y-auto overscroll-contain p-3 pt-(--menu-top) pb-[max(0.75rem,env(safe-area-inset-bottom))] pl-[max(0.75rem,env(safe-area-inset-left))] pr-[max(0.75rem,env(safe-area-inset-right))] font-mono text-white lg:pointer-events-none lg:flex-row lg:items-start lg:justify-between lg:overflow-hidden`}>
      {profileOpen && <ProfileModal onClose={() => setProfileOpen(false)} />}

      <section className={`${panel} lg:w-[20rem] xl:w-[26rem] ${shownOn("start")} ${startFolded ? "max-lg:gap-0 max-lg:py-2" : ""}`}>
        <header>
          <div className="flex items-center justify-between gap-2">
            <h1 className={`font-bold tracking-wide text-yellow-300 ${startFolded ? "text-3xl max-lg:text-xl" : "text-3xl"}`}>Duelist City</h1>
            <div className="flex items-center gap-2">
              {signedIn && !startFolded && <AvatarButton className="lg:hidden" onClick={() => setProfileOpen(true)} />}
              {/* Folds the menu away, leaving the deck and map behind it in view. */}
              <button
                className="flex size-10 items-center justify-center border border-yellow-600/60 bg-black/50 text-yellow-300 hover:border-yellow-400 lg:hidden"
                onClick={() => setStartFolded((folded) => !folded)}
                aria-expanded={!startFolded}
                aria-controls="start-menu"
                aria-label={startFolded ? "Show the menu" : "Hide the menu"}
              >
                <span aria-hidden className={`transition-transform duration-200 ${startFolded ? "" : "rotate-180"}`}>▾</span>
              </button>
            </div>
          </div>
          <div className={startFolded ? "max-lg:hidden" : ""}>
            <ServerStatus state={server} />
          </div>
        </header>
        <div id="start-menu" className={`contents ${startFolded ? "max-lg:hidden" : ""}`}>

        {notice && (
          <div className="flex items-start justify-between gap-2 border border-rose-400/60 bg-rose-950/50 p-2.5 text-sm text-rose-200">
            <span>{notice}</span>
            <button className="text-white/50 hover:text-white pointer-coarse:min-h-10 pointer-coarse:px-2" aria-label="Dismiss" onClick={() => setNotice("")}>✕</button>
          </div>
        )}

        {!signedIn ? <SignIn /> : (
          <>
            <div className="flex flex-wrap items-center justify-between gap-2 text-sm max-lg:hidden">
              <span><b className="text-yellow-200">{user.name}</b>{user.guest && " (guest)"}{user.admin && <span className="text-fuchsia-300"> · admin</span>}</span>
              <button className={ghost} onClick={() => setSession(null, null)}>Sign out</button>
            </div>

            {seated.map((room) => (
              <div key={room.id} className="flex items-center justify-between gap-2 border border-yellow-400/60 bg-yellow-900/30 p-2.5 text-sm">
                <span>
                  <b className="text-yellow-200">Duel in progress</b>
                  <span className="block text-[11px] text-white/60">
                    {room.id} · {room.mode} · {room.seats.filter((s) => s.userId !== user.id).map((s) => s.name || s.kind).join(", ")}
                  </span>
                </span>
                <button className={button} onClick={() => session.connect(room.id)}>Rejoin</button>
              </div>
            ))}

            <div className="grid grid-cols-2 gap-2 max-lg:hidden">
              {/* The tab bar at the top centre has the rest. */}
              {user.admin && <button className={ghost} onClick={() => setScreen("admin")}>🛡️ Admin</button>}
            </div>

            {/* Deck and map side by side, each named as briefly as it can be. */}
            <div className="grid grid-cols-2 gap-2">
              <label className="min-w-0 text-xs text-white/60">Deck
                <select className={`${field} truncate`} value={deckId} onChange={(e) => setDeckId(e.target.value)}
                  title={decks.find((d) => d.id === deckId)?.name ?? "Random starter deck"}>
                  <option value="">Random</option>
                  {decks.map((deck) => <option key={deck.id} value={deck.id} title={`${deck.name} (cost ${deck.deckCost})`}>{deckLabels.get(deck.id)}</option>)}
                </select>
              </label>
              <label className="min-w-0 text-xs text-white/60">Map
                <select className={`${field} truncate`} value={mapId} onChange={(e) => setMapId(e.target.value)}>
                  <MapOptions maps={maps} />
                </select>
              </label>
            </div>

            {/* The chosen deck is laid out on the board behind the menu; off shows the bare field. */}
            <div className="grid grid-cols-2 gap-2">
              <label className={`flex items-center gap-2 text-xs text-white/60 pointer-coarse:min-h-10 ${deckId ? "cursor-pointer" : "opacity-40"}`}>
                <input type="checkbox" className="size-4 accent-yellow-500" checked={showMenuDeck} disabled={!deckId}
                  onChange={(e) => setShowMenuDeck(e.target.checked)} />
                Show deck
              </label>
              <label className="flex cursor-pointer items-center gap-2 text-xs text-white/60 pointer-coarse:min-h-10">
                <input type="checkbox" className="size-4 accent-yellow-500" checked={showMenuBoard}
                  onChange={(e) => setShowMenuBoard(e.target.checked)} />
                Show field
              </label>
            </div>

            {/* One tap into a duel: the deck and map above, against the rule-based bot, balanced. */}
            <button data-nav-default className={`${button} w-full py-3 text-base`} onClick={() => start("1v1", ["human", "bot:balanced"])}>
              ⚔️ Quick duel
              <span className="block text-[11px] font-normal text-black/70">1v1 against a rules Clanker · balanced</span>
            </button>

            <div className="flex gap-2">
              <input className={field} placeholder="Room name to join or create" value={joinId} onChange={(e) => setJoinId(e.target.value.replace(/[^A-Za-z0-9_-]/g, ""))} />
              <button className={button} disabled={!joinId} onClick={() => session.connect(joinId)}>Join</button>
            </div>

            {/* The other ways to start a duel, folded away under their title until asked for. */}
            <div className="border border-yellow-600/50 bg-black/40">
              <button
                onClick={() => setModesOpen((open) => !open)}
                aria-expanded={modesOpen}
                aria-controls="game-modes"
                className="flex w-full items-center justify-between gap-2 px-3 py-2.5 text-left hover:bg-yellow-600/10 pointer-coarse:min-h-11"
              >
                <span className="text-lg font-bold text-yellow-300">Game modes</span>
                <span aria-hidden className={`text-yellow-300 transition-transform duration-200 ${modesOpen ? "rotate-180" : ""}`}>▾</span>
              </button>
              {/* Grid rows animate the height from 0 to the content's own. */}
              <div className={`grid transition-[grid-template-rows] duration-200 ease-out ${modesOpen ? "grid-rows-[1fr]" : "grid-rows-[0fr]"}`}>
                <div id="game-modes" className="min-h-0 overflow-hidden" inert={!modesOpen}>
                  <div className="flex flex-col gap-3 border-t border-yellow-600/30 p-3">
                    <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-1">
                      {MODES.map((mode) => (
                        <button
                          key={mode.label}
                          onClick={() => setSetup(mode)}
                          // Primary buttons: each opens its standby screen, which starts the match.
                          className="group flex items-center gap-2 bg-yellow-600 p-3 text-left text-black shadow-md shadow-black/40 hover:bg-yellow-500 active:bg-yellow-400 pointer-coarse:min-h-11"
                        >
                          <span className="min-w-0 flex-1">
                            <span className="block text-sm font-bold">{mode.label}</span>
                            <span className="text-[11px] text-black/70">{mode.note}</span>
                          </span>
                          <span aria-hidden className="shrink-0 text-xl font-bold leading-none transition-transform group-hover:translate-x-0.5">→</span>
                        </button>
                      ))}
                    </div>
                  </div>
                </div>
              </div>
            </div>
            {setup && (
              <ModeSetup
                key={setup.label}
                setup={setup}
                models={models}
                llm={llm}
                defaultModel={model?.id ?? ""}
                decks={decks}
                botDeckList={botDeckList}
                deckLabels={deckLabels}
                maps={maps}
                error={error}
                onStart={(seats, seatDecks) => start(setup.mode, seats, false, seatDecks)}
                onCancel={() => { setSetup(null); setError(""); }}
              />
            )}
            {user.admin && (
              <button
                onClick={openSandbox}
                className="border border-fuchsia-400/50 bg-black/50 p-3 text-left hover:border-fuchsia-300 active:border-fuchsia-300 pointer-coarse:min-h-11"
              >
                <span className="block text-sm font-bold text-fuchsia-300">🧪 Sandbox</span>
                <span className="text-[11px] text-white/60">admin only: play both sides, any card, free summons, no clock</span>
              </button>
            )}
            {error && <p className="text-sm text-rose-300">{error}</p>}

            {/* Playing friends: a room of their own, set up together before it starts. */}
            <button
              onClick={() => start("1v1", ["human", "human"], true)}
              className="group flex items-center gap-2 border border-yellow-600/60 bg-black/50 p-3 text-left hover:border-yellow-400 active:border-yellow-300 pointer-coarse:min-h-11"
            >
              <span className="min-w-0 flex-1">
                <span className="block text-sm font-bold text-yellow-300">👥 Open a lobby</span>
                <span className="text-[11px] text-white/60">invite friends, pick teams, add Clankers, 1v1 or 2v2</span>
              </span>
              <span aria-hidden className="shrink-0 text-xl font-bold leading-none text-yellow-300 transition-transform group-hover:translate-x-0.5">→</span>
            </button>
          </>
        )}
        </div>
      </section>

      <section className={`${panel} lg:w-[20rem] xl:w-[26rem] ${shownOn("live", "friends")}`}>
        <div className={shownOn("live")}>
          <p className="font-bold text-yellow-200">Games being played</p>
          {rooms.length === 0 && <p className="text-sm text-white/50">No public games right now. Start one!</p>}
          {!signedIn && rooms.length > 0 && <p className="text-xs text-white/50">Sign in to join or watch.</p>}
          {rooms.map((room) => <GameRow key={room.id} room={room} signedIn={signedIn} admin={!!user?.admin} />)}
          <p className="mt-4 font-bold text-yellow-200">Recent duels</p>
          <ReplayList />
        </div>
        <div className={shownOn("friends")}>
          {signedIn ? <Friends inRoom={false} /> : <p className="text-sm text-white/50 lg:hidden">Sign in to add friends and invite them to a duel.</p>}
        </div>
      </section>
    </div>
  );
}

const TEAM_NAMES = ["Red Rose", "White Rose"];

// Phones get the system share sheet (Messages, WhatsApp...); elsewhere the link is copied.
const canShare = typeof navigator !== "undefined" && typeof navigator.share === "function" && window.matchMedia("(pointer: coarse)").matches;

function shareInvite(link: string, roomId: string) {
  if (canShare) navigator.share({ title: "Duelist City", text: `Join my duel in room ${roomId}`, url: link }).catch(() => { });
  else navigator.clipboard?.writeText(link);
}
const EDGES = ["south", "north", "east", "west"];

/**
 * The room before the duel. In a lobby this is where players pick a seat (and
 * with it a team), the host fills seats with computer players, switches
 * between 1v1 and 2v2, and starts. Other rooms pass through it in a moment.
 */
export function WaitingRoom({ onLeave }: { onLeave: () => void; }) {
  const room = useGameStore((s) => s.room);
  const seat = useGameStore((s) => s.seat);
  const status = useGameStore((s) => s.status);
  const log = useGameStore((s) => s.log);
  const userId = useSessionStore((s) => s.user?.id);
  const botStyle = useSessionStore((s) => s.botStyle);
  const admin = useSessionStore((s) => !!s.user?.admin);
  const [llm, setLlm] = useState(false);
  const [models, setModels] = useState<LlmModel[]>([]);
  const [defaultModel, setDefaultModel] = useState("");
  useEffect(() => {
    serverConfig().then((config) => {
      setLlm(config.llmBots);
      setModels(config.llmModels ?? []);
      setDefaultModel(config.llmDefault ?? "");
    }).catch(() => { });
  }, []);
  const model = useLlmModel(models, defaultModel);

  // The decks and maps to pick from in a lobby, loaded as the lobby's own pickers load them.
  const token = useSessionStore((s) => s.token);
  const deckId = useSessionStore((s) => s.deckId);
  const setDeckId = useSessionStore((s) => s.setDeckId);
  const setMapId = useSessionStore((s) => s.setMapId);
  const [decks, setDecks] = useState<DeckSummary[]>([]);
  const [maps, setMaps] = useState<MapSummary[] | null>(null);
  const lobbyOpen = !!room?.lobby;
  useEffect(() => {
    if (!token || !lobbyOpen) return;
    let live = true;
    Promise.all([starterDecks(), myDecks(token).catch(() => [])])
      .then(([starters, mine]) => live && setDecks([...mine, ...starters]))
      .catch(() => { });
    listMaps(token).then((list) => live && setMaps(list)).catch(() => { });
    return () => { live = false; };
  }, [token, lobbyOpen]);
  const chooseDeck = (id: string) => {
    setDeckId(id); // remembered, so rejoining or the next duel brings it too
    session.lobby({ t: "deck", deckId: id });
  };
  const chooseMap = (choice: string) => {
    setMapId(choice);
    session.lobby({ t: "map", map: choice || RANDOM_MAP });
  };
  // The picker's empty value is random, as in the lobby; no choice at all is a generated map.
  const mapChoice = room?.mapChoice === RANDOM_MAP ? "" : room?.mapChoice || GENERATE_MAP;

  const lastError = [...log].reverse().find((entry) => entry.tone === "bad");
  const display = useGameStore((s) => s.display);
  const host = !!room && room.hostId === userId;
  const ready = !!room && room.seats.every((s) => !s.open);
  const link = room ? `${window.location.origin}/?room=${room.id}` : "";

  return (
    <div className="absolute inset-0 z-40 overflow-y-auto overscroll-contain bg-black/40 px-3 pt-[env(safe-area-inset-top)] pb-[env(safe-area-inset-bottom)] font-mono text-white">
      {/* The room on the left, everyone in it beside it (below it on phones). */}
      <div className="mx-auto my-4 flex max-w-2xl flex-col items-stretch gap-4 sm:my-10 lg:max-w-[64rem] lg:flex-row lg:items-start">
      <div className="flex min-w-0 flex-1 flex-col gap-4 border border-white/15 bg-black/75 px-5 py-6 text-sm backdrop-blur">
        {!room ? (
          <p>{status === "closed" ? "Could not join the room." : "Connecting…"}</p>
        ) : (
          <>
            <div className="flex flex-wrap items-center justify-between gap-2">
              <p className="text-xl font-bold text-yellow-300">{display ? "Arena" : "Lobby"} {room.id} <span className="text-sm font-normal text-white/50">· {room.mapName} map · {room.size}×{room.size}</span></p>
              {room.lobby && (
                <span className="flex gap-1">
                  {(["1v1", "2v2"] as const).map((mode) => (
                    <button
                      key={mode}
                      disabled={!host}
                      onClick={() => session.lobby({ t: "mode", mode })}
                      className={`border px-3 py-1 pointer-coarse:min-h-11 ${room.mode === mode ? "border-yellow-400 text-yellow-300" : "border-white/25"} disabled:cursor-default`}
                    >
                      {mode}
                    </button>
                  ))}
                </span>
              )}
            </div>

            {room.lobby && !display && (
              <div className="grid grid-cols-2 gap-2">
                <label className="min-w-0 text-xs text-white/60">Your deck
                  <select className={`${field} truncate`} value={deckId} onChange={(e) => chooseDeck(e.target.value)}
                    title={decks.find((d) => d.id === deckId)?.name ?? "Random starter deck"}>
                    <option value="">Random</option>
                    {decks.map((deck) => <option key={deck.id} value={deck.id} title={`Cost ${deck.deckCost}`}>{deck.name}</option>)}
                  </select>
                </label>
                <label className="min-w-0 text-xs text-white/60">Map{!host && " (the host picks)"}
                  <select className={`${field} truncate`} value={mapChoice} disabled={!host} onChange={(e) => chooseMap(e.target.value)}>
                    <MapOptions maps={maps} />
                  </select>
                </label>
              </div>
            )}

            {display && <DisplayLobby />}
            {!display && room.display && seat >= 0 && <p className="border border-yellow-500/40 bg-yellow-950/30 px-3 py-2 text-yellow-100">🖥 An arena display is showing the board. When the duel starts this phone becomes your controller and holds your hand.</p>}

            <div className="grid gap-3 sm:grid-cols-2">
              {[0, 1].map((team) => (
                <div key={team} className={`border p-3 ${team === 0 ? "border-rose-400/50 bg-rose-950/30" : "border-sky-300/50 bg-sky-950/30"}`}>
                  <p className={`mb-2 font-bold ${team === 0 ? "text-rose-300" : "text-sky-200"}`}>Team {TEAM_NAMES[team]}</p>
                  {room.seats.filter((s) => s.team === team).map((s) => (
                    <div key={s.index} className="flex min-h-10 flex-wrap items-center justify-between gap-2 border-t border-white/10 py-1.5">
                      <span>
                        {s.open ? <span className="text-white/40">open seat</span> : <b>{s.name}</b>}
                        {s.userId === room.hostId && s.kind === "human" && !s.open && <span className="text-yellow-300"> ★</span>}
                        {s.index === seat && <span className="text-white/50"> (you)</span>}
                        <span className="block text-[10px] text-white/40">{EDGES[s.index]} edge{s.deckName && ` · ${s.deckName}`}{s.kind === "bot" && " · Clanker"}</span>
                      </span>
                      {room.lobby && (
                        <span className="flex gap-1">
                          {s.open && s.index !== seat && !display && <button className={ghost} onClick={() => session.lobby({ t: "sit", seat: s.index })}>Sit here</button>}
                          {/* A rules Clanker to begin with: its ⚙️ in the people list makes it Claude, or another personality. */}
                          {host && s.open && <button className={ghost} onClick={() => session.lobby({ t: "seat", seat: s.index, kind: admin && botStyle ? `bot:${botStyle}` : "bot" })}>+ Clanker</button>}
                          {host && s.kind === "bot" && <button className={ghost} onClick={() => session.lobby({ t: "seat", seat: s.index, kind: "human" })}>Remove</button>}
                          {s.index === seat && <button className={ghost} onClick={() => session.lobby({ t: "stand" })}>Stand up</button>}
                        </span>
                      )}
                    </div>
                  ))}
                </div>
              ))}
            </div>


            {room.lobby && (
              <p className="text-xs text-white/50">
                {display ? "Players pick a team by taking a seat from their phone. " : "Pick a team by taking a seat on it. "}{seat < 0 && !display && "You are watching; take an open seat to play. "}
                {room.spectators > 0 && `${room.spectators} watching. `}
                {host ? "You are the host (★): start when every seat is filled." : "Waiting for the host (★) to start."}
              </p>
            )}

            <div className="flex flex-wrap items-center gap-2">
              <BecomeDisplayButton />
              <button className={ghost} onClick={() => shareInvite(link, room.id)}>{canShare ? "Share invite" : "Copy invite link"}</button>
              <span className="break-all text-xs text-white/40">{link}</span>
            </div>
            {lastError && <p className="text-rose-300">{lastError.text}</p>}

            {room.lobby && <Friends inRoom />}

            {/* At the bottom: start on the left (the host's), leave on the right. */}
            <div className="flex items-center gap-2 border-t border-white/10 pt-4">
              {room.lobby && host && !display && <button data-nav-default className={button} disabled={!ready} onClick={() => session.lobby({ t: "start" })}>Start duel</button>}
              <button className={`${leaveButton} ml-auto`} onClick={onLeave}>Leave</button>
            </div>
          </>
        )}
        {!room && <button className={`${leaveButton} ml-auto w-fit`} onClick={onLeave}>Leave</button>}
      </div>
      {room && <RoomPeople room={room} models={models} llm={llm} defaultModel={model?.id} />}
      </div>
    </div>
  );
}
