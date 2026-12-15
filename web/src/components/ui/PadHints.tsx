import { useGameStore } from "@/stores/gameStore";
import { useUIStore } from "@/stores/uiStore";
import { usePadNav } from "@/input/uiNav";

const HINTS: [string, string][] = [
  ["A", "Select"],
  ["B", "Back"],
  ["LB/RB", "Menu tabs"],
  ["LT/RT", "Page tabs"],
  ["R-stick", "Scroll"],
];

/** The controller's buttons for the menus, along the bottom while a pad is driving them (see input/uiNav). */
export default function PadHints() {
  const active = usePadNav((s) => s.active);
  const menus = useGameStore((s) => !s.display && (!s.view || (s.view.phase !== "playing" && !(s.seat < 0 && s.view.reveal))));
  const settings = useUIStore((s) => s.showControlPanel);
  const inGame = useGameStore((s) => s.view !== null);
  if (!active || !(menus || (inGame && settings))) return null;
  return (
    <div className="pointer-events-none fixed bottom-[max(0.5rem,env(safe-area-inset-bottom))] left-1/2 z-[90] flex -translate-x-1/2 gap-3 border border-white/15 bg-black/80 px-3 py-1 font-mono text-[11px] text-white/70 max-sm:hidden">
      {HINTS.map(([button, label]) => (
        <span key={button} className="whitespace-nowrap">
          <span className="mr-1 font-bold text-yellow-300">{button}</span>{label}
        </span>
      ))}
    </div>
  );
}
