import type { LlmModel } from "@/net/api";

/**
 * A Clanker is a computer player, whatever drives it: the rule-based bot or
 * Claude. Its kind is written as the server's bot kinds are (SeatInfo.botKind):
 * a personality for the rule-based bot ("balanced"..., or "" for a random one),
 * "llm" for Claude with the server's default model, or "llm:<model id>".
 */
export type ClankerKind = string;

export const isClaude = (kind: ClankerKind) => kind === "llm" || kind.startsWith("llm:");

/** The seat a room is asked for: "bot", "bot:<personality>", "bot:llm:<model>"... */
export const clankerSeat = (kind: ClankerKind) => (kind ? `bot:${kind}` : "bot");

/** What a Clanker is, in a word or two: "Claude Sonnet", "Rules · aggressive". */
export function clankerLabel(kind: ClankerKind | undefined, models: LlmModel[]) {
  if (kind === undefined) return "Clanker";
  if (kind === "llm") return "Claude";
  if (kind.startsWith("llm:")) return `Claude ${models.find((m) => m.id === kind.slice(4))?.label ?? kind.slice(4)}`;
  return `Rules · ${kind || "random"}`;
}
