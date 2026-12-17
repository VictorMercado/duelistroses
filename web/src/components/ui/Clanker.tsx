import type { LlmModel } from "@/net/api";
import { BOT_STYLES } from "@/game/botStyles";
import { isClaude, type ClankerKind } from "@/game/clanker";

const heading = "mb-1 font-['UtopiaStd',Georgia,serif] text-[11px] font-bold uppercase tracking-[0.1em] text-amber-200/75";
const pick = (on: boolean) =>
  `border px-2 py-1.5 text-left text-xs transition-all pointer-coarse:min-h-10 disabled:opacity-40 ${
    on
      ? "dotr-bevel-crimson border-amber-300/85 text-amber-100 shadow-[0_0_10px_rgba(245,196,81,0.2)]"
      : "border-amber-500/30 bg-black/45 text-amber-50/80 hover:border-amber-300/65 hover:bg-black/60"
  }`;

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
  const half = (on: boolean) =>
    `flex-1 px-3 py-1.5 text-left transition-all pointer-coarse:min-h-11 disabled:opacity-40 ${
      on
        ? "dotr-bevel-crimson text-amber-200 ring-1 ring-inset ring-amber-300/75 dotr-text-shadow"
        : "text-amber-50/75 hover:bg-amber-400/10"
    }`;
  return (
    <div className="flex flex-col text-xs">
      <p className={heading}>Brain</p>
      <div className="flex border border-amber-500/45 bg-black/55" role="radiogroup" aria-label="What drives the Clanker">
        <button type="button" role="radio" aria-checked={!claude} className={half(!claude)} onClick={() => claude && onChange("")}>
          <span className="block font-['UtopiaStd',Georgia,serif] font-bold uppercase tracking-wider">Rules</span>
          <span className={`block text-[10px] leading-tight ${!claude ? "text-amber-100/80" : "text-amber-100/45"}`}>quick, plays by heuristics</span>
        </button>
        <button type="button" role="radio" aria-checked={claude} disabled={!llm} className={`${half(claude)} border-l border-amber-500/40`}
          title={llm ? "" : "The game server has no Anthropic credentials (set ANTHROPIC_API_KEY)"}
          onClick={() => claude || onChange(defaultModel ? `llm:${defaultModel}` : "llm")}>
          <span className="block font-['UtopiaStd',Georgia,serif] font-bold uppercase tracking-wider">Claude</span>
          <span className={`block text-[10px] leading-tight ${claude ? "text-amber-100/80" : "text-amber-100/45"}`}>{llm ? "thinks each move through" : "needs an API key on the server"}</span>
        </button>
      </div>

      {(!claude || models.length > 1) && <div className="my-2.5 dotr-gold-rule" />}

      {!claude && (
        <>
          <p className={heading}>Behaviour</p>
          {admin ? (
            <div className="grid grid-cols-2 gap-1 sm:grid-cols-3" role="radiogroup" aria-label="Behaviour">
              {BOT_STYLES.map((s) => (
                <button type="button" key={s.id} role="radio" aria-checked={kind === s.id} className={pick(kind === s.id)} onClick={() => kind === s.id || onChange(s.id)}>
                  <span className="block font-bold text-amber-100">{s.label}</span>
                  <span className="block text-[10px] leading-tight text-amber-100/55">{s.note}</span>
                </button>
              ))}
            </div>
          ) : <p className="text-amber-100/60">Plays with a personality picked at random.</p>}
        </>
      )}
      {claude && models.length > 1 && (
        <>
          <p className={heading}>Model</p>
          <div className="grid grid-cols-3 gap-1" role="radiogroup" aria-label="Claude model">
            {models.map((m) => {
              const on = kind === `llm:${m.id}` || (kind === "llm" && m.id === defaultModel);
              return (
                <button type="button" key={m.id} role="radio" aria-checked={on} className={`${pick(on)} truncate`} onClick={() => on || onChange(`llm:${m.id}`)}>
                  <span className="block truncate font-bold text-amber-100">{m.label}</span>
                  <span className="block truncate text-[10px] text-amber-100/55">{m.note}</span>
                </button>
              );
            })}
          </div>
        </>
      )}
    </div>
  );
}
