export const PROVIDERS = [
  "chatgpt",
  "claude",
  "gemini",
  "deepseek",
  "perplexity",
  "unknown",
] as const;

export type Provider = (typeof PROVIDERS)[number];
export type MessageRole = "user" | "assistant";
export type TransferMode = "full" | "compact" | "custom" | "smart" | "transcript" | "hybrid";

export interface AttachmentReference {
  name: string;
  mimeType: string;
  size?: number;
  available: boolean;
}

export interface UnifiedMessage {
  id: string;
  conversationId: string;
  sessionId: string;
  provider: Provider;
  role: MessageRole;
  content: string;
  sequence: number;
  createdAt: number;
  contentHash: string;
  externalMessageId?: string;
  attachments?: AttachmentReference[];
  /** Retained for recovery after a user confirms a copy from another saved chat. */
  captureCopyOf?: string;
  /** Local-only metadata; not uploaded unless the user enables sync. */
  pinned?: boolean;
}

export interface ProviderSession {
  id: string;
  conversationId: string;
  provider: Provider;
  externalConversationId?: string;
  sourceUrl?: string;
  startedAt?: number;
  endedAt?: number;
  parentSessionId?: string;
  /** Rendered page capture cannot prove the provider loaded all history. */
  captureMethod?: "live" | "import";
  /** Last page title applied by live capture, used to preserve manual renames. */
  capturedTitle?: string;
}

export interface ContextSnapshot {
  id: string;
  conversationId: string;
  version: number;
  coveredThroughSequence: number;
  summary: string;
  keyFacts: string[];
  decisions: string[];
  constraints: string[];
  unresolvedQuestions: string[];
  currentObjective: string;
  estimatedTokens: number;
  createdAt: number;
  manuallyEdited?: boolean;
}

export interface Conversation {
  id: string;
  workspaceId: string;
  title: string;
  activeProvider: Provider;
  messageCount: number;
  nextSequence: number;
  createdAt: number;
  updatedAt: number;
}

export interface TransferRecord {
  id: string;
  conversationId: string;
  sourceSessionId?: string;
  destinationProvider: Provider;
  contextSnapshotId?: string;
  handoffId: string;
  handoffPrompt: string;
  transferMode: TransferMode;
  createdAt: number;
}

export interface Workspace {
  id: string;
  name: string;
  description?: string;
  createdAt: number;
  updatedAt: number;
}

export interface LocalDatabase {
  schemaVersion: 1;
  syncEnabled: boolean;
  workspaces: Workspace[];
  conversations: Conversation[];
  sessions: ProviderSession[];
  messages: UnifiedMessage[];
  snapshots: ContextSnapshot[];
  transfers: TransferRecord[];
}
