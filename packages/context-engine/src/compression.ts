import type { ContextSnapshot, SnapshotInput } from "./types";
import { estimateTokens } from "./token-estimator";
import { buildStructuredContext } from "./pipeline";

/** A conservative, extractive snapshot. Statements remain linked to source in the handoff pipeline. */
export function createDeterministicSnapshot(input: SnapshotInput): ContextSnapshot {
  if (input.previous?.manuallyEdited) return input.previous;
  const messages = input.messages.filter((message) => message.conversationId === input.conversationId && !message.captureCopyOf).sort((a, b) => a.sequence - b.sequence);
  const context = buildStructuredContext({ conversationId: input.conversationId, messages });
  const summary = "No verified summary available; consult the source messages.";
  const keyFacts = context.establishedFacts.map((claim) => claim.text);
  const decisions = context.confirmedDecisions.map((claim) => claim.text);
  const constraints = context.userConstraints.map((claim) => claim.text);
  const unresolvedQuestions = context.unresolvedQuestions.map((claim) => claim.text);
  const currentObjective = context.overallObjective?.text ?? "";
  return {
    id: `snapshot-${input.conversationId}-${messages.at(-1)?.sequence ?? 0}`,
    conversationId: input.conversationId, version: (input.previous?.version ?? 0) + 1,
    coveredThroughSequence: messages.at(-1)?.sequence ?? 0, summary, keyFacts, decisions, constraints, unresolvedQuestions, currentObjective,
    estimatedTokens: estimateTokens([summary, ...keyFacts, ...decisions, ...constraints, ...unresolvedQuestions].join("\n")), createdAt: input.now ?? Date.now(),
  };
}
