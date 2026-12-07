import { useDeferredValue, useEffect, useMemo, useState } from "react";
import { create } from "zustand";
import { allCards, catalogCard } from "@/game/catalog";
import { useInteraction } from "@/game/interaction";
import { session } from "@/net/session";
import { useGameStore } from "@/stores/gameStore";
import { useSessionStore } from "@/stores/sessionStore";
import { useUIStore } from "@/stores/uiStore";
import { ArenaOptions } from "@/components/ui/ArenaDisplay";
import { listMaps, type MapSummary } from "@/net/api";
import CardFace from "@/components/ui/CardFace";
import { RevealList, ThoughtList } from "@/components/ui/GameOverlays";
import { ANIMATIONS, canPreview, playAll, playPreview, stopPreview, usePreviewStore } from "@/game/animationPreview";
import { openSandboxReplay, useReplaying } from "@/net/replay";
import { RARITIES, SEAT_COLORS, UNLOCKED_RARITIES } from "@/const";
import type { Rarity } from "@/types";

const button = " border border-white/20 px-2 py-1 hover:border-fuchsia-300 disabled:opacity-40 pointer-coarse:min-h-9 pointer-coarse:px-2.5 pointer-coarse:py-1.5";
const KINDS = ["all", "monster", "spell", "trap", "ritual"] as const;
/** Cards listed per page in the card browser. */
const PAGE_SIZE = 50;

type Tab = "setup" | "cards" | "deck" | "hands" | "timeline" | "animations" | "thinking";

/**
 * Shared mobile drawer state between the HUD toggle button (`inHud`) and the
 * root-mounted bottom sheet (`TestTools` in App), so the mobile drawer is not
 * trapped inside the HUD's `z-30` stacking context or cramped top-right corner.
 */
const useToolsUI = create<{
  mobileOpen: boolean;
  tall: boolean;
  tab: Tab | null;
  setMobileOpen: (open: boolean) => void;
  setTall: (tall: boolean) => void;
  setTab: (tab: Tab) => void;
}>((set) => ({
  mobileOpen: false,
  tall: false,
  tab: null,
  setMobileOpen: (mobileOpen) => set({ mobileOpen }),
  setTall: (tall) => set({ tall }),
  setTab: (tab) => set({ tab }),
}));

/**
 * An administrator's test tools while playing: any card into the hand or
 * onto the field, the deck in any order, and a fresh turn. The server checks
 * that the player really is an administrator; everyone in the duel sees in
 * the log that the tools were used.
 *
 * Phones and tablets place the toggle button in the HUD (`inHud`) and open
 * the tools as a bottom sheet at the root level (`!inHud`); desktops keep
 * the floating panel on the left of the screen.
 */
export default function TestTools({ inHud = false }: { inHud?: boolean }) {
  const tools = useGameStore((s) => s.tools);
  const sandbox = useGameStore((s) => !!s.sandbox);
  const replaying = useReplaying();
  const inDuel = useGameStore((s) => !!s.view && (s.sandbox ? true : s.view.phase === "playing"));
  const stepCount = useGameStore((s) => s.sandbox?.history?.steps.length ?? 0);
  const seat = useGameStore((s) => s.seat);
  const hidden = useGameStore((s) => !!s.sandbox?.hidden);
  const thoughts = useGameStore((s) => s.thoughts.length);
  // Every hand and deck, when this view hides nothing (a sandbox, unless hiding the other side).
  const revealed = useGameStore((s) => !!s.view?.reveal);

  // Desktop starts open in sandbox; mobile starts closed so the board is visible on load.
  const [desktopToggled, setDesktopOpen] = useState<boolean | null>(null);
  const desktopOpen = desktopToggled ?? sandbox;

  const mobileOpen = useToolsUI((s) => s.mobileOpen);
  const setMobileOpen = useToolsUI((s) => s.setMobileOpen);
  const tall = useToolsUI((s) => s.tall);
  const setTall = useToolsUI((s) => s.setTall);
  const chosenTab = useToolsUI((s) => s.tab);
  const setTab = useToolsUI((s) => s.setTab);

  // Close the mobile sheet automatically when leaving a duel or entering replay.
  useEffect(() => {
    if ((!tools || !inDuel || replaying) && mobileOpen) setMobileOpen(false);
  }, [tools, inDuel, replaying, mobileOpen, setMobileOpen]);

  if (!tools || !inDuel || replaying) return null;

  const fallbackDesktop: Tab = "cards";
  const resolveTab = (requested: Tab | null, allowSetup: boolean): Tab => {
    const t = requested ?? (allowSetup && sandbox ? "setup" : fallbackDesktop);
    if (t === "setup" && !allowSetup) return "cards";
    if (t === "thinking" && thoughts === 0) return allowSetup && sandbox ? "setup" : "cards";
    if ((t === "animations" || t === "timeline") && !sandbox) return allowSetup && sandbox ? "setup" : "cards";
    if (t === "hands" && !revealed) return allowSetup && sandbox ? "setup" : "cards";
    return t;
  };

  if (inHud) {
    const badge = sandbox && (seat !== 0 || hidden);
    return (
      <button
        className={`flex h-9 items-center gap-1.5 border px-2 font-mono text-[11px] font-bold transition-colors lg:hidden ${
          mobileOpen
            ? "border-fuchsia-300 bg-fuchsia-950/90 text-fuchsia-100"
            : "border-fuchsia-400/60 bg-black/80 text-fuchsia-300 hover:border-fuchsia-300"
        }`}
        aria-expanded={mobileOpen}
        onClick={() => setMobileOpen(!mobileOpen)}
      >
        <span>{sandbox ? "🧪 Sandbox" : "🛠 Tools"}</span>
        {badge && (
          <span
            className="h-2 w-2 rounded-full"
            style={{ background: seat !== 0 ? SEAT_COLORS[seat] ?? "#e879f9" : "#f59e0b" }}
            title={seat !== 0 ? `Controlling Seat ${seat + 1}` : "Hiding other side"}
          />
        )}
        <span>{mobileOpen ? "▾" : "+"}</span>
      </button>
    );
  }

  const desktopTab = resolveTab(chosenTab, false);
  const desktopTabs = [
    "cards", "deck",
    ...(revealed ? ["hands"] as const : []),
    ...(sandbox ? ["timeline", "animations"] as const : []),
    ...(thoughts > 0 ? ["thinking"] as const : []),
  ] as const;

  const mobileTab = resolveTab(chosenTab, true);
  const mobileTabs = [
    "setup", "cards", "deck",
    ...(revealed ? ["hands"] as const : []),
    ...(sandbox ? ["timeline", "animations"] as const : []),
    ...(thoughts > 0 ? ["thinking"] as const : []),
  ] as const;

  const label: Record<Tab, string> = {
    setup: "⚙ Setup",
    cards: "Any card",
    deck: "My deck",
    hands: "👁 Hands & decks",
    timeline: stepCount > 0 ? `⏱ Timeline (${stepCount})` : "⏱ Timeline",
    animations: "🎬 Animations",
    thinking: `🧠 Thinking (${thoughts})`,
  };
  const mobileLabel: Record<Tab, string> = {
    setup: "⚙ Setup",
    cards: "🃏 Cards",
    deck: "📚 Deck",
    hands: "👁 Hands",
    timeline: stepCount > 0 ? `⏱ Steps (${stepCount})` : "⏱ Steps",
    animations: "🎬 FX",
    thinking: `🧠 AI (${thoughts})`,
  };

  return (
    <>
      {/* Desktop: floating left-hand panel */}
      <div className="absolute left-2 top-24 z-30 font-mono text-[11px] text-white max-lg:hidden">
        <button className="border border-fuchsia-400/60 bg-black/80 px-2 py-1 font-bold text-fuchsia-300" onClick={() => setDesktopOpen(!desktopOpen)}>
          {sandbox ? "🧪 Sandbox" : "🛠 Test tools"} {desktopOpen ? "−" : "+"}
        </button>
        {desktopOpen && (
          <div className="mt-1 flex max-h-[75dvh] w-[min(23rem,calc(100vw-1rem))] flex-col gap-2 border border-fuchsia-400/50 bg-black/85 p-2">
            {sandbox && <SandboxControls />}
            <SeatControls />
            <div className="flex flex-wrap gap-1">
              {desktopTabs.map((t) => (
                <button key={t} className={`${button} ${desktopTab === t ? "border-fuchsia-300 text-fuchsia-200" : ""}`} onClick={() => setTab(t)}>
                  {label[t]}
                </button>
              ))}
              <button className={`${button} ml-auto`} title="Full summoning power, a card to play, and every piece ready to act" onClick={() => session.adminTool({ op: "refresh" })}>
                ⟳ Refresh turn
              </button>
            </div>
            {desktopTab === "cards" ? <CardBrowser /> : desktopTab === "deck" ? <DeckEditor /> : desktopTab === "hands" ? <HandsAndDecks /> : desktopTab === "timeline" ? <TimelineTab /> : desktopTab === "animations" ? <AnimationTester /> : (
              <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain"><ThoughtList /></div>
            )}
          </div>
        )}
      </div>

      {/* Mobile / tablet: thumb-reachable bottom drawer keeping the upper board visible & tappable */}
      {mobileOpen && (
        <div
          className={`fixed inset-x-0 bottom-0 z-[45] flex flex-col border-t border-fuchsia-400/60 bg-black/95 px-2.5 pt-2 pb-[max(0.5rem,env(safe-area-inset-bottom))] font-mono text-xs text-white shadow-[0_-12px_36px_rgba(0,0,0,0.85)] backdrop-blur-md transition-[height] duration-150 lg:hidden ${
            tall ? "h-[84dvh]" : "h-[min(52dvh,28rem)]"
          }`}
          role="dialog"
          aria-label={sandbox ? "Sandbox controls" : "Test tools"}
        >
          <MobileQuickBar tall={tall} onToggleTall={() => setTall(!tall)} onClose={() => setMobileOpen(false)} />

          {/* Single-row scrollable pill tabs */}
          <div className="mt-1.5 flex shrink-0 gap-1 overflow-x-auto pb-1 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
            {mobileTabs.map((t) => (
              <button
                key={t}
                className={`shrink-0 border px-2.5 py-1.5 text-xs font-bold transition-colors ${
                  mobileTab === t
                    ? "border-fuchsia-300 bg-fuchsia-950/80 text-fuchsia-100"
                    : "border-white/20 bg-white/5 text-white/75"
                }`}
                onClick={() => setTab(t)}
              >
                {mobileLabel[t]}
              </button>
            ))}
          </div>

          <div className="mt-1.5 flex min-h-0 flex-1 flex-col gap-2 overflow-hidden">
            {mobileTab === "setup" ? (
              <div className="min-h-0 flex-1 space-y-2.5 overflow-y-auto overscroll-contain pr-0.5 pb-2">
                {sandbox && <SandboxControls mobile onReplay={() => setMobileOpen(false)} />}
                <SeatControls mobile />
              </div>
            ) : mobileTab === "cards" ? (
              <CardBrowser mobile />
            ) : mobileTab === "deck" ? (
              <DeckEditor mobile />
            ) : mobileTab === "hands" ? (
              <HandsAndDecks />
            ) : mobileTab === "timeline" ? (
              <TimelineTab mobile onReplay={() => setMobileOpen(false)} />
            ) : mobileTab === "animations" ? (
              <AnimationTester mobile onPlay={() => { if (tall) setTall(false); }} />
            ) : (
              <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain"><ThoughtList /></div>
            )}
          </div>
        </div>
      )}
    </>
  );
}

/** Pinned top bar inside the mobile drawer: switch side, refresh turn, cursor coords, resize, close. */
function MobileQuickBar({ tall, onToggleTall, onClose }: { tall: boolean; onToggleTall: () => void; onClose: () => void }) {
  const sandbox = useGameStore((s) => s.sandbox);
  const seat = useGameStore((s) => s.seat);
  const seats = useGameStore((s) => s.view?.seats.length ?? 2);
  const turn = useGameStore((s) => s.view?.turn ?? -1);
  const cursor = useInteraction((s) => s.cursor);
  const name = (i: number) => (i === 0 ? "You" : seats === 2 ? "Opp" : `P${i + 1}`);

  return (
    <div className="flex shrink-0 items-center gap-1.5">
      {sandbox && (
        <div className="flex items-center gap-1">
          {Array.from({ length: seats }, (_, i) => (
            <button
              key={i}
              className={`flex h-9 items-center gap-1 border px-2 text-xs font-bold ${
                seat === i ? "border-fuchsia-300 bg-fuchsia-900/60 text-fuchsia-100" : "border-white/20 bg-white/5 text-white/70"
              }`}
              onClick={() => session.adminTool({ op: "control", seat: i })}
            >
              <span className="h-2 w-2 rounded-full" style={{ background: SEAT_COLORS[i] ?? "#fff" }} />
              <span>{name(i)}{turn === i ? " ⏵" : ""}</span>
            </button>
          ))}
        </div>
      )}
      <button
        className="flex h-9 items-center border border-white/20 bg-white/5 px-2 text-xs text-white/90 hover:border-fuchsia-300"
        title="Full summoning power, a card to play, and every piece ready to act"
        onClick={() => session.adminTool({ op: "refresh" })}
      >
        ⟳ Turn
      </button>
      <span className="ml-auto truncate text-[11px] tabular-nums text-white/60" title="Selected board square">
        ⌖ ({cursor.x},{cursor.y})
      </span>
      <button
        className="flex h-9 w-9 shrink-0 items-center justify-center border border-white/20 bg-white/5 text-sm text-white/80"
        title={tall ? "Half height (show board)" : "Expand drawer"}
        aria-label={tall ? "Half height" : "Expand drawer"}
        onClick={onToggleTall}
      >
        {tall ? "⤡" : "⤢"}
      </button>
      <button
        className="flex h-9 w-9 shrink-0 items-center justify-center border border-white/20 bg-white/5 text-sm text-white/80"
        title="Close"
        aria-label="Close sandbox drawer"
        onClick={onClose}
      >
        ✕
      </button>
    </div>
  );
}

/** Every seat's hand, and on request what is left of every deck, next draw first. */
function HandsAndDecks() {
  const [decks, setDecks] = useState(false);
  return (
    <div className="flex min-h-0 flex-1 flex-col gap-1.5">
      <label className="flex min-h-9 shrink-0 items-center gap-2 text-white/85">
        <input className="h-4 w-4 accent-fuchsia-400" type="checkbox" checked={decks} onChange={(e) => setDecks(e.target.checked)} />
        Show decks (next draw first)
      </label>
      <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain"><RevealList decks={decks} /></div>
    </div>
  );
}

/**
 * Every animation the board plays, each a button away (see game/animationPreview).
 * They play here only: the duel is not touched, and the board goes back to how
 * it was when one ends. Ones marked ◎ play on the card under the board cursor.
 */
function AnimationTester({ mobile = false, onPlay }: { mobile?: boolean; onPlay?: () => void }) {
  const playing = usePreviewStore((s) => s.playing);
  const cursor = useInteraction((s) => s.cursor);
  // Re-rendered with the board, so the buttons know whether a card is under the cursor.
  useGameStore((s) => s.serverView);
  return (
    <div className="flex min-h-0 flex-1 flex-col gap-1.5">
      <p className="shrink-0 text-white/65">
        Plays on ({cursor.x}, {cursor.y}): tap a board square with a card, or an empty one for a stand-in.
      </p>
      <div className="flex shrink-0 gap-1.5">
        <button className={`${button} ${mobile ? "min-h-10 flex-1" : ""}`} disabled={!!playing} onClick={() => { onPlay?.(); void playAll(); }}>▶ Play all</button>
        <button className={`${button} ${mobile ? "min-h-10 flex-1" : ""}`} disabled={!playing} onClick={stopPreview}>■ Stop</button>
      </div>
      <ul className="min-h-0 flex-1 overflow-y-auto overscroll-contain">
        {ANIMATIONS.map((a) => {
          const ready = canPreview(a);
          return (
            <li key={a.id} className={`flex items-center gap-2.5 border-t border-white/10 ${mobile ? "py-2" : "py-1.5"} ${playing === a.id ? "bg-fuchsia-900/40" : ""}`}>
              <button
                className={`${button} shrink-0 ${mobile ? "min-h-10 min-w-10 text-sm" : ""}`}
                disabled={!ready}
                title={ready ? "Play it" : "Point the board cursor at a card first"}
                onClick={() => { onPlay?.(); void playPreview(a); }}
              >
                {playing === a.id ? "…" : "▶"}
              </button>
              <span className="min-w-0">
                <span className="font-bold text-fuchsia-100">{a.label}{a.needsTarget && <span className="text-white/50" title="Plays on the card under the board cursor"> ◎</span>}</span>
                <span className="block text-white/55">{a.note}</span>
              </span>
            </li>
          );
        })}
      </ul>
    </div>
  );
}

function SandboxTimelineBar({ mobile = false, onReplay }: { mobile?: boolean; onReplay?: () => void }) {
  const history = useGameStore((s) => s.sandbox?.history);
  if (!history) return null;
  const { cursor, pin, steps } = history;
  const total = steps.length;
  const isPinned = pin === cursor && cursor >= 0;
  const hasPin = pin >= 0 && pin < total;
  const compactBtn = `${button} ${mobile ? "min-h-10 px-2.5 text-xs" : "px-1.5 py-0.5"}`;

  return (
    <div className="flex flex-wrap items-center gap-1 border-b border-fuchsia-400/20 pb-1.5">
      <button
        className={compactBtn}
        disabled={cursor <= 0}
        title="Undo last step"
        onClick={() => session.adminTool({ op: "rewind", num: cursor - 1 })}
      >
        ↩ Undo
      </button>
      <button
        className={compactBtn}
        disabled={cursor < 0 || cursor >= total - 1}
        title="Redo step"
        onClick={() => session.adminTool({ op: "rewind", num: cursor + 1 })}
      >
        ↪ Redo
      </button>
      <button
        className={`${compactBtn} ${isPinned ? "border-amber-400/80 bg-amber-950/60 text-amber-200" : ""}`}
        disabled={cursor < 0}
        title={isPinned ? "Unpin starting situation" : "Pin current board state as starting situation"}
        onClick={() => session.adminTool({ op: "pin", num: isPinned ? -1 : cursor })}
      >
        📌 {isPinned ? `#${pin + 1}` : "Pin"}
      </button>
      {hasPin && cursor !== pin && (
        <button
          className={`${compactBtn} border-amber-400/60 bg-amber-950/50 text-amber-200 hover:border-amber-300`}
          title={`Go back in time to pinned step #${pin + 1}`}
          onClick={() => session.adminTool({ op: "rewind", num: pin })}
        >
          ⏮ To #{pin + 1}
        </button>
      )}
      <button
        className={`${compactBtn} ml-auto`}
        disabled={total <= 1}
        title={hasPin && pin < total - 1 ? `Replay events from pinned step #${pin + 1}` : "Replay recorded events"}
        onClick={() => {
          onReplay?.();
          void openSandboxReplay({ start: hasPin && pin < total - 1 ? pin : 0, play: true });
        }}
      >
        ▶ Replay
      </button>
    </div>
  );
}

/**
 * Full recorded timeline of setup edits and duel actions: pin a starting
 * situation, jump back to any earlier state, or watch any step animate.
 */
function TimelineTab({ mobile = false, onReplay }: { mobile?: boolean; onReplay?: () => void }) {
  const history = useGameStore((s) => s.sandbox?.history);
  const seats = useGameStore((s) => s.view?.seats.length ?? 2);
  if (!history || !history.steps.length) {
    return <p className="text-white/50">No sandbox steps recorded yet.</p>;
  }
  const { cursor, pin, steps } = history;
  const total = steps.length;
  const hasPin = pin >= 0 && pin < total;
  const seatLabel = (s: number) => (s < 0 ? "Deal" : s === 0 ? "You" : seats === 2 ? "Opp" : `P${s + 1}`);

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-1.5">
      <div className="flex flex-wrap items-center gap-1 shrink-0">
        <button
          className={`${button} ${mobile ? "min-h-9" : ""}`}
          disabled={total <= 1}
          title="Play all recorded steps from the start"
          onClick={() => { onReplay?.(); void openSandboxReplay({ start: 0, play: true }); }}
        >
          ▶ Replay all
        </button>
        {hasPin && pin < total - 1 && (
          <button
            className={`${button} border-amber-400/50 text-amber-200 ${mobile ? "min-h-9" : ""}`}
            title={`Play events starting from pinned step #${pin + 1}`}
            onClick={() => { onReplay?.(); void openSandboxReplay({ start: pin, play: true }); }}
          >
            ▶ From pin #{pin + 1}
          </button>
        )}
        <span className="ml-auto text-[10px] tabular-nums text-white/50">
          Step {cursor + 1}/{total}
        </span>
      </div>
      {cursor < total - 1 && (
        <p className="shrink-0 border border-amber-400/40 bg-amber-950/40 px-2 py-1 text-[10px] text-amber-200">
          Rewound to #{cursor + 1} of {total}. Taking a new action replaces later steps{hasPin && pin <= cursor ? ` (pin #${pin + 1} stays)` : ""}.
        </p>
      )}
      <ul className="min-h-0 flex-1 overflow-y-auto overscroll-contain">
        {steps.map((s, i) => {
          const isCur = i === cursor;
          const isPin = i === pin;
          return (
            <li
              key={s.id}
              className={`flex items-center gap-1.5 border-t border-white/10 ${mobile ? "py-2" : "py-1"} ${
                isCur ? "bg-fuchsia-950/60" : i > cursor ? "opacity-50" : ""
              }`}
            >
              <button
                className={`shrink-0 border px-1 text-[10px] ${
                  isPin
                    ? "border-amber-400 bg-amber-950/80 text-amber-200"
                    : "border-white/15 text-white/40 hover:border-amber-400/60 hover:text-amber-200"
                } ${mobile ? "min-h-9 min-w-8" : "py-0.5"}`}
                title={isPin ? "Unpin this step" : "Pin as starting situation"}
                onClick={() => session.adminTool({ op: "pin", num: isPin ? -1 : i })}
              >
                📌
              </button>
              <div className="min-w-0 flex-1">
                <div className="flex items-center gap-1.5">
                  <span className="shrink-0 tabular-nums text-[10px] text-white/45">#{i + 1}</span>
                  <span className="shrink-0 text-[10px] text-white/45">R{s.round}</span>
                  <span
                    className="h-2 w-2 shrink-0 rounded-full"
                    style={{ background: s.seat < 0 ? "#a1a1aa" : SEAT_COLORS[s.seat] ?? "#e879f9" }}
                  />
                  <span className="shrink-0 text-[10px] text-white/60">{seatLabel(s.seat)}</span>
                  <span className={`truncate ${isCur ? "font-bold text-fuchsia-100" : "text-white/90"}`}>{s.label}</span>
                </div>
                {s.summary && <p className="truncate pl-4 text-[10px] text-white/55">{s.summary}</p>}
              </div>
              <button
                className={`${button} shrink-0 ${mobile ? "min-h-9 min-w-9" : "px-1.5 py-0.5"}`}
                disabled={i === 0}
                title="Replay this step's animations"
                onClick={() => { onReplay?.(); void openSandboxReplay({ step: i }); }}
              >
                ▶
              </button>
              <button
                className={`${button} shrink-0 ${mobile ? "min-h-9 px-2" : "px-1.5 py-0.5"}`}
                disabled={isCur}
                title={isCur ? "Current live state" : `Restore duel to step #${i + 1}`}
                onClick={() => session.adminTool({ op: "rewind", num: i })}
              >
                {isCur ? "Now" : "↩"}
              </button>
            </li>
          );
        })}
      </ul>
    </div>
  );
}

/**
 * The sandbox's own controls: which seat we play, whether that follows the
 * turn, whether cards are free, and whether the other side's cards stay hidden.
 */
function SandboxControls({ mobile = false, onReplay }: { mobile?: boolean; onReplay?: () => void }) {
  const sandbox = useGameStore((s) => s.sandbox);
  const seat = useGameStore((s) => s.seat);
  const seats = useGameStore((s) => s.view?.seats.length ?? 2);
  const turn = useGameStore((s) => s.view?.turn ?? -1);
  if (!sandbox) return null;
  const name = (i: number) => (i === 0 ? "Your side" : "Opponent");
  const row = mobile
    ? "flex min-h-11 items-center justify-between gap-3 border border-white/10 bg-white/[0.03] px-2.5 py-2 text-xs"
    : "flex items-center gap-1.5";

  return (
    <div className={`flex flex-col ${mobile ? "gap-2" : "gap-1 border border-fuchsia-400/30 p-1.5"}`}>
      <SandboxTimelineBar mobile={mobile} onReplay={onReplay} />
      {!mobile && (
        <div className="flex flex-wrap items-center gap-1">
          <span className="text-white/60">Control:</span>
          {Array.from({ length: seats }, (_, i) => (
            <button
              key={i}
              className={`${button} ${seat === i ? "border-fuchsia-300 bg-fuchsia-900/50 text-fuchsia-100" : ""}`}
              title="Play this seat: its hand, its moves, and the tools act on it"
              onClick={() => session.adminTool({ op: "control", seat: i })}
            >
              {name(i)}{turn === i ? " ⏵" : ""}
            </button>
          ))}
        </div>
      )}
      <label className={row} title="Switch to whichever seat's turn it is, or who has a choice to make">
        {!mobile && <input type="checkbox" checked={sandbox.follow} onChange={(e) => session.adminTool({ op: "follow", on: e.target.checked })} />}
        <span>Follow the turn</span>
        {mobile && <input className="h-5 w-5 shrink-0 accent-fuchsia-400" type="checkbox" checked={sandbox.follow} onChange={(e) => session.adminTool({ op: "follow", on: e.target.checked })} />}
      </label>
      <label className={row} title="Every seat has full summoning power and unlimited plays; no 5-card field limit">
        {!mobile && <input type="checkbox" checked={sandbox.unlimited} onChange={(e) => session.adminTool({ op: "unlimited", on: e.target.checked })} />}
        <span>Free play (no star cost, unlimited plays &amp; slots)</span>
        {mobile && <input className="h-5 w-5 shrink-0 accent-fuchsia-400" type="checkbox" checked={sandbox.unlimited} onChange={(e) => session.adminTool({ op: "unlimited", on: e.target.checked })} />}
      </label>
      <label className={row} title="See the duel as the seat you control would: the other side's face-down cards and hand stay hidden, so effects that reveal them can be tested">
        {!mobile && <input type="checkbox" checked={!!sandbox.hidden} onChange={(e) => session.adminTool({ op: "hidden", on: e.target.checked })} />}
        <span>Hide the other side&apos;s cards</span>
        {mobile && <input className="h-5 w-5 shrink-0 accent-fuchsia-400" type="checkbox" checked={!!sandbox.hidden} onChange={(e) => session.adminTool({ op: "hidden", on: e.target.checked })} />}
      </label>
      <button
        className={`${button} ${mobile ? "min-h-11 w-full bg-fuchsia-950/40 text-left font-bold text-fuchsia-100" : "self-start"}`}
        title="Tops each side up to 5 random monsters (face up, some in defense position) and 5 random spells or traps (set face down) on random free squares: for trying effects that sweep the field (Fairy Meteor Crush, Raigeki, Heavy Storm...)"
        onClick={() => session.adminTool({ op: "scatter" })}
      >
        🎲 Scatter cards (5 monsters + 5 spells/traps a side)
      </button>
      <ArenaTest mobile={mobile} />
      <MapPicker mobile={mobile} />
    </div>
  );
}

const COMPASS_NAME = { N: "north", E: "east", S: "south", W: "west" } as const;

/**
 * Trying the arena display out: the board here turns, tilts or lies flat as
 * the display would, and the arrow keys (or a gamepad) move the cursor the
 * way the seat being played's phone would, from the direction the server
 * gives that seat. Switch Control to try each player's d-pad.
 */
function ArenaTest({ mobile = false }: { mobile?: boolean }) {
  const on = useUIStore((s) => s.arenaTest);
  const seat = useGameStore((s) => s.seat);
  const up = useGameStore((s) => s.room?.padUp?.[seat] ?? "N");
  return (
    <div className="flex flex-col gap-1.5">
      <label
        className={mobile ? "flex min-h-11 items-center justify-between gap-3 border border-white/10 bg-white/[0.03] px-2.5 py-2 text-xs" : "flex items-center gap-1.5"}
        title="Show the board as the arena display does, and move the cursor as the controlled seat's phone would"
      >
        {!mobile && <input type="checkbox" checked={on} onChange={(e) => useUIStore.getState().setArenaTest(e.target.checked)} />}
        <span>Arena display test</span>
        {mobile && <input className="h-5 w-5 shrink-0 accent-fuchsia-400" type="checkbox" checked={on} onChange={(e) => useUIStore.getState().setArenaTest(e.target.checked)} />}
      </label>
      {on && (
        <div className={mobile ? "space-y-1.5 border border-white/10 bg-white/[0.02] p-2" : ""}>
          <ArenaOptions compact />
          <p className="text-white/55">
            The phone beside the board is the controlled seat&apos;s controller, hand and buttons included. Its d-pad and the arrow keys act as the d-pad on {seat === 0 ? "your side's" : "the opponent's"} phone: ▲ moves {COMPASS_NAME[up]} on the board. Switch Control to try the other seat.
          </p>
        </div>
      )}
    </div>
  );
}

/**
 * The sandbox's map: any saved map we may use, or freshly generated terrain.
 * One the board's size is laid under the duel as it stands; another size deals
 * a new duel on it, so that asks first.
 */
function MapPicker({ mobile = false }: { mobile?: boolean }) {
  const token = useSessionStore((s) => s.token);
  const current = useGameStore((s) => s.room?.mapName);
  const size = useGameStore((s) => s.view?.size ?? 7);
  const [maps, setMaps] = useState<MapSummary[] | null>(null);
  const [chosen, setChosen] = useState("");

  useEffect(() => {
    let live = true;
    listMaps(token).then((list) => live && setMaps(list)).catch(() => live && setMaps([]));
    return () => { live = false; };
  }, [token]);

  const sorted = useMemo(() => [...(maps ?? [])].sort((a, b) => a.size - b.size || a.name.localeCompare(b.name)), [maps]);
  const map = sorted.find((m) => m.id === chosen);
  const apply = () => {
    if (map && map.size !== size && !window.confirm(`${map.name} is ${map.size}×${map.size}, this board is ${size}×${size}: a new duel starts on it. Continue?`)) return;
    session.adminTool({ op: "map", map: chosen });
  };

  return (
    <div className="flex flex-wrap items-center gap-1.5">
      <span className="text-white/60" title="The map in play">Map: <span className="text-fuchsia-100">{current ?? "?"}</span></span>
      <div className="flex w-full gap-1.5">
        <select
          className={`min-w-0 flex-1 border border-white/20 bg-black/60 px-2 ${mobile ? "min-h-11 text-base" : "py-1"}`}
          value={chosen}
          onChange={(e) => setChosen(e.target.value)}
          disabled={!maps}
        >
          <option value="">{maps ? "🎲 Freshly generated terrain" : "Loading maps…"}</option>
          {sorted.map((m) => (
            <option key={m.id} value={m.id}>
              {m.name} · {m.size}×{m.size}{m.size !== size ? " (new duel)" : ""}{m.preset ? "" : ` · ${m.ownerName}`}
            </option>
          ))}
        </select>
        <button className={`${button} shrink-0 ${mobile ? "min-h-11 px-3" : ""}`} onClick={apply} title={chosen ? "Lay this map's terrain under the duel" : "Generate new terrain for this board"}>
          {chosen ? "Use map" : "Regenerate"}
        </button>
      </div>
    </div>
  );
}

/** Life points for the seat we play, and taking the card under the cursor off the field. */
function SeatControls({ mobile = false }: { mobile?: boolean }) {
  const lp = useGameStore((s) => s.view?.seats[s.seat]?.lp);
  const cursor = useInteraction((s) => s.cursor);
  const target = useGameStore((s) => s.view?.cards.find((c) => c.x === cursor.x && c.y === cursor.y));
  const [draft, setDraft] = useState("");
  const setLP = () => {
    const value = Number(draft);
    if (draft.trim() !== "" && Number.isFinite(value)) session.adminTool({ op: "lp", num: Math.round(value) });
    setDraft("");
  };
  return (
    <div className={`flex flex-wrap items-center gap-1.5 ${mobile ? "border-t border-white/10 pt-2.5" : ""}`}>
      <form className={`flex items-center gap-1.5 ${mobile ? "w-full" : ""}`} onSubmit={(e) => { e.preventDefault(); setLP(); }}>
        <input
          className={`border border-white/20 bg-black/60 px-2 outline-none focus:border-fuchsia-300 ${mobile ? "min-h-11 min-w-0 flex-1 text-base" : "w-20 py-1"}`}
          inputMode="numeric"
          placeholder={`LP ${lp ?? ""}`}
          value={draft}
          onChange={(e) => setDraft(e.target.value.replace(/[^0-9-]/g, ""))}
        />
        <button className={`${button} shrink-0 ${mobile ? "min-h-11 px-3" : ""}`} disabled={!draft}>Set LP</button>
      </form>
      <div className={`flex items-center gap-1.5 ${mobile ? "w-full" : "ml-auto"}`}>
        <button
          className={`${button} ${mobile ? "min-h-11 flex-1" : ""}`}
          disabled={!target}
          title="Sends the card under the board cursor to its owner's graveyard"
          onClick={() => target && session.adminTool({ op: "remove", num: target.id })}
        >
          🗑 Remove ({cursor.x}, {cursor.y})
        </button>
        {/* Every copy of that card number its owner has, for this duel only: to see each rarity's foil on the board. */}
        <select
          className={`border border-white/20 bg-black/60 px-2 disabled:opacity-40 ${mobile ? "min-h-11 text-base" : "py-1"}`}
          disabled={!target || !!target.hidden}
          title="The rarity of the card under the board cursor, for this duel"
          value={target?.rarity ?? "common"}
          onChange={(e) => target && session.adminTool({ op: "rarity", num: target.id, text: e.target.value as Rarity })}
        >
          {[...RARITIES, ...UNLOCKED_RARITIES].map((r) => <option key={r.id} value={r.id}>✦ {r.name}</option>)}
        </select>
      </div>
    </div>
  );
}

function CardBrowser({ mobile = false }: { mobile?: boolean }) {
  const [query, setQuery] = useState("");
  const [faceUp, setFaceUp] = useState(false);
  const [kind, setKind] = useState<(typeof KINDS)[number]>("all");
  const [picked, setPicked] = useState<number | null>(null);
  const [page, setPage] = useState(0);
  const cursor = useInteraction((s) => s.cursor);
  const search = useDeferredValue(query.trim().toLowerCase());

  const matches = useMemo(() => {
    const byNum = /^\d+$/.test(search) ? Number(search) : null;
    return allCards()
      .filter((c) => kind === "all" || c.kind === kind)
      .filter((c) => !search || c.num === byNum || c.name.toLowerCase().includes(search) || c.type?.includes(search))
      .sort((a, b) => a.num - b.num);
  }, [search, kind]);
  const pages = Math.max(1, Math.ceil(matches.length / PAGE_SIZE));
  const shown = Math.min(page, pages - 1);
  const pageCards = matches.slice(shown * PAGE_SIZE, (shown + 1) * PAGE_SIZE);

  const card = picked !== null ? catalogCard(picked) : undefined;
  return (
    <>
      <div className="flex shrink-0 gap-1.5">
        <div className="relative flex min-w-0 flex-1 items-center">
          <input
            className={`w-full border border-white/20 bg-black/60 pl-2 pr-7 outline-none focus:border-fuchsia-300 ${mobile ? "min-h-10 text-base" : "py-1 text-[12px]"}`}
            placeholder="Search name, # or type"
            value={query}
            onChange={(e) => { setQuery(e.target.value); setPage(0); }}
          />
          {query && (
            <button
              className="absolute right-1 flex h-7 w-7 items-center justify-center text-white/50 hover:text-white"
              aria-label="Clear search"
              onClick={() => { setQuery(""); setPage(0); }}
            >
              ✕
            </button>
          )}
        </div>
        <select
          className={`border border-white/20 bg-black/60 px-2 ${mobile ? "min-h-10 text-base" : "px-1"}`}
          value={kind}
          onChange={(e) => { setKind(e.target.value as typeof kind); setPage(0); }}
        >
          {KINDS.map((k) => <option key={k} value={k}>{k}</option>)}
        </select>
      </div>

      {card && (
        <div className="flex shrink-0 gap-2 border border-fuchsia-400/30 bg-white/[0.03] p-1.5">
          <CardFace num={card.num} className={`${mobile ? "w-14" : "w-24"} shrink-0`} />
          <div className="flex min-w-0 flex-1 flex-col gap-1">
            <div className="flex items-start justify-between gap-1">
              <p className="truncate font-bold text-yellow-200">{card.name}</p>
              <button className="shrink-0 px-1 text-white/50 hover:text-white" aria-label="Dismiss card" onClick={() => setPicked(null)}>✕</button>
            </div>
            <p className="text-white/60">#{card.num} · {card.kind}{card.type ? ` · ${card.type}` : ""}{card.kind === "monster" ? ` · ${card.atk}/${card.def}` : ""}</p>
            {card.text && <p className={`${mobile ? "line-clamp-2" : "line-clamp-4"} text-white/70`}>{card.text}</p>}
            <div className="mt-auto flex flex-wrap items-center gap-1.5">
              <button className={`${button} ${mobile ? "min-h-9" : ""}`} onClick={() => session.adminTool({ op: "give", num: card.num, field: false })}>+ Hand</button>
              <button
                className={`${button} ${mobile ? "min-h-9" : ""}`}
                title="Lands on the square under the board cursor, for the seat you play: tap a square first"
                onClick={() => session.adminTool({ op: "give", num: card.num, field: true, x: cursor.x, y: cursor.y, up: faceUp })}
              >
                + Field ({cursor.x},{cursor.y})
              </button>
              <label className={`flex items-center gap-1.5 text-white/80 ${mobile ? "min-h-9 px-1" : ""}`} title="Put it on the field face up (its flip effect does not run)">
                <input className={mobile ? "h-4 w-4 accent-fuchsia-400" : ""} type="checkbox" checked={faceUp} onChange={(e) => setFaceUp(e.target.checked)} /> face up
              </label>
            </div>
          </div>
        </div>
      )}

      <div className="flex shrink-0 items-center gap-1 text-white/60">
        <button className={`${button} ${mobile ? "min-h-9 min-w-9" : ""}`} disabled={shown === 0} onClick={() => setPage(0)} title="First page">«</button>
        <button className={`${button} ${mobile ? "min-h-9 min-w-9" : ""}`} disabled={shown === 0} onClick={() => setPage(shown - 1)} title="Previous page">‹</button>
        <span className="flex-1 text-center text-[11px] tabular-nums">
          {matches.length ? `${shown * PAGE_SIZE + 1}–${shown * PAGE_SIZE + pageCards.length} of ${matches.length}` : "0 cards"} · {shown + 1}/{pages}
        </span>
        <button className={`${button} ${mobile ? "min-h-9 min-w-9" : ""}`} disabled={shown >= pages - 1} onClick={() => setPage(shown + 1)} title="Next page">›</button>
        <button className={`${button} ${mobile ? "min-h-9 min-w-9" : ""}`} disabled={shown >= pages - 1} onClick={() => setPage(pages - 1)} title="Last page">»</button>
      </div>

      <ul className="min-h-0 flex-1 overflow-y-auto overscroll-contain">
        {pageCards.map((c) => (
          <li key={c.num}>
            <button
              className={`flex w-full items-center justify-between gap-2 px-1.5 text-left hover:bg-white/10 ${mobile ? "min-h-10 py-2" : "py-0.5 pointer-coarse:py-1.5"} ${c.num === picked ? "bg-fuchsia-900/50 text-fuchsia-100" : ""}`}
              onClick={() => setPicked(c.num)}
            >
              <span className="truncate"><span className="text-white/40">#{c.num}</span> {c.name}</span>
              <span className="shrink-0 text-white/50">{c.kind === "monster" ? `${c.atk}/${c.def}` : c.kind}</span>
            </button>
          </li>
        ))}
        {matches.length === 0 && <li className="py-2 text-white/50">No card matches.</li>}
      </ul>
    </>
  );
}

/** The rest of our deck, next draw first. Each change is sent at once. */
function DeckEditor({ mobile = false }: { mobile?: boolean }) {
  const deck = useGameStore((s) => s.view?.deck);
  const [dragging, setDragging] = useState<number | null>(null);
  if (!deck) return <p className="text-white/50">The deck is not available yet.</p>;
  if (deck.length === 0) return <p className="text-white/50">The deck is empty.</p>;

  const reorder = (from: number, to: number) => {
    if (from === to || to < 0 || to >= deck.length) return;
    const next = [...deck];
    const [card] = next.splice(from, 1);
    next.splice(to, 0, card);
    session.adminTool({ op: "deck", deck: next });
  };
  const shuffle = () => {
    const next = [...deck];
    for (let i = next.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [next[i], next[j]] = [next[j], next[i]];
    }
    session.adminTool({ op: "deck", deck: next });
  };
  const arrowBtn = mobile
    ? "flex h-9 w-8 items-center justify-center border border-white/15 bg-white/5 text-white/80 disabled:opacity-20"
    : "px-1 text-white/60 hover:text-white disabled:opacity-20";

  return (
    <>
      <div className="flex shrink-0 items-center justify-between gap-2 text-white/60">
        <span>{deck.length} cards, next draw first.</span>
        <button className={`${button} ${mobile ? "min-h-9" : ""}`} onClick={shuffle}>Shuffle</button>
      </div>
      <ol className="min-h-0 flex-1 overflow-y-auto overscroll-contain">
        {deck.map((num, i) => (
          <li
            key={`${i}-${num}`}
            draggable={!mobile}
            onDragStart={() => setDragging(i)}
            onDragOver={(e) => e.preventDefault()}
            onDrop={() => { if (dragging !== null) reorder(dragging, i); setDragging(null); }}
            onDragEnd={() => setDragging(null)}
            className={`flex items-center gap-1 border-b border-white/5 px-1 hover:bg-white/10 ${mobile ? "min-h-11 py-1" : "py-0.5"} ${dragging === i ? "opacity-40" : ""}`}
          >
            <span className="w-5 shrink-0 text-right tabular-nums text-white/40">{i + 1}</span>
            <span className="min-w-0 flex-1 cursor-grab truncate">{catalogCard(num)?.name ?? `#${num}`}</span>
            <button className={arrowBtn} disabled={i === 0} title="To the top" onClick={() => reorder(i, 0)}>⤒</button>
            <button className={arrowBtn} disabled={i === 0} title="Up" onClick={() => reorder(i, i - 1)}>↑</button>
            <button className={arrowBtn} disabled={i === deck.length - 1} title="Down" onClick={() => reorder(i, i + 1)}>↓</button>
            <button className={arrowBtn} disabled={i === deck.length - 1} title="To the bottom" onClick={() => reorder(i, deck.length - 1)}>⤓</button>
          </li>
        ))}
      </ol>
    </>
  );
}
