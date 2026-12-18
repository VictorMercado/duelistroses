import { useEffect, useState } from "react";
import { loadProfile, type Profile } from "@/net/api";
import { useMenuStore } from "@/stores/menuStore";
import { useActiveRose, useSessionStore } from "@/stores/sessionStore";
import { DotrPanel, DotrRoseCrest } from "./DotrKit";

const plaque = "dotr-plaque-btn px-3 py-2 font-['UtopiaStd',Georgia,serif] text-xs font-bold uppercase tracking-wider pointer-coarse:min-h-11";

const ROSE_NAMES = {
  red: "Red Rose",
  white: "White Rose",
  green: "Green Rose",
} as const;

/** Our initial / Rose badge: the button that opens the profile modal on mobile. */
export function AvatarButton({ onClick, className = "" }: { onClick: () => void; className?: string; }) {
  const name = useSessionStore((s) => s.user?.name ?? "");
  return (
    <button
      onClick={onClick}
      className={`flex size-10 shrink-0 items-center justify-center text-lg font-bold uppercase dotr-plaque-btn pointer-coarse:size-11 ${className}`}
      title="Profile & Rose Allegiance"
      aria-label="Profile"
      aria-haspopup="dialog"
    >
      {name.trim().charAt(0) || "?"}
    </button>
  );
}

/** Who we are, our Rose allegiance, our record at a glance, and where to go from here. */
export default function ProfileModal({ onClose }: { onClose: () => void; }) {
  const token = useSessionStore((s) => s.token);
  const user = useSessionStore((s) => s.user);
  const activeRose = useActiveRose();
  const setSession = useSessionStore((s) => s.setSession);
  const setRosePickerOpen = useSessionStore((s) => s.setRosePickerOpen);
  const { setScreen, showProfile } = useMenuStore();
  const [profile, setProfile] = useState<Profile | null>(null);

  useEffect(() => {
    if (!token || user?.guest) return;
    let live = true;
    loadProfile(token).then((p) => live && setProfile(p)).catch(() => { });
    return () => { live = false; };
  }, [token, user?.guest]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") onClose(); };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  if (!user) return null;
  const go = (action: () => void) => { onClose(); action(); };
  const r = profile?.record;

  return (
    <div className="fixed inset-0 z-[80] flex items-start justify-center bg-black/75 p-3 pt-[max(4rem,calc(env(safe-area-inset-top)+3.5rem))]" onClick={onClose}>
      <DotrPanel
        role="dialog"
        aria-modal="true"
        aria-label="Profile"
        crown="arch"
        borderPx={12}
        className="flex w-full max-w-sm flex-col gap-3.5 p-4"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center gap-3">
          <DotrRoseCrest rose={activeRose} className="size-13 shrink-0" />
          <div className="min-w-0 flex-1">
            <p className="truncate font-['UtopiaStd',Georgia,serif] text-xl font-bold uppercase tracking-wide dotr-theme-heading">{user.name}</p>
            <p className="text-xs dotr-muted-text">
              {ROSE_NAMES[activeRose]} · {user.guest ? "Guest" : "Duelist"}
              {user.admin && <span className="font-semibold text-fuchsia-400"> · admin</span>}
            </p>
          </div>
          <button className="self-start px-2 py-1 text-xs dotr-plaque-btn" aria-label="Close" onClick={onClose}>✕</button>
        </div>

        <div className="dotr-gold-rule" />

        {user.guest ? (
          <p className="text-xs dotr-muted-text">Guests have no permanent record. Create an account to keep your stats, decks and friends across devices.</p>
        ) : (
          <div className="grid grid-cols-3 gap-2 text-center">
            <Stat label="Duels" value={r ? String(r.games) : "…"} />
            <Stat label="Wins" value={r ? String(r.wins) : "…"} />
            <Stat label="Win rate" value={r ? (r.games ? `${Math.round((r.wins / r.games) * 100)}%` : "–") : "…"} />
          </div>
        )}

        <div className="grid grid-cols-2 gap-2">
          <button className={`${plaque} col-span-2 flex items-center justify-center gap-2`} onClick={() => go(() => setRosePickerOpen(true))}>
            <DotrRoseCrest rose={activeRose} className="size-4" />
            <span>Change Rose ({ROSE_NAMES[activeRose]})</span>
          </button>
          {!user.guest && <button className={`${plaque} col-span-2`} onClick={() => go(() => showProfile())}>👤 Full profile</button>}
          <button className={plaque} onClick={() => go(() => setScreen("decks"))}>🃏 Deck builder</button>
          <button className={plaque} onClick={() => go(() => setScreen("maps"))}>🗺 Map editor</button>
          {user.admin && <button className={`${plaque} col-span-2`} onClick={() => go(() => setScreen("admin"))}>🛡 Admin</button>}
          <button className={`${plaque} col-span-2 !text-rose-200`} onClick={() => go(() => setSession(null, null))}>Sign out</button>
        </div>
      </DotrPanel>
    </div>
  );
}

function Stat({ label, value }: { label: string; value: string; }) {
  return (
    <div className="p-2 dotr-subpanel">
      <p className="text-lg font-bold tabular-nums dotr-body-text">{value}</p>
      <p className="text-[10px] uppercase dotr-muted-text">{label}</p>
    </div>
  );
}
