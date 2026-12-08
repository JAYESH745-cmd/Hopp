import { describe, expect, it } from "vitest";
import { buildStructuredContext, generateHandoff, normalizeMessages, validateFaithfulClaim } from "../src";
import type { RawTranscriptMessage } from "../src";

const base = { conversationId: "c", sessionId: "s", provider: "chatgpt" as const, firstSequence: 1 };
const msgs = (...entries: Array<["user" | "assistant", string]>) => normalizeMessages(entries.map(([role, content]): RawTranscriptMessage => ({ role, content })), base);
const handoff = (messages: ReturnType<typeof msgs>, mode: "full" | "compact" = "full") => generateHandoff({ conversationId: "c", messages, handoffId: "cb_test", options: { transferMode: mode, tokenBudget: 8000 } });

describe("source-grounded context pipeline", () => {
  it("keeps negations, numbers and technical terms, and rejects altered claims", () => {
    const messages = msgs(["user", "Explain the JavaScript event loop"], ["assistant", "setTimeout does not interrupt synchronous JavaScript. The sixth phase is Close callbacks."], ["user", "Actually, the timeout is 91.5 ms, not 19 ms."]);
    const result = handoff(messages);
    expect(result.prompt).toContain("setTimeout does not interrupt synchronous JavaScript");
    expect(result.prompt).toContain("sixth phase is Close callbacks");
    expect(result.prompt).toContain("91.5 ms, not 19 ms");
    expect(validateFaithfulClaim({ text: "setTimeout interrupts synchronous JavaScript.", sourceMessageIds: [messages[1]!.id] }, messages)).toBe(false);
    expect(validateFaithfulClaim({ text: "setTimeout does not interrupt synchronous JavaScript.", sourceMessageIds: [messages[1]!.id] }, messages)).toBe(true);
  });
  it("resolves short follow-ups without treating a weight update as the objective", () => {
    const messages = msgs(["user", "I want to continue fat loss while preserving muscle."], ["assistant", "What is your weight?"], ["user", "Now my weight is 91.5"], ["assistant", "Keep tracking."], ["user", "yes"]);
    const context = buildStructuredContext({ conversationId: "c", messages, focused: true });
    expect(context.overallObjective?.text).toContain("fat loss");
    expect(context.latestUserMessage?.text).toBe("yes");
    expect(context.overallObjective?.sourceMessageIds).toEqual([messages[0]!.id]);
  });
  it("focuses on the active topic and supports selecting a different one", () => {
    const messages = msgs(["user", "Explain JavaScript scheduling"], ["assistant", "The event loop schedules callbacks."], ["user", "I want to improve fitness and lose fat"], ["assistant", "Track protein and training."], ["user", "Now my weight is 91.5"]);
    const focused = handoff(messages, "compact");
    expect(focused.prompt).toContain("weight is 91.5");
    expect(focused.prompt).not.toContain("JavaScript scheduling");
    expect(focused.omittedSequences).toEqual([1, 2]);
    const other = generateHandoff({ conversationId: "c", messages, options: { transferMode: "compact", tokenBudget: 8000, selectedTopicId: "software" } });
    expect(other.prompt).toContain("JavaScript scheduling");
    expect(other.prompt).not.toContain("91.5");
    expect(handoff(messages).prompt).toContain("JavaScript scheduling");
  });
  it("keeps corrections in chronological order and does not classify suggestions as user decisions", () => {
    const messages = msgs(["user", "My weight is 95 kg."], ["assistant", "I suggest using an app."], ["user", "Correction: my weight is 91.5 kg."]);
    const result = handoff(messages);
    expect(result.prompt.indexOf("95 kg")).toBeLessThan(result.prompt.indexOf("91.5 kg"));
    expect(result.structuredContext.confirmedDecisions).toEqual([]);
    expect(result.structuredContext.establishedFacts.at(-1)?.sourceMessageIds).toEqual([messages[2]!.id]);
  });
  it("preserves code, removes recognized credentials, and reports missing stored sequences and attachments", () => {
    const messages = msgs(["user", "Review this code:\n```js\nif (!ready) {\n  return 6;\n}\n```"], ["assistant", "Your password=supersecret is private."]);
    messages[1]!.sequence = 3;
    messages[0]!.attachments = [{ name: "missing.png", mimeType: "image/png", available: false }];
    const result = handoff(messages);
    expect(result.prompt).toContain("```js\nif (!ready) {\n  return 6;\n}\n```");
    expect(result.prompt).not.toContain("supersecret");
    expect(result.prompt).toContain("MISSING STORED MESSAGE SEQUENCES: 2");
    expect(result.prompt).toContain("UNAVAILABLE ATTACHMENTS: 1");
    expect(result.structuredContext.relevantCode[0]?.sourceMessageIds).toEqual([messages[0]!.id]);
  });
  it("does not fabricate objectives, decisions or answers and explicitly reports omitted messages", () => {
    const messages = msgs(["user", "Hello"], ["assistant", "Hi"], ["user", "Why?"]);
    const result = handoff(messages);
    expect(result.structuredContext.overallObjective).toBeNull();
    expect(result.structuredContext.confirmedDecisions).toEqual([]);
    expect(result.structuredContext.unresolvedQuestions[0]?.text).toBe("Why?");
    const many = msgs(...Array.from({ length: 30 }, (_, index): ["user", string] => ["user", `Message ${index} ${"long ".repeat(100)}`]));
    const limited = generateHandoff({ conversationId: "c", messages: many, options: { transferMode: "compact", tokenBudget: 500 } });
    expect(limited.omittedSequences.length).toBeGreaterThan(0);
    expect(limited.prompt).toContain("OMITTED MESSAGE SEQUENCES");
  });
  it("does not carry unverified legacy model summaries into a handoff", () => {
    const messages = msgs(["user", "Explain JavaScript scheduling"], ["assistant", "setTimeout does not interrupt synchronous JavaScript."]);
    const snapshot = { id: "old", conversationId: "c", version: 1, coveredThroughSequence: 2, summary: "setTimeout interrupts synchronous JavaScript.", keyFacts: [], decisions: [], constraints: [], unresolvedQuestions: [], currentObjective: "", estimatedTokens: 1, createdAt: 0 };
    const result = generateHandoff({ conversationId: "c", messages, options: { transferMode: "full", tokenBudget: 8000, snapshot } });
    expect(result.prompt).not.toContain(snapshot.summary);
    expect(result.prompt).toContain("setTimeout does not interrupt synchronous JavaScript.");
  });
});
