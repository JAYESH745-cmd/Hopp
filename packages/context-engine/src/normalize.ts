import type { Provider } from "@contextbridge/shared-types";
import type { NormalizeOptions, NormalizedMessage, RawTranscriptMessage } from "./types";

/** A deterministic, browser-safe fingerprint. It identifies content; it is not a cryptographic security primitive. */
export function contentHash(content: string): string {
  let hash = 0x811c9dc5;
  for (let index = 0; index < content.length; index += 1) {
    hash ^= content.charCodeAt(index);
    hash = Math.imul(hash, 0x01000193);
  }
  return `fnv1a-${(hash >>> 0).toString(16).padStart(8, "0")}`;
}

export function identifyProvider(url?: string): Provider {
  if (!url) return "unknown";
  try {
    const hostname = new URL(url).hostname.toLowerCase();
    if (hostname === "chatgpt.com" || hostname.endsWith(".chatgpt.com")) return "chatgpt";
    if (hostname === "claude.ai" || hostname.endsWith(".claude.ai")) return "claude";
    if (hostname === "gemini.google.com") return "gemini";
    if (hostname === "chat.deepseek.com") return "deepseek";
    if (hostname === "perplexity.ai" || hostname.endsWith(".perplexity.ai")) return "perplexity";
  } catch {
    return "unknown";
  }
  return "unknown";
}

function stableId(raw: RawTranscriptMessage, index: number, options: NormalizeOptions): string {
  if (raw.id) return `${options.sessionId}:${raw.id}`;
  return `${options.sessionId}:${options.firstSequence + index}:${contentHash(raw.content)}`;
}

export function normalizeMessages(rawMessages: RawTranscriptMessage[], options: NormalizeOptions): NormalizedMessage[] {
  return rawMessages.map((raw, index) => {
    const timestampKnown = typeof raw.createdAt === "number" && Number.isFinite(raw.createdAt);
    return {
      id: stableId(raw, index, options),
      conversationId: options.conversationId,
      sessionId: options.sessionId,
      provider: options.provider,
      role: raw.role,
      content: raw.content.replace(/\r\n/g, "\n"),
      sequence: options.firstSequence + index,
      // 0 is an explicit unknown-timestamp sentinel. It prevents made-up provider metadata.
      createdAt: timestampKnown ? raw.createdAt! : 0,
      timestampKnown,
      contentHash: contentHash(raw.content.replace(/\r\n/g, "\n")),
      ...(raw.externalMessageId ? { externalMessageId: raw.externalMessageId } : {}),
      ...(raw.attachments ? { attachments: raw.attachments } : {}),
    };
  });
}
