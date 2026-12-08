import type { UnifiedMessage } from "@contextbridge/shared-types";

/** Conservative approximation; it is intentionally labeled an estimate in every UI. */
export function estimateTokens(text: string): number {
  if (!text.trim()) return 0;
  const codeBlocks = text.match(/```[\s\S]*?```/g) ?? [];
  const codeChars = codeBlocks.reduce((sum, block) => sum + block.length, 0);
  const proseChars = Math.max(0, text.length - codeChars);
  return Math.ceil(proseChars / 4) + Math.ceil(codeChars / 3);
}

export function estimateMessageTokens(message: Pick<UnifiedMessage, "role" | "content">): number {
  return 4 + estimateTokens(message.content) + estimateTokens(message.role);
}

export function estimateMessagesTokens(messages: Array<Pick<UnifiedMessage, "role" | "content">>): number {
  return messages.reduce((total, message) => total + estimateMessageTokens(message), 0);
}
