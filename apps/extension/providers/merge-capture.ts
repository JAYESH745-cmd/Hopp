import { contentHash, hasKnownHandoff } from "@contextbridge/context-engine";
import type { LocalDatabase, UnifiedMessage } from "@contextbridge/shared-types";

export type CapturedMessage = { role: string; content: string; externalMessageId?: string; captureId?: string };

export function findRepeatedCapture(state: LocalDatabase, conversationId: string) {
  // A single common message or a similar topic is not evidence of a copied chat.
  // Offer only a full, exact capture from a different URL, inside a longer capture.
  const liveSessions = state.sessions.filter((session) => session.captureMethod === "live" && session.sourceUrl);
  const targetSessions = liveSessions.filter((session) => session.conversationId === conversationId);
  const bySession = new Map<string, UnifiedMessage[]>();
  for (const message of state.messages) {
    if (message.captureCopyOf) continue;
    const list = bySession.get(message.sessionId) ?? [];
    list.push(message);
    bySession.set(message.sessionId, list);
  }
  for (const list of bySession.values()) list.sort((a, b) => a.sequence - b.sequence);
  for (const target of targetSessions) {
    const messages = bySession.get(target.id) ?? [];
    for (const source of liveSessions) {
      if (source.conversationId === conversationId || source.provider !== target.provider || source.sourceUrl === target.sourceUrl) continue;
      const original = state.conversations.find((item) => item.id === source.conversationId);
      const copies = bySession.get(source.id) ?? [];
      if (!original || copies.length < 4 || copies.length >= messages.length) continue;
      const starts = messages.flatMap((_, index) => copies.every((copy, offset) => {
        const candidate = messages[index + offset];
        return candidate?.role === copy.role && candidate.contentHash === copy.contentHash && candidate.content === copy.content &&
          (!candidate.externalMessageId || !copy.externalMessageId || candidate.externalMessageId === copy.externalMessageId);
      }) ? [index] : []);
      if (starts.length === 1) {
        return { original, pairs: copies.map((copy, offset) => ({ duplicate: messages[starts[0]! + offset]!, original: copy })) };
      }
    }
  }
}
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
  const previousSessionMessages = state.messages.filter((item) => item.sessionId === sessionId);
  // A new document gives the same rendered turns new capture IDs. Match exact,
  // unique text in this source session so a since-added reply can still be saved.
  const textKey = ({ role, content }: CapturedMessage) => `${role}\n${content}`;
  const previousByText = new Map<string, UnifiedMessage | null>();
  for (const item of previousSessionMessages) {
    if (item.captureCopyOf) continue;
    const key = textKey(item);
    previousByText.set(key, previousByText.has(key) ? null : item);
  }
  const textCounts = new Map<string, number>();
  for (const entry of entries) {
    const key = textKey(entry);
    textCounts.set(key, (textCounts.get(key) ?? 0) + 1);
  }
  const existingFor = (entry: CapturedMessage) => {
    const known = state.messages.find((item) => item.conversationId === conversation.id && item.provider === session.provider && (entry.externalMessageId ? item.externalMessageId === entry.externalMessageId : item.id === `${sessionId}:${entry.captureId}`));
    if (known || entry.externalMessageId) return known;
    const key = textKey(entry);
    return textCounts.get(key) === 1 ? previousByText.get(key) : undefined;
  };
  let changedWithoutMerge = 0;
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
  conversation.messageCount = state.messages.filter((item) => item.conversationId === conversation.id && !item.captureCopyOf).length;
  conversation.activeProvider = session.provider;
  conversation.updatedAt = Date.now();
  return changedWithoutMerge;
}
