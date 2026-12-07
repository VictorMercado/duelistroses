import { useMenuStore, type LobbyTab } from "@/stores/menuStore";
import { useSessionStore } from "@/stores/sessionStore";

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
 * page is open, in the same place on every page.
 *
 * Phones and tablets show one lobby panel at a time, so Start, Live and
 * Friends are the lobby's tabs there, then Decks, Maps and Settings (a
 * gear, to save room). Large screens show every
 * lobby panel at once and get a bar of their own at the top centre: Start,
 * Profile, Decks, Maps and Settings.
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
      className={`${title ? "flex-none px-3" : "flex-1 px-2"} truncate font-bold lg:flex-none lg:px-5 ${current ? "bg-yellow-600 text-black" : "text-white/70 hover:text-white"}`}
    >
      {label}
    </button>
  );

  return (
    <>
      <nav className={`pointer-events-auto fixed left-[max(0.75rem,env(safe-area-inset-left))] right-[max(0.75rem,env(safe-area-inset-right))] top-(--hud-top) z-50 flex h-9 gap-1 border border-white/20 bg-black/80 p-0.5 text-xs pointer-coarse:h-11 lg:hidden`} aria-label="Menu">
        {LOBBY_TABS.map((t) => tab(screen === "lobby" && lobbyTab === t.id, t.label, () => showLobbyTab(t.id), t.id))}
        {signedIn && SCREEN_TABS.map((t) => tab(screen === t.screen, t.label, () => setScreen(t.screen), t.screen))}
        {tab(screen === "settings", "⚙️", () => setScreen("settings"), "settings", "Settings")}
      </nav>
      <nav
        className="pointer-events-auto fixed left-1/2 top-(--hud-top) z-50 flex h-10 -translate-x-1/2 gap-1 border border-white/20 bg-black/80 p-0.5 font-mono text-sm max-lg:hidden"
        aria-label="Menu"
      >
        {tab(screen === "lobby", "Start", () => setScreen("lobby"), "start")}
        {signedIn && tab(screen === "profile" && !profileName, "Profile", () => showProfile(), "profile")}
        {signedIn && SCREEN_TABS.map((t) => tab(screen === t.screen, t.label, () => setScreen(t.screen), t.screen))}
        {tab(screen === "settings", "Settings", () => setScreen("settings"), "settings")}
      </nav>
    </>
  );
}
