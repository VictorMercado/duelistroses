import { SEAT_COLORS } from "@/const";
import { hideBanner, useStageStore } from "@/stores/stageStore";

/**
 * A step of the duel announced as it plays, such as "FUSION" over an
 * opponent's fusion chain (near the top, clear of it): across the middle of the screen, in the colour of
 * the duelist doing it, for about a second (see game/director).
 */
export default function BeatBanner() {
  const banner = useStageStore((s) => s.banner);
  if (!banner) return null;
  const color = SEAT_COLORS[banner.seat] ?? "#ffffff";
  return (
    <div
      key={banner.key}
      onAnimationEnd={(e) => { if (e.target === e.currentTarget) hideBanner(); }}
      className={`beat-banner pointer-events-none fixed inset-x-0 ${banner.high ? "top-[10%]" : "top-[38%]"} z-[56] flex flex-col items-center gap-1 px-4 font-mono`}
      role="status"
    >
      <p className="max-w-[80vw] truncate border bg-black/80 px-3 py-0.5 text-xs font-bold sm:text-sm" style={{ color, borderColor: color }}>
        {banner.who}
      </p>
      <p className="text-3xl font-black text-white sm:text-5xl" style={{ textShadow: `0 0 18px ${color}, 0 0 4px #000` }}>
        {banner.title}
      </p>
    </div>
  );
}
