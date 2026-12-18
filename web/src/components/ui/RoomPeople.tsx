import { useState, type ReactNode } from "react";
import { SEAT_COLORS } from "@/const";
import type { LlmModel } from "@/net/api";
import type { LobbyMessage, PersonInfo, RoomInfo, SeatInfo } from "@/net/protocol";
import { session } from "@/net/session";
import { ClankerConfig } from "./Clanker";
import { clankerLabel, clankerSeat } from "@/game/clanker";
import { useSessionStore } from "@/stores/sessionStore";
import { DotrPanel } from "./DotrKit";

const item = "flex w-full items-center justify-between gap-2 border border-amber-500/30 bg-black/45 px-2.5 py-1.5 text-left text-xs text-amber-50 hover:border-amber-300/75 disabled:opacity-40 pointer-coarse:min-h-11";

/**
 * Everyone in the room, beside the lobby: the players in their seats (the
 * Clankers among them) and everyone watching. The host's gear on a
 * row opens what they may do to that person, or how a Clanker plays.
 */
export default function RoomPeople({ room, models, llm, defaultModel }: { room: RoomInfo; models: LlmModel[]; llm: boolean; defaultModel?: string; }) {
  const userId = useSessionStore((s) => s.user?.id);
  const admin = useSessionStore((s) => !!s.user?.admin);
  const [open, setOpen] = useState<string | null>(null);
  const host = room.hostId === userId;
  const people = room.people ?? [];
  const players = people.filter((p) => p.seat >= 0);
  const watching = people.filter((p) => p.seat < 0);
  const bots = room.seats.filter((s) => s.kind === "bot");
  const toggle = (key: string) => setOpen((old) => (old === key ? null : key));

  return (
    <DotrPanel as="aside" crown="arch" borderPx={12} className="flex flex-col gap-3 p-4 text-sm lg:sticky lg:top-4 lg:w-72 lg:shrink-0" aria-label="People in this room">
      <div>
        <p className="font-['UtopiaStd',Georgia,serif] text-base font-bold uppercase tracking-[0.08em] dotr-theme-heading">
          In This Room · {people.length + bots.length}
        </p>
        <div className="mt-1.5 dotr-gold-rule" />
      </div>

      <Group title="Players">
        {players.length + bots.length === 0 && <p className="text-xs dotr-muted-text">Nobody has sat down yet.</p>}
        {room.seats.filter((s) => !s.open).map((s) => {
          if (s.kind === "bot") {
            const key = `seat:${s.index}`;
            return (
              <Row key={key} color={SEAT_COLORS[s.index]} name={s.name} note={clankerLabel(s.botKind, models)}
                gear={host && room.lobby ? () => toggle(key) : undefined} open={open === key}>
                {open === key && <BotMenu seat={s} models={models} llm={llm} admin={admin} defaultModel={defaultModel} onDone={() => setOpen(null)} />}
              </Row>
            );
          }
          const here = players.filter((p) => p.seat === s.index);
          // A player who dropped out keeps their seat once the duel is on.
          if (here.length === 0) return <Row key={`seat:${s.index}`} color={SEAT_COLORS[s.index]} name={s.name} note="disconnected" />;
          return here.map((p) => (
            <PersonRow key={p.cid} person={p} me={p.userId === userId} host={host} room={room} open={open === `cid:${p.cid}`} onGear={() => toggle(`cid:${p.cid}`)} onDone={() => setOpen(null)} />
          ));
        })}
      </Group>

      <Group title={`Watching · ${watching.length}`}>
        {watching.length === 0 && <p className="text-xs dotr-muted-text">Nobody is watching.</p>}
        {watching.map((p) => (
          <PersonRow key={p.cid} person={p} me={p.userId === userId} host={host} room={room} open={open === `cid:${p.cid}`} onGear={() => toggle(`cid:${p.cid}`)} onDone={() => setOpen(null)} />
        ))}
      </Group>
    </DotrPanel>
  );
}

function Group({ title, children }: { title: string; children: ReactNode; }) {
  return (
    <div className="flex flex-col gap-1">
      <p className="font-['UtopiaStd',Georgia,serif] text-[11px] font-bold uppercase tracking-[0.1em] dotr-label-text">{title}</p>
      {children}
    </div>
  );
}

function Row({ color, name, badges, note, gear, open, children }: {
  color?: string; name: ReactNode; badges?: ReactNode; note?: ReactNode;
  gear?: () => void; open?: boolean; children?: ReactNode;
}) {
  return (
    <div className="border-t py-1 dotr-divider">
      <div className="flex min-h-9 items-center gap-2">
        <span className="size-2 shrink-0 rotate-45" style={{ background: color ?? "#d0d7de" }} aria-hidden />
        <span className="min-w-0 flex-1">
          <span className="flex items-center gap-1 truncate font-medium dotr-body-text">{name}{badges}</span>
          {note && <span className="block truncate text-[10px] dotr-muted-text">{note}</span>}
        </span>
        {gear && (
          <button
            onClick={gear}
            aria-expanded={open}
            aria-label={`Settings for ${typeof name === "string" ? name : "this person"}`}
            title="Settings"
            className={`flex size-8 shrink-0 items-center justify-center border pointer-coarse:size-10 ${open ? "dotr-theme-bevel border-amber-300 text-white" : "dotr-plaque-btn"}`}
          >
            ⚙
          </button>
        )}
      </div>
      {children}
    </div>
  );
}

function PersonRow({ person: p, me, host, room, open, onGear, onDone }: {
  person: PersonInfo; me: boolean; host: boolean; room: RoomInfo; open: boolean; onGear: () => void; onDone: () => void;
}) {
  const seat = room.seats[p.seat];
  const note = p.display ? "arena display" : p.seat >= 0 ? `seat ${p.seat + 1}${seat?.deckName ? ` · ${seat.deckName}` : ""}` : p.guest ? "guest" : undefined;
  const badges = (
    <>
      {p.host && <span className="text-yellow-300" title="Host">★</span>}
      {me && <span className="text-white/50">(you)</span>}
      {p.inVoice && <span title="In voice chat">🎙</span>}
      {p.chatMuted && <span title="Chat muted by the host">🔇</span>}
      {p.voiceBanned && <span title="Kept out of voice chat by the host">🚫🎙</span>}
    </>
  );
  return (
    <Row color={p.seat >= 0 ? SEAT_COLORS[p.seat] : undefined} name={p.name} badges={badges} note={note}
      gear={host && !me ? onGear : undefined} open={open}>
      {open && <PersonMenu person={p} room={room} onDone={onDone} />}
    </Row>
  );
}

/** What the host may do to someone else in the room. */
function PersonMenu({ person: p, room, onDone }: { person: PersonInfo; room: RoomInfo; onDone: () => void; }) {
  const [confirmKick, setConfirmKick] = useState(false);
  const perm = (op: "chat" | "voice" | "stand" | "host" | "kick", on = true) => session.lobby({ t: "perm", user: p.userId, op, on });
  const duelOn = room.started && !room.finished;
  return (
    <div className="mt-1 flex flex-col gap-1 border border-white/10 bg-white/5 p-2">
      {!p.display && (
        <>
          <button className={item} onClick={() => perm("chat", !p.chatMuted)}>
            <span>{p.chatMuted ? "Allow text chat" : "Mute text chat"}</span><span aria-hidden>{p.chatMuted ? "💬" : "🔇"}</span>
          </button>
          <button className={item} onClick={() => perm("voice", !p.voiceBanned)}>
            <span>{p.voiceBanned ? "Allow voice chat" : "Keep out of voice chat"}</span><span aria-hidden>🎙</span>
          </button>
          {p.seat >= 0 && room.lobby && (
            <button className={item} onClick={() => { perm("stand"); onDone(); }}>
              <span>Move to spectators</span><span aria-hidden>👁</span>
            </button>
          )}
          <button className={item} onClick={() => { perm("host"); onDone(); }}>
            <span>Make host</span><span aria-hidden>★</span>
          </button>
        </>
      )}
      {confirmKick ? (
        <div className="flex gap-1">
          <button className={`${item} border-rose-400 text-rose-200`} onClick={() => { perm("kick"); onDone(); }}>Remove {p.name}</button>
          <button className={item} onClick={() => setConfirmKick(false)}>Cancel</button>
        </div>
      ) : (
        <button
          className={`${item} text-rose-300 hover:border-rose-400`}
          disabled={p.seat >= 0 && duelOn}
          title={p.seat >= 0 && duelOn ? "A player cannot be removed once the duel has started" : "They will not be able to come back"}
          onClick={() => setConfirmKick(true)}
        >
          <span>Remove from room</span><span aria-hidden>✕</span>
        </button>
      )}
    </div>
  );
}

/** How a Clanker in a seat plays, or taking it out to open the seat. */
function BotMenu({ seat, models, llm, admin, defaultModel, onDone }: { seat: SeatInfo; models: LlmModel[]; llm: boolean; admin: boolean; defaultModel?: string; onDone: () => void; }) {
  const set = (seatKind: string) => session.lobby({ t: "seat", seat: seat.index, kind: seatKind as Extract<LobbyMessage, { t: "seat"; }>["kind"] });
  return (
    <div className="mt-1 flex flex-col gap-2 border border-white/10 bg-white/5 p-2 text-xs">
      <ClankerConfig kind={seat.botKind ?? ""} onChange={(kind) => set(clankerSeat(kind))} models={models} llm={llm} admin={admin} defaultModel={defaultModel} />
      <button className={`${item} text-rose-300 hover:border-rose-400`} onClick={() => { set("human"); onDone(); }}>
        <span>Remove the Clanker (open the seat)</span><span aria-hidden>✕</span>
      </button>
    </div>
  );
}
