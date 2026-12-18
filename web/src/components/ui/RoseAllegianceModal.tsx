import { useEffect, useState } from "react";
import { createPortal } from "react-dom";
import { chooseRose, type RoseTeam } from "@/net/api";
import { playSfx } from "@/game/sfx";
import { useSessionStore } from "@/stores/sessionStore";
import { DotrPanel, DotrRoseCrest, DotrStoneButton, OrnateGoldFrame } from "./DotrKit";

type FactionOption = {
  id: RoseTeam;
  title: string;
  house: string;
  tagline: string;
  stoneTone: "crimson" | "blue" | "green";
  cardSurface: string;
  bevelBar: string;
  accentBar: string;
  titleColor: string;
  subColor: string;
  swatches: { label: string; color: string; }[];
};

const FACTIONS: FactionOption[] = [
  {
    id: "red",
    title: "Red Rose",
    house: "House of Lancaster",
    tagline: "Tudor crimson war-room HUD trimmed with creamy ivory, forest emerald, and royal steel-blue.",
    stoneTone: "crimson",
    cardSurface: "bg-[linear-gradient(180deg,#470a06_0%,#6e160f_52%,#3a0704_100%)] shadow-[inset_0_0_0_2px_rgba(246,237,210,0.42)]",
    bevelBar: "bg-[linear-gradient(180deg,#5e110b,#380704)] text-[#fbf5e4] shadow-[inset_1.5px_1.5px_0_rgba(248,236,208,0.55),inset_-1.5px_-2px_0_rgba(12,2,1,0.95)]",
    accentBar: "bg-[linear-gradient(90deg,#173a6a_0%,#173a6a_48%,#165332_52%,#165332_100%)] text-[#fbf5e4] shadow-[inset_1px_1px_0_rgba(246,238,214,0.5)]",
    titleColor: "text-[#fff6df] dotr-text-shadow",
    subColor: "text-[#f5ead0]/85",
    swatches: [
      { label: "Crimson", color: "#7a1810" },
      { label: "Cream", color: "#f5ecd2" },
      { label: "Emerald", color: "#1d6b3f" },
      { label: "Royal Blue", color: "#1d457a" },
    ],
  },
  {
    id: "white",
    title: "White Rose",
    house: "House of York",
    tagline: "Alabaster ivory & pearl marble HUD inlaid with royal sapphire-blue plaques and burnished gold.",
    stoneTone: "blue",
    cardSurface: "bg-[linear-gradient(180deg,#f6f3eb_0%,#e8e1d0_52%,#d6ccb7_100%)] shadow-[inset_0_0_0_2px_rgba(21,62,142,0.62)]",
    bevelBar: "bg-[linear-gradient(180deg,#194596,#0b2250)] text-white shadow-[inset_1.5px_1.5px_0_rgba(232,244,255,0.78),inset_-1.5px_-2px_0_rgba(4,12,32,0.95)]",
    accentBar: "bg-[linear-gradient(180deg,#133678,#091c44)] text-sky-100 shadow-[inset_1px_1px_0_rgba(220,238,255,0.65)]",
    titleColor: "text-[#0e265c] [text-shadow:0_1px_0_rgba(255,255,255,0.95)]",
    subColor: "text-[#1d3972]",
    swatches: [
      { label: "Pearl Ivory", color: "#f3efe4" },
      { label: "Sapphire", color: "#174291" },
      { label: "Gold", color: "#d8aa3b" },
      { label: "Leaf", color: "#267339" },
    ],
  },
  {
    id: "green",
    title: "Green Rose",
    house: "Order of the Emerald",
    tagline: "Classic PS2 Viridian emerald-teal duel interface with sculpted silver-white bevels and gold filigree.",
    stoneTone: "green",
    cardSurface: "bg-[linear-gradient(180deg,#08353a_0%,#165b60_52%,#083236_100%)] shadow-[inset_0_0_0_2px_rgba(208,236,238,0.52)]",
    bevelBar: "bg-[linear-gradient(180deg,#175d63,#082d31)] text-white shadow-[inset_1.5px_1.5px_0_rgba(186,244,240,0.65),inset_-1.5px_-2px_0_rgba(2,14,16,0.95)]",
    accentBar: "bg-[linear-gradient(180deg,#135244,#072921)] text-emerald-100 shadow-[inset_1px_1px_0_rgba(182,245,218,0.55)]",
    titleColor: "text-[#e9fffb] dotr-text-shadow",
    subColor: "text-[#c8f2ec]/85",
    swatches: [
      { label: "Viridian", color: "#155a5f" },
      { label: "Emerald", color: "#189656" },
      { label: "Silver Rim", color: "#d5eaec" },
      { label: "Gold", color: "#d8aa3b" },
    ],
  },
];

/**
 * First-login (and on-demand) Duelists of the Roses Allegiance Ceremony:
 * lets the duelist choose Red Rose, White Rose, or Green Rose, live-previewing
 * the HUD behind the modal and saving their faction to their account/session.
 */
export default function RoseAllegianceModal() {
  const token = useSessionStore((s) => s.token);
  const user = useSessionStore((s) => s.user);
  const rosePickerOpen = useSessionStore((s) => s.rosePickerOpen);
  const setSession = useSessionStore((s) => s.setSession);
  const setRosePreview = useSessionStore((s) => s.setRosePreview);
  const setRosePickerOpen = useSessionStore((s) => s.setRosePickerOpen);

  const mustChoose = !!token && !!user && !user.rose;
  const open = !!token && !!user && (mustChoose || rosePickerOpen);

  const [selected, setSelected] = useState<RoseTeam>(user?.rose ?? "red");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    if (open) {
      const initial = user?.rose ?? "red";
      setSelected(initial);
      setRosePreview(initial);
      setError("");
    }
  }, [open, user?.rose, setRosePreview]);

  useEffect(() => {
    if (!open || mustChoose) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.stopPropagation();
        setRosePickerOpen(false);
      }
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [open, mustChoose, setRosePickerOpen]);

  if (!open || !token || !user) return null;

  const pick = (rose: RoseTeam) => {
    setSelected(rose);
    setRosePreview(rose);
  };

  const confirmAllegiance = async (rose: RoseTeam) => {
    if (busy) return;
    setBusy(true);
    setError("");
    try {
      const res = await chooseRose(token, rose);
      setSession(res.token, res.user);
      setRosePickerOpen(false);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  return createPortal(
    <div
      className="pointer-events-auto fixed inset-0 z-[92] flex overflow-y-auto overscroll-contain bg-black/75 px-3 pt-[max(1.25rem,env(safe-area-inset-top))] pb-[max(1.25rem,env(safe-area-inset-bottom))] backdrop-blur-[2px]"
      role="dialog"
      aria-modal="true"
      aria-label="Choose Your Rose Allegiance"
    >
      <DotrPanel crown="wide" borderPx={14} className="m-auto flex w-full max-w-4xl flex-col gap-4 px-4 py-5 sm:px-6 sm:py-6">
        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0 flex-1 text-center">
            <p className="font-['UtopiaStd',Georgia,serif] text-xs font-bold uppercase tracking-[0.22em] dotr-muted-text">
              {mustChoose ? `Welcome, ${user.name}` : "War of the Roses"}
            </p>
            <h2 className="mt-0.5 font-['UtopiaStd',Georgia,serif] text-2xl font-bold uppercase tracking-[0.08em] sm:text-3xl dotr-theme-heading">
              Choose Your Rose Allegiance
            </h2>
            <p className="mt-1 text-xs sm:text-sm dotr-muted-text">
              Tap a Rose to pledge it. It sets your faction crest and your menu &amp; duel HUD colors.
            </p>
          </div>
          {!mustChoose && (
            <button
              type="button"
              onClick={() => {
                playSfx("cancel", 0.4);
                setRosePickerOpen(false);
              }}
              aria-label="Close"
              className="shrink-0 px-2.5 py-1 text-xs font-bold dotr-plaque-btn"
            >
              ✕
            </button>
          )}
        </div>

        <div className="dotr-gold-rule" />

        {/* Up here, not under the cards: on a phone the bottom of the list is off-screen. */}
        {error && (
          <p role="alert" className="border border-rose-400/60 bg-rose-950/75 px-3 py-2 text-center text-sm text-rose-100">
            Could not pledge: {error}
          </p>
        )}

        {/* 3 Heraldic Rose Faction Cards */}
        <div className="grid grid-cols-1 gap-3.5 md:grid-cols-3">
          {FACTIONS.map((f) => {
            const active = selected === f.id;
            return (
              <div
                key={f.id}
                // The whole card pledges: a tap anywhere on it is the choice.
                // Hovering (desktop) or focusing it only previews the colors.
                onClick={() => void confirmAllegiance(f.id)}
                onMouseEnter={() => pick(f.id)}
                onFocus={() => pick(f.id)}
                role="button"
                aria-label={`Pledge ${f.title}`}
                aria-pressed={user.rose === f.id}
                aria-disabled={busy}
                tabIndex={0}
                onKeyDown={(e) => {
                  if (e.key === "Enter" || e.key === " ") {
                    e.preventDefault();
                    void confirmAllegiance(f.id);
                  }
                }}
                className={`group relative flex cursor-pointer flex-col justify-between gap-3 p-4 transition-transform ${f.cardSurface} ${
                  active
                    ? "scale-[1.015] ring-2 ring-amber-300 shadow-[0_0_24px_rgba(251,191,36,0.38)]"
                    : "opacity-92 hover:opacity-100"
                }`}
              >
                <OrnateGoldFrame borderPx={11} />

                <div className="relative z-10 flex flex-col items-center text-center">
                  <DotrRoseCrest rose={f.id} className="size-16 sm:size-20 shadow-[0_4px_12px_rgba(0,0,0,0.75)]" />
                  <h3 className={`mt-2.5 font-['UtopiaStd',Georgia,serif] text-xl font-bold uppercase tracking-[0.08em] ${f.titleColor}`}>
                    {f.title}
                  </h3>
                  <p className={`font-['UtopiaStd',Georgia,serif] text-[11px] font-bold uppercase tracking-[0.16em] ${f.subColor}`}>
                    {f.house}
                  </p>
                  <p className={`mt-2 text-xs leading-relaxed ${f.subColor}`}>
                    {f.tagline}
                  </p>
                </div>

                {/* Live Mini-HUD Inspector Preview inside each Faction Card */}
                <div className="relative z-10 flex flex-col gap-1.5">
                  <div className={`flex items-center justify-between px-2.5 py-1 text-xs font-extrabold tracking-wide ${f.bevelBar}`}>
                    <span className="truncate">Dark Magician</span>
                    <span className="tabular-nums">2500</span>
                  </div>
                  <div className={`flex items-center justify-between px-2.5 py-1 text-[11px] font-bold uppercase tracking-wider ${f.accentBar}`}>
                    <span>Spellcaster</span>
                    <span className="tabular-nums">LP 4000</span>
                  </div>

                  {/* Palette Swatches */}
                  <div className="mt-1 flex items-center justify-center gap-1.5">
                    {f.swatches.map((sw) => (
                      <span
                        key={sw.label}
                        title={sw.label}
                        className="inline-block size-3.5 border border-black/70 ring-1 ring-amber-300/60"
                        style={{ backgroundColor: sw.color }}
                      />
                    ))}
                  </div>
                </div>

                <div className="relative z-10 pt-1">
                  <DotrStoneButton
                    type="button"
                    tone={f.stoneTone}
                    compact
                    disabled={busy}
                    tabIndex={-1}
                    className="pointer-events-none w-full text-center"
                  >
                    <span className="block py-0.5 text-sm font-bold uppercase dotr-stone-label">
                      {user.rose === f.id ? `Keep ${f.title}` : `Pledge ${f.title}`}
                    </span>
                  </DotrStoneButton>
                </div>
              </div>
            );
          })}
        </div>

      </DotrPanel>
    </div>,
    document.body,
  );
}
