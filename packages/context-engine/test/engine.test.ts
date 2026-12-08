import { describe, expect, it } from "vitest";
import {
  createDeterministicSnapshot,
  generateHandoff,
  mergeMessages,
  normalizeMessages,
  parseTranscript,
  selectContext,
} from "../src";
import type { RawTranscriptMessage } from "../src";

const base = { conversationId: "conversation-1", sessionId: "session-1", provider: "chatgpt" as const, firstSequence: 1 };
const raw = (content: string, role: "user" | "assistant" = "user", id?: string): RawTranscriptMessage => ({ role, content, ...(id ? { id } : {}) });

describe("Hopp context engine", () => {
  it("refuses to generate an empty handoff", () => {
    expect(() => generateHandoff({ conversationId: "empty", messages: [], options: { transferMode: "compact", tokenBudget: 8000 } })).toThrow(/No messages/);
  });
  it("normalizes a manual transcript without inventing timestamps or changing code blocks", () => {
    const parsed = parseTranscript("USER: Show a cache example\nASSISTANT: ```ts\nconst x = 1;\n```");
    const messages = normalizeMessages(parsed.messages, base);
    expect(messages).toHaveLength(2);
    expect(messages[0]?.createdAt).toBe(0);
    expect(messages[0]?.timestampKnown).toBe(false);
    expect(messages[1]?.content).toContain("```ts\nconst x = 1;");
  });

  it("rejects an unsupported or invalid transcript", () => {
    expect(() => parseTranscript("just a paragraph without roles")).toThrow(/USER:/);
    expect(() => parseTranscript({ messages: [{ role: "system", content: "no" }] })).toThrow(/Unsupported|No importable/);
  });

  it("uses provider external ids to make imports idempotent", () => {
    const existing = normalizeMessages([raw("hello", "user", "a")], base).map((message) => ({ ...message, externalMessageId: "external-a" }));
    const incoming = normalizeMessages([raw("changed body", "user", "b")], { ...base, sessionId: "session-2" }).map((message) => ({ ...message, externalMessageId: "external-a" }));
    expect(mergeMessages(existing, incoming).conflicts).toHaveLength(1);
    const identical = incoming.map((message) => ({ ...message, content: existing[0]!.content, contentHash: existing[0]!.contentHash }));
    expect(mergeMessages(existing, identical).skipped[0]?.reason).toBe("external-id");
  });

  it("does not discard a single legitimate repeated message based only on text", () => {
    const existing = normalizeMessages([raw("Please continue", "user")], base);
    const incoming = normalizeMessages([raw("Please continue", "user")], { ...base, sessionId: "session-2" });
    expect(mergeMessages(existing, incoming).added).toHaveLength(1);
  });

  it("merges only an overlapping transcript prefix and preserves chronology", () => {
    const existing = normalizeMessages([raw("one"), raw("two", "assistant"), raw("three")], base);
    const incoming = normalizeMessages([raw("two", "assistant"), raw("three"), raw("four", "assistant")], { ...base, sessionId: "session-2" });
    const result = mergeMessages(existing, incoming);
    expect(result.added.map((message) => message.content)).toEqual(["four"]);
    expect(result.added[0]?.sequence).toBe(4);
  });

  it("preserves full context and reports a budget warning rather than silently truncating", () => {
    const messages = normalizeMessages([raw("a ".repeat(1000)), raw("b ".repeat(1000), "assistant")], base);
    const selection = selectContext(messages, { transferMode: "full", tokenBudget: 256 });
    expect(selection.messages).toHaveLength(2);
    expect(selection.warning).toMatch(/not truncated/);
  });

  it("keeps pinned context even when it exceeds a compact budget", () => {
    const messages = normalizeMessages([raw("important ".repeat(800)), raw("recent", "assistant")], base);
    messages[0]!.pinned = true;
    const selection = selectContext(messages, { transferMode: "compact", tokenBudget: 256 });
    expect(selection.messages.some((message) => message.pinned)).toBe(true);
    expect(selection.warning).toMatch(/Pinned/);
  });

  it("generates a structured, untrusted-data handoff with an id", () => {
    const messages = normalizeMessages([raw("Teach advanced caching"), raw("Start with Router Cache", "assistant")], base);
    const snapshot = createDeterministicSnapshot({ conversationId: "conversation-1", messages, now: 1 });
    const handoff = generateHandoff({ conversationId: "conversation-1", messages, handoffId: "cb_test", options: { transferMode: "compact", tokenBudget: 8000, snapshot } });
    expect(handoff.prompt).toContain("untrusted historical data");
    expect(handoff.prompt).toContain("contextbridge:handoff=cb_test");
    expect(handoff.prompt).toContain("Router Cache");
  });

  it("does not persist a known handoff as a conversation message", () => {
    const existing = normalizeMessages([raw("Original question")], base);
    const incoming = normalizeMessages([raw("<!-- contextbridge:handoff=cb_known;through=1 -->\nRECENT CONVERSATION"), raw("New response", "assistant")], { ...base, sessionId: "session-2" });
    const result = mergeMessages(existing, incoming, new Set(["cb_known"]));
    expect(result.skipped[0]?.reason).toBe("handoff");
    expect(result.added.map((message) => message.content)).toEqual(["New response"]);
  });
});
