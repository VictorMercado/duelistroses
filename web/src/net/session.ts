import { selectRole, useGameStore } from '@/stores/gameStore';
import { useSessionStore } from '@/stores/sessionStore';
import { useMenuStore } from '@/stores/menuStore';
import { cardName, catalogCard, ensureCatalog } from '@/game/catalog';
import { playSfx, playSfxBatch, preloadSfx, type Sfx } from '@/game/sfx';
import { DESTROYING, isDestruction } from '@/game/destruction';
import { hearCastsOnBoard } from '@/game/castSounds';
import { isRitualCast } from '@/stores/ritualStore';
import { readyCards } from '@/game/preload';

import { useFusionStore } from '@/stores/fusionStore';
import { finishBattle, showBanner, showBattle, untilShifted, useStageStore } from '@/stores/stageStore';
import { terrainAt } from '@/game/terrain';
import { director, pause, type ShowRun } from '@/game/director';
import { initialStage, splitBeats, stageStep } from '@/game/beats';
import { showDestiny } from '@/stores/destinyStore';
import { earnRarity } from '@/stores/rarityStore';
import { clearActivations, flashHeld, showFlash, whenUnheld, type FlashCard } from '@/stores/activationStore';
import { wsUrl } from './api';
import { useVoiceStore, voice } from './voice';
import { crumb, reportError } from './errorReport';
import type { Action, AdminTool, GameEvent, GameView, LobbyMessage, RoomInfo, SandboxReplayDoc, Selection, ServerMessage } from './protocol';
import { rarityInfo } from '@/const';
import type { Rarity } from '@/types';

/** How long a duel's first state may wait for its cards' art before it is shown anyway. */
const FIRST_STATE_WAIT_MS = 3000;

type Listener = (ackId: number | undefined, error?: string) => void;

const MAX_RECONNECTS = 6;

/** How long a step waits for a card put on the board to land, before what follows it. */
const LAND_MS = 650;
/** How long a step that changes the board but has no popup or effect of its own is given to be seen. */
const STEP_MS: Record<string, number> = { attack: 700, move: 380, position: 300, reveal: 380, summon: 450, leader: 380, damage: 500, terrain: 450, control: 450 };
/** How long a spell/trap announcement leads before its board effect animations and effect sounds begin. */
const CAST_EFFECT_DELAY_MS = 650;
/** How long a spell with no effect of its own on the board glows where it was cast before what follows. */
const CAST_GLOW_MS = 550;
/** The longest one fusion chain may play before the duel goes on without it. */
const FUSION_CAP_MS = 15000;
/** Reasons a card left the field as part of a merge: fused, knocked out by a newer card, or used up as a power-up. */
const MERGED = new Set(['fusion', 'replaced', 'used']);

/** Spell effects that strike down the caster's row and column: Raigeki's lightning (see components/game/Lightning). */
export const CROSS_STRIKES = new Set(['destroyCross']);
/** Spells that swallow the whole field into a black hole (Dark Hole): see components/game/DarkHole. */
export const VOIDS = new Set(['destroyAll']);

/**
 * The connection to a room. It sends intents, and feeds what the server
 * answers into the game store. There is no optimistic update and so nothing to
 * roll back: an action shows on the board when the server says it happened,
 * which on a healthy connection is a few milliseconds later.
 */
/** The LP a direct attack in these events took off a deck leader, if any got through. */
function directHit(events: GameEvent[]) {
  return events.find((e) => e.type === 'damage' && e.text === 'direct attack' && (e.amount ?? 0) > 0);
}

class Session {
  private ws: WebSocket | null = null;
  private room = '';
  /** A state has arrived on this connection (see FIRST_STATE_WAIT_MS). */
  private dealt = false;
  private watch: string | undefined;
  private cursorTimer: ReturnType<typeof setTimeout> | null = null;
  private cursorSent = 0;
  private wanted = false;
  private attempts = 0;
  private retry: ReturnType<typeof setTimeout> | null = null;
  private pinger: ReturnType<typeof setInterval> | null = null;
  private nextId = 1;
  private listeners = new Set<Listener>();

  /** Called with the id of our action each time the server answers one. */
  onAnswer(listener: Listener) {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  }

  constructor() {
    // A phone drops the socket while the tab sleeps or the network changes, and
    // the timed retries may run out meanwhile: try again as soon as it is back.
    if (typeof window !== 'undefined') {
      const wake = () => { if (document.visibilityState === 'visible') this.reconnect(); };
      window.addEventListener('online', wake);
      document.addEventListener('visibilitychange', wake);
    }
    // A phone used as a controller has no board: it only follows along.
    director.setAudience(() => selectRole(useGameStore.getState()) !== 'controller');
    voice.setSender((message) => { if (this.ws?.readyState === WebSocket.OPEN) this.ws.send(JSON.stringify(message)); });
  }

  /** The room we are in, or were in when the connection dropped. */
  get roomId() { return this.wanted ? this.room : ''; }

  /**
   * Tries the room again right away, after the connection dropped. The seat is
   * kept on the server for the whole duel, so this resumes the same game.
   */
  reconnect() {
    if (!this.wanted || this.ws) return;
    if (this.retry) clearTimeout(this.retry);
    this.retry = null;
    this.attempts = 0;
    this.open();
  }

  /**
   * Joins a room to play, or to watch it: through a player, a seat, a team, or
   * as an administrator (see wsUrl). 'display' joins as the room's arena
   * display: the board on a shared screen, while the players use their phones.
   */
  connect(room: string, watch?: string) {
    preloadSfx(); // ready before the first event of the duel
    this.disconnect();
    useMenuStore.getState().setNotice('');
    this.room = room;
    this.watch = watch;
    this.wanted = true;
    this.attempts = 0;
    this.open();
  }

  disconnect() {
    this.wanted = false;
    voice.leave(false);
    if (this.retry) clearTimeout(this.retry);
    if (this.pinger) clearInterval(this.pinger);
    this.retry = this.pinger = null;
    if (this.ws) {
      this.ws.onclose = this.ws.onmessage = this.ws.onopen = null;
      this.ws.close(1000);
      this.ws = null;
    }
    this.cut();
    useGameStore.getState().reset();
    this.predicted.clear();
    for (const waiter of this.replayWaiters.values()) waiter.reject(new Error('Disconnected'));
    this.replayWaiters.clear();
    this.onSandboxReset?.();
    this.served = null;
  }

  /**
   * Sounds already played for actions still waiting on the server, by action
   * id. The server's answer to an action carries its id: those sounds are left
   * out of it, so they are not heard twice. A refusal just forgets them.
   */
  private predicted = new Map<number, Sfx[]>();
  private replaySeq = 1_500_000_000;
  private replayWaiters = new Map<number, { resolve: (doc: SandboxReplayDoc) => void; reject: (err: Error) => void; }>();
  private onSandboxReset: (() => void) | null = null;

  /** Registers a cleanup hook called when the live room resets/disconnects (used by net/replay). */
  setSandboxResetHook(hook: (() => void) | null) {
    this.onSandboxReset = hook;
  }

  /**
   * Starts playing back a recorded duel (see net/replay): there is no
   * connection, the replay player feeds the states in with playback. We
   * watch through nobody, with nothing hidden, as an administrator would.
   */
  startPlayback(room: RoomInfo) {
    preloadSfx();
    this.disconnect();
    this.dealt = false;
    const store = useGameStore.getState();
    store.setRoom(room, -1, -1, false, false, null, false);
    store.setStatus('open');
  }

  /** The last state the server sent, untouched by previews (see game/animationPreview). */
  private served: GameView | null = null;
  get lastServed() { return this.served; }

  nextPlaybackSeq() {
    return this.replaySeq++;
  }

  /** Returns the board to the last live server state after a sandbox replay. */
  restoreLive() {
    if (this.served) this.playback(this.replaySeq++, this.served, []);
  }

  /** Requests the recorded sandbox frames as a replay document over the live socket. */
  requestSandboxReplay(): Promise<SandboxReplayDoc> {
    return new Promise((resolve, reject) => {
      const id = this.adminTool({ op: 'replay' });
      if (!id) { reject(new Error('Not connected')); return; }
      const timer = setTimeout(() => {
        this.replayWaiters.delete(id);
        reject(new Error('Timed out loading sandbox replay'));
      }, 10000);
      this.replayWaiters.set(id, {
        resolve: (doc) => { clearTimeout(timer); resolve(doc); },
        reject: (err) => { clearTimeout(timer); reject(err); },
      });
    });
  }

  /**
   * One state of a replay, as if the server had sent it. Without events it
   * lands as is, with no animation or sound: a jump, not a step.
   */
  playback(seq: number, state: GameView, events: GameEvent[] = []) {
    if (!events.length) this.cut();
    this.handle({ t: 'state', seq, state, events });
  }

  /** Stops whatever is being shown and drops what is waiting (leaving, or a replay jumping). */
  private cut() {
    director.reset();
    useFusionStore.getState().clear();
    useStageStore.getState().clear();
    clearActivations();
  }

  /**
   * Sends an action; returns its id, or 0 when there is no connection.
   * `sounds` play at once, without waiting for the server to confirm the
   * action (see predicted).
   */
  send(action: Action, sounds: [Sfx, number?][] = []): number {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) return 0;
    const id = this.nextId++;
    this.ws.send(JSON.stringify({ t: 'action', id, a: action }));
    crumb('action', `#${id} ${action.type}`, action as unknown as Record<string, unknown>);
    if (sounds.length) {
      playSfxBatch(sounds);
      this.predicted.set(id, sounds.map(([name]) => name));
      // Answers come back in order: anything older has been answered or lost.
      for (const old of this.predicted.keys()) if (old < id - 20) this.predicted.delete(old);
    }
    return id;
  }

  /** An administrator's test tool; returns its id, or 0 when there is no connection. */
  adminTool(tool: AdminTool): number {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) return 0;
    const id = this.nextId++;
    this.ws.send(JSON.stringify({ t: 'admin', id, ...tool }));
    return id;
  }

  /** Ends a duel between computer players only (its host or an administrator): the room closes for everyone. */
  endBotsDuel() {
    this.ws?.send(JSON.stringify({ t: 'end' }));
  }

  /** Seat and team changes, and starting, while the room is a lobby. */
  lobby(message: LobbyMessage) {
    this.ws?.send(JSON.stringify(message));
  }

  /**
   * Tells the room where we are pointing. Sent at most every 60 ms, always
   * ending on the latest position, so a held direction does not flood the
   * socket and the last square is never lost.
   */
  cursor(x: number, y: number) {
    const flush = () => {
      this.cursorTimer = null;
      this.cursorSent = performance.now();
      if (this.ws?.readyState === WebSocket.OPEN) this.ws.send(JSON.stringify({ t: 'cursor', x, y }));
    };
    if (this.cursorTimer) clearTimeout(this.cursorTimer);
    const wait = 60 - (performance.now() - this.cursorSent);
    if (wait <= 0) flush();
    else this.cursorTimer = setTimeout(flush, wait);
  }

  /** Tells the arena display what we have picked up and where it may go (see Room.selection). */
  selection(sel: Selection) {
    if (this.ws?.readyState === WebSocket.OPEN) this.ws.send(JSON.stringify({ t: 'sel', ...sel }));
  }

  /**
   * Turns this connection into the room's arena display, in place (see
   * Room.becomeDisplay): reconnecting would give up the seat that entitles us
   * to it first. Reconnects after this come back as the display.
   */
  becomeDisplay() {
    if (this.ws?.readyState !== WebSocket.OPEN) return false;
    this.watch = 'display';
    this.ws.send(JSON.stringify({ t: 'display' }));
    return true;
  }

  /** As the arena display: how it has turned the board, for the phones' d-pads (see Room.orient). */
  orient(quarters: number, seatControls: boolean, flat: boolean) {
    if (this.ws?.readyState === WebSocket.OPEN) this.ws.send(JSON.stringify({ t: 'orient', num: quarters, on: seatControls, flat }));
  }

  /** Whether we joined the room as its arena display. */
  get isDisplay() { return this.watch === 'display'; }

  chat(text: string) {
    this.ws?.send(JSON.stringify({ t: 'chat', text }));
  }

  /** A player silences, or allows, spectator chat for the room. */
  muteSpectators(on: boolean) {
    this.ws?.send(JSON.stringify({ t: 'mute', on }));
  }

  /** Pauses (or resumes) a duel against computer players. */
  pause(on: boolean) {
    this.ws?.send(JSON.stringify({ t: 'pause', on }));
  }

  /**
   * As a spectator watching through one side, watches through `seat` instead
   * (see Room.rewatch). A reconnect then comes back watching that seat.
   */
  watchSeat(seat: number) {
    if (this.ws?.readyState !== WebSocket.OPEN) return false;
    this.ws.send(JSON.stringify({ t: 'watch', seat }));
    // Watching a team stays watching a team; a player or a seat becomes that seat.
    if (!this.watch?.startsWith('team:')) this.watch = `seat:${seat}`;
    else {
      const team = useGameStore.getState().room?.seats[seat]?.team;
      if (team !== undefined) this.watch = `team:${team}`;
    }
    return true;
  }

  rematch() {
    this.ws?.send(JSON.stringify({ t: 'rematch' }));
  }

  private open() {
    const { token, deckId } = useSessionStore.getState();
    const game = useGameStore.getState();
    if (!token) return;
    game.setStatus(this.attempts === 0 ? 'connecting' : 'reconnecting');

    // Card names and art come from the catalog; load it alongside.
    ensureCatalog().catch((error: Error) => game.pushLog(error.message, 'bad'));

    this.dealt = false;
    const ws = new WebSocket(wsUrl(this.room, token, deckId, this.watch));
    this.ws = ws;

    ws.onopen = () => {
      this.attempts = 0;
      useGameStore.getState().setStatus('open');
      const ping = () => ws.readyState === WebSocket.OPEN && ws.send(JSON.stringify({ t: 'ping', ts: performance.now() }));
      ping();
      this.pinger = setInterval(ping, 5000);
    };

    ws.onmessage = (event) => {
      let message: ServerMessage;
      try { message = JSON.parse(event.data as string); } catch { return; }
      if (message.t === 'state') this.served = message.state;
      this.handle(message);
    };

    ws.onclose = (event) => {
      crumb('ws', `closed ${event.code}${event.reason ? ` ${event.reason}` : ''}`, { attempts: this.attempts, wanted: this.wanted });
      if (this.pinger) clearInterval(this.pinger);
      this.ws = null;
      if (!this.wanted) return;
      const store = useGameStore.getState();
      // 4000 + an HTTP status: the server turned us away (see refuseWS in
      // api/api.go). Its reason was already logged; trying again won't help.
      // 4410: an administrator closed the room. There is nothing left to
      // show, so back to the menu, saying why.
      // 4409: we joined the same room from another screen, which took over.
      if (event.code === 4410 || event.code === 4409) {
        this.listeners.forEach((listener) => listener(undefined, event.reason || 'Room closed'));
        this.disconnect();
        useMenuStore.getState().setNotice(event.reason || (event.code === 4409 ? 'You joined this room from another screen.' : 'This room was closed.'));
        return;
      }
      if (event.code >= 4000 && event.code < 5000) {
        this.wanted = false;
        this.listeners.forEach((listener) => listener(undefined, event.reason || 'Refused by the server'));
        store.setStatus('closed');
        return;
      }
      // Any action still in flight will never be answered on this socket.
      this.listeners.forEach((listener) => listener(undefined, 'Connection lost'));
      if (this.attempts >= MAX_RECONNECTS) {
        store.setStatus('closed');
        store.pushLog('Could not reach the game server.', 'bad');
        reportError('websocket', `Gave up reconnecting to room ${this.room} after ${MAX_RECONNECTS} tries (last close ${event.code})`);
        return;
      }
      store.setStatus('reconnecting');
      // The seat is kept server side, so reconnecting resumes the same duel.
      this.retry = setTimeout(() => this.open(), 400 * 2 ** this.attempts++);
    };
  }

  private handle(message: ServerMessage) {
    const store = useGameStore.getState();
    switch (message.t) {
      case 'welcome':
        store.setRoom(message.room, message.you.seat, message.you.watch, !!message.you.admin, !!message.you.tools, message.you.sandbox ?? null, !!message.you.display);
        voice.rejoin(); // a new connection starts out of voice
        break;
      case 'voice':
        // A message with it: the host has kept us out of voice chat.
        if (message.message) { voice.leave(false); useVoiceStore.setState({ error: message.message }); break; }
        voice.onRoster(message.cid, message.peers ?? [], message.ice);
        break;
      case 'rtc':
        void voice.onSignal(message.cid, message.data as Parameters<typeof voice.onSignal>[1]);
        break;
      case 'room':
        store.setRoom(message.room);
        break;
      case 'sandbox':
        store.setSandbox(message.sandbox);
        break;
      case 'sandboxReplay': {
        const waiter = message.id ? this.replayWaiters.get(message.id) : undefined;
        if (message.id) this.replayWaiters.delete(message.id);
        waiter?.resolve(message.replay);
        break;
      }
      case 'state': {
        if (message.cut) {
          this.cut();
          this.onSandboxReset?.();
        }
        // States are shown one after another, in the order they came, each
        // step by step (see present). The first state of a connection waits
        // (briefly) for its cards' art, so the opening hand can be played the
        // moment the duel shows.
        const first = !this.dealt;
        this.dealt = true;
        const ready = ensureCatalog().catch(() => { })
          .then(() => (first ? readyCards([...message.state.hand, ...message.state.cards].map((c) => c.num), FIRST_STATE_WAIT_MS) : undefined));
        void director.enqueue(async (run) => {
          await ready;
          if (run.live) await this.present(message, run);
        });
        break;
      }
      case 'error':
        crumb('answer', `#${message.id ?? '-'} refused: ${message.message}`);
        if (message.id) {
          this.predicted.delete(message.id);
          const waiter = this.replayWaiters.get(message.id);
          if (waiter) {
            this.replayWaiters.delete(message.id);
            waiter.reject(new Error(message.message));
          }
        }
        store.pushLog(message.message, 'bad');
        playSfx('cant');
        this.listeners.forEach((listener) => listener(message.id, message.message));
        break;
      case 'thought':
        store.pushThought({ seat: message.seat, name: message.name, text: message.message, action: message.action ?? '' });
        break;
      case 'say':
        store.pushLog(`${this.seatName(message.seat)}: “${message.message}”`, 'say');
        break;
      case 'chat':
        store.pushLog(`${message.name}${message.spectator ? ' (spectator)' : ''}: ${message.message}`, 'chat');
        playSfx('blip', 0.2);
        break;
      case 'cursor':
        store.setCursor(message.cid, message.gone ? null : { name: message.name ?? '', seat: message.seat, x: message.x, y: message.y, spectator: !!message.spectator });
        break;
      case 'sel':
        store.setSelection(message.cid, { ...message.sel, seat: message.seat });
        break;
      case 'pong':
        store.setLatency(Math.round(performance.now() - message.ts));
        break;
    }
  }

  private seatName(seat: number) {
    return useGameStore.getState().room?.seats[seat]?.name || `Seat ${seat + 1}`;
  }

  /**
   * Shows one server state: applies it, then plays what it set off one step
   * at a time (see game/director and game/beats). Until a step plays, the
   * board still shows the cards it takes away and hides the ones it brings in.
   *
   * A fusion chain is announced (when it is not ours), played back, then its
   * card lands, then the cards it used up go to the graveyard, then whatever
   * happens to the card next (crushed by its terrain...) follows as its own step.
   */
  private async present(message: Extract<ServerMessage, { t: 'state'; }>, run: ShowRun) {
    const events = message.events ?? [];
    const store = useGameStore.getState();
    const prior = store.view;
    // The sounds we played when sending the action this answers.
    const heard = new Set(message.id ? this.predicted.get(message.id) : []);
    if (message.id) this.predicted.delete(message.id);
    const chained = chainsOf(events);

    const lpOverrides = !run.hurry && prior && events.some((e) => e.type === 'attack' && e.target != null && (e.target !== -1 || directHit(events)))
      ? Object.fromEntries(prior.seats.map((s) => [s.index, s.lp]))
      : null;
    useStageStore.setState({ ...initialStage(prior, message.state, events), lpOverrides, battle: null });
    store.applyState(message.state, message.deadline ?? 0, message.id);
    // A card just drawn: its art, ready before it is played.
    void readyCards(message.state.hand.map((c) => c.num), 0);
    this.listeners.forEach((listener) => listener(message.id));

    // Cards a merge used up, shown going to the graveyard once the card they made has landed.
    const merged: FlashCard[] = [];
    for (const [i, step] of splitBeats(events).entries()) {
      if (!run.live) return;
      await this.playStep(step, i, { run, seq: message.seq, events, prior, view: message.state, heard, chained, merged });
    }
    if (merged.length && run.live) await this.popup(run, merged.splice(0));
    // Ground the steps did not account for shows as the state has it.
    if (run.live) {
      finishBattle();
      const st = useStageStore.getState();
      if (st.terrain || st.staged.length || st.fallen.length) useStageStore.setState({ terrain: null, staged: [], fallen: [] });
    }
  }

  /** One step of a state (see present). */
  private async playStep(step: GameEvent[], index: number, ctx: {
    run: ShowRun; seq: number; events: GameEvent[]; prior: GameView | null; view: GameView;
    heard: Set<Sfx>; chained: Map<number, boolean>; merged: FlashCard[];
  }) {
    const { run } = ctx;
    const store = useGameStore.getState();
    const perspective = store.seat >= 0 ? store.seat : store.watch;
    const chains = step.filter((e) => e.type === 'fusionChain' && e.steps?.length);

    // 1. Someone else's fusion is announced as it plays (step 4), not before
    // (a chain of power-ups only just plays).
    const announce = (chain: GameEvent) => chain.seat !== perspective && chain.steps!.some((s) => s.kind === 'fuse');

    const sounds: [Sfx, number?][] = [];
    for (const event of step) this.report(event, sounds, ctx.chained);
    // A fusion chain plays the merges' sounds as each one happens.
    // Ground about to be reshaped on the board is heard from its animation, in step with it (see GameBoard's Tiles).
    // Spellbinding effects play their own frame-synced lock audio (Spellbinding / SwordsOfRevealingLight).
    const shifting = !run.hurry && !!useStageStore.getState().terrain && step.some((e) => e.type === 'terrain');
    const binding = !run.hurry && step.some((e) => e.type === 'spellbound');
    const fresh = sounds.filter(([name]) => !ctx.heard.has(name) && !(shifting && name === 'terrain') && !(binding && name === 'bind'))
      .filter(([name]) => !ctx.chained.size || (name !== 'bonk' && name !== 'powerup' && name !== 'cardIn'));
    const { cards: shown, merged } = this.popupCards(step, ctx.events, chains.length > 0);
    let cards = shown;

    // 2. A spell or trap going off is announced in a popup of its own, while
    // its effect plays on the board at the same time (step 3); the cards it
    // destroys are shown once both are over. Destroyed cards are seen and
    // heard through the destruction layer (game/destruction), never here.
    const casts = !run.hurry && step.some((e) => (e.type === 'spell' || e.type === 'trap') && e.num != null && e.num >= 0);
    // Mirror Force is heard only through the cards it destroys.
    const quiet = casts && step.some((e) => e.type === 'trap' && catalogCard(e.num ?? -1)?.effect?.op === 'trapMirrorForce');
    // A spell or trap the board shows going off is heard from that animation, in step with it
    // (see components/game/SpellCasts), unless the LP it changes says more (see playSfxBatch).
    const covered = fresh.some(([name]) => name === 'lifePoints' || name === 'lifeAttack');
    const onBoard = casts && !quiet && step.some((e) => (e.type === 'spell' || e.type === 'trap') && !isRitualCast(e, step));
    // (Not when its sound already played as we sent it: see predicted.)
    const unheard = fresh.some(([name]) => name === 'spell' || name === 'trap');
    if (onBoard && unheard && !covered) hearCastsOnBoard(step);
    const batch = onBoard ? fresh.filter(([name]) => name !== 'spell' && name !== 'trap') : fresh;
    // Queued before the board's effects hear of the step, so a hold they put
    // on the popups (holdFlash) holds only the ones after it.
    const announced = casts ? this.popup(run, cards.filter((c) => !c.destroyed)) : null;
    if (casts) cards = cards.filter((c) => c.destroyed);

    // Let the spell/trap announcement read briefly before its board effects
    // and sounds begin, so the popup clears as the effect unfolds.
    if (casts) {
      await pause(run, CAST_EFFECT_DELAY_MS);
      if (!run.live) return;
    }
    if (!quiet) playSfxBatch(batch);

    // A battle, or a direct attack that gets through to a deck leader, is announced in the battle overlay.
    const battleAttack = !run.hurry ? step.find((e) => e.type === 'attack' && e.target != null && (e.target !== -1 || directHit(step))) : undefined;
    const direct = battleAttack?.target === -1;
    if (battleAttack) {
      // Battle-destroyed cards are animated inside BattleOverlay, so skip the redundant step-5 popup.
      cards = cards.filter((c) => !c.destroyed);
      const findCard = (id?: number) => (id == null ? undefined : ctx.view.cards.find((c) => c.id === id) ?? ctx.prior?.cards.find((c) => c.id === id));
      const findNum = (id?: number) => {
        const c = findCard(id);
        if (c && c.num >= 0) return c.num;
        const ev = [...step, ...ctx.events].find((e) => e.cardId === id && e.num != null && e.num >= 0);
        return ev?.num ?? -1;
      };
      const attCard = findCard(battleAttack.cardId);
      const attNum = battleAttack.num != null && battleAttack.num >= 0 ? battleAttack.num : findNum(battleAttack.cardId);
      const attDef = catalogCard(attNum);
      const hit = direct ? directHit(step) : undefined;
      // A deck leader defends with its LP, before the hit.
      const leader = hit ? (ctx.prior ?? ctx.view).seats.find((s) => s.index === hit.seat) : undefined;
      const defCard = direct ? undefined : findCard(battleAttack.target);
      const defNum = leader ? leader.leaderNum
        : battleAttack.targetNum != null && battleAttack.targetNum >= 0 ? battleAttack.targetNum : findNum(battleAttack.target);
      const defDef = catalogCard(defNum);
      const defSeat = hit?.seat ?? defCard?.owner
        ?? step.find((e) => e.cardId === battleAttack.target)?.seat
        ?? (battleAttack.seat === 0 ? 1 : 0);
      const defDefense = !direct && (battleAttack.targetDefense ?? defCard?.defense ?? false);
      const attStat = battleAttack.amount ?? attCard?.atk ?? attDef?.atk ?? 0;
      const attBase = attDef?.atk ?? attStat;
      const attDelta = attStat - attBase;
      const defStat = leader ? leader.lp : battleAttack.targetAmount ?? (defDefense
        ? (defCard && !defCard.hidden ? defCard.def : defDef?.def ?? 0)
        : (defCard && !defCard.hidden ? defCard.atk : defDef?.atk ?? 0));
      const defBase = (defDefense ? defDef?.def : defDef?.atk) ?? defStat;
      const defDelta = defStat - defBase;
      const tiles = useStageStore.getState().terrain ?? ctx.view.tiles;
      const terrain = terrainAt({ size: ctx.view.size, tiles }, battleAttack.x, battleAttack.y);
      const damageEvt = hit ?? step.find((e) => e.type === 'damage' && e.text === 'battle');
      const attBonusEvt = step.find((e) => e.type === 'battleBonus' && e.cardId === battleAttack.cardId && (e.amount ?? 0) !== 0);
      const defBonusEvt = !direct ? step.find((e) => e.type === 'battleBonus' && e.cardId === battleAttack.target && (e.amount ?? 0) !== 0) : undefined;
      const done = showBattle({
        terrain,
        attacker: {
          seat: battleAttack.seat,
          who: this.seatName(battleAttack.seat),
          num: attNum,
          stat: attStat,
          atk: attStat,
          def: Math.max(0, (attDef?.def ?? 0) + attDelta),
          bonus: attDelta,
          rarity: attCard?.rarity,
          defense: false,
          battleBonus: attBonusEvt ? { amount: attBonusEvt.amount!, vs: attBonusEvt.text ?? '' } : undefined,
          fell: step.some((e) => isDestruction(e) && e.cardId === battleAttack.cardId),
        },
        defender: {
          seat: defSeat,
          who: this.seatName(defSeat),
          num: defNum,
          stat: defStat,
          atk: defDefense ? Math.max(0, (defDef?.atk ?? 0) + defDelta) : defStat,
          def: defDefense ? defStat : Math.max(0, (defDef?.def ?? 0) + defDelta),
          bonus: defDelta,
          rarity: defCard?.rarity,
          defense: defDefense,
          leader: direct,
          team: leader?.team,
          battleBonus: defBonusEvt ? { amount: defBonusEvt.amount!, vs: defBonusEvt.text ?? '' } : undefined,
          fell: !direct && step.some((e) => isDestruction(e) && e.cardId === battleAttack.target),
        },
        damage: damageEvt && (damageEvt.amount ?? 0) > 0
          ? { seat: damageEvt.seat, who: this.seatName(damageEvt.seat), amount: damageEvt.amount! }
          : undefined,
      });
      await run.step(() => done, 6000);
      if (!run.live) return;
    }

    // 3. The board catches up to this step, and its events go out to the
    // board's effects.
    useStageStore.getState().advance(stageStep(step, ctx.prior, ctx.view));
    // The overlay already showed (and sounded) a direct hit: the board's blade of wind would only repeat it.
    useStageStore.setState({ attackAnnounced: direct });
    store.publishEvents(step);
    // Direct attacks on deck leaders wait for their wind slash (see AttackSlashes).
    if (!run.hurry && !battleAttack && step.some((e) => e.type === 'attack')) await run.step(() => whenUnheld(), 4000);
    // The ground a field spell reshapes falls away and the new rises before what follows (see GameBoard's Tiles).
    if (!run.hurry && step.some((e) => e.type === 'terrain')) await run.step(() => untilShifted(), 4000);
    // A duelist knocked out is dragged into the shadow realm (see ShadowRealm) before anything after it, the result included.
    if (!run.hurry && step.some((e) => e.type === 'eliminated')) await run.step(() => whenUnheld(), 6000);
    if (casts && (step.some(isDestruction) || flashHeld())) {
      // The spell's effect and the cards it destroys hold the popups while
      // they play (see holdFlash); otherwise it glows where it was cast a moment.
      if (flashHeld()) await run.step(() => whenUnheld(), 6500);
      else await pause(run, CAST_GLOW_MS);
    }
    // The announcement plays out before anything after it.
    if (announced) await announced;
    if (!run.live) return;

    // 4. The fusion chain plays, in front of the board.
    for (const [i, chain] of chains.entries()) {
      if (run.hurry) continue;
      const key = `${ctx.seq}:${index}:${i}`;
      const after = ctx.events.slice(ctx.events.indexOf(chain) + 1);
      const summon = after.find((e) => e.type === 'summon' && e.seat === chain.seat);
      // The banner shows over the fusion while it plays, which outlasts it.
      if (announce(chain)) void showBanner('FUSION', this.seatName(chain.seat), chain.seat, true);
      useFusionStore.getState().push({ key, seat: chain.seat, steps: chain.steps!, resultId: summon?.cardId ?? -1, mine: chain.seat === perspective });
      await run.step(() => untilFused(key), FUSION_CAP_MS);
      // Cut short (a hidden tab, a stalled frame): the board goes on without it.
      useFusionStore.getState().finish(key);
    }

    // 5. What the step did, in a popup: the effects that went off (unless
    // announced already) and the cards that left the field. A merge's cards
    // wait for the card they made.
    ctx.merged.push(...merged);
    const lands = step.some((e) => e.type === 'summon');
    if (lands && ctx.merged.length) {
      await pause(run, LAND_MS);
      cards.unshift(...ctx.merged.splice(0));
    }
    if (cards.length) await this.popup(run, cards);
    else if (!battleAttack) await pause(run, Math.max(0, ...step.map((e) => STEP_MS[e.type] ?? 0)));
  }

  /** Shows a popup, waiting for it unless the director is hurrying. */
  private async popup(run: ShowRun, cards: FlashCard[]) {
    const shown = showFlash(cards);
    if (!run.hurry) await run.step(() => shown, 9000);
  }

  /**
   * A step's popup: the cards whose effects went off, then every card that
   * left the field or the hand for the graveyard (or was banished), whatever
   * the reason. A spell already shown going off is not shown again for being
   * used up, and the cards our own fusions from the hand used up or knocked
   * out are left out (we know). In a step with a fusion chain, the cards it
   * merged come back as `merged`, to be shown once its card has landed.
   */
  private popupCards(step: GameEvent[], events: GameEvent[], chain: boolean): { cards: FlashCard[]; merged: FlashCard[]; } {
    const known = (e: GameEvent) => e.num != null && e.num >= 0;
    const cards: FlashCard[] = step.filter((e) => ACTIVATIONS.has(e.type) && known(e))
      .map((e) => ({ num: e.num!, seat: e.seat, who: this.seatName(e.seat) }));
    const unshown = [...cards];
    const merged: FlashCard[] = [];
    // Cards we played from our hand merging: we chose them, so we know where
    // they went. Merges made by moving a card on the board are still shown,
    // and the others at the table always get the popup.
    const me = useGameStore.getState().seat;
    const fromMyHand = events.some((e) => e.type === 'fusionChain' && e.seat === me);
    const ownMerge = (e: GameEvent) => fromMyHand && e.seat === me && MERGED.has(e.text ?? '');
    for (const e of step) {
      if (e.type !== 'destroyed' || !known(e) || NOT_TO_GRAVEYARD.has(e.text ?? '') || ownMerge(e)) continue;
      if (e.text === 'used') {
        const i = unshown.findIndex((c) => c.num === e.num && c.seat === e.seat);
        if (i >= 0) { unshown.splice(i, 1); continue; }
      }
      const card = { num: e.num!, seat: e.seat, who: this.seatName(e.seat), destroyed: true, label: goneLabel(e.text ?? '') };
      (chain && MERGED.has(e.text ?? '') ? merged : cards).push(card);
    }
    return { cards, merged };
  }

  /** Turns an event into a log line and a sound. chained: seats that played a fusion chain, true when hidden from us. */
  private report(event: GameEvent, sounds: [Sfx, number?][], chained = new Map<number, boolean>()) {
    const hidden = chained.get(event.seat) === true;
    const sound = (name: Sfx, volume?: number) => sounds.push([name, volume]);
    const store = useGameStore.getState();
    const who = this.seatName(event.seat);
    const mine = event.seat === store.seat;
    switch (event.type) {
      case 'turn':
        store.pushLog(`— ${who}'s turn —`);
        // A new turn means the last one ended; the duel's opening turn has no turn before it.
        if ((event.amount ?? 0) > 1) sound('endTurn');
        else if (mine) sound('select');
        // A controller has no board to watch: its phone says the turn has come round.
        if (mine && (event.amount ?? 0) > 1 && selectRole(store) === 'controller') sound('select');
        break;
      case 'summon':
        store.pushLog(event.text === 'ritual'
          ? `${who} performed a ritual and summoned ${cardName(event.num)}!`
          : `${who} played ${cardName(event.num)}${event.text ? ` (${event.text})` : ''}.`);
        sound('cardIn');
        break;
      case 'move': sound('move', 0.35); break;
      case 'attack':
        store.pushLog(`${who}'s ${cardName(event.num)} attacks${event.target === -1 ? ' directly' : ''} with ${event.amount} ATK.`);
        // Every attack, on a monster or a leader, is heard as its blade lands (see components/game/AttackSlashes).
        break;
      case 'damage':
        store.pushLog(`${who} loses ${event.amount} LP.`, mine ? 'bad' : 'good');
        // Battle damage is told by the attack itself; anything else is a card effect (Ookazi, Tremendous Fire...).
        if (event.text !== 'battle' && event.text !== 'direct attack') sound('lifeAttack');
        break;
      case 'heal': store.pushLog(`${who} recovers ${event.amount} LP.`, mine ? 'good' : 'info'); sound('lifePoints'); break;
      case 'destroyed':
        if (event.text === 'replaced') {
          // A fusion that did not take: the newer card knocks the older one into the graveyard.
          store.pushLog(hidden ? 'No fusion: a card was knocked into the graveyard.' : `No fusion: ${cardName(event.num)} was knocked into the graveyard.`);
          sound('bonk');
        } else if (event.text === 'returned') {
          store.pushLog(`${cardName(event.num)} was returned to the deck.`);
        } else if (event.text === 'absorbed') {
          store.pushLog(`${cardName(event.num)} was absorbed.`);
          sound('destroyed');
        } else if (event.text === 'banished') {
          store.pushLog(`${cardName(event.num)} was banished.`);
          sound('destroyed');
        } else if (event.text === 'shield') {
          // Destroyed cards are heard through the destruction layer (game/destruction), as they tear.
          store.pushLog(`${cardName(event.num)} was destroyed in place of the monster that absorbed it.`);
        } else if (event.text === 'overflow') {
          store.pushLog(`${cardName(event.num)} had no room on the field and was destroyed.`, mine ? 'bad' : 'info');
        } else if (DESTROYING.has(event.text ?? '')) {
          store.pushLog(`${cardName(event.num)} was destroyed (${event.text}).`);
        }
        break;
      case 'flipBoost': store.pushLog(`${who}'s ${event.text ?? cardName(event.num)} is strengthened by the machines on the field (+${event.amount}).`, mine ? 'good' : 'info'); sound('powerup'); break;
      case 'ability': {
        const change = event.amount ? ` (${event.amount > 0 ? '+' : ''}${event.amount})` : '';
        store.pushLog(`${who}'s ${event.text ?? cardName(event.num)} uses its ability${change}.`, mine ? 'good' : 'info');
        sound('powerup');
        break;
      }
      case 'transform': store.pushLog(`A card turned into ${event.num == null ? 'something else' : event.text}!`); sound('powerup'); break;
      case 'peek': {
        if (!mine) { store.pushLog(`${who} is spying on the field.`); break; }
        const hands = store.view?.peek ?? [];
        if (event.text === 'hands') {
          for (const hand of hands) store.pushLog(`${this.seatName(hand.seat)}'s hand: ${hand.cards.map((num) => cardName(num)).join(', ') || 'empty'}.`, 'info');
        } else {
          store.pushLog('The type of every enemy card on the field shows for 5 seconds.', 'info');
        }
        break;
      }
      case 'blast': store.pushLog(`${who}'s ${event.text ?? cardName(event.num)} exploded, destroying every card around it!`, 'bad'); break;
      case 'fusion': store.pushLog(hidden ? `${who} fused two cards!` : `${who} fused into ${cardName(event.num)}!`, 'good'); sound('powerup'); break;
      case 'equip': store.pushLog(hidden ? `${who} powered up a monster (+${event.amount}).` : `${who} powered up a monster with ${cardName(event.num)} (+${event.amount}).`); sound('powerup'); break;
      case 'spell':
        store.pushLog(`${who} activated ${event.text}.`);
        sound('spell');
        break;
      case 'trap': store.pushLog(`${who}'s trap ${event.text} sprang!`, 'bad'); sound('trap'); break;
      case 'weaken': store.pushLog(`${who}'s ${cardName(event.num)} lost ${event.amount ?? 0} ATK (${event.text ?? 'Mirror Wall'}).`, mine ? 'bad' : 'info'); break;
      case 'spellbound': sound('bind'); break;
      case 'terrain': sound('terrain'); break;
      case 'control': store.pushLog(`${who} took control of a card.`); break;
      // A spell powering monsters up (see components/game/PowerSurge); a Reverse Trap makes it a loss.
      case 'boost':
        store.pushLog(`${who}'s ${cardName(event.num)} ${(event.amount ?? 0) > 0 ? 'gains' : 'loses'} ${Math.abs(event.amount ?? 0)} (${event.text}).`, (event.amount ?? 0) > 0 === mine ? 'good' : 'bad');
        sound('powerup', 0.4);
        break;
      case 'negate': store.pushLog(`${event.text ?? 'A trap'} stopped ${who}'s ${cardName(event.num)} attacking.`, mine ? 'bad' : 'good'); break;
      case 'eliminated': store.pushLog(`${who} is out: ${event.text}.`, 'bad'); break;
      case 'concede': store.pushLog(`${who} conceded.`); break;
      case 'destinyDraw': {
        // The event never names the card; our own hand says what it is.
        const num = mine ? store.view?.hand.find((c) => c.id === event.cardId)?.num : undefined;
        store.pushLog(mine && num != null ? `Destiny Draw! ${cardName(num)} joins your hand.` : `${who} got a Destiny Draw!`, mine ? 'good' : 'bad');
        showDestiny(who, mine, num);
        sound('powerup');
        break;
      }
      case 'rankUp': store.pushLog(`${who}'s deck leader rose to rank ${event.amount}.`, mine ? 'good' : 'info'); break;
      case 'rarity': {
        // A monster crossed a rarity threshold by killing: its foil changes on the board at once.
        const rarity = rarityInfo(event.text as Rarity);
        store.pushLog(`${who}'s ${cardName(event.num)} is now ${/^[AEIOU]/.test(rarity.name) ? 'an' : 'a'} ${rarity.name}!`, mine ? 'good' : 'info');
        // Ours is celebrated back in the lobby, not in the middle of the duel (see stores/rarityStore).
        if (mine && event.num != null && event.num >= 0) earnRarity(event.num, event.text as Rarity);
        else sound('powerup');
        break;
      }
      case 'leaderWin': store.pushLog(`${event.text} is unleashed! ${who} wins.`, mine ? 'good' : 'bad'); break;
      case 'adminTool': store.pushLog(`🛠 ${who} ${event.text ?? 'used the test tools'}.`, 'say'); break;
    }
  }
}

/** Events that mean a card's effect went off. */
const ACTIVATIONS = new Set(['spell', 'trap', 'ability', 'flipBoost', 'blast']);
/** Reasons a destroyed event gives when the card did not go to a graveyard: back to the deck, or into a monster. */
const NOT_TO_GRAVEYARD = new Set(['returned', 'absorbed']);
/** Reasons a card was given up to make another: a fusion's materials, a ritual's tributes. */
const SACRIFICED = new Set(['fusion', 'sacrificed']);
const goneLabel = (reason: string) => (reason === 'banished' ? 'BANISHED' : reason === 'crushed' ? 'CRUSHED BY TERRAIN'
  : SACRIFICED.has(reason) ? 'SACRIFICE' : DESTROYING.has(reason) ? 'DESTROYED' : 'TO GRAVEYARD');

/** The seats that played a fusion chain in these events: true when it is hidden from us (we see mystery cards). */
function chainsOf(events: GameEvent[]): Map<number, boolean> {
  const chained = new Map<number, boolean>();
  for (const e of events) {
    if (e.type === 'fusionChain' && e.steps?.length) chained.set(e.seat, e.steps.some((step) => step.base < 0 || step.add < 0));
  }
  return chained;
}

/** Resolves once the fusion chain with this key has played (see FusionSequence). */
function untilFused(key: string): Promise<void> {
  const playing = (queue: { key: string; }[]) => queue.some((c) => c.key === key);
  if (!playing(useFusionStore.getState().queue)) return Promise.resolve();
  return new Promise((resolve) => {
    const stop = useFusionStore.subscribe((s) => {
      if (playing(s.queue)) return;
      stop();
      resolve();
    });
  });
}

export const session = new Session();

// The live socket belongs to this module's single session: reload on edit
// rather than hot swap, which would leave a second, disconnected copy.
if (import.meta.hot) import.meta.hot.accept(() => window.location.reload());
