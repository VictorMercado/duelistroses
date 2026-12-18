/**
 * Wire protocol shared with the Go server (game/client.go, game/engine/view.go).
 * The server is authoritative: the client sends intents and renders the state
 * that comes back. It never computes game rules itself.
 */

import type { Rarity } from "@/types";

export interface Pos { x: number; y: number; }

export interface CardView {
  id: number;
  /** Card number in the catalog; HIDDEN_NUM (-1) when the server hid the card from us. 0 is a real card. */
  num: number;
  owner: number;
  x: number;
  y: number;
  faceDown: boolean;
  defense: boolean;
  acted: boolean;
  hidden?: boolean;
  borrowed?: boolean;
  /** Fused from two teammates' monsters: whichever of the team is taking its turn controls it. */
  shared?: boolean;
  spellbound?: number;
  atk: number;
  def: number;
  atkMod?: number;
  defMod?: number;
  /** What its square adds to ATK and DEF (already counted in atk and def): + strong there, - weak. */
  terrain?: number;
  /** What class of card a hidden card is, when we have found out (a scout, Tainted Wisdom, The Inexperienced Spy). */
  class?: 'monster' | 'spell' | 'trap' | 'ritual' | 'power-up';
  /** A hidden monster's type, while The Inexperienced Spy shows it. */
  type?: string;
  /** Its rarity for the player whose deck it came from; absent for common, and for a card hidden from us. */
  rarity?: Rarity;
  /** What is affecting the card, in words (engine/status.go): spellbinding, power-ups, auras. */
  status?: CardStatus[];
}

/**
 * One thing affecting a card on the board (engine/status.go). `label` is the
 * short chip text ("Spellbound: 2"), `detail` the full sentence, `kind` what
 * it is, for the icon that will replace the label. `tone` is from its
 * controller's side: buff good, debuff bad.
 */
export interface CardStatus { kind: string; label: string; detail: string; tone: 'buff' | 'debuff' | 'info'; }

export interface SeatView {
  index: number;
  team: number;
  alive: boolean;
  lp: number;
  stars: number;
  leaderX: number;
  leaderY: number;
  leaderActed: boolean;
  /** The deck leader's card number, drawn on its emblem (-1: none). */
  leaderNum: number;
  handCount: number;
  deckCount: number;
  playsLeft: number;
  graveyard: number[];
  /** Each graveyard card's rarity for this seat, in graveyard order ("" for common); absent when all are common. */
  graveRarity?: (Rarity | "")[];
  /** The deck leader's rank this duel, 1 to 10: earned by destroying enemy monsters, it makes a Destiny Draw likelier (only possible at half LP or less). */
  rank: number;
}

export interface PendingView {
  seat: number;
  kind: string;
  prompt: string;
  /** For a card in a graveyard, `from` is whose graveyard and `slot` its place in it (0 = oldest). */
  /** `seat` is set when the option is a player (whose LP to restore). */
  options?: { label: string; num?: number; from?: number; slot?: number; seat?: number; /** The square of an option that is a card on the field. */ x?: number; y?: number; }[];
}

export interface LegalView {
  moves: Record<string, Pos[]>;
  /** A face-down monster's moves if it turns face up as it moves (it may reach further). */
  flipMoves?: Record<string, Pos[]>;
  summon: Pos[];
  leader: Pos[];
  /** Each of our monsters' ATK and DEF on every terrain of the map: card ID, then terrain name as in `tiles`. */
  strength?: Record<string, Record<string, { atk: number; def: number; }>>;
}

export interface GameView {
  phase: 'playing' | 'finished';
  size: number;
  /** Terrain names, row by row from the south-west corner. */
  tiles: string[];
  turn: number;
  /** Every seat's turn so far: names one turn. Players count `round` instead. */
  turnCount: number;
  /** The round being played, from 1: every duelist still in has one turn a round. Missing from an older server. */
  round?: number;
  /** The round after which the duel is decided on LP (0 or absent: unlimited). */
  maxRounds?: number;
  winnerTeam: number;
  maxStars: number;
  /** Field limits per duelist (a team shares maxMonsters × its duelists). Missing from an older server. */
  maxMonsters?: number;
  maxSpells?: number;
  seats: SeatView[];
  cards: CardView[];
  hand: HandCardView[];
  pending?: PendingView;
  /** Present only when it is our turn: everything we may do. */
  legal?: LegalView;
  /** Administrators only: every seat's hand and remaining deck (top card first). */
  reveal?: { hands: HandCardView[][]; decks: number[][]; };
  /** An administrator playing a duel: their own remaining deck, top card first. */
  deck?: number[];
  /** Sandbox only: the fusions our hand can make. */
  fusionHints?: FusionHint[];
  /** The opponents' hands, during the turn we cast The Eye of Truth. */
  peek?: { seat: number; cards: number[]; }[];
}

export interface HandCardView { id: number; num: number; /** Absent for common. */ rarity?: Rarity; }

export interface GameEvent {
  type: string;
  seat: number;
  cardId?: number;
  num?: number;
  target?: number;
  targetNum?: number;
  targetAmount?: number;
  targetDefense?: boolean;
  x: number;
  y: number;
  amount?: number;
  text?: string;
  op?: string;
  /** A fusionChain event's merges, in order. */
  steps?: ChainStep[];
  /**
   * The step of the story this event belongs to (see game/beats): events
   * sharing a number are shown together, each step after the one before.
   * Missing from an older server (or replay): the whole update is one step.
   */
  beat?: number;
}

/**
 * One merge of cards played together: add came to base and result is what
 * remained. Card numbers are -1 (a mystery card) when the viewer may not see
 * the hand they came from. board: base was already standing on the square.
 */
export interface ChainStep {
  base: number;
  add: number;
  result: number;
  kind: 'fuse' | 'bonk' | 'equip';
  amount?: number;
  board?: boolean;
  /** base stood face down on the board: it turns over as it joins the chain. */
  faceDown?: boolean;
}

export interface SeatInfo {
  index: number;
  team: number;
  kind: 'human' | 'bot' | 'puppet';
  name: string;
  userId?: string;
  deckName?: string;
  /** A computer player's kind: 'llm', 'llm:<model id>' or a rule-based personality ('balanced'...). */
  botKind?: string;
  /** The allegiance the seat fights under: its player's account rose, or the host's pick for a computer player. Missing from older servers and replays. */
  rose?: 'red' | 'white' | 'green';
  connected: boolean;
  open: boolean;
}

/** Someone connected to the room: a player in a seat (seat >= 0) or a spectator (-1). */
export interface PersonInfo {
  /** Tells two connections of one user apart (a phone and an arena display). */
  cid: number;
  userId: string;
  name: string;
  seat: number;
  host?: boolean;
  guest?: boolean;
  /** The room's arena display rather than a person as such. */
  display?: boolean;
  inVoice?: boolean;
  /** The host has muted their text chat. */
  chatMuted?: boolean;
  /** The host has kept them out of voice chat. */
  voiceBanned?: boolean;
}

export interface RoomInfo {
  id: string;
  mode: '1v1' | '2v2';
  size: number;
  mapName: string;
  /** The map as the host picked it: a map id, 'random' or 'generate' (absent: generate). */
  mapChoice?: string;
  started: boolean;
  finished: boolean;
  spectators: number;
  seats: SeatInfo[];
  /** Everyone connected: players by seat, then spectators. */
  people?: PersonInfo[];
  /** True while players may still change seats and teams. */
  lobby: boolean;
  private: boolean;
  /** The user who may configure and start the lobby. */
  hostId?: string;
  /** The players have silenced spectator chat. */
  spectatorsMuted: boolean;
  /** Nobody but computer players sits with the one player, so the duel may be paused. */
  pausable: boolean;
  /** The duel is paused: no clock, no bot moves, no actions. */
  paused: boolean;
  /** An arena display shows the board: the players' phones are controllers. */
  display: boolean;
  /** Quarter turns the display has given the board (counter-clockwise), for the phones' d-pads. */
  displayTurn: number;
  /** With a display: each player's d-pad "up" is away from their own edge, not up the display's screen. */
  seatControls: boolean;
  /** By seat: the board direction a phone's d-pad "up" moves the cursor (N is +y, E is +x). The server decides; phones follow. */
  padUp?: Compass[];
}

/** A board direction: N is +y, E is +x (seat 0 sits on the south edge). */
export type Compass = 'N' | 'E' | 'S' | 'W';

/** What a player has picked up and where it may go, as the arena display lights it. */
export interface Selection {
  kind: '' | 'card' | 'leader' | 'place' | 'hand';
  from?: Pos;
  targets: Pos[];
}

/** What a player can ask of a lobby before the duel starts. */
export type LobbyMessage =
  | { t: 'sit'; seat: number; }
  | { t: 'stand'; }
  /** kind 'bot:llm:<model id>' picks the model; plain 'bot:llm' gets the server's default.
   *  'bot:<personality>' is honoured for administrators only; a plain 'bot' plays a random personality. */
  /** The host picks a computer player's allegiance ('' lets the room pick). */
  | { t: 'rose'; seat: number; rose: '' | 'red' | 'white' | 'green'; }
  | { t: 'seat'; seat: number; kind: 'human' | 'bot' | 'bot:balanced' | 'bot:aggressive' | 'bot:builder' | 'bot:defensive' | 'bot:llm' | `bot:llm:${string}`; }
  | { t: 'mode'; mode: '1v1' | '2v2'; }
  /** Plays this deck (empty: a random starter); any player, until the duel starts. */
  | { t: 'deck'; deckId: string; }
  /** The host's choice of map: a map id, 'random' or 'generate'. */
  | { t: 'map'; map: string; }
  /** The host's say over someone else: mute their chat, keep them out of voice, move them to the
   *  spectators, hand them the room, or remove them for good (see game/people.go). */
  | { t: 'perm'; user: string; op: 'chat' | 'voice' | 'stand' | 'host' | 'kick'; on?: boolean; }
  | { t: 'start'; };

/** An administrator's test tools (game/room.go adminTool). */
export type AdminTool =
  | { op: 'give'; num: number; field: false; }
  | { op: 'give'; num: number; field: true; x: number; y: number; /** Face up rather than face down. */ up?: boolean; }
  | { op: 'deck'; deck: number[]; }
  | { op: 'refresh'; }
  | { op: 'lp'; num: number; }
  /** Sends the card with this id from the field to its owner's graveyard. */
  | { op: 'remove'; num: number; }
  /** Sets the rarity of the card with this id (field or hand) for its owner, for this duel only. */
  | { op: 'rarity'; num: number; text: Rarity; }
  // The sandbox's own controls (Options.Sandbox in game/room.go).
  | { op: 'control'; seat: number; }
  | { op: 'follow'; on: boolean; }
  | { op: 'unlimited'; on: boolean; }
  /** Show only what the seat being played may see: the other side's face-down cards and hand stay hidden. */
  | { op: 'hidden'; on: boolean; }
  /** A saved map's id, or '' for a freshly generated one. Another size deals a new duel. */
  | { op: 'map'; map: string; }
  /** Tops each side of the field up to five random monsters (face up, some in defense) and five spells or traps (set face down), on free squares. */
  | { op: 'scatter'; }
  /** Time-travel to a recorded step index in the sandbox timeline. */
  | { op: 'rewind'; num: number; }
  /** Pin a step index as the starting situation (-1 clears the pin). */
  | { op: 'pin'; num: number; }
  /** Request all recorded sandbox frames as a replay document. */
  | { op: 'replay'; };

/** A fusion recipe within reach of the hand (sandbox only): hand card a with hand card b, or a onto our monster at (x, y). */
export interface FusionHint { a: number; b: number; onField?: boolean; x: number; y: number; result: number; }

export interface SandboxStepInfo {
  id: number;
  seat: number;
  turnCount: number;
  round: number;
  tool?: string;
  label: string;
  summary?: string;
  events?: number;
}

export interface SandboxHistory {
  cursor: number;
  pin: number;
  steps: SandboxStepInfo[];
}

/** An administrator's sandbox: they play every seat. */
export interface SandboxInfo {
  /** The controls switch to whichever seat the game waits on. */
  follow: boolean;
  /** Cards are free to play and the field limits are off. */
  unlimited: boolean;
  /** Only what the seat being played may see is shown, as a player would see it. */
  hidden?: boolean;
  /** Recorded timeline for time-travel and event replay. */
  history?: SandboxHistory;
}

export interface SandboxReplayFrame {
  at: number;
  seat: number;
  action?: { type: string; cardId?: number; cardIds?: number[]; x: number; y: number; flip?: boolean; defense?: boolean; choice?: number; };
  tool?: string;
  label?: string;
  state: GameView;
  events?: GameEvent[];
}

export interface SandboxReplayDoc {
  v: number;
  room: RoomInfo;
  frames: SandboxReplayFrame[];
  end: { finished: boolean; winnerTeam: number; turns: number; ended: string; };
}

export type Action =
  | { type: 'summon'; cardIds: number[]; x: number; y: number; }
  | { type: 'move'; cardId: number; x: number; y: number; flip?: boolean; /** Switch out of defense into attack first. */ attack?: boolean; }
  | { type: 'flip'; cardId: number; }
  | { type: 'position'; cardId: number; defense: boolean; flip?: boolean; }
  | { type: 'leader'; x: number; y: number; }
  | { type: 'discard'; cardIds: number[]; }
  | { type: 'choose'; choice: number; }
  | { type: 'endTurn'; }
  | { type: 'concede'; };

export type ServerMessage =
  | { t: 'welcome'; you: { userId: string; name: string; seat: number; /** Seat a spectator watches through, -1 for none. */ watch: number; /** Watching with nothing hidden. */ admin?: boolean; /** An administrator in a seat: the test tools are on. */ tools?: boolean; /** Playing a sandbox: `seat` is the side controlled now. */ sandbox?: SandboxInfo; /** This screen is the room's arena display. */ display?: boolean; }; room: RoomInfo; }
  | { t: 'chat'; cid: number; name: string; seat: number; spectator?: boolean; message: string; }
  | { t: 'cursor'; cid: number; name?: string; seat: number; x: number; y: number; spectator?: boolean; gone?: boolean; }
  | { t: 'room'; room: RoomInfo; }
  | { t: 'sandbox'; sandbox: SandboxInfo; }
  | { t: 'sandboxReplay'; id?: number; replay: SandboxReplayDoc; }
  | { t: 'sel'; cid: number; seat: number; name?: string; sel: Selection; }
  | { t: 'state'; seq: number; state: GameView; events?: GameEvent[]; id?: number; cut?: boolean; deadline?: number; }
  | { t: 'error'; id?: number; message: string; }
  | { t: 'say'; seat: number; message: string; }
  /** An LLM bot's reasoning and the move it led to; sent to administrators only. */
  | { t: 'thought'; seat: number; name: string; message: string; action?: string; }
  | { t: 'pong'; ts: number; }
  /** Voice chat: whom we are linked to (see net/voice.ts); cid is our own connection's id. */
  | { t: 'voice'; cid: number; peers?: VoicePeer[]; ice?: ICEServer[]; /** Set when the host has kept us out of voice chat. */ message?: string; }
  /** A voice call setup message from another connection. */
  | { t: 'rtc'; cid: number; data: unknown; };

/** Someone we are linked to in voice chat: speak, they hear us; hear, we hear them. */
export type VoicePeer = { cid: number; name: string; seat: number; spectator?: boolean; speak: boolean; hear: boolean; };
export type ICEServer = { urls: string[]; username?: string; credential?: string; };
