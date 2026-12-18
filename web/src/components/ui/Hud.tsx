import { useEffect, useRef, useState } from "react";
import { selectCanPause, selectPerspective, useGameStore } from "@/stores/gameStore";
import { useStageStore } from "@/stores/stageStore";
import { session } from "@/net/session";
import { useReplaying } from "@/net/replay";
import { useUIStore } from "@/stores/uiStore";
import { reportInset, watchBox } from "@/stores/hudInsets";
import { useSessionStore } from "@/stores/sessionStore";
import { ROSE_EMBLEM, roseOf } from "@/game/rose";
import MusicToggle, { type MusicToggleAudioProps } from "@/components/ui/MusicToggle";
import { SEAT_COLORS } from "@/const";
import { canWatchFrom, inspectLeader, pointGraveyard, watchFrom } from "@/game/interaction";
import { cardArt, catalogCard } from "@/game/catalog";
import { OrnateGoldFrame, SwordDuelistFrame } from "./DotrKit";
import {
  iconDeckUrl,
  iconGraveUrl,
  iconMonstersUrl,
  iconSpellsUrl,
  iconStarsUrl,
  labelLpUrl,
  portraitFrameUrl,
  turnEarLeftUrl,
  turnEarRightUrl,
} from "./dotrAssets";

export function Countdown({ deadline }: { deadline: number; }) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!deadline) return;
    let timer: ReturnType<typeof setTimeout>;
    const tick = () => {
      const t = Date.now();
      setNow(t);
      const left = deadline - t;
      if (left > 0) timer = setTimeout(tick, (left % 1000 || 1000) + 15);
    };
    tick();
    return () => clearTimeout(timer);
  }, [deadline]);
  if (!deadline) return null;
  const seconds = Math.max(0, Math.ceil((deadline - now) / 1000));
  return <span className={`tabular-nums font-bold ${seconds <= 10 ? "text-red-400" : "text-amber-100/85"}`}>{seconds}s</span>;
}

const reducedMotion = () => typeof window !== "undefined" && window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;

/**
 * Life points as shown: when they change, the number runs quickly to the new
 * total instead of jumping, and each loss is listed so it can float over it.
 */
function useLifePoints(lp: number) {
  const [shown, setShown] = useState(lp);
  const [hits, setHits] = useState<{ id: number; amount: number; }[]>([]);
  const shownRef = useRef(lp);
  const target = useRef(lp);
  const nextId = useRef(0);

  useEffect(() => {
    const from = shownRef.current;
    const lost = target.current - lp;
    target.current = lp;
    if (lost > 0) setHits((h) => [...h, { id: nextId.current++, amount: lost }]);
    if (from === lp) return;
    const set = (value: number) => { shownRef.current = value; setShown(value); };
    if (reducedMotion()) { set(lp); return; }

    const duration = Math.min(900, 350 + Math.abs(lp - from) / 4);
    const start = performance.now();
    let frame = requestAnimationFrame(function step(now) {
      const t = Math.min(1, (now - start) / duration);
      set(Math.round(from + (lp - from) * (1 - (1 - t) ** 3)));
      if (t < 1) frame = requestAnimationFrame(step);
    });
    return () => cancelAnimationFrame(frame);
  }, [lp]);

  const done = (id: number) => setHits((h) => h.filter((x) => x.id !== id));
  return { shown, hits, done, counting: shown !== lp };
}

/** Home team sits on the right (PLAYER, slate-teal), opponent team on the left (ENEMY, crimson), matching PS2 Duelists of the Roses. */
const selectHomeTeam = (s: ReturnType<typeof useGameStore.getState>) =>
  s.view?.seats[s.seat >= 0 ? s.seat : 0]?.team;

type SeatView = NonNullable<ReturnType<typeof useGameStore.getState>["view"]>["seats"][number];

/** Renders a 2-column spaced stat value ("? ?", "3 5", " 1", " 0") matching the PS2 DotR counter grid. */
function StatValue({ value }: { value: number | "??"; }) {
  const [c1, c2] = value === "??"
    ? ["?", "?"]
    : value >= 10
      ? [String(Math.floor(value / 10) % 10), String(value % 10)]
      : ["", String(Math.max(0, value))];

  return (
    <span className={`inline-flex items-center font-sans text-[12px] font-extrabold leading-none sm:text-[16px] lg:text-[19px] dotr-hud-stat-text`}>
      <span className="inline-block w-2.5 text-center sm:w-3.5 lg:w-4">{c1}</span>
      <span className="inline-block w-2.5 text-center sm:w-3.5 lg:w-4">{c2}</span>
    </span>
  );
}

/**
 * A team's panels: stacked on phones, side by side from sm up (2v2), shrunk
 * together (CSS zoom) to fit the width this side has, so they never run into
 * the music control and turn counter in the middle.
 */
function SeatRow({ seats, side }: { seats: SeatView[]; side: "left" | "right"; }) {
  const outer = useRef<HTMLDivElement>(null);
  const inner = useRef<HTMLDivElement>(null);
  const [zoom, setZoom] = useState(1);
  useEffect(() => {
    const fit = () => {
      const o = outer.current, i = inner.current;
      if (!o || !i) return;
      // The row's visual width is its natural width times the zoom it has now.
      const current = Number(i.style.zoom) || 1;
      const natural = i.getBoundingClientRect().width / current;
      if (!natural) return;
      const next = Math.min(1, o.clientWidth / natural);
      if (Math.abs(next - current) > 0.005) setZoom(next);
    };
    fit();
    const ro = new ResizeObserver(fit);
    if (outer.current) ro.observe(outer.current);
    return () => ro.disconnect();
  }, [seats.length]);

  return (
    <div ref={outer} className={`flex w-full min-w-0 ${side === "right" ? "justify-end" : "justify-start"}`}>
      <div ref={inner} className={`flex w-max shrink-0 flex-col gap-6 sm:flex-row sm:items-start sm:gap-12 ${side === "right" ? "items-end" : "items-start"}`} style={{ zoom }}>
        {seats.map((s) => <SeatPanel key={s.index} s={s} side={side} />)}
      </div>
    </div>
  );
}

/** One duelist's ornate sword-framed status box with player name under the leader portrait and graveyard in the stats grid. */
function SeatPanel({ s, side }: { s: SeatView; side: "left" | "right"; }) {
  const view = useGameStore((st) => st.view)!;
  const room = useGameStore((st) => st.room)!;
  const seat = useGameStore((st) => st.seat);
  const perspective = useGameStore(selectPerspective);
  const homeTeam = useGameStore(selectHomeTeam);
  const info = room.seats[s.index];
  const active = view.turn === s.index && view.phase === "playing";
  const friendly = s.team === homeTeam;
  const mine = s.index === seat;
  const lpOverride = useStageStore((st) => st.lpOverrides?.[s.index]);
  const life = useLifePoints(lpOverride ?? s.lp);
  const leader = s.leaderNum >= 0 ? catalogCard(s.leaderNum) : undefined;

  useGameStore((st) => st.watch);
  const switchable = canWatchFrom(s.index);
  const name = info?.name || `Seat ${s.index + 1}`;
  const offlineHuman = info?.kind === "human" && !info.connected;

  // Count field monsters vs spells/traps; if an opponent has unscouted face-down cards, exact split is unknown ("??").
  let monsters = 0;
  let spells = 0;
  let unknownHidden = 0;
  for (const c of view.cards) {
    if (c.owner !== s.index) continue;
    if (c.hidden && !c.class) {
      unknownHidden++;
    } else {
      const kind = c.class ?? catalogCard(c.num)?.kind;
      if (kind === "monster") monsters++;
      else spells++;
    }
  }
  const hideEnemyCounters = !friendly && !view.reveal && seat >= 0;
  const starsShown: number | "??" = hideEnemyCounters ? "??" : s.stars;
  const monstersShown: number | "??" = unknownHidden > 0 ? "??" : monsters;
  const spellsShown: number | "??" = unknownHidden > 0 ? "??" : spells;

  // Each panel wears its seat's rose in this duel (its player's, or the one
  // picked for a computer player), whatever rose the viewer pledged to.
  const seatRose = roseOf(room, view, s.index);
  const variant = friendly ? "player" : "enemy";
  const crestOverride: "enemy" | "player" = seatRose === "red" ? "enemy" : "player";
  const portraitOnLeft = side === "right";
  const lpDigits = String(Math.max(0, life.shown)).padStart(4, " ");
  const fullNameLabel = `${name}${mine ? " (you)" : ""}${seat < 0 && s.index === perspective ? " (watching)" : ""}${offlineHuman ? " · offline" : ""}`;

  return (
    // display: contents, so the rose's colours (CSS variables) reach the panel without changing the layout.
    <div data-rose={seatRose} className="contents">
    <SwordDuelistFrame
      variant={variant}
      surfaceClass="dotr-theme-surface"
      crestOverride={crestOverride}
      active={active}
      alive={s.alive}
      onClick={switchable ? (e) => { if (!(e.target as HTMLElement).closest("button")) watchFrom(s.index); } : undefined}
      role={switchable ? "button" : undefined}
      tabIndex={switchable ? 0 : undefined}
      onKeyDown={switchable ? (e) => { if (e.target === e.currentTarget && (e.key === "Enter" || e.key === " ")) { e.preventDefault(); watchFrom(s.index); } } : undefined}
      title={switchable ? `Watch from ${name}'s side` : undefined}
      ariaLabel={switchable ? `Watch from ${name}'s side` : undefined}
      className={`w-[12.25rem] sm:w-[19rem] lg:w-[23.75rem] xl:w-[25.75rem] ${switchable ? "cursor-pointer hover:brightness-110" : ""}`}
    >
      <div className={`flex w-full items-stretch gap-1.5 sm:gap-2.5 lg:gap-3.5 ${portraitOnLeft ? "flex-row-reverse" : "flex-row"}`}>
        {/* Stats block: Beveled LP plaque on top, 3x2 counter grid below (Stars, Deck, Graveyard / Monsters, Spells) */}
        <div className="flex min-w-0 flex-1 flex-col justify-between">
          <div className={`relative flex items-center justify-between px-1.5 py-0.5 sm:px-2.5 sm:py-1 lg:px-3.5 lg:py-1 dotr-theme-bevel`}>
            <img
              src={labelLpUrl}
              alt="LP"
              draggable={false}
              className="h-3.5 w-auto shrink-0 select-none drop-shadow-[1px_1px_0_#000] sm:h-[18px] lg:h-[21px]"
            />
            <span
              className={`relative flex items-center font-sans text-[15px] font-extrabold leading-none tabular-nums dotr-text-shadow sm:text-[22px] lg:text-[26px] ${
                life.counting && life.shown > s.lp ? "text-red-400" : "text-white"
              }`}
            >
              {lpDigits.split("").map((ch, idx) => (
                <span key={idx} className="inline-block w-3 text-center sm:w-[1.15rem] lg:w-[1.35rem]">
                  {ch === " " ? "" : ch}
                </span>
              ))}
              {life.hits.map((h) => (
                <span
                  key={h.id}
                  onAnimationEnd={() => life.done(h.id)}
                  className="lp-hit pointer-events-none absolute right-0 top-full z-40 font-black text-red-500 [text-shadow:0_0_6px_rgba(0,0,0,0.95),0_1px_0_#000] text-base sm:text-lg"
                >
                  -{h.amount}
                </span>
              ))}
            </span>
          </div>

          {/* 3x2 Stats Grid: Row 1 = Stars, Deck, Graveyard; Row 2 = Monsters, Spells/Traps */}
          <div className="grid grid-cols-3 gap-x-1 gap-y-0.5 px-0.5 pt-0.5 sm:gap-x-2.5 sm:pt-1 lg:gap-x-4 lg:gap-y-1">
            <div
              className="flex items-center gap-0.5 sm:gap-1.5 lg:gap-2"
              title={`Summoning stars: ${s.stars} / ${view.maxStars}`}
            >
              <img src={iconStarsUrl} alt="Stars" draggable={false} className="size-3.5 shrink-0 sm:size-[19px] lg:size-[22px]" />
              <StatValue value={starsShown} />
            </div>
            <div
              className="flex items-center gap-0.5 sm:gap-1.5 lg:gap-2"
              title={`Cards remaining in deck: ${s.deckCount}`}
            >
              <img src={iconDeckUrl} alt="Deck" draggable={false} className="size-3.5 shrink-0 sm:size-[19px] lg:size-[22px]" />
              <StatValue value={s.deckCount} />
            </div>
            <button
              type="button"
              onClick={() => pointGraveyard(s.index)}
              className="flex cursor-pointer items-center gap-0.5 hover:brightness-125 sm:gap-1.5 lg:gap-2"
              title={`Graveyard: ${s.graveyard.length} card(s) · Tap to inspect ${name}'s graveyard`}
              aria-label={`Open ${name}'s graveyard (${s.graveyard.length})`}
            >
              <img src={iconGraveUrl} alt="Graveyard" draggable={false} className="size-3.5 shrink-0 sm:size-[19px] lg:size-[22px]" />
              <StatValue value={s.graveyard.length} />
            </button>

            <div
              className="flex items-center gap-0.5 sm:gap-1.5 lg:gap-2"
              title={`Monsters on field: ${monstersShown === "??" ? "unknown (face-down)" : monsters}`}
            >
              <img src={iconMonstersUrl} alt="Monsters" draggable={false} className="size-3.5 shrink-0 sm:size-[19px] lg:size-[22px]" />
              <StatValue value={monstersShown} />
            </div>
            <div
              className="flex items-center gap-0.5 sm:gap-1.5 lg:gap-2"
              title={`Spells & traps on field: ${spellsShown === "??" ? "unknown (face-down)" : spells}`}
            >
              <img src={iconSpellsUrl} alt="Spells/Traps" draggable={false} className="size-3.5 shrink-0 sm:size-[19px] lg:size-[22px]" />
              <StatValue value={spellsShown} />
            </div>
          </div>
        </div>

        {/* Deck Leader Portrait + Gold-Framed Player Name Plaque directly underneath */}
        <div
          className={`flex w-[48px] shrink-0 flex-col items-stretch justify-between transition-[filter] duration-200 sm:w-[62px] lg:w-[72px] ${
            active ? "brightness-105" : "brightness-[0.6]"
          }`}
        >
          <button
            type="button"
            onClick={() => leader && inspectLeader(s.index)}
            className="relative aspect-square w-full overflow-hidden bg-black/90 hover:brightness-115"
            title={
              leader
                ? `Deck leader: ${leader.name} (Rank ${s.rank ?? 1}) · ${fullNameLabel}`
                : fullNameLabel
            }
            aria-label={leader ? `Deck leader: ${leader.name}` : `${name}'s emblem`}
          >
            <img
              src={leader ? cardArt(s.leaderNum).art : ROSE_EMBLEM[seatRose]}
              alt=""
              draggable={false}
              className="size-full object-cover"
            />
            <img
              src={portraitFrameUrl}
              alt=""
              aria-hidden
              draggable={false}
              className="pointer-events-none absolute inset-0 size-full select-none"
            />
            {(s.rank ?? 1) > 1 && (
              <span className="pointer-events-none absolute bottom-0.5 right-0.5 bg-black/85 px-1 text-[8px] font-bold leading-tight text-amber-300 ring-1 ring-amber-500/60">
                R{s.rank}
              </span>
            )}
          </button>

          {/* Gold-beveled Player Nameplate directly under the Deck Leader portrait */}
          <div
            title={fullNameLabel}
            className={`flex h-[15px] w-full items-center justify-center gap-1 overflow-hidden border border-[#d4af52] px-1 shadow-[inset_0_1px_0_rgba(255,235,170,0.4),0_1px_2px_rgba(0,0,0,0.85)] sm:h-[18px] lg:h-[20px] ${
              "dotr-player-nameplate"
            }`}
          >
            <span
              className="inline-block size-1.5 shrink-0 rounded-full ring-1 ring-black/80"
              style={{ backgroundColor: offlineHuman ? "#f87171" : SEAT_COLORS[s.index] }}
              aria-hidden
            />
            <span className="truncate font-serif text-[9px] font-bold tracking-tight sm:text-[10px] lg:text-[11px]">
              {name}
            </span>
          </div>
        </div>
      </div>
    </SwordDuelistFrame>
    </div>
  );
}

/**
 * Top of the screen during a duel:
 * - Left: Enemy sword-framed panel(s) with Ruby Cross Eye Crest
 * - Center: Ornate gold filigree [ 9 9 ] remaining-turns counter
 * - Right: Player sword-framed panel(s) with Teal Medallion Eye Crest
 */
/** Reports where the seat panels' row ends, for the camera's fit (see useHudInsets). */
let stopHudTop: (() => void) | null = null;
function trackHudTop(el: HTMLDivElement | null) {
  stopHudTop?.();
  stopHudTop = el ? watchBox(el, (r) => reportInset("top", r.bottom)) : null;
}

export default function Hud({ audio }: { audio?: MusicToggleAudioProps; } = {}) {
  const view = useGameStore((s) => s.view);
  const room = useGameStore((s) => s.room);
  const seat = useGameStore((s) => s.seat);
  const deadline = useGameStore((s) => s.deadline);
  const latency = useGameStore((s) => s.latency);
  const status = useGameStore((s) => s.status);
  const homeTeam = useGameStore(selectHomeTeam);
  const user = useSessionStore((s) => s.user);
  const replaying = useReplaying();
  const canPause = useGameStore((s) => selectCanPause(s, user)) && !replaying;
  if (!view || !room) return null;

  const canEnd =
    !replaying &&
    seat < 0 &&
    room.seats.every((s) => s.kind === "bot") &&
    !!user &&
    (room.hostId === user.id || !!user.admin);

  // Authentic DotR placement: ENEMY on the top-left, PLAYER (home team) on the top-right.
  const teams = new Set(view.seats.map((s) => s.team));
  const half = Math.ceil(view.seats.length / 2);
  const [enemySide, playerSide] =
    teams.size === 2 && homeTeam !== undefined
      ? [view.seats.filter((s) => s.team !== homeTeam), view.seats.filter((s) => s.team === homeTeam)]
      : [view.seats.slice(half), view.seats.slice(0, half)];

  const offline = !replaying && (status === "closed" || status === "reconnecting");
  const round = view.round ?? view.turnCount;
  const turnsShown =
    view.maxRounds && view.maxRounds > 0
      ? Math.max(0, view.maxRounds - round)
      : round;
  const turnChars = String(Math.min(99, Math.max(0, turnsShown))).padStart(2, "0").split("");

  const pausable = canPause && view.phase === "playing";
  const paused = pausable && room.paused;

  const turnCounterBody = (
    <div className="relative flex items-center justify-center">
      <img
        src={turnEarLeftUrl}
        alt=""
        aria-hidden
        draggable={false}
        className="pointer-events-none -mr-1 h-7 w-auto select-none drop-shadow-[0_2px_3px_#000] sm:h-9 lg:h-10"
      />
      <div className="relative flex h-11 min-w-[3.4rem] flex-col items-center justify-center bg-black px-2.5 shadow-[0_4px_12px_rgba(0,0,0,0.85)] sm:h-14 sm:min-w-[4.7rem] sm:px-3.5 lg:h-16 lg:min-w-[5.25rem]">
        <OrnateGoldFrame borderPx={9} />
        <span className="relative z-10 flex items-center gap-1.5 text-xl font-extrabold leading-none dotr-gold-digits sm:gap-2.5 sm:text-[30px] lg:text-[34px]">
          <span>{turnChars[0]}</span>
          <span>{turnChars[1]}</span>
        </span>
        {/* Seconds left in the current turn, small under the digits */}
        <span className="relative z-10 mt-0.5 h-[9px] font-mono text-[9px] leading-none sm:h-[11px] sm:text-[11px]">
          {deadline > 0 && <Countdown deadline={deadline} />}
        </span>
        {paused && (
          <span
            className="absolute inset-0 z-30 flex items-center justify-center bg-black/80 text-lg font-black text-amber-300 sm:text-2xl"
            aria-hidden
          >
            ❚❚
          </span>
        )}
      </div>
      <img
        src={turnEarRightUrl}
        alt=""
        aria-hidden
        draggable={false}
        className="pointer-events-none -ml-1 h-7 w-auto select-none drop-shadow-[0_2px_3px_#000] sm:h-9 lg:h-10"
      />
    </div>
  );

  const turnTitle =
    view.maxRounds && view.maxRounds > 0
      ? `Turns remaining: ${turnsShown} (Round ${round} of ${view.maxRounds})`
      : `Round ${round}`;

  return (
    /* The safe-area padding keeps the HUD clear of the notch; mt on the panels and counter leaves headroom for the sword hilts */
    <div className="hud-scale-top pointer-events-none absolute left-0 top-0 z-30 flex flex-col gap-1 pl-[max(1.4rem,env(safe-area-inset-left))] pr-[max(1.4rem,env(safe-area-inset-right))] pt-[max(0.25rem,env(safe-area-inset-top))] font-mono text-xs text-white sm:px-10 lg:px-16">
      {/* Latency, pinned to the screen's top-left corner */}
      <span
        className="pointer-events-auto absolute left-[max(0.25rem,env(safe-area-inset-left))] top-[calc(var(--hud-top)+0.125rem)] z-40 text-[10px] tabular-nums leading-none text-green-300"
        title="Round trip to the game server"
      >
        {status === "open" ? (latency === null ? "…" : `${latency}ms`) : status}
      </span>
      <div ref={trackHudTop} className="mx-auto flex w-full max-w-[90rem] flex-col gap-1.5">
        <div className="flex w-full items-start justify-between gap-3 sm:gap-8 lg:gap-12">
          {/* Top-Left: ENEMY (offset down so sword hilts clear the top edge) */}
          <div className={`pointer-events-auto mt-6 flex min-w-0 flex-col gap-6 sm:mt-8 lg:mt-10 flex-1 items-start`}>
            <SeatRow seats={enemySide} side="left" />
          </div>

          {/* Top-Center: the [ 9 9 ] turn counter, level with the top of the panels.
              Desktop puts the music control above it, at the top of the window. */}
          <div className="pointer-events-auto mt-6 flex shrink-0 flex-col items-center gap-1.5 sm:mt-8 lg:mt-0">
            {audio && <div className="hidden lg:block"><MusicToggle {...audio} style="dotr" /></div>}
            {pausable ? (
              <button
                type="button"
                onClick={() => session.pause(!paused)}
                title={paused ? `Resume duel · ${turnTitle}` : `Pause duel · ${turnTitle}`}
                aria-label={paused ? "Resume the duel" : "Pause the duel"}
                aria-pressed={paused}
                className="cursor-pointer transition-transform hover:brightness-110 active:scale-95"
              >
                {turnCounterBody}
              </button>
            ) : (
              <div title={turnTitle}>{turnCounterBody}</div>
            )}

            {(offline || (canEnd && view.phase === "playing")) && (
              <div className="flex flex-wrap items-center justify-center gap-1.5 text-[10px]">
                {offline && (
                  <button
                    type="button"
                    className="bg-amber-500 px-2 py-0.5 font-bold text-black hover:bg-amber-400"
                    onClick={() => session.reconnect()}
                  >
                    Reconnect
                  </button>
                )}
                {canEnd && view.phase === "playing" && (
                  <button
                    type="button"
                    className="border border-amber-600/40 bg-black/75 px-1.5 py-0.5 text-white/70 hover:text-red-400"
                    title="Stop this duel between computer players and close the room"
                    onClick={() => {
                      if (confirm("End this duel for everyone watching?")) session.endBotsDuel();
                    }}
                  >
                    ■ end
                  </button>
                )}
              </div>
            )}
          </div>

          {/* Top-Right: PLAYER (offset down so sword hilts clear the top edge) */}
          <div className={`pointer-events-auto mt-6 flex min-w-0 flex-col items-end gap-5 sm:mt-8 lg:mt-10 flex-1`}>
            <SeatRow seats={playerSide} side="right" />
          </div>
        </div>

        {/* Phones and tablets, under the panels: the music control centered on its own row, settings at the right */}
        <div className="relative flex min-h-9 w-full items-center justify-center lg:hidden">
          {audio && <div className="pointer-events-auto"><MusicToggle {...audio} style="dotr" /></div>}
          <button
            type="button"
            onClick={() => useUIStore.getState().setShowControlPanel(true)}
            className="pointer-events-auto absolute right-0 top-1/2 flex h-9 w-9 -translate-y-1/2 items-center justify-center border border-amber-500/40 bg-black/80 text-sm hover:border-amber-400 lg:hidden"
            title="Settings"
            aria-label="Settings"
          >
            ⚙️
          </button>
        </div>
      </div>
    </div>
  );
}
