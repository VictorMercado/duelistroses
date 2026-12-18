import { Canvas, extend, useFrame, useThree } from "@react-three/fiber";
import { OrbitControls } from "@react-three/drei";
import { Suspense, useEffect, useRef } from "react";
import { TOUCH, Vector3 } from "three";
import { useCameraFocus } from "@/stores/cameraFocus";
import { Perf } from "r3f-perf";
import { useUIStore } from "@/stores/uiStore";
import { selectPerspective, selectRole, useGameStore } from "@/stores/gameStore";
import { setDuelRose } from "@/stores/sessionStore";
import { roseOf } from "@/game/rose";
import GameBoard from "@/components/game/GameBoard";
import FusionSequence, { AnnouncementGuard } from "@/components/game/FusionSequence";
import { useAnnouncing } from "@/stores/announcing";
import { paceClock } from "@/game/pace";
import ControlPanel from "@/components/ui/ControlPanel";
import MenuTabs from "@/components/ui/MenuTabs";
import RoseAllegianceModal from "@/components/ui/RoseAllegianceModal";
import MusicToggle from "@/components/ui/MusicToggle";
import FPSCounter from "@/components/ui/FPSCounter";
import Hud from "@/components/ui/Hud";
import Lobby, { WaitingRoom } from "@/components/ui/Lobby";
import Builder from "@/components/ui/Builder";
import AdminDashboard from "@/components/ui/AdminDashboard";
import ProfilePage from "@/components/ui/Profile";
import TestTools from "@/components/ui/TestTools";
import Controller from "@/components/ui/Controller";
import { DisplayBadge } from "@/components/ui/ArenaDisplay";
import { startDisplaySync, useArenaView } from "@/game/arenaDisplay";
import { bindRenderer } from "@/game/cardTextures";
import ActivationFlash from "@/components/ui/ActivationFlash";
import BeatBanner from "@/components/ui/BeatBanner";
import BattleOverlay from "@/components/ui/BattleOverlay";
import CardPreview from "@/components/ui/CardPreview";
import { useMenuStore } from "@/stores/menuStore";
import DestinyBanner from "@/components/ui/DestinyBanner";
import RarityCelebration from "@/components/ui/RarityCelebration";
import LifeGlow, { AtkDropFloat } from "@/components/ui/LifeGlow";
import { ActionBar, AdminPanel, ThinkingPanel, ChoiceDialog, EventLog, FocusPortals, GameOver, GraveyardView, HandView, PausedOverlay, TilePreview, TurnRow } from "@/components/ui/GameOverlays";
import { BaseHolographicMaterial } from "@/shaders/BaseHolographic";
import { GodRaysMaterial } from "@/shaders/GodRays";
import { FoilMaterial } from "@/shaders/Foil";
import { useHudInsets } from "@/stores/hudInsets";
import { useGameAudio } from "@/hooks/useGameAudio";
import { useWakeLock } from "@/hooks/useWakeLock";
import { startInteraction, useInteraction } from "@/game/interaction";
import { countFrame } from "@/game/frameStats";
import { startKeyboard } from "@/input/keyboard";
import { startGamepad } from "@/input/gamepad";
import { startUiNav } from "@/input/uiNav";
import PadHints from "@/components/ui/PadHints";
import { session } from "@/net/session";
import { useReplayStore } from "@/net/replay";
import { ReplayBar, ReplayLoading } from "@/components/ui/Replays";
import { watchRenderer } from "@/net/errorReport";

extend({ BaseHolographicMaterial, GodRaysMaterial, FoilMaterial });

const DEG = Math.PI / 180;

function leave() {
  session.disconnect();
  // Drop ?room= so the lobby does not immediately rejoin.
  if (window.location.search) window.history.replaceState(null, "", window.location.pathname);
}

// Store fields the 3D scene never draws: a change to only these needs no new frame.
// (The latency ping alone arrives every few seconds.)
const UNDRAWN_GAME = new Set(["latency", "log", "thoughts", "deadline", "status", "players"]);
const UNDRAWN_INTERACTION = new Set(["handIndex", "choiceIndex", "device", "busy", "preview", "tilePreview", "handSeat"]);

/** True when some field outside `undrawn` changed. */
function drawnChange(undrawn: Set<string>) {
  return (state: object, previous: object) => {
    const before = previous as Record<string, unknown>;
    for (const [key, value] of Object.entries(state)) if (value !== before[key] && !undrawn.has(key)) return true;
    return false;
  };
}
const gameChanged = drawnChange(UNDRAWN_GAME);
const interactionChanged = drawnChange(UNDRAWN_INTERACTION);

/** Draws a new frame whenever game, input or display state changes; the canvas renders on demand. */
function RenderOnChange() {
  const invalidate = useThree((s) => s.invalidate);
  useEffect(() => {
    const redraw = () => invalidate();
    const stops = [
      useGameStore.subscribe((state, previous) => { if (gameChanged(state, previous)) invalidate(); }),
      useInteraction.subscribe((state, previous) => { if (interactionChanged(state, previous)) invalidate(); }),
      useUIStore.subscribe(redraw),
    ];
    return () => stops.forEach((stop) => stop());
  }, [invalidate]);
  useFrame(countFrame);
  return null;
}

const FOV = 20;
const TAN_HALF_FOV = Math.tan((FOV / 2) * DEG);
// The fixed camera looks down at the board from this angle (OrbitControls' polar angle).
const POLAR = 136 * DEG;
// Straight down: the arena display laid flat on a table (see ArenaDisplay), seen from any side.
const POLAR_FLAT = 90 * DEG;
// Screen space kept clear of the board for the HUD: the seat panels on top,
// the action bar below, and a little at the sides. In CSS pixels.
// Phones stack the action bar in two rows.
const marginFor = (width: number) => ({ top: width < 640 ? 122 : 154, bottom: width < 640 ? 112 : 136, side: 6 });
// Phones and tablets (below Tailwind's lg) in the menu: the lobby's panel covers the top
// of the screen, so the board rests at the bottom, this far (CSS px) above the edge.
const MENU_BOTTOM_MARGIN = 16;
const LG = 1024;
// How far a pinch can bring the fixed camera in, as a share of the fitted distance.
const MIN_ZOOM = 0.35;

/**
 * How far back the fixed camera stands, and how far up the board it aims, so the
 * board fills the screen between the HUD at the top and the action bar below.
 * Seen at an angle the near edge looks bigger than the far one, so aiming at the
 * board's middle would leave it off-centre; the aim is shifted to even it out.
 */
function fitCamera(size: number, width: number, height: number, polar = POLAR, anchorBottom = false, hud?: { top: number; bottom: number; }) {
  // In a duel the HUD's measured edges (it is scaled and laid out per screen) win over the fixed guesses.
  const base = marginFor(width);
  const measured = hud && hud.top > 0 && hud.bottom > 0 ? { ...base, top: hud.top + 8, bottom: hud.bottom + 8 } : base;
  const MARGIN = anchorBottom ? { ...base, bottom: MENU_BOTTOM_MARGIN } : measured;
  const aspect = width / Math.max(1, height);
  // Where the board may reach, in normalised screen units (-1..1).
  const top = 1 - (2 * MARGIN.top) / height;
  const bottom = -1 + (2 * MARGIN.bottom) / height;
  const side = 1 - (2 * MARGIN.side) / width;
  if (top <= bottom || side <= 0) return { distance: size + 14, aim: 0 };

  // Camera axes: it sits along `back` from its target, with `up` its screen up.
  const back = { y: Math.cos(polar), z: Math.sin(polar) };
  const up = { y: Math.sin(polar), z: -Math.cos(polar) };
  const half = size / 2 + 0.1;
  const boardZ = 1; // GameBoard's group sits at z = 1

  // Screen extents of the board for a camera `d` back from (0, aim, 0).
  const extents = (d: number, aim: number) => {
    let high = -Infinity, low = Infinity, wide = 0;
    for (const y of [-half, half]) {
      const vy = y - aim - back.y * d;
      const vz = boardZ - back.z * d;
      const depth = -(vy * back.y + vz * back.z);
      const sy = (vy * up.y + vz * up.z) / (depth * TAN_HALF_FOV);
      high = Math.max(high, sy);
      low = Math.min(low, sy);
      wide = Math.max(wide, half / (depth * TAN_HALF_FOV * aspect));
    }
    return { high, low, wide };
  };

  // Settle the aim and the distance together: the aim keeps the board inside
  // the free band, the distance makes it just fit.
  let distance = size + 14;
  let aim = 0;
  for (let i = 0; i < 40; i++) {
    const e = extents(distance, aim);
    distance *= Math.max((e.high - e.low) / (top - bottom), e.wide / side);
    const centred = extents(distance, aim);
    // Screen units per world unit of aim, near enough for the next step.
    const perUnit = (centred.high - centred.low) / (2 * half);
    // Shift only by what spills past the band. When the height decides the fit
    // that centres the board; when the width does (a narrow screen, with height
    // to spare) it leaves the aim alone, as moving it would only shrink the board.
    const spill = Math.max(0, centred.high - top) - Math.max(0, bottom - centred.low);
    aim += spill / Math.max(perUnit, 1e-3) * 0.8;
  }
  // Rest the board on the bottom of the band instead (a raised aim lowers it on screen).
  if (anchorBottom) {
    for (let i = 0; i < 40; i++) {
      // Lower on screen is nearer the camera, so keep refitting the size too.
      const fitted = extents(distance, aim);
      distance *= Math.max((fitted.high - fitted.low) / (top - bottom), fitted.wide / side);
      const e = extents(distance, aim);
      const perUnit = (e.high - e.low) / (2 * half);
      aim += (e.low - bottom) / Math.max(perUnit, 1e-3) * 0.8;
    }
  }
  return { distance, aim };
}

// How long the camera takes to close in on a focus (see cameraFocus), and to go back.
const FOCUS_IN = 0.8;
const FOCUS_OUT = 0.7;
const easeInOut = (t: number) => (t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2);

type Controls = { target: Vector3; enabled: boolean; update: () => void; };

/**
 * Closes the camera in on what a board effect asks for (see cameraFocus),
 * centred on screen and seen from the same angle, then eases it back to
 * where the player had it. The controls are off meanwhile (see useAnnouncing),
 * so nothing clamps or fights the move.
 */
function CameraFocus({ controls }: { controls: { current: Controls | null; }; }) {
  const camera = useThree((s) => s.camera);
  const playing = useGameStore((s) => s.view !== null);
  // Where the camera was before it closed in, and how far in it is (0..1).
  const home = useRef<{ position: Vector3; target: Vector3; } | null>(null);
  const last = useRef<{ x: number; y: number; z: number; zoom: number; } | null>(null);
  const progress = useRef(0);
  const scratch = useRef({ target: new Vector3(), offset: new Vector3(), close: new Vector3() });

  // Leaving the duel: the camera is refitted from scratch (see Camera), nothing to go back to.
  useEffect(() => {
    if (playing) return;
    home.current = null;
    progress.current = 0;
    useCameraFocus.setState({ focus: null, active: false });
  }, [playing]);

  useFrame((state, delta) => {
    const c = controls.current;
    const { focus, active } = useCameraFocus.getState();
    if (!c || !active) return;
    if (!home.current) {
      home.current = { position: camera.position.clone(), target: c.target.clone() };
      progress.current = 0;
    }
    if (focus) last.current = focus;
    const to = last.current;
    const dt = Math.min(delta, 0.05);
    progress.current = focus ? Math.min(1, progress.current + dt / FOCUS_IN) : Math.max(0, progress.current - dt / FOCUS_OUT);
    const from = home.current;
    const { target, offset, close } = scratch.current;
    if (!to || (!focus && progress.current <= 0)) {
      // Back where it was: the player has the camera again.
      camera.position.copy(from.position);
      c.target.copy(from.target);
      camera.lookAt(c.target);
      home.current = null;
      last.current = null;
      useCameraFocus.setState({ active: false });
      state.invalidate();
      return;
    }
    const k = easeInOut(progress.current);
    target.copy(from.target).lerp(close.set(to.x, to.y, to.z), k);
    offset.copy(from.position).sub(from.target);
    offset.multiplyScalar(1 + (to.zoom - 1) * k);
    camera.position.copy(target).add(offset);
    c.target.copy(target);
    camera.lookAt(target);
    state.invalidate(); // the board renders on demand: keep frames coming
  });
  return null;
}

/** Camera and its controls. Inside the canvas so it can fit the board to the screen's shape. */
function Camera() {
  const enableZoom = useUIStore((s) => s.enableZoom);
  const enableRotate = useUIStore((s) => s.enableRotate);
  const enablePan = useUIStore((s) => s.enablePan);
  const free = useUIStore((s) => s.enableFreeCamera);
  // In the menu the camera frames the map shown there (see GameBoard).
  const backdropSize = useMenuStore((s) => s.backdrop?.size);
  const size = useGameStore((s) => s.view?.size) ?? backdropSize ?? 7;
  const width = useThree((s) => s.size.width);
  const height = useThree((s) => s.size.height);
  const hud = useHudInsets();
  const controls = useRef<{ target: { x: number; y: number; z: number; }; getDistance: () => number; update: () => void; object: { position: { set: (x: number, y: number, z: number) => void; }; }; } | null>(null);
  const invalidate = useThree((s) => s.invalidate);
  const playing = useGameStore((s) => s.view !== null);
  // The arena display can look straight down, to lie on a table.
  const display = useArenaView();
  const arenaFlat = useUIStore((s) => s.arenaFlat);
  const flat = display && arenaFlat;
  const polar = flat ? POLAR_FLAT : POLAR;
  // An announcement (a fusion, a battle...) holds the camera still, so it stays centred in full view.
  const announcing = useAnnouncing();

  // The board fills whatever screen it is on, big monitor, portrait phone or
  // a phone on its side, between the HUD's top and bottom; pinch to go closer.
  const fit = fitCamera(size, width, height, polar, !playing && width < LG, playing ? hud : undefined);
  const distance = fit.distance;
  const aim = free ? 0 : fit.aim;

  // Start fully zoomed out, the whole board in view: on load, when the screen's
  // shape or the board's size changes the fit, and on going between the menu
  // and a duel. Without this the camera keeps three's default spot, 5 units
  // away, which the zoom limits allow, so it starts zoomed in.
  useEffect(() => {
    const c = controls.current;
    if (free || !c) return;
    // The controls' own camera, placed on the fixed viewing angle at the fitted distance.
    c.object.position.set(0, aim + Math.cos(polar) * distance, Math.sin(polar) * distance);
    c.target.x = 0;
    c.target.y = aim;
    c.target.z = 0;
    c.update();
    invalidate();
  }, [invalidate, distance, aim, free, playing, polar]);

  return (
    <>
    <CameraFocus controls={controls as never} />
    <OrbitControls
      ref={controls as never}
      target={[0, aim, 0]}
      enabled={!announcing}
      enableDamping={false}
      enableZoom={enableZoom}
      enableRotate={enableRotate}
      enablePan={enablePan}
      screenSpacePanning
      touches={{ ONE: free ? TOUCH.ROTATE : TOUCH.PAN, TWO: free ? TOUCH.DOLLY_PAN : TOUCH.DOLLY_ROTATE }}
      minPolarAngle={free ? 1 * DEG : polar}
      maxPolarAngle={free ? 179 * DEG : polar}
      minAzimuthAngle={free ? -89 * DEG : 0}
      maxAzimuthAngle={free ? 89 * DEG : 0}
      // The fixed camera can pinch / wheel in for a closer look, but never further out than the fit.
      minDistance={free ? 0.2 : enableZoom ? distance * MIN_ZOOM : distance}
      maxDistance={free ? 100 : distance}
      onChange={(e) => {
        // Keep the board on screen when panning with the fixed camera.
        const c = e?.target as typeof controls.current | undefined;
        const target = c?.target;
        if (!c || !target || free) return;
        // Zoomed in, panning reaches further so the whole board stays reachable.
        const zoomed = Math.max(0, Math.min(1, (distance - c.getDistance()) / (distance * (1 - MIN_ZOOM))));
        const range = size / 3 + (size / 6) * zoomed;
        target.x = Math.max(-range, Math.min(range, target.x));
        target.y = Math.max(-range, Math.min(range, target.y));
        target.z = Math.max(-range, Math.min(range, target.z));
      }}
    />
    </>
  );
}

/**
 * The sandbox's arena display test: the controlled seat's phone, as it is
 * while a display shows the board, in a phone-sized frame beside the board,
 * so its hand, d-pad and buttons can be tried with the board in view.
 */
function PhonePreview() {
  return (
    <div className="absolute bottom-2 right-2 z-20 h-[min(800px,calc(var(--app-h,100dvh)-1rem))] w-[min(390px,45vw)] overflow-hidden rounded-[1.5rem] border-4 border-neutral-700 shadow-2xl max-sm:w-[calc(100vw-1rem)] max-sm:h-[60dvh]">
      <div className="relative h-full w-full">
        <Controller />
      </div>
    </div>
  );
}

/**
 * The 3D scene. It subscribes to settings only, never to game state, so playing never re-renders it.
 * It renders on demand: a frame is drawn only when something changed or is animating, so an idle
 * board costs no GPU time (and no battery).
 */
function Scene() {
  const showStats = useUIStore((s) => s.show3jsStats);
  const lowPower = useUIStore((s) => s.lowPower);

  return (
    <Canvas className="canvas" frameloop={showStats ? "always" : "demand"} camera={{ fov: FOV, near: 0.2, far: 150 }} dpr={lowPower ? [1, 1.5] : [1, 2]} onCreated={({ gl, clock }) => { watchRenderer(gl.getContext(), gl.domElement); bindRenderer(gl); paceClock(clock); }}>
      <color attach="background" args={["black"]} />
      <ambientLight intensity={5} />
      <Suspense fallback={null}>
        <GameBoard />
      </Suspense>
      {/* Outside the board's group: it is held in front of the camera, not on the table. */}
      <FusionSequence />
      <Camera />
      <RenderOnChange />
      {/* The stats only measure frames that are drawn: while they show, the board draws every frame (and costs battery). */}
      {showStats && <Perf style={{ position: "absolute", top: 0, left: "30%", transform: "translateX(-50%)", width: "20rem" }} />}
    </Canvas>
  );
}

export default function App() {
  const showControlPanel = useUIStore((s) => s.showControlPanel);
  const arenaTest = useUIStore((s) => s.arenaTest);
  const setShowControlPanel = useUIStore((s) => s.setShowControlPanel);
  const showFPS = useUIStore((s) => s.showFPS);
  const status = useGameStore((s) => s.status);
  const inGame = useGameStore((s) => s.view !== null);
  // In a duel the page wears the rose of the seat played or watched, not the account's.
  const duelRose = useGameStore((s) => (s.view ? roseOf(s.room, s.view, Math.max(0, selectPerspective(s))) : null));
  useEffect(() => {
    setDuelRose(duelRose);
  }, [duelRose]);
  useEffect(() => () => setDuelRose(null), []);
  const menuScreen = useMenuStore((s) => s.screen);
  // Watching a recorded duel: the board as a spectator sees it, with the replay's controls.
  const replaying = useReplayStore((s) => s.doc !== null);
  // The duel is won: the HUD clears away, leaving the field, its cards and the
  // last blow (the battle, the shadow realm) to play out, then the result.
  const finale = useGameStore((s) => s.view?.phase === "finished");
  const hud = !finale;
  // With an arena display in the room, the board is on the display and phones are controllers.
  const role = useGameStore(selectRole);
  // A sandbox trying the arena display out: a phone's controller sits beside the board.
  const phoneTest = useGameStore((s) => !!s.sandbox) && arenaTest;
  const audio = useGameAudio();
  useWakeLock(role === "display");
  // In a duel settings open in a panel at the side; the menu has a Settings page of its own.
  const settingsHere = status !== "idle";

  // Input sources and the interaction machine are wired once for the page.
  useEffect(() => {
    startInteraction();
    startDisplaySync();
    const stopKeyboard = startKeyboard();
    const stopGamepad = startGamepad();
    const stopUiNav = startUiNav();
    return () => { stopKeyboard(); stopGamepad(); stopUiNav(); };
  }, []);

  return (
    <div className="fixed inset-x-0 top-0 h-[var(--app-h,100dvh)] w-full overflow-hidden bg-black">
      {/* The board is always there: an empty field behind the menu, the duel once one starts.
          A controller has none: the board is on the arena display. */}
      {/* Beside the phone preview (see PhonePreview) the board takes the rest of a wide screen. */}
      {!(inGame && role === "controller") && (
        <div className={`absolute inset-y-0 left-0 ${inGame && phoneTest ? "right-0 sm:right-[calc(min(390px,45vw)+1rem)]" : "right-0"}`}>
          <Scene />
        </div>
      )}

      {status === "idle" && (menuScreen === "admin" ? <AdminDashboard /> : (
        // One layout for the menu's pages: the tab bar stays put while the page
        // under it changes, and every page starts below it (--menu-top). Its
        // own stacking layer, so a page's dialogs (z-60 and up) cover the bar.
        <div className="pointer-events-none absolute inset-0 z-40">
          <MenuTabs />
          {menuScreen === "lobby" ? <Lobby /> : menuScreen === "profile" ? <ProfilePage /> : menuScreen === "settings" ? <ControlPanel page controlsRef={{ current: null }} {...audio} /> : <Builder />}
          <RoseAllegianceModal />
        </div>
      ))}
      {/* Our cards that reached a new rarity in the duel, celebrated on our return to the lobby. */}
      {status === "idle" && menuScreen === "lobby" && <RarityCelebration />}
      {status !== "idle" && !inGame && !replaying && <WaitingRoom onLeave={leave} />}

      {inGame && role === "controller" && (
        <>
          {/* The graveyard opens inside the controller (see Controller). */}
          <Controller />
          <ChoiceDialog />
          <PausedOverlay />
          <GameOver onLeave={leave} />
          <CardPreview />
          <TilePreview />
        </>
      )}

      {inGame && role === "display" && (
        <>
          {hud && <Hud audio={audio} />}
          {hud && <EventLog />}
          <AnnouncementGuard />
          <DestinyBanner />
          <BeatBanner />
          <BattleOverlay />
          <ActivationFlash />
          <LifeGlow kind="heal" />
          <LifeGlow kind="damage" />
          <AtkDropFloat />
          <PausedOverlay />
          <GameOver onLeave={leave} />
          {hud && <DisplayBadge />}
        </>
      )}

      <ReplayLoading />
      <PadHints />
      {inGame && replaying && (
        <>
          {hud && (
            <>
              <Hud audio={audio} />
              <EventLog />
              <AdminPanel />
              <FocusPortals />
              <HandView />
              <TurnRow />
              <GraveyardView />
            </>
          )}
          <AnnouncementGuard />
          <DestinyBanner />
          <BeatBanner />
          <BattleOverlay />
          <ActivationFlash />
          <LifeGlow kind="heal" />
          <LifeGlow kind="damage" />
          <AtkDropFloat />
          <CardPreview />
          <TilePreview />
          {/* Read-only: Hand (tap a deck leader to pick whose), Inspect, Graveyard. */}
          {hud && <ActionBar />}
          <ReplayBar />
        </>
      )}

      {inGame && !replaying && role === "board" && (
        <>
          {hud && (
            <>
              <Hud audio={audio} />
              <EventLog />
              <AdminPanel />
              <ThinkingPanel />
              <TestTools />
              {phoneTest ? <PhonePreview /> : (
                <>
                  <FocusPortals />
                  <HandView />
                  <ActionBar />
                  <TurnRow />
                </>
              )}
              <ChoiceDialog />
              {/* With the phone preview, the graveyard opens in the phone, as it would. */}
              {!phoneTest && <GraveyardView />}
            </>
          )}
          <AnnouncementGuard />
          <DestinyBanner />
          <BeatBanner />
          <BattleOverlay />
          <ActivationFlash />
          <LifeGlow kind="heal" />
          <LifeGlow kind="damage" />
          <AtkDropFloat />
          <PausedOverlay />
          <GameOver onLeave={leave} />
          <CardPreview />
          <TilePreview />
        </>
      )}

      {/* In a duel on phones and tablets the gear sits under your own HUD panel, and this one
          only shows to close the open panel. Desktops keep it here, in the top-right corner. */}
      {settingsHere && !(inGame && finale) && <button
        onClick={() => setShowControlPanel(!showControlPanel)}
        className={`fixed right-[max(0.5rem,env(safe-area-inset-right))] top-(--hud-top) z-[70] ${inGame && !showControlPanel ? "hidden lg:flex" : "flex"} h-9 w-9 items-center justify-center  border border-white/20 bg-black/80 text-sm text-white hover:border-yellow-500 pointer-coarse:h-11 pointer-coarse:w-11`}
        title="Settings"
        aria-label="Settings"
      >
        {showControlPanel ? "⚔️" : "⚙️"}
      </button>}
      {settingsHere && showControlPanel && (
        <div className="absolute top-0 z-[60] flex h-full w-full justify-end md:pointer-events-none">
          <ControlPanel controlsRef={{ current: null }} {...audio} />
        </div>
      )}
      <div className={`absolute left-2 top-2 z-[70] hidden flex-row gap-2 ${inGame && finale ? "" : "xl:flex"}`}>
        {showFPS && <FPSCounter style="minimal" />}
        {!(inGame && hud && role !== "controller") && <MusicToggle {...audio} style="minimal" />}
      </div>
    </div>
  );
}
