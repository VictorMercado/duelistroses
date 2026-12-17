import { useMenuStore, type LobbyTab } from "@/stores/menuStore";
import { useSessionStore } from "@/stores/sessionStore";
import { OrnateGoldFrame } from "./DotrKit";
import { turnEarLeftUrl, turnEarRightUrl } from "./dotrAssets";

/** The lobby's own tabs (phones and tablets show one at a time). */
const LOBBY_TABS: { id: LobbyTab; label: string; }[] = [
  { id: "start", label: "Start" },
  { id: "live", label: "Live" },
  { id: "friends", label: "Friends" },
];
/** Tabs for the other menu screens (signed in only). */
const SCREEN_TABS = [
  { screen: "decks", label: "Decks" },
  { screen: "maps", label: "Maps" },
] as const;

/**
 * The menu's tab bar, drawn once by the menu's layout (App) above whichever
 * page is open, in the same place on every page — styled as an ornate
 * Duelists of the Roses gold-framed crimson war-room plaque.
 */
export default function MenuTabs() {
  const screen = useMenuStore((s) => s.screen);
  const lobbyTab = useMenuStore((s) => s.lobbyTab);
  const profileName = useMenuStore((s) => s.profileName);
  const setScreen = useMenuStore((s) => s.setScreen);
  const showLobbyTab = useMenuStore((s) => s.showLobbyTab);
  const showProfile = useMenuStore((s) => s.showProfile);
  const signedIn = useSessionStore((s) => !!s.token && !!s.user);

  const tab = (current: boolean, label: string, onClick: () => void, key: string, title?: string) => (
    <button
      key={key}
      onClick={onClick}
      aria-current={current ? "page" : undefined}
      aria-label={title}
      title={title}
      className={`${
        title ? "flex-none px-2.5 sm:px-3" : "flex-1 px-1 sm:px-2"
      } relative z-10 truncate font-['UtopiaStd',Georgia,serif] text-[11px] font-bold uppercase tracking-[0.03em] transition-all sm:text-xs sm:tracking-[0.08em] lg:flex-none lg:px-5 lg:text-sm ${
        current
          ? "dotr-bevel-crimson text-amber-200 ring-1 ring-amber-300/75 dotr-text-shadow"
          : "text-amber-100/75 hover:bg-amber-300/10 hover:text-amber-50 dotr-text-shadow"
      }`}
    >
      {label}
    </button>
  );

  return (
    <>
      <div aria-hidden className="pointer-events-none fixed inset-x-0 top-0 z-40 h-(--menu-top) bg-gradient-to-b from-black/95 via-black/80 to-transparent lg:hidden" />
      <nav
        className="pointer-events-auto fixed left-[max(0.75rem,env(safe-area-inset-left))] right-[max(0.75rem,env(safe-area-inset-right))] top-(--hud-top) z-50 flex h-9 gap-0.5 !bg-[#260604] p-1 text-xs dotr-menu-surface pointer-coarse:h-11 sm:gap-1 lg:hidden"
        aria-label="Menu"
      >
        <OrnateGoldFrame borderPx={8} />
        {LOBBY_TABS.map((t) => tab(screen === "lobby" && lobbyTab === t.id, t.label, () => showLobbyTab(t.id), t.id))}
        {signedIn && SCREEN_TABS.map((t) => tab(screen === t.screen, t.label, () => setScreen(t.screen), t.screen))}
        {tab(screen === "settings", "⚙", () => setScreen("settings"), "settings", "Settings")}
      </nav>

      <nav
        className="pointer-events-auto fixed left-1/2 top-(--hud-top) z-50 flex h-10 -translate-x-1/2 items-stretch gap-1 p-1 text-sm dotr-menu-surface max-lg:hidden"
        aria-label="Menu"
      >
        <OrnateGoldFrame borderPx={9} />
        <img
          src={turnEarLeftUrl}
          alt=""
          aria-hidden
          draggable={false}
          className="pointer-events-none absolute -left-[12px] top-1/2 z-30 h-[76%] w-auto -translate-y-1/2 select-none drop-shadow-[0_2px_3px_rgba(0,0,0,0.85)]"
        />
        <img
          src={turnEarRightUrl}
          alt=""
          aria-hidden
          draggable={false}
          className="pointer-events-none absolute -right-[12px] top-1/2 z-30 h-[76%] w-auto -translate-y-1/2 select-none drop-shadow-[0_2px_3px_rgba(0,0,0,0.85)]"
        />
        {tab(screen === "lobby", "Start", () => setScreen("lobby"), "start")}
        {signedIn && tab(screen === "profile" && !profileName, "Profile", () => showProfile(), "profile")}
        {signedIn && SCREEN_TABS.map((t) => tab(screen === t.screen, t.label, () => setScreen(t.screen), t.screen))}
        {tab(screen === "settings", "Settings", () => setScreen("settings"), "settings")}
      </nav>
    </>
  );
}
