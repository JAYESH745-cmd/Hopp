import { z } from "zod";

export const providerSchema = z.enum([
  "chatgpt",
  "claude",
  "gemini",
  "deepseek",
  "perplexity",
  "unknown",
]);
export const roleSchema = z.enum(["user", "assistant"]);

export const attachmentSchema = z.object({
  name: z.string().min(1).max(512),
  mimeType: z.string().min(1).max(200),
  size: z.number().int().nonnegative().optional(),
  available: z.boolean(),
});

export const importMessageSchema = z.object({
  id: z.string().min(1).max(512).optional(),
  role: roleSchema,
  content: z.string().min(1).max(2_000_000),
  createdAt: z.number().int().nonnegative().optional(),
  externalMessageId: z.string().min(1).max(512).optional(),
  attachments: z.array(attachmentSchema).max(100).optional(),
});

export const transcriptImportSchema = z.object({
  provider: providerSchema.optional(),
  title: z.string().min(1).max(300).optional(),
  sourceUrl: z.string().url().optional(),
  externalConversationId: z.string().min(1).max(512).optional(),
  messages: z.array(importMessageSchema).min(1).max(10_000),
});

export type TranscriptImport = z.infer<typeof transcriptImportSchema>;

const sourcedClaimSchema = z.object({ text: z.string().min(1), sourceMessageIds: z.array(z.string().min(1)).min(1) });
export const structuredContextSchema = z.object({
  schemaVersion: z.literal(1), conversationId: z.string().min(1), sourcePlatform: providerSchema,
  activeTopic: z.string().nullable(), overallObjective: sourcedClaimSchema.nullable(), currentTask: sourcedClaimSchema.nullable(), latestUserMessage: sourcedClaimSchema.nullable(),
  topics: z.array(z.object({ id: z.string(), label: z.string(), messageIds: z.array(z.string()) })),
  establishedFacts: z.array(sourcedClaimSchema), userPreferences: z.array(sourcedClaimSchema), userConstraints: z.array(sourcedClaimSchema), confirmedDecisions: z.array(sourcedClaimSchema), pendingSuggestions: z.array(sourcedClaimSchema), completedActions: z.array(sourcedClaimSchema), unresolvedQuestions: z.array(sourcedClaimSchema), relevantCode: z.array(sourcedClaimSchema), nextAction: sourcedClaimSchema.nullable(),
  recentMessages: z.array(z.object({ id: z.string(), role: roleSchema, content: z.string(), sequence: z.number().int() })),
  captureMetadata: z.object({ completeness: z.enum(["unverified", "imported"]), missingSequenceNumbers: z.array(z.number().int()), unavailableAttachments: z.number().int().nonnegative(), omittedMessageIds: z.array(z.string()) }),
});
export type StructuredContext = z.infer<typeof structuredContextSchema>;

export const modelClaimSchema = z.object({ text: z.string().min(1).max(1000), sourceMessageId: z.string().min(1), evidence: z.string().min(1).max(2000) }).strict();
export const modelExtractionSchema = z.object({
  topic: z.string().min(1).max(200), objective: modelClaimSchema.nullable(),
  facts: z.array(modelClaimSchema).max(30), preferences: z.array(modelClaimSchema).max(20), constraints: z.array(modelClaimSchema).max(20),
  decisions: z.array(modelClaimSchema).max(20), suggestions: z.array(modelClaimSchema).max(20), progress: z.array(modelClaimSchema).max(20),
  questions: z.array(modelClaimSchema).max(20), nextAction: modelClaimSchema.nullable(),
  currentTask: modelClaimSchema.nullable().optional(), corrections: z.array(modelClaimSchema).max(20).optional(),
  artifacts: z.array(modelClaimSchema).max(20).optional(), prerequisites: z.array(modelClaimSchema).max(20).optional(),
  selectedMessageIds: z.array(z.string().min(1)).max(100).optional(),
  continuation: z.object({ latestRequest: modelClaimSchema.nullable(), requestStatus: z.enum(["answered", "unanswered", "unclear", "none"]), lastCompletedAction: modelClaimSchema.nullable(), unresolvedTask: modelClaimSchema.nullable() }).strict().optional(),
}).strict();
export type ModelExtraction = z.infer<typeof modelExtractionSchema>;
