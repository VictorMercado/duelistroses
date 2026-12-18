import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { playSfx } from "@/game/sfx";
import { deckRituals } from "@/game/ritualDeck";
import { useMenuStore, type LobbyTab } from "@/stores/menuStore";
import { useActiveRose, useSessionStore, type BotStyle } from "@/stores/sessionStore";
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
import { DotrPanel, DotrRoseCrest, DotrRosePicker, DotrStoneButton } from "./DotrKit";
import type { RoseTeam } from "@/net/api";
import { iconDeckUrl, iconStarsUrl } from "./dotrAssets";

// Map choices the server understands besides a map id. The picker's empty value means RANDOM_MAP.
const RANDOM_MAP = "random";
const GENERATE_MAP = "generate";

const ROSE_LABELS = {
  red: "Red Rose",
  white: "White Rose",
  green: "Green Rose",
} as const;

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

const field = "w-full px-2.5 py-2 text-sm outline-none dotr-input";
const plaqueBtn = "dotr-plaque-btn px-3 py-1.5 font-['UtopiaStd',Georgia,serif] text-xs font-bold uppercase tracking-wider disabled:opacity-40 pointer-coarse:min-h-10";
const fieldLabel = "mb-1 flex items-center gap-1.5 font-['UtopiaStd',Georgia,serif] text-[11px] font-bold uppercase tracking-[0.09em] dotr-label-text";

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
      <div className="dotr-subpanel flex flex-col gap-2.5 p-3">
        <label className="block">
          <span className={fieldLabel}>Duelist Name</span>
          <input className={field} placeholder="Enter your name" autoComplete="username" value={name} maxLength={20} onChange={(e) => setName(e.target.value)} />
        </label>
        <label className="block">
          <span className={fieldLabel}>Password</span>
          <input className={field} placeholder="Password (optional for guest)" type="password" autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} />
        </label>
      </div>

      <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
        {/* Signing in is the main way in; a guest seat is the quick alternative. */}
        <DotrStoneButton type="submit" tone="gold" disabled={busy || !password} className="text-center">
          <span className="block text-base font-bold uppercase dotr-stone-label">Sign In</span>
        </DotrStoneButton>
        <DotrStoneButton type="button" tone="blue" disabled={busy} onClick={() => go("guest")} className="text-center">
          <span className="block text-base font-bold uppercase dotr-stone-label">Play as Guest</span>
        </DotrStoneButton>
      </div>

      <p className="text-xs dotr-muted-text">
        New here?{" "}
        <button
          type="button"
          className="font-bold underline decoration-current/60 underline-offset-2 dotr-label-text hover:opacity-80 disabled:cursor-not-allowed disabled:opacity-40"
          disabled={busy || !password}
          title={password ? undefined : "Pick a name and password first"}
          onClick={() => go("register")}
        >
          Create an account
        </button>
        {!password && <span> with the name and password above</span>}
      </p>
      {error && <p className="border border-rose-400/50 bg-rose-950/80 px-2.5 py-1.5 text-sm text-rose-100">{error}</p>}
      <p className="text-xs dotr-muted-text">An account keeps your decks &amp; Rose allegiance; a guest keeps them on this browser.</p>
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

// Stacked on phones (the page scrolls); side by side, each scrolling inside its gold frame, on large screens.
const outerPanel = "pointer-events-auto mt-1.5 flex shrink-0 flex-col lg:max-h-[calc(100%-0.375rem)]";
const innerScroll = "flex flex-col gap-3.5 p-4 sm:p-5 lg:min-h-0 lg:flex-1 lg:overflow-y-auto";

type DropdownOption = { value: string; label: string; title?: string; group?: string; };

function Dropdown({ label, value, options, onChange, disabled, title, darkSurface = false }: {
  label: string; value: string; options: DropdownOption[]; onChange: (value: string) => void; disabled?: boolean; title?: string; darkSurface?: boolean;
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
    <div ref={root} className="relative min-w-0 text-xs">
      <span className={darkSurface ? "mb-1 flex items-center gap-1.5 font-['UtopiaStd',Georgia,serif] text-[11px] font-bold uppercase tracking-[0.09em] text-amber-100/85" : fieldLabel}>{label}</span>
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
        <span aria-hidden className={`shrink-0 text-[10px] opacity-75 transition-transform ${open ? "rotate-180" : ""}`}>▾</span>
      </button>
      {open && (
        <div role="listbox" aria-label={label} className="absolute left-0 right-0 top-full z-[95] mt-1 max-h-60 overflow-y-auto border border-amber-400/75 bg-[#0f0c14]/98 py-1 text-white shadow-2xl">
          {options.map((opt, idx) => {
            const showGroup = opt.group && opt.group !== options[idx - 1]?.group;
            const selected = opt.value === value;
            return (
              <div key={`${opt.group ?? ""}:${opt.value}`}>
                {showGroup && (
                  <p className="border-t border-amber-500/25 px-3 py-1 font-['UtopiaStd',Georgia,serif] text-[10px] font-bold uppercase tracking-wider text-amber-300/80">
                    {opt.group}
                  </p>
                )}
                <button
                  type="button"
                  role="option"
                  aria-selected={selected}
                  title={opt.title}
                  onClick={() => { onChange(opt.value); setOpen(false); }}
                  className={`block w-full px-3 py-1.5 text-left text-xs transition-colors ${
                    selected
                      ? "dotr-theme-bevel font-bold text-amber-100"
                      : "text-white/90 hover:bg-white/12"
                  }`}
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
  onStart: (seats: string[], seatDecks: string[], seatRoses: string[]) => Promise<void>; onCancel: () => void;
}) {
  const admin = useSessionStore((s) => !!s.user?.admin);
  const activeRose = useActiveRose();
  const { deckId, mapId, setDeckId, setMapId, botStyle, setBotStyle, setLlmModel } = useSessionStore();
  // Every Clanker starts as the rule-based bot, with the personality last picked (an administrator's).
  const [kinds, setKinds] = useState<string[]>(() => setup.seats.map(() => (admin ? botStyle : "")));
  const [botDecks, setBotDecks] = useState<string[]>(() => setup.seats.map(() => ""));
  // Each Clanker's allegiance; "" lets the game pick one (a partner's, else one apart from the other side's).
  const [botRoses, setBotRoses] = useState<("" | RoseTeam)[]>(() => setup.seats.map(() => ""));
  const [busy, setBusy] = useState(false);
  const setKind = (seat: number, kind: string) => {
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
        setup.seats.map((who, i) => (who === "clanker" ? botRoses[i] : "")),
      );
    } finally {
      setBusy(false);
    }
  };

  return (
    createPortal(
      <div className="pointer-events-auto fixed inset-0 z-[80] flex overflow-y-auto overscroll-contain bg-black/75 px-3 pt-[max(1.25rem,env(safe-area-inset-top))] pb-[max(1.25rem,env(safe-area-inset-bottom))] backdrop-blur-[2px]" role="dialog" aria-modal aria-label={setup.label}>
        <DotrPanel crown="wide" borderPx={14} className="m-auto flex w-full max-w-2xl flex-col gap-4 px-5 py-6 text-sm">
          <div>
            <div className="flex flex-wrap items-baseline justify-between gap-2">
              <p className="font-['UtopiaStd',Georgia,serif] text-2xl font-bold uppercase tracking-[0.06em] dotr-theme-heading">
                {setup.label}
              </p>
              <span className="font-['UtopiaStd',Georgia,serif] text-xs font-bold uppercase tracking-[0.14em] dotr-muted-text">
                {setup.mode} Battle
              </span>
            </div>
            <p className="mt-0.5 text-xs dotr-muted-text">{setup.note}</p>
            <div className="mt-2.5 dotr-gold-rule" />
          </div>

          <div className="dotr-subpanel grid grid-cols-2 gap-2.5 p-3">
            <div className={playing ? "" : "invisible"}>
              <Dropdown label="Your Deck" value={deckId} options={deckOptions} onChange={setDeckId}
                title={decks.find((d) => d.id === deckId)?.name ?? "Random starter deck"} />
            </div>
            <Dropdown label="Battlefield Map" value={mapId} options={mapOptions} onChange={setMapId} />
          </div>

          <div className="grid gap-3 sm:grid-cols-2">
            {teams.map((seats, team) => {
              const hasYou = seats.some((s) => setup.seats[s] === "you");
              // A Clanker team flies the rose picked for its first Clanker.
              const teamRose: RoseTeam = hasYou ? activeRose : botRoses[seats[0]] || (team === 0 ? "red" : "white");
              const teamTitle = hasYou ? ROSE_LABELS[activeRose] : botRoses[seats[0]] ? ROSE_LABELS[teamRose] : TEAM_NAMES[team];
              const teamHouse =
                teamRose === "green"
                  ? "Order of the Emerald"
                  : teamRose === "white"
                    ? "House of York"
                    : "House of Lancaster";
              return (
                <div
                  key={team}
                  className={`flex flex-col gap-3 border border-amber-400/55 p-3 text-white ${
                    teamRose === "green"
                      ? "bg-[linear-gradient(180deg,#08353a_0%,#145257_52%,#072b2f_100%)]"
                      : teamRose === "red"
                        ? "dotr-crimson-surface"
                        : "dotr-teal-surface"
                  }`}
                >
                  <div className="flex items-center gap-2.5">
                    <DotrRoseCrest rose={teamRose} className="size-8" />
                    <div>
                      <p className={`font-['UtopiaStd',Georgia,serif] text-base font-bold uppercase tracking-wider dotr-text-shadow ${
                        teamRose === "green" ? "text-emerald-100" : teamRose === "red" ? "text-rose-200" : "text-sky-100"
                      }`}>
                        Team {teamTitle}
                      </p>
                      <p className="text-[10px] uppercase tracking-wider text-amber-200/75">
                        {teamHouse}
                      </p>
                    </div>
                  </div>
                  {seats.map((seat) => (
                    <div key={seat} className="flex flex-col gap-2 border-t border-amber-300/25 pt-2.5">
                      <p className="text-xs text-amber-50">
                        <b className="font-['UtopiaStd',Georgia,serif] text-sm tracking-wide">
                          {setup.seats[seat] === "you" ? "You" : `Clanker ${setup.seats.slice(0, seat + 1).filter((w) => w === "clanker").length}`}
                        </b>
                        <span className="text-amber-100/65"> · seat {seat + 1}, {EDGES[seat]} edge</span>
                      </p>
                      {setup.seats[seat] === "clanker" && (
                        <>
                          <Dropdown
                            darkSurface
                            label="Bot Deck"
                            value={botDecks[seat]}
                            options={clankerDeckOptions}
                            onChange={(id) => setBotDeck(seat, id)}
                            title={botDeckList.find((d) => d.id === botDecks[seat])?.description ?? "Random bot-exclusive boss deck"}
                          />
                          <DotrRosePicker auto value={botRoses[seat]} onChange={(rose) => setBotRoses((old) => old.map((r, i) => (i === seat ? rose : r)))} />
                          <ClankerConfig kind={kinds[seat]} onChange={(kind) => setKind(seat, kind)} models={models} llm={llm} admin={admin} defaultModel={defaultModel} />
                        </>
                      )}
                    </div>
                  ))}
                </div>
              );
            })}
          </div>

          {!playing && <p className="text-xs dotr-muted-text">You watch with every hand visible and can read each Claude&apos;s thinking. The duel pauses while nobody is watching.</p>}

          {error && <p className="border border-rose-400/50 bg-rose-950/80 px-2.5 py-1.5 text-rose-100">{error}</p>}
          <div className="dotr-gold-rule" />
          <div className="flex items-center gap-3 pt-1">
            <DotrStoneButton tone="gold" disabled={busy} onClick={start}>
              <span className="block px-2 text-base font-bold uppercase dotr-stone-label">
                {playing ? "Start Duel" : "Start Battle"}
              </span>
            </DotrStoneButton>
            <DotrStoneButton tone="crimson" compact className="ml-auto" onClick={() => { playSfx("cancel", 0.4); onCancel(); }}>
              <span className="block px-2 text-sm font-bold uppercase dotr-stone-label">Back</span>
            </DotrStoneButton>
          </div>
        </DotrPanel>
      </div>,
      document.body,
    )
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
    <div className="border-t py-2 text-sm dotr-divider">
      <div className="flex items-center justify-between gap-2">
        <span className="min-w-0">
          <span className="font-semibold dotr-team-red">{label(teams[0])}</span>{" "}
          <span className="font-['UtopiaStd',Georgia,serif] text-xs italic dotr-muted-text">vs</span>{" "}
          <span className="font-semibold dotr-team-blue">{label(teams[1])}</span>
          <span className="block text-[11px] dotr-muted-text">
            {room.id} · {room.mode} · {room.finished ? "finished" : room.started ? "in play" : "waiting for players"}{room.spectators > 0 && ` · ${room.spectators} watching`}
          </span>
        </span>
        <span className="flex shrink-0 gap-1.5">
          {joinable && <button className={plaqueBtn} disabled={!signedIn} onClick={() => session.connect(room.id)}>Join</button>}
          <button className={plaqueBtn} disabled={!signedIn} onClick={() => (botsOnly ? session.connect(room.id, "all") : setChoosing(!choosing))}>Spectate</button>
        </span>
      </div>
      {choosing && !botsOnly && (
        <div className="mt-2 flex flex-wrap items-center gap-1.5 p-2 text-xs dotr-subpanel">
          <span className="font-['UtopiaStd',Georgia,serif] uppercase tracking-wider dotr-label-text">Watch:</span>
          {room.mode === "2v2"
            ? teams.map((_, team) => (
              <button key={team} className={`${plaqueBtn} ${team === 0 ? "!text-rose-200" : "!text-sky-200"}`} onClick={() => session.connect(room.id, `team:${team}`)}>{TEAM_NAMES[team]}</button>
            ))
            : room.seats.filter((s) => !s.open).map((s) => (
              <button key={s.index} className={`${plaqueBtn} ${s.team === 0 ? "!text-rose-200" : "!text-sky-200"}`} onClick={() => session.connect(room.id, `seat:${s.index}`)}>{s.name}</button>
            ))}
          {admin && <button className={`${plaqueBtn} !border-fuchsia-400/60 !text-fuchsia-200`} onClick={() => session.connect(room.id, "admin")}>Everything (admin)</button>}
        </div>
      )}
    </div>
  );
}

/** The last token the server confirmed this page load (see Lobby). */
let vouched = "";

type ServerState = "checking" | "online" | "offline";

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
  checking: { text: "Checking realm…", dot: "bg-amber-400 animate-pulse" },
  online: { text: "Realm online", dot: "bg-emerald-500 shadow-[0_0_6px_#34d399]" },
  offline: { text: "Realm offline", dot: "bg-rose-500 shadow-[0_0_6px_#f43f5e]" },
};

function ServerStatus({ state }: { state: ServerState; }) {
  const { text, dot } = SERVER_LABEL[state];
  return (
    <p className="mt-1.5 flex items-center justify-center gap-2 text-xs dotr-muted-text max-lg:justify-start" role="status" aria-live="polite">
      <span className={`inline-block size-2 rotate-45 ${dot}`} aria-hidden />
      <span>{text}</span>
      {state === "offline" && <span className="opacity-70">· start with go run .</span>}
    </p>
  );
}

export default function Lobby() {
  const { token, user, deckId, mapId, setSession, setDeckId, setMapId, setRosePickerOpen } = useSessionStore();
  const activeRose = useActiveRose();
  const setBackdrop = useMenuStore((s) => s.setBackdrop);
  const status = useGameStore((s) => s.status);
  const setScreen = useMenuStore((s) => s.setScreen);
  const { notice, setNotice } = useMenuStore();
  const [decks, setDecks] = useState<DeckSummary[]>([]);
  const [botDeckList, setBotDeckList] = useState<BotDeckSummary[]>([]);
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

  useEffect(() => {
    if (!token || token === vouched) return;
    whoAmI(token)
      .then(({ token: renewed, ...fresh }) => {
        vouched = renewed ?? token;
        setSession(vouched, fresh);
      })
      .catch((e) => { if (e instanceof ApiError && e.status === 401) setSession(null, null); });
  }, [token, setSession]);

  useEffect(() => {
    let live = true;
    const stop = poll(() => listRooms().then((list) => live && setRooms(list)).catch(() => { }), POLL.rooms);
    return () => { live = false; stop(); };
  }, []);

  useEffect(() => {
    if (!token) return;
    let live = true;
    const stop = poll(() => mySeatedRooms(token).then((list) => live && setSeated(Array.isArray(list) ? list : [])).catch(() => { }), POLL.rooms);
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
        const chosen = useSessionStore.getState().deckId;
        if (chosen && !all.some((d) => d.id === chosen)) setDeckId("");
      })
      .catch((e: Error) => live && setError(e.message));
    listMaps(token).then((list) => live && setMaps(list)).catch(() => { });
    return () => { live = false; setMaps(null); };
  }, [token, setDeckId]);

  useEffect(() => {
    const deck = decks.find((d) => d.id === deckId);
    if (deck) preloadCards([deck.leaderNum, ...deck.cards].filter((n) => n >= 0));
  }, [decks, deckId]);

  const setBackdropLeader = useMenuStore((s) => s.setBackdropLeader);
  const setBackdropCards = useMenuStore((s) => s.setBackdropCards);
  useEffect(() => {
    const deck = token && catalogReady ? decks.find((d) => d.id === deckId) : undefined;
    setBackdropLeader(deck && deck.leaderNum >= 0 ? deck.leaderNum : null);
    const rituals = deck ? deckRituals(deck.cards).map((r) => r.summon.num) : [];
    setBackdropCards(deck?.cards ?? [], [...(deck?.fusions ?? []), ...rituals]);
  }, [token, catalogReady, decks, deckId, setBackdropLeader, setBackdropCards]);
  useEffect(() => () => setBackdropCards([]), [setBackdropCards]);

  useEffect(() => {
    if (!token) { setBackdrop(null); return; }
    if (!maps) return;
    const map = maps.find((m) => m.id === mapId);
    if (mapId && mapId !== GENERATE_MAP && !map) setMapId("");
    setBackdrop(map ? { size: map.size, tiles: map.tiles } : null);
  }, [token, maps, mapId, setMapId, setBackdrop]);

  useEffect(() => {
    const replay = new URLSearchParams(window.location.search).get("replay");
    if (replay) watchReplay(replay);
  }, []);

  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const room = params.get("room");
    if (token && room && status === "idle") session.connect(room, params.get("display") === "1" ? "display" : undefined);
  }, [token, status]);

  const [setup, setSetup] = useState<GameMode | null>(null);
  const [modesOpen, setModesOpen] = useState(false);
  const [startFolded, setStartFolded] = useState(false);

  const start = async (mode: "1v1" | "2v2", seats: string[], lobby = false, seatDecks?: string[], seatRoses?: string[]) => {
    if (!token) return;
    setError("");
    try {
      const room = await createRoom(token, { mode, seats, seatDecks, seatRoses, mapId: mapId || RANDOM_MAP, lobby, private: lobby });
      setSetup(null);
      session.connect(room.id, seats.includes("human") ? undefined : "all");
    } catch (e) {
      setError((e as Error).message);
    }
  };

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

  const deckLabels = useMemo(() => {
    const type = (deck: DeckSummary) => (catalogReady ? mainMonsterType(deck.cards) : undefined) ?? deck.name;
    const counts = new Map<string, number>();
    for (const deck of decks) if (deck.starter) counts.set(type(deck), (counts.get(type(deck)) ?? 0) + 1);
    return new Map(decks.map((deck) => [deck.id, !deck.starter ? deck.name
      : counts.get(type(deck))! > 1 && type(deck) !== deck.name ? `${type(deck)} · ${deck.name}` : type(deck)]));
  }, [decks, catalogReady]);

  const signedIn = !!token && !!user;
  const tab = useMenuStore((s) => s.lobbyTab);
  const [profileOpen, setProfileOpen] = useState(false);
  const showMenuDeck = useUIStore((s) => s.showMenuDeck);
  const setShowMenuDeck = useUIStore((s) => s.setShowMenuDeck);
  const showMenuBoard = useUIStore((s) => s.showMenuBoard);
  const setShowMenuBoard = useUIStore((s) => s.setShowMenuBoard);
  const shownOn = (...tabs: LobbyTab[]) => (tabs.includes(tab) ? "" : "max-lg:hidden");

  return (
    <div className={`${startFolded && tab === "start" ? "max-lg:pointer-events-none" : ""} pointer-events-auto absolute inset-0 flex flex-col gap-3 overflow-y-auto overscroll-contain p-3 pt-(--menu-top) pb-[max(0.75rem,env(safe-area-inset-bottom))] pl-[max(0.75rem,env(safe-area-inset-left))] pr-[max(0.75rem,env(safe-area-inset-right))] lg:pointer-events-none lg:flex-row lg:items-start lg:justify-between lg:overflow-hidden`}>
      {profileOpen && <ProfileModal onClose={() => setProfileOpen(false)} />}

      {/* Left War-Room Start Panel */}
      <DotrPanel as="section" crown="wide" borderPx={13} className={`${outerPanel} lg:w-[21rem] xl:w-[26.5rem] ${shownOn("start")}`}>
        <div className={`${innerScroll} ${startFolded ? "max-lg:gap-0 max-lg:py-2.5" : ""}`}>
          <header>
            <div className="flex items-center justify-between gap-2.5">
              <div className="flex min-w-0 flex-1 items-center gap-2.5 lg:justify-between">
                {signedIn ? (
                  <button
                    type="button"
                    onClick={() => setRosePickerOpen(true)}
                    title={`${ROSE_LABELS[activeRose]} · Click to change your Rose & HUD theme`}
                    aria-label={`Change Rose Allegiance (currently ${ROSE_LABELS[activeRose]})`}
                    className="shrink-0 cursor-pointer transition-transform hover:scale-105 hover:brightness-115 active:scale-95"
                  >
                    <DotrRoseCrest rose={activeRose} className={`${startFolded ? "max-lg:size-7" : "size-9"}`} />
                  </button>
                ) : (
                  <DotrRoseCrest rose="red" className={`${startFolded ? "max-lg:size-7" : "size-9"} shrink-0`} />
                )}
                <div className="min-w-0 lg:text-center">
                  <h1 className={`truncate font-['UtopiaStd',Georgia,serif] font-bold uppercase tracking-[0.07em] leading-none dotr-theme-heading ${startFolded ? "text-2xl max-lg:text-xl" : "text-2xl xl:text-[28px]"}`}>
                    Duelist City
                  </h1>
                </div>
                {signedIn ? (
                  <button
                    type="button"
                    onClick={() => setRosePickerOpen(true)}
                    title={`${ROSE_LABELS[activeRose]} · Click to change your Rose & HUD theme`}
                    aria-label={`Change Rose Allegiance (currently ${ROSE_LABELS[activeRose]})`}
                    className="shrink-0 cursor-pointer transition-transform hover:scale-105 hover:brightness-115 active:scale-95 max-lg:hidden"
                  >
                    <DotrRoseCrest rose={activeRose} className="size-9" />
                  </button>
                ) : (
                  <DotrRoseCrest rose="white" className="size-9 shrink-0 max-lg:hidden" />
                )}
              </div>

              <div className="flex shrink-0 items-center gap-2 lg:hidden">
                {signedIn && !startFolded && <AvatarButton className="lg:hidden" onClick={() => setProfileOpen(true)} />}
                <button
                  className="flex size-10 items-center justify-center dotr-plaque-btn"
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
              <div className="mt-2.5 dotr-gold-rule" />
            </div>
          </header>

          <div id="start-menu" className={`contents ${startFolded ? "max-lg:hidden" : ""}`}>
            {notice && (
              <div className="flex items-start justify-between gap-2 border border-rose-400/60 bg-rose-950/80 p-2.5 text-sm text-rose-100">
                <span>{notice}</span>
                <button className="text-white/70 hover:text-white pointer-coarse:min-h-10 pointer-coarse:px-2" aria-label="Dismiss" onClick={() => setNotice("")}>✕</button>
              </div>
            )}

            {!signedIn ? <SignIn /> : (
              <>
                {/* Signed-in Duelist & Rose Allegiance Plaque */}
                <div className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 text-sm dotr-subpanel max-lg:hidden">
                  <span className="min-w-0 truncate">
                    <b className="font-['UtopiaStd',Georgia,serif] text-base tracking-wide dotr-body-text">{user.name}</b>
                    {user.guest && <span className="text-xs dotr-muted-text"> (guest)</span>}
                    {user.admin && <span className="text-xs font-semibold text-fuchsia-400"> · admin</span>}
                  </span>
                  <span className="flex items-center gap-1.5">
                    <button
                      type="button"
                      className={`${plaqueBtn} flex items-center gap-1.5`}
                      title="Change your Rose Allegiance & HUD colors"
                      onClick={() => setRosePickerOpen(true)}
                    >
                      <DotrRoseCrest rose={activeRose} className="size-3.5" />
                      <span>{ROSE_LABELS[activeRose].split(" ")[0]}</span>
                    </button>
                    {user.admin && <button className={plaqueBtn} onClick={() => setScreen("admin")}>🛡 Admin</button>}
                    <button className={plaqueBtn} onClick={() => setSession(null, null)}>Sign out</button>
                  </span>
                </div>

                {/* Active Seated Duels (Rejoin) */}
                {seated.map((room) => (
                  <div key={room.id} className="flex items-center justify-between gap-2 border border-amber-300/70 p-2.5 text-sm text-white dotr-theme-bevel">
                    <span className="min-w-0">
                      <b className="font-['UtopiaStd',Georgia,serif] uppercase tracking-wider text-amber-200 dotr-text-shadow">Duel in Progress</b>
                      <span className="block truncate text-[11px] text-white/80">
                        {room.id} · {room.mode} · {room.seats.filter((s) => s.userId !== user.id).map((s) => s.name || s.kind).join(", ")}
                      </span>
                    </span>
                    <DotrStoneButton tone="gold" compact onClick={() => session.connect(room.id)}>
                      <span className="block px-1 text-xs font-bold uppercase dotr-stone-label">Rejoin</span>
                    </DotrStoneButton>
                  </div>
                ))}

                {/* War-Table Deck, Map & Board Preview Toggles */}
                <div className="flex flex-col gap-2.5 p-3 dotr-subpanel">
                  <div className="grid grid-cols-2 gap-2.5">
                    <label className="min-w-0 text-xs">
                      <span className={fieldLabel}>
                        <img src={iconDeckUrl} alt="" aria-hidden className="size-3.5 object-contain" draggable={false} />
                        Deck
                      </span>
                      <select className={`${field} truncate`} value={deckId} onChange={(e) => setDeckId(e.target.value)}
                        title={decks.find((d) => d.id === deckId)?.name ?? "Random starter deck"}>
                        <option value="">Random</option>
                        {decks.map((deck) => <option key={deck.id} value={deck.id} title={`${deck.name} (cost ${deck.deckCost})`}>{deckLabels.get(deck.id)}</option>)}
                      </select>
                    </label>
                    <label className="min-w-0 text-xs">
                      <span className={fieldLabel}>
                        <img src={iconStarsUrl} alt="" aria-hidden className="size-3.5 object-contain" draggable={false} />
                        Map
                      </span>
                      <select className={`${field} truncate`} value={mapId} onChange={(e) => setMapId(e.target.value)}>
                        <MapOptions maps={maps} />
                      </select>
                    </label>
                  </div>

                  <div className="grid grid-cols-2 gap-2 border-t pt-2 dotr-divider">
                    <label className={`flex items-center gap-2 text-xs dotr-label-text pointer-coarse:min-h-10 ${deckId ? "cursor-pointer hover:opacity-85" : "opacity-40"}`}>
                      <input type="checkbox" className="size-4 accent-amber-500" checked={showMenuDeck} disabled={!deckId}
                        onChange={(e) => setShowMenuDeck(e.target.checked)} />
                      Show deck
                    </label>
                    <label className="flex cursor-pointer items-center gap-2 text-xs dotr-label-text hover:opacity-85 pointer-coarse:min-h-10">
                      <input type="checkbox" className="size-4 accent-amber-500" checked={showMenuBoard}
                        onChange={(e) => setShowMenuBoard(e.target.checked)} />
                      Show field
                    </label>
                  </div>
                </div>

                {/* Iconic PS2 DotR 4-Color Crenellated Castle-Stone Menu Banners */}
                <div className="flex flex-col gap-2.5">
                  {/* 1. Slate-Blue Castle Stone Banner (Quick Duel) */}
                  <DotrStoneButton
                    data-nav-default
                    tone="blue"
                    className="w-full py-2 text-center"
                    onClick={() => start("1v1", ["human", "bot:balanced"])}
                  >
                    <span className="block text-xl font-bold uppercase leading-tight sm:text-[22px] dotr-stone-label">
                      Quick Duel
                    </span>
                    <span className="mt-0.5 block text-[11px] text-sky-50 dotr-stone-sub">
                      1v1 against a rules Clanker · balanced
                    </span>
                  </DotrStoneButton>

                  {/* 2. Crimson-Rose Castle Stone Banner (Clanker Duel / Game Modes Accordion) */}
                  <div>
                    <DotrStoneButton
                      tone="crimson"
                      aria-expanded={modesOpen}
                      aria-controls="game-modes"
                      className="flex w-full items-center justify-between gap-2 py-1.5 text-left"
                      onClick={() => setModesOpen((open) => !open)}
                    >
                      <span className="min-w-0 flex-1 pl-4 text-center">
                        <span className="block text-lg font-bold uppercase leading-tight sm:text-xl dotr-stone-label">
                          Clanker Duel
                        </span>
                        <span className="block text-[11px] text-rose-50 dotr-stone-sub">
                          Game modes · 1v1 &amp; 2v2 Clanker battles
                        </span>
                      </span>
                      <span aria-hidden className={`shrink-0 text-sm text-amber-200 drop-shadow-[0_1px_2px_#000] transition-transform duration-200 ${modesOpen ? "rotate-180" : ""}`}>
                        ▾
                      </span>
                    </DotrStoneButton>

                    {/* Grid rows animate height from 0 to content */}
                    <div className={`grid transition-[grid-template-rows] duration-200 ease-out ${modesOpen ? "grid-rows-[1fr]" : "grid-rows-[0fr]"}`}>
                      <div id="game-modes" className="min-h-0 overflow-hidden" inert={!modesOpen}>
                        <div className="mt-1.5 flex flex-col gap-2 p-2.5 dotr-subpanel">
                          <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-1">
                            {MODES.map((mode) => (
                              <DotrStoneButton
                                key={mode.label}
                                tone="gold"
                                compact
                                onClick={() => setSetup(mode)}
                                className="group flex items-center gap-2 text-left"
                              >
                                <span className="min-w-0 flex-1">
                                  <span className="block text-sm font-bold uppercase leading-tight text-white dotr-stone-label">
                                    {mode.label}
                                  </span>
                                  <span className="block text-[11px] text-amber-50 dotr-stone-sub">
                                    {mode.note}
                                  </span>
                                </span>
                                <span aria-hidden className="shrink-0 text-base font-bold text-amber-100 drop-shadow-[0_1px_2px_#000] transition-transform group-hover:translate-x-0.5">
                                  ▸
                                </span>
                              </DotrStoneButton>
                            ))}
                          </div>
                        </div>
                      </div>
                    </div>
                  </div>

                  {/* 3. Emerald-Sage Castle Stone Banner (Open a Lobby) */}
                  <DotrStoneButton
                    tone="green"
                    className="w-full py-1.5 text-center"
                    onClick={() => start("1v1", ["human", "human"], true)}
                  >
                    <span className="block text-lg font-bold uppercase leading-tight sm:text-xl dotr-stone-label">
                      Open a Lobby
                    </span>
                    <span className="block text-[11px] text-emerald-50 dotr-stone-sub">
                      Invite friends, pick teams &amp; Clankers · 1v1 or 2v2
                    </span>
                  </DotrStoneButton>
                </div>

                {/* 4. Room Join by Name + Golden-Ochre Castle Stone Join Button */}
                <div className="flex items-stretch gap-2 p-2 dotr-subpanel">
                  <input
                    className={`${field} flex-1`}
                    placeholder="Room name to join or create"
                    value={joinId}
                    onChange={(e) => setJoinId(e.target.value.replace(/[^A-Za-z0-9_-]/g, ""))}
                  />
                  <DotrStoneButton tone="gold" compact disabled={!joinId} onClick={() => session.connect(joinId)}>
                    <span className="block px-1.5 text-sm font-bold uppercase dotr-stone-label">Join</span>
                  </DotrStoneButton>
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
                    onStart={(seats, seatDecks, seatRoses) => start(setup.mode, seats, false, seatDecks, seatRoses)}
                    onCancel={() => { setSetup(null); setError(""); }}
                  />
                )}

                {user.admin && (
                  <button
                    onClick={openSandbox}
                    className="border border-fuchsia-400/50 bg-fuchsia-950/75 p-2.5 text-left text-white transition-colors hover:border-fuchsia-300 hover:bg-fuchsia-900/80 pointer-coarse:min-h-11"
                  >
                    <span className="block font-['UtopiaStd',Georgia,serif] text-sm font-bold uppercase tracking-wider text-fuchsia-200 dotr-text-shadow">
                      🧪 Sandbox Table
                    </span>
                    <span className="text-[11px] text-fuchsia-100/75">
                      admin only: play both sides, any card, free summons, no clock
                    </span>
                  </button>
                )}

                {error && <p className="border border-rose-400/50 bg-rose-950/80 px-2.5 py-1.5 text-sm text-rose-100">{error}</p>}
              </>
            )}
          </div>
        </div>
      </DotrPanel>

      {/* Right War-Room Live Battles, Replays & Friends Panel */}
      <DotrPanel as="section" crown="arch" borderPx={13} className={`${outerPanel} lg:w-[21rem] xl:w-[26.5rem] ${shownOn("live", "friends")}`}>
        <div className={innerScroll}>
          <div className={shownOn("live")}>
            <div className="flex items-center justify-between gap-2">
              <p className="font-['UtopiaStd',Georgia,serif] text-lg font-bold uppercase tracking-[0.07em] dotr-theme-heading">
                Games Being Played
              </p>
              <span className="font-['UtopiaStd',Georgia,serif] text-xs font-bold dotr-muted-text">
                {rooms.length}
              </span>
            </div>
            <div className="my-2 dotr-gold-rule" />
            {rooms.length === 0 && <p className="text-sm dotr-muted-text">No public games right now. Start one!</p>}
            {!signedIn && rooms.length > 0 && <p className="mb-1 text-xs dotr-muted-text">Sign in to join or watch.</p>}
            {rooms.map((room) => <GameRow key={room.id} room={room} signedIn={signedIn} admin={!!user?.admin} />)}

            <p className="mt-5 font-['UtopiaStd',Georgia,serif] text-lg font-bold uppercase tracking-[0.07em] dotr-theme-heading">
              Recent Duels
            </p>
            <div className="my-2 dotr-gold-rule" />
            <ReplayList />
          </div>

          <div className={shownOn("friends")}>
            {signedIn ? <Friends inRoom={false} /> : <p className="text-sm dotr-muted-text lg:hidden">Sign in to add friends and invite them to a duel.</p>}
          </div>
        </div>
      </DotrPanel>
    </div>
  );
}

const TEAM_NAMES = ["Red Rose", "White Rose"];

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
  const activeRose = useActiveRose();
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
    setDeckId(id);
    session.lobby({ t: "deck", deckId: id });
  };
  const chooseMap = (choice: string) => {
    setMapId(choice);
    session.lobby({ t: "map", map: choice || RANDOM_MAP });
  };
  const mapChoice = room?.mapChoice === RANDOM_MAP ? "" : room?.mapChoice || GENERATE_MAP;

  const lastError = [...log].reverse().find((entry) => entry.tone === "bad");
  const display = useGameStore((s) => s.display);
  const host = !!room && room.hostId === userId;
  const ready = !!room && room.seats.every((s) => !s.open);
  const link = room ? `${window.location.origin}/?room=${room.id}` : "";

  return (
    <div className="absolute inset-0 z-40 overflow-y-auto overscroll-contain bg-black/50 px-3 pt-[env(safe-area-inset-top)] pb-[env(safe-area-inset-bottom)]">
      {/* The room on the left, everyone in it beside it (below it on phones). */}
      <div className="mx-auto my-5 flex max-w-2xl flex-col items-stretch gap-4 sm:my-10 lg:max-w-[64rem] lg:flex-row lg:items-start">
        <DotrPanel crown="wide" borderPx={14} className="flex min-w-0 flex-1 flex-col gap-4 px-5 py-6 text-sm">
          {!room ? (
            <p className="font-['UtopiaStd',Georgia,serif] text-base dotr-body-text">
              {status === "closed" ? "Could not join the room." : "Connecting…"}
            </p>
          ) : (
            <>
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <p className="font-['UtopiaStd',Georgia,serif] text-2xl font-bold uppercase tracking-[0.06em] dotr-theme-heading">
                    {display ? "Arena" : "Lobby"} {room.id}
                  </p>
                  <p className="text-xs dotr-muted-text">
                    {room.mapName} map · {room.size}×{room.size}
                  </p>
                </div>
                {room.lobby && (
                  <span className="flex gap-1.5">
                    {(["1v1", "2v2"] as const).map((mode) => (
                      <button
                        key={mode}
                        disabled={!host}
                        onClick={() => session.lobby({ t: "mode", mode })}
                        className={`px-3.5 py-1.5 font-['UtopiaStd',Georgia,serif] text-sm font-bold uppercase tracking-wider pointer-coarse:min-h-11 disabled:cursor-default ${
                          room.mode === mode
                            ? "dotr-theme-bevel border border-amber-300 text-amber-100 dotr-text-shadow"
                            : "dotr-plaque-btn opacity-75"
                        }`}
                      >
                        {mode}
                      </button>
                    ))}
                  </span>
                )}
              </div>
              <div className="dotr-gold-rule" />

              {room.lobby && !display && (
                <div className="grid grid-cols-2 gap-2.5 p-3 dotr-subpanel">
                  <label className="min-w-0 text-xs">
                    <span className={fieldLabel}>
                      <img src={iconDeckUrl} alt="" aria-hidden className="size-3.5 object-contain" draggable={false} />
                      Your Deck
                    </span>
                    <select className={`${field} truncate`} value={deckId} onChange={(e) => chooseDeck(e.target.value)}
                      title={decks.find((d) => d.id === deckId)?.name ?? "Random starter deck"}>
                      <option value="">Random</option>
                      {decks.map((deck) => <option key={deck.id} value={deck.id} title={`Cost ${deck.deckCost}`}>{deck.name}</option>)}
                    </select>
                  </label>
                  <label className="min-w-0 text-xs">
                    <span className={fieldLabel}>
                      <img src={iconStarsUrl} alt="" aria-hidden className="size-3.5 object-contain" draggable={false} />
                      Map{!host && " (host)"}
                    </span>
                    <select className={`${field} truncate`} value={mapChoice} disabled={!host} onChange={(e) => chooseMap(e.target.value)}>
                      <MapOptions maps={maps} />
                    </select>
                  </label>
                </div>
              )}

              {display && <DisplayLobby />}
              {!display && room.display && seat >= 0 && (
                <p className="border border-amber-400/50 bg-amber-950/75 px-3 py-2 text-amber-100">
                  🖥 An arena display is showing the board. When the duel starts this phone becomes your controller and holds your hand.
                </p>
              )}

              <div className="grid gap-3 sm:grid-cols-2">
                {[0, 1].map((team) => {
                  const teamSeats = room.seats.filter((s) => s.team === team);
                  const mySide = seat >= 0 && teamSeats.some((s) => s.index === seat);
                  const teamRose = mySide ? activeRose : team === 0 ? "red" : "white";
                  return (
                    <div
                      key={team}
                      className={`border border-amber-400/55 p-3 text-white ${
                        teamRose === "green"
                          ? "bg-[linear-gradient(180deg,#08353a_0%,#145257_52%,#072b2f_100%)]"
                          : team === 0
                            ? "dotr-crimson-surface"
                            : "dotr-teal-surface"
                      }`}
                    >
                      <div className="mb-2.5 flex items-center gap-2.5">
                        <DotrRoseCrest rose={teamRose} className="size-8" />
                        <div>
                          <p className={`font-['UtopiaStd',Georgia,serif] text-base font-bold uppercase tracking-wider dotr-text-shadow ${
                            teamRose === "green" ? "text-emerald-100" : team === 0 ? "text-rose-200" : "text-sky-100"
                          }`}>
                            Team {mySide ? ROSE_LABELS[activeRose] : TEAM_NAMES[team]}
                          </p>
                          <p className="text-[10px] uppercase tracking-wider text-amber-200/70">
                            {teamRose === "green" ? "Order of the Emerald" : teamRose === "white" ? "House of York" : "House of Lancaster"}
                          </p>
                        </div>
                      </div>
                      {teamSeats.map((s) => (
                        <div key={s.index} className="flex min-h-10 flex-wrap items-center justify-between gap-2 border-t border-amber-300/25 py-2">
                          <span className="flex items-center gap-2">
                            {!s.open && s.rose && <DotrRoseCrest rose={s.rose} className="size-6" />}
                            <span>
                            {s.open ? <span className="italic text-amber-100/50">open seat</span> : <b className="text-amber-50">{s.name}</b>}
                            {s.userId === room.hostId && s.kind === "human" && !s.open && <span className="text-amber-300"> ★</span>}
                            {s.index === seat && <span className="text-amber-200/80"> (you)</span>}
                            <span className="block text-[10px] text-amber-100/60">{EDGES[s.index]} edge{s.deckName && ` · ${s.deckName}`}{s.kind === "bot" && " · Clanker"}</span>
                            </span>
                          </span>
                          {room.lobby && host && s.kind === "bot" && (
                            <DotrRosePicker value={s.rose ?? ""} onChange={(rose) => session.lobby({ t: "rose", seat: s.index, rose })} />
                          )}
                          {room.lobby && (
                            <span className="flex gap-1">
                              {s.open && s.index !== seat && !display && <button className={plaqueBtn} onClick={() => session.lobby({ t: "sit", seat: s.index })}>Sit here</button>}
                              {host && s.open && <button className={plaqueBtn} onClick={() => session.lobby({ t: "seat", seat: s.index, kind: admin && botStyle ? `bot:${botStyle}` : "bot" })}>+ Clanker</button>}
                              {host && s.kind === "bot" && <button className={plaqueBtn} onClick={() => session.lobby({ t: "seat", seat: s.index, kind: "human" })}>Remove</button>}
                              {s.index === seat && <button className={plaqueBtn} onClick={() => session.lobby({ t: "stand" })}>Stand up</button>}
                            </span>
                          )}
                        </div>
                      ))}
                    </div>
                  );
                })}
              </div>

              {room.lobby && (
                <p className="text-xs dotr-muted-text">
                  {display ? "Players pick a team by taking a seat from their phone. " : "Pick a team by taking a seat on it. "}
                  {seat < 0 && !display && "You are watching; take an open seat to play. "}
                  {room.spectators > 0 && `${room.spectators} watching. `}
                  {host ? "You are the host (★): start when every seat is filled." : "Waiting for the host (★) to start."}
                </p>
              )}

              <div className="flex flex-wrap items-center gap-2 p-2.5 dotr-subpanel">
                <BecomeDisplayButton />
                <button className={plaqueBtn} onClick={() => shareInvite(link, room.id)}>{canShare ? "Share invite" : "Copy invite link"}</button>
                <span className="break-all text-xs dotr-muted-text">{link}</span>
              </div>
              {lastError && <p className="border border-rose-400/50 bg-rose-950/80 px-2.5 py-1.5 text-rose-100">{lastError.text}</p>}

              {room.lobby && <Friends inRoom />}

              <div className="dotr-gold-rule" />
              <div className="flex items-center gap-3 pt-1">
                {room.lobby && host && !display && (
                  <DotrStoneButton data-nav-default tone="gold" disabled={!ready} onClick={() => session.lobby({ t: "start" })}>
                    <span className="block px-2 text-base font-bold uppercase dotr-stone-label">Start Duel</span>
                  </DotrStoneButton>
                )}
                <DotrStoneButton tone="crimson" compact className="ml-auto" onClick={onLeave}>
                  <span className="block px-2 text-sm font-bold uppercase dotr-stone-label">Leave</span>
                </DotrStoneButton>
              </div>
            </>
          )}
          {!room && (
            <DotrStoneButton tone="crimson" compact className="ml-auto w-fit" onClick={onLeave}>
              <span className="block px-2 text-sm font-bold uppercase dotr-stone-label">Leave</span>
            </DotrStoneButton>
          )}
        </DotrPanel>
        {room && <RoomPeople room={room} models={models} llm={llm} defaultModel={model?.id} />}
      </div>
    </div>
  );
}
