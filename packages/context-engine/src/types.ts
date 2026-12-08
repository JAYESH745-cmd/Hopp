import type {
  AttachmentReference,
  ContextSnapshot,
  MessageRole,
  Provider,
  TransferMode,
  UnifiedMessage,
} from "@contextbridge/shared-types";

export type { AttachmentReference, ContextSnapshot, MessageRole, Provider, TransferMode, UnifiedMessage };

export interface RawTranscriptMessage {
  id?: string;
  role: MessageRole;
  content: string;
  createdAt?: number;
  externalMessageId?: string;
  attachments?: AttachmentReference[];
}

export interface ParsedTranscript {
  provider: Provider;
  title?: string;
  sourceUrl?: string;
  externalConversationId?: string;
  messages: RawTranscriptMessage[];
}

export interface NormalizeOptions {
  conversationId: string;
  sessionId: string;
  provider: Provider;
  firstSequence: number;
}

export interface NormalizedMessage extends UnifiedMessage {
  /** `false` means the source transcript did not provide a timestamp. `0` is a sentinel, not a timestamp. */
  timestampKnown: boolean;
}

export interface SnapshotInput {
  conversationId: string;
  messages: UnifiedMessage[];
  previous?: ContextSnapshot;
  now?: number;
}

export interface ContextSelection {
  messages: UnifiedMessage[];
  includedSequences: number[];
  omittedSequences: number[];
  estimatedTokens: number;
  warning?: string;
}

export interface ContextBudgetOptions {
  tokenBudget: number;
  pinnedMessages?: UnifiedMessage[];
  customMessageIds?: string[];
  transferMode: TransferMode;
  snapshot?: ContextSnapshot;
  /** Compact mode defaults to the active topic. Full mode retains every topic. */
  selectedTopicId?: string;
  captureMethod?: "live" | "import";
}

export interface HandoffResult {
  handoffId: string;
  prompt: string;
  coveredThroughSequence: number;
  estimatedTokens: number;
  omittedSequences: number[];
  warning?: string;
  structuredContext: import("@contextbridge/validation").StructuredContext;
}

export interface MergeResult {
  added: UnifiedMessage[];
  skipped: Array<{ message: UnifiedMessage; reason: "handoff" | "external-id" | "overlap" }>;
  conflicts: UnifiedMessage[];
}

export interface SummarizationProvider {
  summarize(input: { messages: UnifiedMessage[]; tokenBudget: number }): Promise<ContextSnapshot>;
}
