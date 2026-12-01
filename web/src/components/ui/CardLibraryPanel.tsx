import { useCallback, useEffect, useRef, useState } from "react";
import {
  getCardLibrary, getCardScout, libraryImage, queueForScout, unqueueForScout,
  type LibraryCard, type LibraryKind, type LibraryQuery, type LibrarySort, type LibraryState, type ScoutQueued,
} from "@/net/api";

const small = " border border-white/25 px-2 py-1 text-xs hover:border-white disabled:opacity-40 pointer-coarse:min-h-10";
const input = "min-w-0 border border-white/20 bg-black/60 px-2 py-1 text-xs outline-none focus:border-fuchsia-300 pointer-coarse:min-h-10";
const SIZES = [60, 120, 240, 480];
const SIZE_KEY = "admin.library.pageSize";

const SORTS: { id: LibrarySort; label: string; }[] = [
  { id: "released", label: "Release date" }, { id: "name", label: "Name" },
  { id: "atk", label: "ATK" }, { id: "def", label: "DEF" }, { id: "level", label: "Level" },
];

/** Everything that narrows or orders the gallery, apart from the search box. */
interface Filters {
  kind: LibraryKind | ""; state: NonNullable<LibraryQuery["state"]>; attribute: string; race: string;
  levelMin: string; levelMax: string; atkMin: string; defMin: string;
  sort: LibrarySort; desc: boolean; inText: boolean;
}
const NO_FILTERS: Filters = {
  kind: "", state: "", attribute: "", race: "", levelMin: "", levelMax: "", atkMin: "", defMin: "",
  sort: "released", desc: false, inText: false,
};

function savedSize(): number {
  try {
    const n = Number(localStorage.getItem(SIZE_KEY));
    if (SIZES.includes(n)) return n;
  } catch { /* storage unavailable: the default size */ }
  return SIZES[0];
}

/** The page numbers to offer around the current one, with null for a gap. */
function pageList(page: number, pages: number): (number | null)[] {
  const want = new Set([1, 2, pages - 1, pages, page - 2, page - 1, page, page + 1, page + 2]);
  const out: (number | null)[] = [];
  for (let p = 1; p <= pages; p++) {
    if (!want.has(p)) continue;
    if (out.length && (out[out.length - 1] ?? 0) < p - 1) out.push(null);
    out.push(p);
  }
  return out;
}

type Notice = { text: string; bad?: boolean; } | null;

const KINDS: { id: LibraryKind | ""; label: string; }[] = [
  { id: "", label: "All kinds" }, { id: "normal", label: "Normal" }, { id: "effect", label: "Effect" },
  { id: "fusion", label: "Fusion" }, { id: "ritual", label: "Ritual" }, { id: "synchro", label: "Synchro" },
  { id: "xyz", label: "Xyz" }, { id: "link", label: "Link" }, { id: "pendulum", label: "Pendulum" },
  { id: "spell", label: "Spell" }, { id: "trap", label: "Trap" },
];
const STATES: { id: NonNullable<LibraryQuery["state"]>; label: string; }[] = [
  { id: "", label: "Any status" }, { id: "new", label: "Not in the game" }, { id: "queued", label: "Queued" },
  { id: "scouted", label: "Scouted" }, { id: "catalog", label: "In the game" },
];

/** The badge for where a card stands here, or null for a new card. */
const BADGE: Record<Exclude<LibraryState, "">, { label: string; className: string; }> = {
  catalog: { label: "In game", className: "bg-emerald-400 text-black" },
  accepted: { label: "In game", className: "bg-emerald-400 text-black" },
  queued: { label: "Queued", className: "bg-yellow-400 text-black" },
  working: { label: "Scouting", className: "bg-fuchsia-300 text-black" },
  pending: { label: "To review", className: "bg-fuchsia-300 text-black" },
  rejected: { label: "Rejected", className: "bg-white/70 text-black" },
  failed: { label: "Failed", className: "bg-rose-400 text-black" },
};

const stat = (v: number | null) => (v == null ? "?" : String(v));

/**
 * The card library: every Yu-Gi-Oh card ever printed (the outside card
 * database the scout reads), to browse and pick cards for the game. Picked
 * cards wait in the scout's standby queue, which it adapts before its own
 * list; its suggestions are then reviewed in the Card Scout tab as usual.
 */
export default function CardLibraryPanel({ token, active, onNotice }: { token: string; active: boolean; onNotice: (notice: Notice) => void; }) {
  const [search, setSearch] = useState("");
  const [q, setQ] = useState("");
  const [f, setF] = useState<Filters>(NO_FILTERS);
  const [more, setMore] = useState(false);
  const [page, setPage] = useState(1);
  const [size, setSize] = useState(savedSize);
  const [cards, setCards] = useState<LibraryCard[] | null>(null);
  const [total, setTotal] = useState(0);
  const [facets, setFacets] = useState<{ attributes: string[]; races: string[]; }>({ attributes: [], races: [] });
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [queue, setQueue] = useState<ScoutQueued[]>([]);
  const [open, setOpen] = useState<number | null>(null);
  const asked = useRef(0);
  const top = useRef<HTMLDivElement>(null);
  // Stepping past a page's edge in the big view opens the next page's first (or the previous page's last) card.
  const edge = useRef<"first" | "last" | null>(null);

  const pages = Math.max(1, Math.ceil(total / size));
  const filter = (patch: Partial<Filters>) => { setF((x) => ({ ...x, ...patch })); setPage(1); };
  const active_ = (Object.keys(NO_FILTERS) as (keyof Filters)[]).filter((k) => k !== "sort" && k !== "desc" && f[k] !== NO_FILTERS[k]).length;
  const go = (p: number) => {
    setPage(Math.min(Math.max(1, p), pages));
    top.current?.scrollIntoView({ block: "start", behavior: "smooth" });
  };

  // Search as the name is typed, once typing pauses.
  useEffect(() => {
    const t = setTimeout(() => { setQ(search.trim()); setPage(1); }, 300);
    return () => clearTimeout(t);
  }, [search]);

  useEffect(() => {
    if (!active) return;
    const ask = ++asked.current;
    const n = (v: string) => (v.trim() === "" || Number.isNaN(Number(v)) ? undefined : Number(v));
    // State changes wait for a microtask, so the effect only starts the load.
    Promise.resolve()
      .then(() => {
        setLoading(true);
        setError("");
        return getCardLibrary(token, {
          q, text: f.inText && q ? 1 : undefined, kind: f.kind, state: f.state, attribute: f.attribute, race: f.race,
          levelMin: n(f.levelMin), levelMax: n(f.levelMax), atkMin: n(f.atkMin), defMin: n(f.defMin),
          sort: f.sort, desc: f.desc ? 1 : undefined, offset: (page - 1) * size, limit: size,
        });
      })
      .then((r) => {
        if (ask !== asked.current) return;
        setTotal(r.total);
        setCards(r.cards);
        setFacets({ attributes: r.attributes ?? [], races: r.races ?? [] });
        if (edge.current && r.cards.length) setOpen(edge.current === "first" ? r.cards[0].id : r.cards[r.cards.length - 1].id);
        edge.current = null;
      })
      .catch((e: Error) => { if (ask === asked.current) setError(e.message); })
      .finally(() => { if (ask === asked.current) setLoading(false); });
  }, [active, token, q, f, page, size]);

  const loadQueue = useCallback(() => {
    getCardScout(token).then((r) => setQueue(r.queue ?? [])).catch(() => { /* the queue strip just stays as it was */ });
  }, [token]);

  useEffect(() => { if (active) loadQueue(); }, [active, loadQueue]);

  // A card's new standing, without reloading the page of cards.
  const restate = (id: number, next: LibraryState, note?: string) =>
    setCards((prev) => prev?.map((c) => (c.id === id ? { ...c, state: next, note } : c)) ?? prev);

  const enqueue = async (card: LibraryCard, note: string) => {
    try {
      await queueForScout(token, card.id, note);
      restate(card.id, "queued", note);
      onNotice({ text: `${card.name} is in the scout's queue.` });
      loadQueue();
    } catch (e) {
      onNotice({ text: (e as Error).message, bad: true });
    }
  };
  const dequeue = async (id: number, name: string) => {
    try {
      await unqueueForScout(token, id);
      restate(id, "");
      onNotice({ text: `${name} left the queue.` });
      loadQueue();
    } catch (e) {
      onNotice({ text: (e as Error).message, bad: true });
    }
  };

  const index = open == null || !cards ? -1 : cards.findIndex((c) => c.id === open);
  const shown = index >= 0 ? cards![index] : null;

  return (
    <div className="flex flex-col gap-3">
      <section className="flex flex-col gap-2 border border-white/15 bg-black/60 p-3 text-sm">
        <div className="flex flex-wrap items-center gap-2">
          <span className="font-bold">Scout queue</span>
          <span className="text-xs text-white/60">{queue.length === 0 ? "empty: open a card and add it" : `${queue.length} card${queue.length === 1 ? "" : "s"}, adapted first to last before the scout's own list`}</span>
          <button className={`${small} ml-auto`} onClick={loadQueue}>Refresh</button>
        </div>
        {queue.length > 0 && (
          <ol className="flex gap-2 overflow-x-auto pb-1">
            {queue.map((x, i) => (
              <li key={x.source.id} className="relative w-16 shrink-0" title={x.note ? `${x.source.name}\nNotes: ${x.note}` : x.source.name}>
                <button className="block w-full" onClick={() => setOpen(x.source.id)} aria-label={`${i + 1}. ${x.source.name}`}>
                  <img src={libraryImage(token, x.source.id, "small")} alt="" loading="lazy" className="aspect-[421/614] w-full border border-white/15 object-cover" />
                </button>
                <span className="absolute left-0 top-0 bg-black/80 px-1 text-[10px]">{i + 1}</span>
                <button className="absolute right-0 top-0 bg-black/80 px-1 text-[10px] text-rose-300 hover:text-white" onClick={() => dequeue(x.source.id, x.source.name)} aria-label={`Remove ${x.source.name}`}>✕</button>
              </li>
            ))}
          </ol>
        )}
      </section>

      <div ref={top} className="flex scroll-mt-2 flex-col gap-2 border border-white/15 bg-black/60 p-2">
        <div className="flex flex-wrap items-center gap-2">
          <input className={`${input} flex-1 basis-48`} placeholder={f.inText ? "Search names and card text…" : "Search by name or card #…"} value={search} onChange={(e) => setSearch(e.target.value)} />
          <label className="flex items-center gap-1 text-xs text-white/70">
            <input type="checkbox" checked={f.inText} onChange={(e) => filter({ inText: e.target.checked })} /> in text
          </label>
          <select className={input} value={f.kind} onChange={(e) => filter({ kind: e.target.value as LibraryKind | "" })} aria-label="Kind">
            {KINDS.map((k) => <option key={k.id} value={k.id}>{k.label}</option>)}
          </select>
          <select className={input} value={f.state} onChange={(e) => filter({ state: e.target.value as Filters["state"] })} aria-label="Status">
            {STATES.map((x) => <option key={x.id} value={x.id}>{x.label}</option>)}
          </select>
          <span className="flex items-center">
            <select className={input} value={f.sort} onChange={(e) => filter({ sort: e.target.value as LibrarySort })} aria-label="Sort by">
              {SORTS.map((x) => <option key={x.id} value={x.id}>Sort: {x.label}</option>)}
            </select>
            <button className={`${input} -ml-px`} onClick={() => filter({ desc: !f.desc })} title={f.desc ? "Highest / newest first" : "Lowest / oldest first"} aria-label="Reverse the order">
              {f.desc ? "↓" : "↑"}
            </button>
          </span>
          <button className={`${small} ${more ? "border-fuchsia-300 bg-white/10" : ""}`} onClick={() => setMore((m) => !m)}>
            More filters{active_ > 0 && ` (${active_})`}
          </button>
          {(active_ > 0 || search) && (
            <button className={small} onClick={() => { setF(NO_FILTERS); setSearch(""); setQ(""); setPage(1); }}>Reset</button>
          )}
        </div>
        {more && (
          <div className="flex flex-wrap items-center gap-2 text-xs text-white/70">
            <select className={input} value={f.attribute} onChange={(e) => filter({ attribute: e.target.value })} aria-label="Attribute">
              <option value="">Any attribute</option>
              {facets.attributes.map((x) => <option key={x} value={x}>{x}</option>)}
            </select>
            <select className={input} value={f.race} onChange={(e) => filter({ race: e.target.value })} aria-label="Type">
              <option value="">Any type</option>
              {facets.races.map((x) => <option key={x} value={x}>{x}</option>)}
            </select>
            <span className="flex items-center gap-1">
              Level
              <input className={`${input} w-14`} inputMode="numeric" placeholder="min" value={f.levelMin} onChange={(e) => filter({ levelMin: e.target.value })} />
              –
              <input className={`${input} w-14`} inputMode="numeric" placeholder="max" value={f.levelMax} onChange={(e) => filter({ levelMax: e.target.value })} />
            </span>
            <span className="flex items-center gap-1">
              ATK ≥ <input className={`${input} w-20`} inputMode="numeric" placeholder="any" value={f.atkMin} onChange={(e) => filter({ atkMin: e.target.value })} />
            </span>
            <span className="flex items-center gap-1">
              DEF ≥ <input className={`${input} w-20`} inputMode="numeric" placeholder="any" value={f.defMin} onChange={(e) => filter({ defMin: e.target.value })} />
            </span>
          </div>
        )}
      </div>

      {error && <p className="text-sm text-rose-300">{error}</p>}
      {cards === null ? (
        <p className="text-sm text-white/60">{loading ? "Reading the whole card database… the first time takes a little while." : ""}</p>
      ) : (
        <>
          <Pager page={page} pages={pages} total={total} size={size} loading={loading} onPage={go}
            onSize={(n) => { setSize(n); setPage(1); try { localStorage.setItem(SIZE_KEY, String(n)); } catch { /* not remembered */ } }} />
          {cards.length === 0 && !loading && <p className="text-sm text-white/60">No card matches these filters.</p>}
          <div className={`grid grid-cols-[repeat(auto-fill,minmax(5.5rem,1fr))] gap-1.5 transition-opacity sm:grid-cols-[repeat(auto-fill,minmax(7rem,1fr))] ${loading ? "opacity-50" : ""}`}>
            {cards.map((c) => {
              const badge = c.state ? BADGE[c.state] : null;
              return (
                <button
                  key={c.id}
                  onClick={() => setOpen(c.id)}
                  title={c.name}
                  className="group relative border border-white/15 bg-black/50 p-1 [contain-intrinsic-size:auto_10rem] [content-visibility:auto] hover:border-yellow-400 active:border-yellow-400"
                >
                  <img src={libraryImage(token, c.id, "small")} alt={c.name} loading="lazy" className="aspect-[421/614] w-full object-cover" />
                  {badge && <span className={`absolute right-1.5 top-1.5 px-1 text-[10px] font-bold shadow ${badge.className}`}>{badge.label}</span>}
                  <span className="pointer-events-none absolute inset-x-1 bottom-1 bg-black/85 px-1 py-0.5 text-left text-[10px] leading-tight text-white opacity-0 transition-opacity group-hover:opacity-100">{c.name}</span>
                </button>
              );
            })}
          </div>
          {pages > 1 && <Pager page={page} pages={pages} total={total} size={size} loading={loading} onPage={go} />}
        </>
      )}

      {shown && (
        <CardModal
          key={shown.id}
          token={token}
          card={shown}
          onClose={() => setOpen(null)}
          onPrev={index > 0 ? () => setOpen(cards![index - 1].id) : page > 1 ? () => { edge.current = "last"; setPage(page - 1); } : undefined}
          onNext={index < cards!.length - 1 ? () => setOpen(cards![index + 1].id) : page < pages ? () => { edge.current = "first"; setPage(page + 1); } : undefined}
          onQueue={(note) => enqueue(shown, note)}
          onUnqueue={() => dequeue(shown.id, shown.name)}
        />
      )}
      {/* A queued card that is not on the current page still opens from the queue strip. */}
      {!shown && open != null && queue.some((x) => x.source.id === open) && (() => {
        const x = queue.find((y) => y.source.id === open)!;
        const card: LibraryCard = { ...x.source, state: "queued", note: x.note };
        return (
          <CardModal key={card.id} token={token} card={card} onClose={() => setOpen(null)}
            onQueue={(note) => enqueue(card, note)} onUnqueue={() => { dequeue(card.id, card.name); setOpen(null); }} />
        );
      })()}
    </div>
  );
}

/** Page controls: first, previous, numbered pages, next, last, a page to jump to, and the page size. */
function Pager({ page, pages, total, size, loading, onPage, onSize }: {
  page: number; pages: number; total: number; size: number; loading: boolean;
  onPage: (page: number) => void; onSize?: (size: number) => void;
}) {
  const [jump, setJump] = useState("");
  const from = total === 0 ? 0 : (page - 1) * size + 1;
  const to = Math.min(page * size, total);
  const btn = "min-w-8 border border-white/20 px-2 py-1 text-xs hover:border-white disabled:opacity-30 pointer-coarse:min-h-10";
  return (
    <nav className="flex flex-wrap items-center gap-1 text-xs text-white/70" aria-label="Pages">
      <span className="mr-2">{from.toLocaleString()}–{to.toLocaleString()} of {total.toLocaleString()}{loading && " · loading…"}</span>
      <button className={btn} disabled={page <= 1} onClick={() => onPage(1)} aria-label="First page">«</button>
      <button className={btn} disabled={page <= 1} onClick={() => onPage(page - 1)} aria-label="Previous page">‹</button>
      {pageList(page, pages).map((p, i) => p == null
        ? <span key={`gap${i}`} className="px-1 text-white/40">…</span>
        : <button key={p} className={`${btn} ${p === page ? "border-yellow-400 bg-yellow-400 font-bold text-black" : ""}`} onClick={() => onPage(p)} aria-current={p === page ? "page" : undefined}>{p}</button>)}
      <button className={btn} disabled={page >= pages} onClick={() => onPage(page + 1)} aria-label="Next page">›</button>
      <button className={btn} disabled={page >= pages} onClick={() => onPage(pages)} aria-label="Last page">»</button>
      {pages > 7 && (
        <form className="ml-1 flex items-center gap-1" onSubmit={(e) => { e.preventDefault(); const n = Number(jump); if (n) onPage(n); setJump(""); }}>
          <input className="w-14 border border-white/20 bg-black/60 px-1 py-1 text-xs outline-none focus:border-fuchsia-300" inputMode="numeric" placeholder="page" value={jump} onChange={(e) => setJump(e.target.value)} aria-label="Go to page" />
          <button className={btn}>Go</button>
        </form>
      )}
      {onSize && (
        <select className="ml-auto border border-white/20 bg-black/60 px-1 py-1 text-xs" value={size} onChange={(e) => onSize(Number(e.target.value))} aria-label="Cards per page">
          {SIZES.map((n) => <option key={n} value={n}>{n} per page</option>)}
        </select>
      )}
    </nav>
  );
}

/** One card, big: its picture, everything printed on it, and the queue. */
function CardModal({ token, card, onClose, onPrev, onNext, onQueue, onUnqueue }: {
  token: string; card: LibraryCard; onClose: () => void; onPrev?: () => void; onNext?: () => void;
  onQueue: (note: string) => void; onUnqueue: () => void;
}) {
  const [note, setNote] = useState(card.note ?? "");
  const typing = useRef(false);

  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
      else if (typing.current) return;
      else if (e.key === "ArrowLeft") onPrev?.();
      else if (e.key === "ArrowRight") onNext?.();
    };
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  }, [onClose, onPrev, onNext]);

  const monster = card.type.includes("Monster");
  const inGame = card.state === "catalog" || card.state === "accepted";
  const scouted = card.state === "pending" || card.state === "working" || card.state === "rejected" || card.state === "failed";
  const badge = card.state ? BADGE[card.state] : null;

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/85 p-2 sm:p-6" onClick={onClose} role="dialog" aria-modal="true" aria-label={card.name}>
      <div className="relative flex max-h-full w-full max-w-5xl flex-col gap-4 overflow-y-auto border border-white/20 bg-neutral-950 p-3 sm:flex-row sm:p-5" onClick={(e) => e.stopPropagation()}>
        <button className="absolute right-2 top-2 z-10 bg-black/70 px-2 py-1 text-lg leading-none hover:text-yellow-300" onClick={onClose} aria-label="Close">✕</button>

        <div className="flex shrink-0 items-center justify-center gap-2 sm:w-[46%]">
          <button className="px-1 text-3xl text-white/60 hover:text-white disabled:invisible" disabled={!onPrev} onClick={onPrev} aria-label="Previous card">‹</button>
          <img src={libraryImage(token, card.id, "large")} alt={card.name} className="aspect-[421/614] max-h-[70vh] w-full max-w-sm object-contain" />
          <button className="px-1 text-3xl text-white/60 hover:text-white disabled:invisible" disabled={!onNext} onClick={onNext} aria-label="Next card">›</button>
        </div>

        <div className="flex min-w-0 flex-1 flex-col gap-3 text-sm">
          <div className="pr-8">
            <h2 className="text-xl font-bold leading-tight">{card.name}</h2>
            <p className="mt-1 text-xs text-white/60">
              {card.type}{card.race && ` · ${card.race}`}{card.attribute && ` · ${card.attribute}`}{monster && card.level > 0 && ` · ★${card.level}`}
            </p>
            {badge && <span className={`mt-2 inline-block px-1.5 text-xs font-bold ${badge.className}`}>{badge.label}</span>}
          </div>
          {monster && (
            <div className="flex gap-4 font-mono">
              <span>ATK <b>{stat(card.atk)}</b></span>
              <span>DEF <b>{stat(card.def)}</b></span>
            </div>
          )}
          <p className="whitespace-pre-line border-l-2 border-white/15 pl-3 text-white/85">{card.desc || "No text."}</p>
          <p className="text-xs text-white/50">
            Card #{card.id}{card.released && ` · first released ${card.released}`}
            {card.url && <> · <a className="underline hover:text-white" href={card.url} target="_blank" rel="noreferrer">card database page</a></>}
          </p>

          <div className="mt-auto flex flex-col gap-2 border-t border-white/10 pt-3">
            {inGame ? (
              <p className="text-xs text-emerald-300">A card of this name is already in the game.</p>
            ) : (
              <>
                {scouted && <p className="text-xs text-white/60">The scout has looked at this card already ({badge?.label.toLowerCase()}); queueing it asks again.</p>}
                <label className="flex flex-col gap-1 text-xs text-white/60">
                  Notes for the scout (optional): how you want it to work here
                  <textarea
                    className="min-h-20 border border-white/20 bg-black/60 p-2 text-sm text-white outline-none focus:border-fuchsia-300"
                    value={note}
                    onChange={(e) => setNote(e.target.value)}
                    onFocus={() => { typing.current = true; }}
                    onBlur={() => { typing.current = false; }}
                    placeholder="e.g. make it a field aura instead of a once-per-turn effect"
                  />
                </label>
                <div className="flex flex-wrap gap-2">
                  <button className="bg-yellow-400 px-3 py-2 text-sm font-bold text-black hover:bg-yellow-300 pointer-coarse:min-h-11" onClick={() => onQueue(note)}>
                    {card.state === "queued" ? "Save notes" : "Add to scout queue"}
                  </button>
                  {card.state === "queued" && (
                    <button className="border border-white/25 px-3 py-2 text-sm hover:border-white pointer-coarse:min-h-11" onClick={onUnqueue}>Remove from queue</button>
                  )}
                </div>
              </>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
