import type { UnifiedMessage } from "@contextbridge/shared-types";
import type { ContextBudgetOptions, ContextSelection } from "./types";
import { estimateMessageTokens } from "./token-estimator";

function uniqueById<T extends { id: string }>(items: T[]): T[] {
  return [...new Map(items.map((item) => [item.id, item])).values()];
}

/** Deterministic context selection; this is not semantic/AI summarization. */
export function selectContext(messages: UnifiedMessage[], options: ContextBudgetOptions): ContextSelection {
  if (!Number.isInteger(options.tokenBudget) || options.tokenBudget < 256) {
    throw new Error("Token budget must be an integer of at least 256.");
  }
  const chronological = [...messages].sort((a, b) => a.sequence - b.sequence);
  const explicitlySelected = options.transferMode === "custom"
    ? chronological.filter((message) => options.customMessageIds?.includes(message.id))
    : chronological;
  if (options.transferMode === "full") {
    const estimate = explicitlySelected.reduce((sum, message) => sum + estimateMessageTokens(message), 0);
    return {
      messages: explicitlySelected,
      includedSequences: explicitlySelected.map((message) => message.sequence),
      omittedSequences: chronological.filter((message) => !explicitlySelected.includes(message)).map((message) => message.sequence),
      estimatedTokens: estimate,
      ...(estimate > options.tokenBudget ? { warning: "Full context exceeds the selected budget and was not truncated." } : {}),
    };
  }
  const required = uniqueById([...(options.pinnedMessages ?? []), ...chronological.filter((m) => m.pinned)]);
  const included = [...required];
  let remaining = options.tokenBudget - required.reduce((sum, message) => sum + estimateMessageTokens(message), 0);
  // Favor the most recent messages after pinned context has been preserved.
  for (const message of [...explicitlySelected].reverse()) {
    if (included.some((entry) => entry.id === message.id)) continue;
    const cost = estimateMessageTokens(message);
    if (cost <= remaining) {
      included.push(message);
      remaining -= cost;
    }
  }
  const selected = included.sort((a, b) => a.sequence - b.sequence);
  const estimate = selected.reduce((sum, message) => sum + estimateMessageTokens(message), 0);
  const pinnedCost = required.reduce((sum, message) => sum + estimateMessageTokens(message), 0);
  return {
    messages: selected,
    includedSequences: selected.map((message) => message.sequence),
    omittedSequences: chronological.filter((message) => !selected.some((entry) => entry.id === message.id)).map((message) => message.sequence),
    estimatedTokens: estimate,
    ...(pinnedCost > options.tokenBudget ? { warning: "Pinned information alone exceeds the selected budget; it was preserved in full." } : {}),
  };
}
