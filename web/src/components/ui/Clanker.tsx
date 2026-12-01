import type { LlmModel } from "@/net/api";
import { BOT_STYLES } from "@/game/botStyles";
import { isClaude, type ClankerKind } from "@/game/clanker";

const heading = "mb-1 text-[10px] font-bold uppercase tracking-wider text-white/45";
const pick = (on: boolean) => `border px-2 py-1 text-left text-xs pointer-coarse:min-h-10 disabled:opacity-40 ${on ? "border-yellow-400 bg-yellow-900/30 text-yellow-200" : "border-white/20 text-white/80 hover:border-white/60"}`;

/**
 * How a Clanker plays: the rule-based bot and its personality (an
 * administrator's choice; anyone else's plays a random one), or Claude and
 * which model.
 */
export function ClankerConfig({ kind, onChange, models, llm, admin, defaultModel }: {
  kind: ClankerKind; onChange: (kind: ClankerKind) => void;
  models: LlmModel[]; llm: boolean; admin: boolean;
  /** The model Claude starts on when switched to. */
  defaultModel?: string;
}) {
  const claude = isClaude(kind);
  // One switch, joined: which brain. Below a rule, its own settings.
  const half = (on: boolean) => `flex-1 px-3 py-1.5 text-left pointer-coarse:min-h-11 disabled:opacity-40 ${on ? "bg-yellow-600 text-black" : "text-white/80 hover:bg-white/10"}`;
  return (
    <div className="flex flex-col text-xs">
      <p className={heading}>Brain</p>
      <div className="flex border border-white/25 bg-black/40" role="radiogroup" aria-label="What drives the Clanker">
        <button role="radio" aria-checked={!claude} className={half(!claude)} onClick={() => claude && onChange("")}>
          <span className="block font-bold">Rules</span>
          <span className={`block text-[10px] leading-tight ${!claude ? "text-black/70" : "text-white/50"}`}>quick, plays by heuristics</span>
        </button>
        <button role="radio" aria-checked={claude} disabled={!llm} className={`${half(claude)} border-l border-white/25`}
          title={llm ? "" : "The game server has no Anthropic credentials (set ANTHROPIC_API_KEY)"}
          onClick={() => claude || onChange(defaultModel ? `llm:${defaultModel}` : "llm")}>
          <span className="block font-bold">Claude</span>
          <span className={`block text-[10px] leading-tight ${claude ? "text-black/70" : "text-white/50"}`}>{llm ? "thinks each move through" : "needs an API key on the server"}</span>
        </button>
      </div>

      {(!claude || models.length > 1) && <hr className="my-3 border-white/15" />}

      {!claude && (
        <>
          <p className={heading}>Behaviour</p>
          {admin ? (
            <div className="grid grid-cols-2 gap-1 sm:grid-cols-3" role="radiogroup" aria-label="Behaviour">
              {BOT_STYLES.map((s) => (
                <button key={s.id} role="radio" aria-checked={kind === s.id} className={pick(kind === s.id)} onClick={() => kind === s.id || onChange(s.id)}>
                  <span className="block font-bold">{s.label}</span>
                  <span className="block text-[10px] leading-tight text-white/50">{s.note}</span>
                </button>
              ))}
            </div>
          ) : <p className="text-white/50">Plays with a personality picked at random.</p>}
        </>
      )}
      {claude && models.length > 1 && (
        <>
          <p className={heading}>Model</p>
          <div className="grid grid-cols-3 gap-1" role="radiogroup" aria-label="Claude model">
            {models.map((m) => {
              const on = kind === `llm:${m.id}` || (kind === "llm" && m.id === defaultModel);
              return (
                <button key={m.id} role="radio" aria-checked={on} className={`${pick(on)} truncate`} onClick={() => on || onChange(`llm:${m.id}`)}>
                  <span className="block truncate font-bold">{m.label}</span>
                  <span className="block truncate text-[10px] text-white/50">{m.note}</span>
                </button>
              );
            })}
          </div>
        </>
      )}
    </div>
  );
}
