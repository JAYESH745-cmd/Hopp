import { describe, expect, it } from "vitest";
import { mergeCapturedMessages } from "../../../apps/extension/providers/merge-capture";
import type { LocalDatabase } from "@contextbridge/shared-types";

function vault(): LocalDatabase { return { schemaVersion: 1, syncEnabled: false, workspaces: [], conversations: [{ id: "c", workspaceId: "w", title: "Chat", activeProvider: "chatgpt", messageCount: 0, nextSequence: 1, createdAt: 1, updatedAt: 1 }], sessions: [{ id: "s", conversationId: "c", provider: "chatgpt" }], messages: [], snapshots: [], transfers: [{ id: "t", conversationId: "c", destinationProvider: "chatgpt", handoffId: "cb_1", handoffPrompt: "prompt", transferMode: "full", createdAt: 1 }] }; }
const msg = (externalMessageId: string, content: string, role = "assistant") => ({ externalMessageId, content, role });

describe("live capture merging", () => {
  it("is idempotent, preserves repeated text with different IDs, and extends streaming responses", () => {
    const state = vault();
    mergeCapturedMessages(state, "c", "s", [msg("1", "same", "user"), msg("2", "same", "user"), msg("3", "partial")]);
    mergeCapturedMessages(state, "c", "s", [msg("1", "same", "user"), msg("2", "same", "user"), msg("3", "partial response")]);
    expect(state.messages.map((item) => item.content)).toEqual(["same", "same", "partial response"]);
    expect(state.messages.map((item) => item.sequence)).toEqual([1, 2, 3]);
    expect(state.messages.every((item) => item.createdAt === 0)).toBe(true);
  });
  it("preserves existing content for conflicting edits and skips known handoffs", () => {
    const state = vault();
    mergeCapturedMessages(state, "c", "s", [msg("1", "original")]);
    expect(mergeCapturedMessages(state, "c", "s", [msg("1", "different"), msg("2", "[Hopp handoff: contextbridge:handoff=cb_1;through=1]", "user")])).toBe(1);
    expect(state.messages.map((item) => item.content)).toEqual(["original"]);
  });
  it("does not append earlier messages after newer messages when old content loads later", () => {
    const state = vault();
    mergeCapturedMessages(state, "c", "s", [msg("new", "newer")]);
    expect(mergeCapturedMessages(state, "c", "s", [msg("old", "older"), msg("new", "newer")])).toBe(1);
    expect(state.messages.map((item) => item.content)).toEqual(["newer"]);
  });
  it("keeps the saved IDs when a re-render gives exact matches new synthetic IDs", () => {
    const state = vault();
    mergeCapturedMessages(state, "c", "s", [{ captureId: "a", role: "user", content: "question" }, { captureId: "b", role: "assistant", content: "answer" }]);
    const storedIds = state.messages.map((item) => item.id);
    expect(mergeCapturedMessages(state, "c", "s", [{ captureId: "new-a", role: "user", content: "question" }, { captureId: "new-b", role: "assistant", content: "answer" }])).toBe(0);
    expect(state.messages.map((item) => item.id)).toEqual(storedIds);
    expect(state.messages.every((item) => item.externalMessageId === undefined)).toBe(true);
  });
  it("uses the provider of the associated session", () => {
    const state = vault(); state.sessions[0]!.provider = "claude";
    mergeCapturedMessages(state, "c", "s", [{ captureId: "a", role: "user", content: "question" }]);
    expect(state.messages[0]?.provider).toBe("claude");
  });
  it("keeps captured titles current without overwriting a user rename", () => {
    const state = vault(); state.conversations[0]!.title = "ChatGPT conversation";
    mergeCapturedMessages(state, "c", "s", [msg("1", "hello", "user")], "Launch plan");
    expect(state.conversations[0]!.title).toBe("Launch plan");
    mergeCapturedMessages(state, "c", "s", [msg("1", "hello", "user")], "Updated launch plan");
    expect(state.conversations[0]!.title).toBe("Updated launch plan");
    state.conversations[0]!.title = "My custom title";
    mergeCapturedMessages(state, "c", "s", [msg("1", "hello", "user")], "Provider title");
    expect(state.conversations[0]!.title).toBe("My custom title");
  });
});
