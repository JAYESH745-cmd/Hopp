import { structuredContextSchema, type StructuredContext } from "@contextbridge/validation";
import type { UnifiedMessage } from "@contextbridge/shared-types";
import { redactPotentialSecrets } from "./secrets";

type Claim = { text: string; sourceMessageIds: string[] };
type Topic = { id: string; label: string; messageIds: string[] };

// Deliberately small and conservative: unknown topics are kept together, not
// presented as a semantic classification with certainty.
const topicPatterns: Array<[string, string, RegExp]> = [
  ["software", "Software and development", /\b(?:javascript|typescript|node\.?js|event loop|react|next\.js|python|code|coding|debug|programming|software|api|extension|database|hopp)\b/i],
  ["fitness", "Fitness and nutrition", /\b(?:fitness|workout|exercise|fat loss|muscle|weight|calories|protein|nutrition|diet|gym|training)\b/i],
  ["business", "Business and startup", /\b(?:startup|business plan|fundraising|investors|revenue|marketing|company|founder)\b/i],
  ["shopping", "Product recommendations", /\b(?:recommend(?:ation)?|buying|purchase|shopping|which product|product recommendations)\b/i],
];
const shortFollowup = /^(?:yes|no|okay|ok|sure|why|how|continue|go on|move ahead|do that|what next|thanks|thank you)[.!?\s]*$/i;
const labelFor = (text: string) => topicPatterns.find(([, , pattern]) => pattern.test(text));

/** Topic labels are heuristic; neutral follow-ups stay with the preceding topic. */
export function segmentTopics(messages: UnifiedMessage[]): Topic[] {
  const topics: Topic[] = [];
  let active: Topic | undefined;
  for (const message of [...messages].sort((a, b) => a.sequence - b.sequence)) {
    const match = message.role === "user" && !shortFollowup.test(message.content.trim()) ? labelFor(message.content) : undefined;
    if (match) {
      active = topics.find((topic) => topic.id === match[0]);
      if (!active) { active = { id: match[0], label: match[1], messageIds: [] }; topics.push(active); }
    }
    if (!active) { active = { id: "other", label: "Other or unclassified", messageIds: [] }; topics.push(active); }
    active.messageIds.push(message.id);
  }
  return topics;
}

/** Only exact quotations are accepted as factual claims, never model paraphrases. */
export function validateFaithfulClaim(claim: Claim, messages: UnifiedMessage[]): boolean {
  return claim.sourceMessageIds.length > 0 && claim.sourceMessageIds.every((id) => {
    const source = messages.find((message) => message.id === id);
    return Boolean(source && redactPotentialSecrets(source.content).includes(claim.text));
  });
}

function sourceClaim(message: UnifiedMessage, text: string): Claim | null {
  const claim = { text: redactPotentialSecrets(text.trim()), sourceMessageIds: [message.id] };
  return claim.text && validateFaithfulClaim(claim, [message]) ? claim : null;
}

function lines(message: UnifiedMessage): string[] {
  // Avoid using a code line or a fragment of a long paragraph as a claim.
  return message.content.replace(/```[\s\S]*?```/g, "").split(/\n+/).map((line) => line.trim()).filter((line) => line.length >= 8 && line.length <= 350);
}
function collect(messages: UnifiedMessage[], role: "user" | "assistant", pattern: RegExp): Claim[] {
  const claims: Claim[] = [];
  const seen = new Set<string>();
  for (const message of messages) {
    if (message.role !== role) continue;
    for (const line of lines(message)) {
      if (!pattern.test(line)) continue;
      const claim = sourceClaim(message, line);
      const key = claim?.text.toLowerCase().replace(/\s+/g, " ");
      if (claim && key && !seen.has(key)) { seen.add(key); claims.push(claim); }
    }
  }
  return claims;
}

export function buildStructuredContext(input: { conversationId: string; messages: UnifiedMessage[]; selectedTopicId?: string; focused?: boolean; captureMethod?: "live" | "import" }): StructuredContext {
  const chronological = input.messages.filter((m) => m.conversationId === input.conversationId && !m.captureCopyOf).sort((a, b) => a.sequence - b.sequence);
  const topics = segmentTopics(chronological);
  const activeTopic = topics.find((topic) => topic.messageIds.includes(chronological.at(-1)?.id ?? ""));
  const chosen = input.selectedTopicId ? topics.find((topic) => topic.id === input.selectedTopicId) : activeTopic;
  if (input.selectedTopicId && !chosen) throw new Error("The selected topic is no longer available.");
  const selected = input.focused && chosen ? chronological.filter((message) => chosen.messageIds.includes(message.id)) : chronological;
  const latestUser = [...selected].reverse().find((message) => message.role === "user");
  const objectiveCandidates = collect(selected, "user", /\b(?:i (?:want|need|would like|am trying|aim|hope) to|my (?:goal|objective) is|help me (?:to )?|i want|i need)\b/i);
  const objective = objectiveCandidates.at(-1) ?? null;
  const constraints = collect(selected, "user", /\b(?:must|must not|do not|don't|never|requirement|constraint)\b/i);
  const preferences = collect(selected, "user", /\b(?:i prefer|my preference|please use|i like)\b/i);
  const decisions = collect(selected, "user", /\b(?:i (?:decided|choose|chose|will use)|let's (?:use|choose|go with)|we (?:decided|will use))\b/i);
  const facts = collect(selected, "user", /\b(?:actually|correction|correct(?:ion)?\s*:|my (?:weight|age|height) is)\b/i);
  const last = selected.at(-1);
  const lastQuestion = last?.role === "user" && last.content.trim().endsWith("?") ? sourceClaim(last, last.content) : null;
  const code: Claim[] = [];
  for (const message of selected) for (const match of message.content.matchAll(/```[^\n]*\n[\s\S]*?```/g)) { const claim = sourceClaim(message, match[0]); if (claim) code.push(claim); }
  const missing: number[] = [];
  for (let i = 1; i < chronological.length; i++) {
    const previous = chronological[i - 1]!.sequence; const current = chronological[i]!.sequence;
    for (let n = previous + 1; n < current && missing.length < 1000; n++) missing.push(n);
  }
  const allClaims = [objective, ...constraints, ...preferences, ...decisions, ...facts, lastQuestion, ...code].filter((c): c is Claim => Boolean(c));
  if (allClaims.some((claim) => !validateFaithfulClaim(claim, chronological))) throw new Error("Context claim failed source validation.");
  return structuredContextSchema.parse({
    schemaVersion: 1, conversationId: input.conversationId, sourcePlatform: selected.at(-1)?.provider ?? "unknown",
    activeTopic: chosen?.label ?? null, overallObjective: objective, currentTask: null,
    latestUserMessage: latestUser ? sourceClaim(latestUser, latestUser.content) : null,
    topics: topics.map((topic) => ({ ...topic })), establishedFacts: facts, userPreferences: preferences, userConstraints: constraints,
    confirmedDecisions: decisions, pendingSuggestions: [], completedActions: [], unresolvedQuestions: lastQuestion ? [lastQuestion] : [], relevantCode: code, nextAction: null,
    recentMessages: selected.map((message) => ({ id: message.id, role: message.role, content: redactPotentialSecrets(message.content), sequence: message.sequence })),
    captureMetadata: { completeness: input.captureMethod === "import" ? "imported" : "unverified", missingSequenceNumbers: missing, unavailableAttachments: selected.flatMap((m) => m.attachments ?? []).filter((a) => !a.available).length, omittedMessageIds: chronological.filter((message) => !selected.includes(message)).map((message) => message.id) },
  });
}
