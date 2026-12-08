import { transcriptImportSchema } from "@contextbridge/validation";
import type { ParsedTranscript, RawTranscriptMessage } from "./types";
import { identifyProvider } from "./normalize";

type JsonRecord = Record<string, unknown>;

function isRecord(value: unknown): value is JsonRecord {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function textFromContent(value: unknown): string | undefined {
  if (typeof value === "string") return value;
  if (Array.isArray(value)) return value.filter((item): item is string => typeof item === "string").join("\n");
  if (isRecord(value) && Array.isArray(value.parts)) return textFromContent(value.parts);
  return undefined;
}

function normalizeEpoch(value: unknown): number | undefined {
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0) return undefined;
  return value < 100_000_000_000 ? Math.round(value * 1000) : Math.round(value);
}

function fromGenericMessages(messages: unknown[]): RawTranscriptMessage[] {
  return messages.flatMap((item, index) => {
    if (!isRecord(item)) return [];
    const role = item.role === "user" || item.role === "assistant" ? item.role : undefined;
    const content = textFromContent(item.content ?? item.text ?? item.parts);
    if (!role || !content?.trim()) return [];
    return [{
      ...(typeof item.id === "string" ? { id: item.id } : { id: `import-${index}` }),
      role,
      content,
      ...(normalizeEpoch(item.createdAt ?? item.create_time) !== undefined
        ? { createdAt: normalizeEpoch(item.createdAt ?? item.create_time)! }
        : {}),
      ...(typeof item.externalMessageId === "string" ? { externalMessageId: item.externalMessageId } : {}),
    }];
  });
}

/** Parses explicit user-provided JSON or a simple USER:/ASSISTANT: transcript. No provider DOM/API access occurs here. */
export function parseTranscript(input: string | unknown, sourceUrl?: string): ParsedTranscript {
  if (typeof input !== "string") return parseJsonTranscript(input, sourceUrl);
  const trimmed = input.trim();
  if (!trimmed) throw new Error("A transcript cannot be empty.");
  try {
    return parseJsonTranscript(JSON.parse(trimmed), sourceUrl);
  } catch (error) {
    if (error instanceof SyntaxError) return parsePlainTextTranscript(trimmed, sourceUrl);
    throw error;
  }
}

function parseJsonTranscript(input: unknown, sourceUrl?: string): ParsedTranscript {
  if (Array.isArray(input)) {
    const messages = fromGenericMessages(input);
    if (!messages.length) throw new Error("No importable user or assistant messages were found.");
    return { provider: identifyProvider(sourceUrl), ...(sourceUrl ? { sourceUrl } : {}), messages };
  }
  if (!isRecord(input)) throw new Error("Transcript JSON must be an object or array.");

  const generic = transcriptImportSchema.safeParse(input);
  if (generic.success) {
    const resolvedSourceUrl = generic.data.sourceUrl ?? sourceUrl;
    return {
      provider: generic.data.provider ?? identifyProvider(generic.data.sourceUrl ?? sourceUrl),
      ...(generic.data.title ? { title: generic.data.title } : {}),
      ...(resolvedSourceUrl ? { sourceUrl: resolvedSourceUrl } : {}),
      ...(generic.data.externalConversationId ? { externalConversationId: generic.data.externalConversationId } : {}),
      messages: generic.data.messages.map((message): RawTranscriptMessage => {
        const attachments = message.attachments?.map((attachment) => ({
          name: attachment.name, mimeType: attachment.mimeType, available: attachment.available,
          ...(attachment.size !== undefined ? { size: attachment.size } : {}),
        }));
        return {
          role: message.role,
          content: message.content,
          ...(message.id ? { id: message.id } : {}),
          ...(message.createdAt !== undefined ? { createdAt: message.createdAt } : {}),
        ...(message.externalMessageId || message.id ? { externalMessageId: message.externalMessageId ?? message.id! } : {}),
          ...(attachments ? { attachments } : {}),
        };
      }),
    };
  }

  // ChatGPT's user-exported conversation shape contains a `mapping` tree. We only use exported data.
  if (isRecord(input.mapping)) {
    const values = Object.values(input.mapping).filter(isRecord);
    const messages: RawTranscriptMessage[] = values.flatMap((node, index): RawTranscriptMessage[] => {
      const message = isRecord(node.message) ? node.message : undefined;
      const author = message && isRecord(message.author) ? message.author : undefined;
      const role: "user" | "assistant" | undefined = author?.role === "user" || author?.role === "assistant" ? author.role : undefined;
      const content = message ? textFromContent(message.content) : undefined;
      if (!role || !content?.trim()) return [];
      return [{
        id: typeof node.id === "string" ? node.id : `chatgpt-${index}`,
        ...(typeof node.id === "string" ? { externalMessageId: node.id } : {}),
        role,
        content,
        ...(normalizeEpoch(message?.create_time) !== undefined ? { createdAt: normalizeEpoch(message?.create_time)! } : {}),
      }];
    });
    if (!messages.length) throw new Error("The export did not contain any user or assistant messages.");
    return {
      provider: "chatgpt",
      ...(typeof input.title === "string" ? { title: input.title } : {}),
      ...(typeof input.conversation_id === "string" ? { externalConversationId: input.conversation_id } : {}),
      ...(sourceUrl ? { sourceUrl } : {}),
      messages,
    };
  }
  throw new Error("Unsupported transcript format. Paste a labeled transcript or JSON with a messages array.");
}

function parsePlainTextTranscript(input: string, sourceUrl?: string): ParsedTranscript {
  const matches = [...input.matchAll(/^(USER|ASSISTANT)[ \t]*:[ \t]*([\s\S]*?)(?=^(?:USER|ASSISTANT)[ \t]*:|(?![\s\S]))/gim)];
  const messages = matches.map((match, index) => ({
    id: `manual-${index}`,
    role: match[1]!.toLowerCase() as "user" | "assistant",
    content: match[2]!.trim(),
  })).filter((message) => message.content.length > 0);
  if (!messages.length) {
    throw new Error("Use USER: and ASSISTANT: labels, or paste a supported JSON export.");
  }
  return { provider: identifyProvider(sourceUrl), ...(sourceUrl ? { sourceUrl } : {}), messages };
}
