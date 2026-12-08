import { describe, expect, it, vi } from "vitest";
import { generateIntelligentHandoff, normalizeMessages, ExtractionUnavailableError } from "../src";
import type { ExtractionProvider } from "../src";
import { splitMessages } from "../src/chunking";

const source = normalizeMessages([{ role: "user", content: "Help me learn the Node.js event loop." }, { role: "assistant", content: "setTimeout does not interrupt synchronous JavaScript." }, { role: "user", content: "Continue with the six phases." }], { conversationId: "test", sessionId: "s", provider: "chatgpt", firstSequence: 1 });
const claim = (text: string, index: number, evidence: string) => ({ text, sourceMessageId: source[index]!.id, evidence });
const modelOutput = () => ({ topic: "Node.js event loop learning", objective: claim("Learn the Node.js event loop", 0, "learn the Node.js event loop"), facts: [claim("setTimeout does not interrupt synchronous JavaScript.", 1, "setTimeout does not interrupt synchronous JavaScript.")], preferences: [], constraints: [], decisions: [], suggestions: [], progress: [], questions: [], nextAction: claim("Continue with the six phases.", 2, "Continue with the six phases."), selectedMessageIds: [source[1]!.id, source[2]!.id] });
const run = (mode: "smart" | "hybrid" | "transcript", extract?: ExtractionProvider) => generateIntelligentHandoff({ conversationId: "test", messages: source, mode, tokenBudget: 4000, ...(extract ? { extract } : {}) });

describe("intelligent handoff", () => {
  it("runs extraction, validates sourced claims and renders structured smart context", async () => {
    const extract = vi.fn(async () => JSON.stringify(modelOutput()));
    const result = await run("smart", extract);
    expect(extract).toHaveBeenCalledOnce();
    expect(result.prompt).toContain("SMART CONTEXT");
    expect(result.prompt).toContain("USER OBJECTIVE");
    expect(result.prompt).toContain("setTimeout does not interrupt");
    expect(result.prompt).not.toContain("RECENT MESSAGES");
    expect(result.prompt).toContain("[message #1]");
    expect(result.prompt).not.toContain(source[0]!.id);
    expect(result.prompt.split("\n")[0]).toMatch(/^Warning: /);
    expect(result.prompt).toMatch(/This is a conversation I had with another AI\..*continue naturally\.$/);
    expect(result.diagnostics).toMatchObject({ mode: "smart", llm: "succeeded", validation: "passed", fallback: false });
    expect(result.diagnostics.stages).toContain("structured_render");
    expect(result.diagnostics.inputTokens).toBeGreaterThan(0);
    expect(result.diagnostics.outputTokens).toBeGreaterThan(0);
  });
  it("adds recent messages in hybrid and skips the model in full transcript", async () => {
    const extract = vi.fn(async () => JSON.stringify(modelOutput()));
    const hybrid = await run("hybrid", extract);
    expect(hybrid.prompt).toContain("RECENT MESSAGES");
    expect(hybrid.prompt).not.toContain("Help me learn the Node.js event loop.");
    expect(extract).toHaveBeenCalledWith(expect.any(Array), expect.objectContaining({ mode: "hybrid", tokenBudget: 4000, totalMessages: 3, latestUserSequence: 3 }));
    const transcript = await run("transcript", extract);
    expect(transcript.prompt).toContain("FULL TRANSCRIPT");
    expect(transcript.prompt).toContain("Continue with the six phases.");
    expect(transcript.prompt).not.toContain("contextbridge:handoff");
    expect(transcript.diagnostics).toMatchObject({ llm: "not_requested", validation: "not_run", fallback: false });
    expect(extract).toHaveBeenCalledOnce();
  });
  it("summarizes a four-message conversation without copying every turn or reading other conversations", async () => {
    const fourth = { ...source[2]!, id: "answer-4", sequence: 4, role: "assistant" as const, content: "Start with timers and pending callbacks." };
    const unrelated = { ...fourth, id: "different-chat", conversationId: "other", content: "Unrelated conversation." };
    const extract = vi.fn<ExtractionProvider>(async (batch) => JSON.stringify({
      ...modelOutput(), selectedMessageIds: batch.map((message) => message.id),
    }));
    const result = await generateIntelligentHandoff({
      conversationId: "test", messages: [...source, fourth, unrelated], mode: "hybrid", tokenBudget: 4000, extract,
    });
    expect(extract.mock.calls[0]?.[0].map((message) => message.id)).toEqual([...source, fourth].map((message) => message.id));
    expect(result.prompt).toContain("setTimeout does not interrupt synchronous JavaScript.");
    expect(result.prompt).not.toContain("[user · #1]");
    expect(result.prompt).not.toContain("[assistant · #2]");
    expect(result.prompt).toContain("[user · #3]");
    expect(result.prompt).toContain("[assistant · #4]");
    expect(result.prompt).not.toContain("Unrelated conversation.");
    expect(result.diagnostics).toMatchObject({ messageCount: 4, partial: false, fallback: false });
  });
  it("labels unavailable, invalid JSON, schema and source failures as raw fallbacks", async () => {
    for (const [extract, llm, validation] of [
      [async () => { throw new ExtractionUnavailableError(); }, "unavailable", "not_run"],
      [async () => "bad JSON", "succeeded", "failed"],
      [async () => "{}", "succeeded", "failed"],
      [async () => JSON.stringify({ ...modelOutput(), objective: null, nextAction: null, selectedMessageIds: [], facts: [claim("setTimeout interrupts synchronous JavaScript.", 1, "setTimeout does not interrupt synchronous JavaScript.")] }), "succeeded", "failed"],
    ] as const) {
      const result = await run("hybrid", extract);
      expect(result.prompt).toContain("raw transcript:");
      expect(result.diagnostics).toMatchObject({ llm, validation, fallback: true });
      expect(result.diagnostics.reason).toBeTruthy();
    }
  });
  it("keeps verified claims and labels the result partial when another claim fails source checks", async () => {
    const result = await run("smart", async () => JSON.stringify({ ...modelOutput(), facts: [claim("setTimeout interrupts synchronous JavaScript.", 1, "setTimeout does not interrupt synchronous JavaScript.")] }));
    expect(result.prompt).toContain("USER OBJECTIVE");
    expect(result.prompt).toContain("UNVERIFIED CLAIMS OMITTED: 1");
    expect(result.prompt).not.toContain("setTimeout interrupts synchronous JavaScript.");
    expect(result.diagnostics).toMatchObject({ partial: true, fallback: false });
  });
  it("waits for the provider's retry interval after rate limiting", async () => {
    vi.useFakeTimers();
    try {
      const extract = vi.fn().mockRejectedValueOnce(Object.assign(new Error("rate limited"), { status: 429, retryable: true, retryAfterMs: 2000 })).mockResolvedValue(JSON.stringify(modelOutput()));
      const resultPromise = run("smart", extract);
      await vi.advanceTimersByTimeAsync(1999);
      expect(extract).toHaveBeenCalledTimes(1);
      await vi.advanceTimersByTimeAsync(1);
      const result = await resultPromise;
      expect(result.diagnostics).toMatchObject({ retries: 1, fallback: false });
      expect(extract).toHaveBeenCalledTimes(2);
    } finally { vi.useRealTimers(); }
  });
  it("reports a long provider cooldown without waiting or retrying smaller batches", async () => {
    const extract = vi.fn().mockRejectedValue(Object.assign(new Error("rate limited"), { status: 429, retryable: true, retryAfterMs: 45000 }));
    const result = await run("smart", extract);
    expect(extract).toHaveBeenCalledOnce();
    expect(result.diagnostics).toMatchObject({ fallback: true, retries: 0, reason: "The processing provider's rate limit was reached." });
  });

  it("retrieves selected original messages in order and reports when one does not fit", async () => {
    const messages = normalizeMessages([{ role: "user", content: "A long request " + "unbroken ".repeat(1500) }, { role: "assistant", content: "Short answer." }, { role: "user", content: "What next?" }, { role: "assistant", content: "Unselected reply." }], { conversationId: "budget", sessionId: "s", provider: "chatgpt", firstSequence: 1 });
    const extract: ExtractionProvider = async (batch, options) => {
      expect(options).toMatchObject({ mode: "hybrid", tokenBudget: 500 });
      return JSON.stringify({ topic: "A project", objective: null, facts: [{ text: "What next?", sourceMessageId: batch.find((m) => m.sequence === 3)!.id, evidence: "What next?" }], preferences: [], constraints: [], decisions: [], suggestions: [], progress: [], questions: [], nextAction: null, selectedMessageIds: [batch.find((m) => m.sequence === 1)!.id, batch.find((m) => m.sequence === 2)!.id, batch.find((m) => m.sequence === 3)!.id] });
    };
    const result = await generateIntelligentHandoff({ conversationId: "budget", messages, mode: "hybrid", tokenBudget: 500, extract });
    expect(result.prompt).toContain("Short answer.");
    expect(result.prompt).toContain("What next?");
    expect(result.prompt).toContain("SELECTED MESSAGES THAT DID NOT FIT: #1");
    expect(result.prompt).not.toContain("A long request unbroken");
    expect(result.diagnostics.partial).toBe(true);
  });
  it("rejects model-selected IDs that do not belong to the supplied messages", async () => {
    const result = await run("hybrid", async () => JSON.stringify({ ...modelOutput(), selectedMessageIds: ["made-up-id"] }));
    expect(result.diagnostics.fallback).toBe(true);
    expect(result.prompt).toContain("raw transcript:");
  });
  it("does not put historical messages or model output in diagnostic logs", async () => {
    const log = vi.spyOn(console, "info").mockImplementation(() => undefined);
    try {
      await run("smart", async () => JSON.stringify(modelOutput()));
      expect(JSON.stringify(log.mock.calls)).not.toContain("setTimeout");
      expect(JSON.stringify(log.mock.calls)).not.toContain("Node.js");
    } finally { log.mockRestore(); }
  });
  it("processes long histories in message-bounded chunks without dropping messages", async () => {
    const messages = normalizeMessages(Array.from({ length: 5 }, (_, i) => ({ role: "user" as const, content: `Question ${i}: ${"a".repeat(6000)}` })), { conversationId: "long", sessionId: "s", provider: "chatgpt", firstSequence: 1 });
    const observed: string[] = [];
    const result = await generateIntelligentHandoff({ conversationId: "long", messages, mode: "smart", tokenBudget: 8000, extract: async (batch) => {
      observed.push(...batch.map((message) => message.id));
      return JSON.stringify({ topic: "Long conversation", objective: null, facts: [{ text: "Question", sourceMessageId: batch[0]!.id, evidence: "Question" }], preferences: [], constraints: [], decisions: [], suggestions: [], progress: [], questions: [], nextAction: null });
    } });
    expect(observed).toEqual(messages.map((message) => message.id));
    expect(result.diagnostics).toMatchObject({ fallback: false, llm: "succeeded", validation: "passed" });
    expect(result.diagnostics.stages).toContain("message_chunking");
  });
  it("splits an oversized single message and keeps every source character", async () => {
    const content = Array.from({ length: 1200 }, (_, i) => `Paragraph ${i}: setTimeout does not interrupt synchronous code.\n\n`).join("");
    const messages = normalizeMessages([{ role: "user", content }], { conversationId: "large", sessionId: "s", provider: "chatgpt", firstSequence: 1 });
    const observed: Array<{ content: string; chunkIndex?: number; chunkCount?: number }> = [];
    const result = await generateIntelligentHandoff({ conversationId: "large", messages, mode: "smart", tokenBudget: 8000, extract: async (batch) => {
      observed.push(...batch);
      const message = batch[0]!;
      const evidence = message.content.slice(0, 9);
      return JSON.stringify({ topic: "Event loop", objective: { text: evidence, sourceMessageId: message.id, evidence }, facts: [], preferences: [], constraints: [], decisions: [], suggestions: [], progress: [], questions: [], nextAction: null });
    } });
    expect(observed.map((piece) => piece.content).join("")).toBe(content);
    expect(observed.length).toBeGreaterThan(1);
    expect(result.prompt).toContain("SMART CONTEXT");
    expect(result.diagnostics).toMatchObject({ fallback: false, failedChunks: 0 });
  });
  it("returns labelled partial context when a chunk cannot be extracted", async () => {
    const messages = normalizeMessages([{ role: "user", content: "First topic. " + "A".repeat(24000) + " Last topic. " + "B".repeat(24000) }], { conversationId: "partial", sessionId: "s", provider: "chatgpt", firstSequence: 1 });
    let attempts = 0;
    const result = await generateIntelligentHandoff({ conversationId: "partial", messages, mode: "smart", tokenBudget: 8000, extract: async (batch) => {
      attempts++;
      if (attempts === 2) throw new Error("failed");
      const message = batch[0]!; const evidence = message.content.slice(0, 5);
      return JSON.stringify({ topic: "Partial", objective: { text: evidence, sourceMessageId: message.id, evidence }, facts: [], preferences: [], constraints: [], decisions: [], suggestions: [], progress: [], questions: [], nextAction: null });
    } });
    expect(result.prompt).toContain("PARTIAL SMART CONTEXT");
    expect(result.prompt).toContain("UNPROCESSED MESSAGES");
    expect(result.diagnostics.partial).toBe(true);
    expect(result.diagnostics.failedChunks).toBeGreaterThan(0);
    expect(result.diagnostics.fallback).toBe(false);
  });
  it("rechunks an oversized API request and retries without discarding text", async () => {
    const content = "Important context. ".repeat(300);
    const messages = normalizeMessages([{ role: "user", content }], { conversationId: "retry", sessionId: "s", provider: "chatgpt", firstSequence: 1 });
    const observed: string[] = [];
    const result = await generateIntelligentHandoff({ conversationId: "retry", messages, mode: "smart", tokenBudget: 8000, extract: async (batch) => {
      if (batch[0]!.content.length > 3000) throw Object.assign(new Error("too large"), { status: 413 });
      observed.push(batch[0]!.content);
      const message = batch[0]!; const evidence = message.content.slice(0, 12);
      return JSON.stringify({ topic: "Retry", objective: { text: evidence, sourceMessageId: message.id, evidence }, facts: [], preferences: [], constraints: [], decisions: [], suggestions: [], progress: [], questions: [], nextAction: null });
    } });
    expect(observed.join("")).toBe(content);
    expect(result.diagnostics.retries).toBeGreaterThan(0);
    expect(result.diagnostics.fallback).toBe(false);
  });
  it("keeps oversized code and negations losslessly across chunk boundaries", async () => {
    const content = `Important: setTimeout does not interrupt synchronous code.\n\n\`\`\`js\n${"  console.log('line');\n".repeat(2000)}\`\`\`\n`;
    const chunks = await splitMessages([{ id: "code", sequence: 1, role: "assistant", content }], async (pieces) => pieces[0]!.content.length < 2000);
    expect(chunks.map((piece) => piece.content).join("")).toBe(content);
    expect(chunks.some((piece) => piece.codeFragment)).toBe(true);
    expect(chunks[0]!.content).toContain("does not interrupt");
    expect(chunks.every((piece) => piece.id === "code")).toBe(true);
  });
});
