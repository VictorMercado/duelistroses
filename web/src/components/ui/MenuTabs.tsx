import { useMenuStore, type LobbyTab } from "@/stores/menuStore";
import { useSessionStore } from "@/stores/sessionStore";
import { useUIStore } from "@/stores/uiStore";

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
 * The menu's tab bar, on every menu screen.
 *
 * Phones and tablets show one lobby panel at a time, so Start, Live and
 * Friends are the lobby's tabs there, then Decks and Maps; `className`
 * places that bar. Large screens show every lobby panel at once and get a
 * bar of their own at the top centre: Start, Profile, Decks, Maps and
 * Settings (which opens the settings panel over the current screen).
 */
export default function MenuTabs({ className = "" }: { className?: string; }) {
  const screen = useMenuStore((s) => s.screen);
  const lobbyTab = useMenuStore((s) => s.lobbyTab);
  const profileName = useMenuStore((s) => s.profileName);
  const setScreen = useMenuStore((s) => s.setScreen);
  const showLobbyTab = useMenuStore((s) => s.showLobbyTab);
  const showProfile = useMenuStore((s) => s.showProfile);
  const settingsOpen = useUIStore((s) => s.showControlPanel);
  const setSettingsOpen = useUIStore((s) => s.setShowControlPanel);
  const signedIn = useSessionStore((s) => !!s.token && !!s.user);

  const tab = (current: boolean, label: string, onClick: () => void, key: string) => (
    <button
      key={key}
      onClick={onClick}
      aria-current={current ? "page" : undefined}
      className={`flex-1 truncate px-2 font-bold lg:flex-none lg:px-5 ${current ? "bg-yellow-600 text-black" : "text-white/70 hover:text-white"}`}
    >
      {label}
    </button>
  );
  // Leaving a screen closes the settings panel, as the gear's own screens do.
  const go = (to: () => void) => () => { setSettingsOpen(false); to(); };

  return (
    <>
      <nav className={`pointer-events-auto flex h-9 gap-1 border border-white/20 bg-black/80 p-0.5 text-xs pointer-coarse:h-11 lg:hidden ${className}`} aria-label="Menu">
        {LOBBY_TABS.map((t) => tab(screen === "lobby" && lobbyTab === t.id, t.label, () => showLobbyTab(t.id), t.id))}
        {signedIn && SCREEN_TABS.map((t) => tab(screen === t.screen, t.label, () => setScreen(t.screen), t.screen))}
      </nav>
      <nav
        className="pointer-events-auto fixed left-1/2 top-(--hud-top) z-[70] flex h-10 -translate-x-1/2 gap-1 border border-white/20 bg-black/80 p-0.5 font-mono text-sm max-lg:hidden"
        aria-label="Menu"
      >
        {tab(screen === "lobby" && !settingsOpen, "Start", go(() => setScreen("lobby")), "start")}
        {signedIn && tab(screen === "profile" && !profileName && !settingsOpen, "Profile", go(() => showProfile()), "profile")}
        {signedIn && SCREEN_TABS.map((t) => tab(screen === t.screen && !settingsOpen, t.label, go(() => setScreen(t.screen)), t.screen))}
        {tab(settingsOpen, "Settings", () => setSettingsOpen(!settingsOpen), "settings")}
      </nav>
    </>
  );
}
