import { useEffect, useState } from "react";
import { createPortal } from "react-dom";
import { loadKeyBindings } from "@/input/keyboard";
import { OrnateGoldFrame } from "./DotrKit";

/** One keyboard key as a little keycap. */
function Cap({ k, className = "" }: { k: string; className?: string; }) {
  return (
    <kbd className={`flex h-10 min-w-10 items-center justify-center border border-amber-300/50 bg-black/70 px-2 font-mono text-sm font-bold uppercase text-amber-100 shadow-[inset_0_-3px_0_rgba(0,0,0,0.6)] ${className}`}>
      {k}
    </kbd>
  );
}

/** A PlayStation face/shoulder button, with its own colour. */
function Pad({ glyph, color }: { glyph: string; color: string; }) {
  return (
    <span className={`flex h-7 min-w-7 shrink-0 items-center justify-center rounded-full border border-white/25 bg-black/80 px-1.5 text-sm font-bold ${color}`}>
      {glyph}
    </span>
  );
}

function Row({ k, glyph, color, text }: { k: string; glyph: string; color: string; text: string; }) {
  return (
    <li className="flex items-center gap-3">
      <Cap k={k} />
      <span className="text-white/40">=</span>
      <Pad glyph={glyph} color={color} />
      <span className="text-sm text-white/85">{text}</span>
    </li>
  );
}

/** The keyboard layout explained as a PlayStation pad: WASD is the d-pad, IJKL the face buttons, U/O the shoulders. */
function KeyboardHelpModal({ onClose }: { onClose: () => void; }) {
  const b = loadKeyBindings();

  // While open, keys close the modal instead of moving the cursor on the board.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      e.stopImmediatePropagation();
      if (e.key === "Escape" || e.key === "Enter") { e.preventDefault(); onClose(); }
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [onClose]);

  return createPortal(
    <div
      className="fixed inset-0 z-[200] flex items-center justify-center bg-black/75 p-4 font-sans"
      onClick={onClose}
      role="dialog"
      aria-modal="true"
      aria-label="Keyboard controls"
    >
      <div
        className="relative max-h-full w-full max-w-3xl overflow-y-auto p-6 text-white dotr-crimson-surface sm:p-8"
        onClick={(e) => e.stopPropagation()}
      >
        <OrnateGoldFrame borderPx={12} />
        <div className="relative z-10">
          <div className="mb-1 flex items-start justify-between gap-4">
            <h2 className="text-xl font-extrabold tracking-wide text-amber-200 dotr-text-shadow sm:text-2xl">Keyboard controls</h2>
            <button type="button" onClick={onClose} aria-label="Close" className="flex h-8 w-8 shrink-0 items-center justify-center border border-amber-500/60 bg-black/70 text-amber-100 hover:border-amber-300">✕</button>
          </div>
          <p className="mb-6 text-sm text-white/65">
            The keys mirror a PlayStation controller: your left hand is the d-pad, your right hand is the face buttons.
          </p>

          <div className="grid gap-8 sm:grid-cols-2">
            {/* Left hand: WASD = d-pad */}
            <section>
              <h3 className="mb-3 text-xs font-bold uppercase tracking-widest text-amber-300/80">Move · D-pad</h3>
              <div className="mb-4 grid w-max grid-cols-3 gap-1.5">
                <Cap k={b.cursorUp} className="col-start-2" />
                <Cap k={b.cursorLeft} className="col-start-1 row-start-2" />
                <Cap k={b.cursorDown} className="col-start-2 row-start-2" />
                <Cap k={b.cursorRight} className="col-start-3 row-start-2" />
              </div>
              <ul className="space-y-2">
                <Row k={b.cursorUp} glyph="↑" color="text-white" text="Move up" />
                <Row k={b.cursorLeft} glyph="←" color="text-white" text="Move left" />
                <Row k={b.cursorDown} glyph="↓" color="text-white" text="Move down" />
                <Row k={b.cursorRight} glyph="→" color="text-white" text="Move right" />
              </ul>
            </section>

            {/* Right hand: IJKL = face buttons, U/O = shoulders */}
            <section>
              <h3 className="mb-3 text-xs font-bold uppercase tracking-widest text-amber-300/80">Act · Face buttons</h3>
              <div className="mb-4 flex items-start gap-3">
                <div className="grid w-max grid-cols-3 gap-1.5">
                  <Cap k={b.changePosition} className="col-start-1" />
                  <Cap k={b.viewDetails} className="col-start-2" />
                  <Cap k={b.flipCard} className="col-start-3" />
                  <Cap k={b.playCard} className="col-start-1 row-start-2" />
                  <Cap k={b.select} className="col-start-2 row-start-2" />
                  <Cap k={b.cancel[0]} className="col-start-3 row-start-2" />
                </div>
              </div>
              <ul className="space-y-2">
                <Row k={b.viewDetails} glyph="△" color="text-emerald-300" text="Inspect" />
                <Row k={b.playCard} glyph="□" color="text-pink-300" text="Summon / open hand" />
                <Row k={b.select} glyph="✕" color="text-sky-300" text="Select" />
                <Row k={b.cancel[0]} glyph="○" color="text-red-400" text="Cancel / back" />
                <Row k={b.changePosition} glyph="L1" color="text-amber-100" text="Change position" />
                <Row k={b.flipCard} glyph="R1" color="text-amber-100" text="Flip card" />
              </ul>
            </section>
          </div>

          <div className="mt-8 border-t border-amber-500/30 pt-4">
            <h3 className="mb-3 text-xs font-bold uppercase tracking-widest text-amber-300/80">Also</h3>
            <ul className="grid gap-x-6 gap-y-2 text-sm text-white/80 sm:grid-cols-2">
              <li className="flex items-center gap-3"><Cap k="Space" /><span>End turn{b.endTurn ? ` (or ${b.endTurn.toUpperCase()})` : ""}</span></li>
              <li className="flex items-center gap-3"><Cap k="Esc" /><span>Cancel / back</span></li>
              <li className="flex items-center gap-3"><Cap k="Tab" /><Cap k="[" /><span>Next / previous</span></li>
              <li className="flex items-center gap-3"><Cap k="G" /><span>Graveyard</span></li>
              <li className="flex items-center gap-3"><Cap k="P" /><span>Pause</span></li>
              <li className="flex items-center gap-3"><Cap k="↑↓←→" /><span>Also move</span></li>
            </ul>
          </div>
        </div>
      </div>
    </div>,
    document.body,
  );
}

/** The ⓘ button at the left of the action bar; opens the keyboard controls modal. */
export function KeyboardHelpButton({ className = "" }: { className?: string; }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button
        type="button"
        onClick={() => setOpen(true)}
        aria-label="Keyboard controls"
        title="Keyboard controls"
        className={`flex h-[22px] w-[22px] shrink-0 items-center justify-center rounded-full border border-amber-400/70 bg-black/70 font-serif text-[12px] font-bold italic leading-none text-amber-200 hover:border-amber-200 hover:brightness-125 sm:h-[25px] sm:w-[25px] ${className}`}
      >
        i
      </button>
      {open && <KeyboardHelpModal onClose={() => setOpen(false)} />}
    </>
  );
}
