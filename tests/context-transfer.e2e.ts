import { expect, test } from "@playwright/test";
import { readFile } from "node:fs/promises";
import { createDeterministicSnapshot, generateHandoff, mergeMessages, normalizeMessages, parseTranscript } from "@contextbridge/context-engine";

test("imports 40 ChatGPT messages, hands off through Claude, merges continuation, and prepares Gemini", async () => {
  const fixture = JSON.parse(await readFile("tests/fixtures/chatgpt-40.json", "utf8"));
  const chatgpt = parseTranscript(fixture);
  const initial = normalizeMessages(chatgpt.messages, { conversationId: "nextjs", sessionId: "chatgpt-session", provider: "chatgpt", firstSequence: 1 });
  expect(initial).toHaveLength(40);

  const firstSnapshot = createDeterministicSnapshot({ conversationId: "nextjs", messages: initial, now: 1 });
  const claudeHandoff = generateHandoff({ conversationId: "nextjs", messages: initial, handoffId: "cb_to_claude", options: { transferMode: "compact", tokenBudget: 8000, snapshot: firstSnapshot } });
  expect(claudeHandoff.prompt).toContain("contextbridge:handoff=cb_to_claude");

  const claude = normalizeMessages([
    { role: "user", content: claudeHandoff.prompt },
    { role: "assistant", content: "Claude continuation 1" },
    { role: "user", content: "Follow-up about invalidation" },
    { role: "assistant", content: "Claude continuation 2" },
  ], { conversationId: "nextjs", sessionId: "claude-session", provider: "claude", firstSequence: 41 });
  const merged = mergeMessages(initial, claude, new Set(["cb_to_claude"]));
  expect(merged.skipped).toHaveLength(1);
  expect(merged.added).toHaveLength(3);
  const chronological = [...initial, ...merged.added];
  expect(chronological).toHaveLength(43);
  expect(chronological.at(-1)?.content).toBe("Claude continuation 2");

  const geminiHandoff = generateHandoff({ conversationId: "nextjs", messages: chronological, handoffId: "cb_to_gemini", options: { transferMode: "full", tokenBudget: 8000, snapshot: createDeterministicSnapshot({ conversationId: "nextjs", messages: chronological, now: 2 }) } });
  expect(geminiHandoff.prompt).toContain("Claude continuation 2");
  expect(geminiHandoff.prompt).not.toContain("contextbridge:handoff=cb_to_claude");
});
