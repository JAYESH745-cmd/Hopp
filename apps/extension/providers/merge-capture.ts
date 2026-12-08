import { contentHash, hasKnownHandoff } from "@contextbridge/context-engine";
import type { LocalDatabase } from "@contextbridge/shared-types";

export type CapturedMessage = { role: string; content: string; externalMessageId?: string; captureId?: string };
export function mergeCapturedMessages(state: LocalDatabase, conversationId: string, sessionId: string, entries: CapturedMessage[], capturedTitle?: string): number {
  const conversation = state.conversations.find((item) => item.id === conversationId);
  const session = state.sessions.find((item) => item.id === sessionId && item.conversationId === conversationId);
  if (!conversation || !session) throw new Error("Conversation was deleted.");
  const title = capturedTitle?.replace(/\s+/g, " ").trim();
  if (title && title.length <= 200) {
    const defaultTitle = /^(?:ChatGPT|Claude|Gemini|DeepSeek|Perplexity) conversation$/i.test(conversation.title);
    if (defaultTitle || conversation.title === session.capturedTitle) conversation.title = title;
    session.capturedTitle = title;
  }
  const handoffs = new Set(state.transfers.filter((item) => item.conversationId === conversation.id).map((item) => item.handoffId));
  const prompts = new Set(state.transfers.filter((item) => item.conversationId === conversation.id).map((item) => item.handoffPrompt.trim()));
  let changedWithoutMerge = 0;
  const existingFor = (entry: CapturedMessage) => state.messages.find((item) => item.conversationId === conversation.id && item.provider === session.provider && (entry.externalMessageId ? item.externalMessageId === entry.externalMessageId : item.id === `${sessionId}:${entry.captureId}`));
  const previousSessionMessages = state.messages.filter((item) => item.sessionId === sessionId);
  const sessionHasMessages = previousSessionMessages.length > 0;
  const hasAnchor = entries.some((entry) => Boolean(existingFor(entry)));
  for (const [index, entry] of entries.entries()) {
    if (hasKnownHandoff(entry.content, handoffs) || prompts.has(entry.content.trim())) continue;
    const existing = existingFor(entry);
    if (existing) {
      if (existing.role !== entry.role) { changedWithoutMerge++; continue; }
      if (entry.content.startsWith(existing.content) && entry.content.length > existing.content.length) { existing.content = entry.content; existing.contentHash = contentHash(entry.content); }
      else if (existing.content !== entry.content && !existing.content.startsWith(entry.content)) changedWithoutMerge++;
    } else {
      // An unseen message before a known one is older (or belongs to another branch).
      // Appending it would falsify history and renumbering would invalidate handoff markers.
      const appearsBeforeKnown = entries.slice(index + 1).some((later) => Boolean(existingFor(later)));
      const ambiguousSynthetic = !entry.externalMessageId && previousSessionMessages.some((item) => item.role === entry.role && (item.content.startsWith(entry.content) || entry.content.startsWith(item.content)));
      if (appearsBeforeKnown || ambiguousSynthetic || (!entry.externalMessageId && sessionHasMessages && !hasAnchor)) { changedWithoutMerge++; continue; }
      state.messages.push({ id: entry.captureId ? `${sessionId}:${entry.captureId}` : crypto.randomUUID(), conversationId: conversation.id, sessionId, provider: session.provider, role: entry.role as "user" | "assistant", content: entry.content, contentHash: contentHash(entry.content), ...(entry.externalMessageId ? { externalMessageId: entry.externalMessageId } : {}), sequence: conversation.nextSequence++, createdAt: 0 });
    }
  }
  conversation.messageCount = state.messages.filter((item) => item.conversationId === conversation.id).length;
  conversation.activeProvider = session.provider;
  conversation.updatedAt = Date.now();
  return changedWithoutMerge;
}
