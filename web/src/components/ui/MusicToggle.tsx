import { useEffect, useRef, useState } from "react";
import { trackTitle, type MusicControls } from "@/hooks/useGameAudio";
import { OrnateGoldFrame } from "./DotrKit";
import { crestArchSmUrl } from "./dotrAssets";

export type MusicToggleAudioProps = Pick<
  MusicControls,
  "isPlaying" | "volume" | "toggleMusic" | "setVolume" | "tracks" | "track" | "choice" | "chooseTrack" | "skipTrack"
>;

type MusicToggleProps = MusicToggleAudioProps & {
  /** minimal: floating corner bar; full: inline inside settings; dotr: ornate Duelists of the Roses plaque above the turn counter. */
  style: "minimal" | "full" | "dotr";
};

const iconBtn =
  "flex h-8 w-8 shrink-0 items-center justify-center text-white hover:text-yellow-500 transition-colors pointer-coarse:h-10 pointer-coarse:w-10";

const dotrIconBtn =
  "flex h-5 w-5 sm:h-6 sm:w-6 shrink-0 cursor-pointer items-center justify-center text-amber-200 hover:text-white hover:brightness-125 transition-colors drop-shadow-[1px_1px_0_#000]";

/** Compact music bar (play/pause, now playing, skip, track picker & volume). */
export default function MusicToggle({
  isPlaying,
  volume,
  toggleMusic,
  setVolume,
  tracks,
  track,
  choice,
  chooseTrack,
  skipTrack,
  style,
}: MusicToggleProps) {
  const [open, setOpen] = useState(false);
  const lastVolRef = useRef(volume > 0 ? volume : 0.7);
  const root = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (volume > 0) lastVolRef.current = volume;
  }, [volume]);

  // Close the floating dropdown on an outside tap or Escape.
  useEffect(() => {
    if (!open || style === "full") return;
    const onDown = (e: PointerEvent) => {
      if (!root.current?.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpen(false);
    };
    window.addEventListener("pointerdown", onDown);
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("pointerdown", onDown);
      window.removeEventListener("keydown", onKey);
    };
  }, [open, style]);

  const title = track ? trackTitle(track) : choice ? trackTitle(choice) : "Shuffle";
  const muted = volume === 0;

  if (style === "dotr") {
    return (
      <div ref={root} className="relative z-50 w-[7.75rem] select-none sm:w-52 lg:w-60">
        {/* Top filigree mini-crown */}
        <img
          src={crestArchSmUrl}
          alt=""
          aria-hidden
          draggable={false}
          className="pointer-events-none absolute left-1/2 top-0 z-30 h-2.5 w-auto -translate-x-1/2 -translate-y-[70%] select-none drop-shadow-[0_1px_2px_#000] sm:h-3"
        />

        {/* Ornate crimson & gold music bar */}
        <div className="relative flex h-6 items-center gap-0.5 px-1.5 dotr-crimson-surface sm:h-7 sm:gap-1 sm:px-2">
          <OrnateGoldFrame borderPx={7} />

          <button
            type="button"
            onClick={toggleMusic}
            className={`relative z-10 ${dotrIconBtn}`}
            aria-label={isPlaying ? "Pause soundtrack" : "Play soundtrack"}
            title={isPlaying ? "Pause soundtrack" : "Play soundtrack"}
          >
            {isPlaying ? (
              <svg className="h-3 w-3 sm:h-3.5 sm:w-3.5" fill="currentColor" viewBox="0 0 20 20">
                <path d="M6 4h3v12H6zM11 4h3v12h-3z" />
              </svg>
            ) : (
              <svg className="h-3 w-3 sm:h-3.5 sm:w-3.5" fill="currentColor" viewBox="0 0 20 20">
                <path d="M6 4l10 6-10 6z" />
              </svg>
            )}
          </button>

          <button
            type="button"
            onClick={() => setOpen((o) => !o)}
            className="relative z-10 flex h-[17px] min-w-0 flex-1 cursor-pointer items-center gap-1 overflow-hidden px-1.5 text-left dotr-bevel-crimson hover:brightness-115 sm:h-5 sm:px-2"
            title={`Soundtrack: ${title}`}
            aria-expanded={open}
            aria-label="Music options"
          >
            <span
              className={`shrink-0 text-[10px] font-black leading-none sm:text-xs ${
                isPlaying ? "text-amber-300" : "text-white/45"
              }`}
            >
              ♪
            </span>
            <span className="truncate font-sans text-[10px] font-extrabold tracking-wide text-amber-50 dotr-text-shadow sm:text-xs">
              {title}
            </span>
          </button>

          {tracks.length > 1 && (
            <button
              type="button"
              onClick={skipTrack}
              className={`relative z-10 max-sm:hidden ${dotrIconBtn}`}
              aria-label="Next song"
              title="Next song"
            >
              <svg className="h-3.5 w-3.5" fill="currentColor" viewBox="0 0 20 20">
                <path d="M4 4l8 6-8 6zM13 4h3v12h-3z" />
              </svg>
            </button>
          )}

          <button
            type="button"
            onClick={() => setOpen((o) => !o)}
            className={`relative z-10 ${dotrIconBtn}`}
            aria-expanded={open}
            aria-label="Music options"
            title="Choose soundtrack & volume"
          >
            <svg
              className={`h-3 w-3 transition-transform ${open ? "rotate-180" : ""}`}
              fill="currentColor"
              viewBox="0 0 20 20"
            >
              <path d="M5 7l5 6 5-6z" />
            </svg>
          </button>
        </div>

        {/* Floating Ornate DotR Soundtrack & Volume Dropdown */}
        {open && (
          <div className="absolute left-1/2 top-full z-50 mt-1.5 flex w-60 -translate-x-1/2 flex-col gap-2 p-2.5 text-white dotr-crimson-surface shadow-[0_12px_30px_rgba(0,0,0,0.92)] sm:w-68 sm:p-3">
            <OrnateGoldFrame borderPx={10} />

            {/* Header row inside dropdown */}
            <div className="relative z-10 flex items-center justify-between gap-2 border-b border-amber-500/30 pb-1">
              <span className="font-serif text-[11px] font-extrabold uppercase tracking-[0.14em] text-amber-200 dotr-text-shadow">
                Soundtrack
              </span>
              {tracks.length > 1 && (
                <button
                  type="button"
                  onClick={skipTrack}
                  className="flex cursor-pointer items-center gap-1 border border-amber-500/45 bg-black/60 px-1.5 py-0.5 font-sans text-[10px] font-bold text-amber-100 hover:border-amber-300"
                  title="Skip to another track"
                >
                  <span>Next</span>
                  <svg className="h-2.5 w-2.5" fill="currentColor" viewBox="0 0 20 20">
                    <path d="M4 4l8 6-8 6zM13 4h3v12h-3z" />
                  </svg>
                </button>
              )}
            </div>

            {/* Custom DotR track list */}
            {tracks.length > 0 && (
              <div
                role="listbox"
                aria-label="Choose the soundtrack song"
                className="relative z-10 flex max-h-48 flex-col gap-0.5 overflow-y-auto border border-amber-500/35 bg-black/65 p-1"
              >
                <button
                  type="button"
                  role="option"
                  aria-selected={choice === ""}
                  onClick={() => chooseTrack("")}
                  className={`flex cursor-pointer items-center justify-between gap-2 px-2 py-1 text-left font-sans text-xs font-extrabold dotr-text-shadow transition-colors ${
                    choice === ""
                      ? "dotr-bevel-teal border border-amber-400/75 text-amber-100"
                      : "border border-transparent text-amber-50/85 hover:bg-white/10 hover:text-white"
                  }`}
                >
                  <span className="truncate">✦ Shuffle</span>
                  {choice === "" && track && (
                    <span className="max-w-24 truncate text-[10px] font-normal text-cyan-200/85">
                      {trackTitle(track)}
                    </span>
                  )}
                </button>
                {tracks.map((name) => {
                  const selected = choice === name;
                  const playingNow = track === name;
                  return (
                    <button
                      key={name}
                      type="button"
                      role="option"
                      aria-selected={selected}
                      onClick={() => chooseTrack(name)}
                      className={`flex cursor-pointer items-center justify-between gap-2 px-2 py-1 text-left font-sans text-xs font-bold dotr-text-shadow transition-colors ${
                        selected
                          ? "dotr-bevel-teal border border-amber-400/75 text-amber-100"
                          : "border border-transparent text-white/85 hover:bg-white/10 hover:text-white"
                      }`}
                    >
                      <span className="truncate">{trackTitle(name)}</span>
                      {playingNow && (
                        <span className="shrink-0 text-xs font-black text-amber-300" title="Now playing">
                          ♪
                        </span>
                      )}
                    </button>
                  );
                })}
              </div>
            )}

            {/* Gold-accented volume bar */}
            <div className="relative z-10 flex items-center gap-2 px-1.5 py-1 dotr-bevel-crimson">
              <button
                type="button"
                onClick={() => setVolume(muted ? lastVolRef.current : 0)}
                className="cursor-pointer text-xs leading-none text-amber-200 hover:text-white"
                aria-label={muted ? "Unmute music" : "Mute music"}
                title={muted ? "Unmute" : "Mute"}
              >
                {muted ? "🔇" : "🔊"}
              </button>
              <input
                type="range"
                min="0"
                max="100"
                value={Math.round(volume * 100)}
                onChange={(e) => setVolume(Number(e.target.value) / 100)}
                aria-label="Music volume"
                className="h-1.5 flex-1 cursor-pointer appearance-none border border-black/80 bg-black/75 [&::-moz-range-thumb]:h-3.5 [&::-moz-range-thumb]:w-3.5 [&::-moz-range-thumb]:cursor-pointer [&::-moz-range-thumb]:border [&::-moz-range-thumb]:border-black [&::-moz-range-thumb]:bg-amber-400 [&::-webkit-slider-thumb]:h-3.5 [&::-webkit-slider-thumb]:w-3.5 [&::-webkit-slider-thumb]:cursor-pointer [&::-webkit-slider-thumb]:appearance-none [&::-webkit-slider-thumb]:border [&::-webkit-slider-thumb]:border-black [&::-webkit-slider-thumb]:bg-amber-400"
              />
              <span className="w-8 text-right font-sans text-[11px] font-extrabold tabular-nums text-amber-100 dotr-text-shadow">
                {Math.round(volume * 100)}%
              </span>
            </div>
          </div>
        )}
      </div>
    );
  }

  return (
    <div ref={root} className={`relative z-50 font-mono text-sm ${style === "full" ? "w-full" : "w-56"}`}>
      <div className="flex items-center border border-white/20 bg-black/80 text-white">
        <button
          onClick={toggleMusic}
          className={iconBtn}
          aria-label={isPlaying ? "Pause soundtrack" : "Play soundtrack"}
          title={isPlaying ? "Pause" : "Play"}
        >
          {isPlaying ? (
            <svg className="h-4 w-4" fill="currentColor" viewBox="0 0 20 20">
              <path d="M6 4h3v12H6zM11 4h3v12h-3z" />
            </svg>
          ) : (
            <svg className="h-4 w-4" fill="currentColor" viewBox="0 0 20 20">
              <path d="M6 4l10 6-10 6z" />
            </svg>
          )}
        </button>

        <button
          onClick={() => setOpen((o) => !o)}
          className="min-w-0 flex-1 truncate px-1 text-left text-xs hover:text-yellow-500"
          title={title}
          aria-expanded={open}
          aria-label="Music options"
        >
          <span className={isPlaying ? "text-yellow-500/90" : "text-gray-400"}>♪</span> {title}
        </button>

        {tracks.length > 1 && (
          <button onClick={skipTrack} className={iconBtn} aria-label="Next song" title="Next song">
            <svg className="h-4 w-4" fill="currentColor" viewBox="0 0 20 20">
              <path d="M4 4l8 6-8 6zM13 4h3v12h-3z" />
            </svg>
          </button>
        )}

        <button
          onClick={() => setOpen((o) => !o)}
          className={iconBtn}
          aria-expanded={open}
          aria-label="Music options"
          title="Music options"
        >
          <svg className={`h-3 w-3 transition-transform ${open ? "rotate-180" : ""}`} fill="currentColor" viewBox="0 0 20 20">
            <path d="M5 7l5 6 5-6z" />
          </svg>
        </button>
      </div>

      {open && (
        <div
          className={`${
            style === "full" ? "mt-1" : "absolute left-0 top-full mt-1 w-full shadow-lg"
          } flex flex-col gap-2 border border-white/20 bg-black/90 p-2 text-white`}
        >
          {tracks.length > 0 && (
            <select
              value={choice}
              onChange={(e) => chooseTrack(e.target.value)}
              className="w-full cursor-pointer border border-white/20 bg-black/60 px-1 py-1 text-xs text-white outline-none hover:border-yellow-500 focus:border-yellow-500"
              aria-label="Choose the soundtrack song"
            >
              <option value="">🎲 Shuffle</option>
              {tracks.map((name) => (
                <option key={name} value={name}>
                  {trackTitle(name)}
                </option>
              ))}
            </select>
          )}

          <div className="flex items-center gap-2 text-xs text-gray-400">
            <span aria-hidden>{muted ? "🔇" : "🔊"}</span>
            <input
              type="range"
              min="0"
              max="100"
              value={volume * 100}
              onChange={(e) => setVolume(Number(e.target.value) / 100)}
              aria-label="Music volume"
              className="h-1 flex-1 cursor-pointer appearance-none bg-gray-700 [&::-moz-range-thumb]:h-3 [&::-moz-range-thumb]:w-3 [&::-moz-range-thumb]:cursor-pointer [&::-moz-range-thumb]:border-0 [&::-moz-range-thumb]:bg-yellow-500 [&::-webkit-slider-thumb]:h-3 [&::-webkit-slider-thumb]:w-3 [&::-webkit-slider-thumb]:cursor-pointer [&::-webkit-slider-thumb]:appearance-none [&::-webkit-slider-thumb]:bg-yellow-500"
            />
            <span className="w-8 text-right tabular-nums">{Math.round(volume * 100)}%</span>
          </div>
        </div>
      )}
    </div>
  );
}
