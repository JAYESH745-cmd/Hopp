import { defineSchema, defineTable } from "convex/server";
import { v } from "convex/values";

const provider = v.union(v.literal("chatgpt"), v.literal("claude"), v.literal("gemini"), v.literal("deepseek"), v.literal("perplexity"), v.literal("unknown"));

export default defineSchema({
  contextUsage: defineTable({ owner: v.string(), day: v.string(), requests: v.number(), minute: v.number(), minuteRequests: v.number() }).index("by_owner_day", ["owner", "day"]),
  syncVaults: defineTable({ owner: v.string(), revision: v.number(), payload: v.string(), updatedAt: v.number() }).index("by_owner", ["owner"]),
  users: defineTable({ externalId: v.string(), name: v.optional(v.string()), email: v.optional(v.string()), createdAt: v.number() })
    .index("by_external_id", ["externalId"]),
  workspaces: defineTable({ ownerId: v.id("users"), name: v.string(), description: v.optional(v.string()), createdAt: v.number(), updatedAt: v.number() })
    .index("by_owner", ["ownerId"]),
  conversations: defineTable({ ownerId: v.id("users"), workspaceId: v.id("workspaces"), title: v.string(), activeProvider: provider, messageCount: v.number(), nextSequence: v.number(), createdAt: v.number(), updatedAt: v.number() })
    .index("by_owner", ["ownerId"]).index("by_workspace", ["workspaceId"]).index("by_owner_updated", ["ownerId", "updatedAt"]),
  providerSessions: defineTable({ ownerId: v.id("users"), conversationId: v.id("conversations"), provider, externalConversationId: v.optional(v.string()), sourceUrl: v.optional(v.string()), startedAt: v.optional(v.number()), endedAt: v.optional(v.number()), parentSessionId: v.optional(v.id("providerSessions")) })
    .index("by_conversation", ["conversationId"]).index("by_owner", ["ownerId"]).index("by_external_conversation", ["provider", "externalConversationId"]),
  messages: defineTable({ conversationId: v.id("conversations"), sessionId: v.id("providerSessions"), provider, role: v.union(v.literal("user"), v.literal("assistant")), content: v.string(), contentHash: v.string(), externalMessageId: v.optional(v.string()), sequence: v.number(), createdAt: v.number(), attachments: v.optional(v.array(v.object({ name: v.string(), mimeType: v.string(), size: v.optional(v.number()), available: v.boolean() }))) })
    .index("by_conversation_sequence", ["conversationId", "sequence"]).index("by_session", ["sessionId"]).index("by_external_message", ["sessionId", "externalMessageId"]),
  contextSnapshots: defineTable({ conversationId: v.id("conversations"), version: v.number(), coveredThroughSequence: v.number(), summary: v.string(), keyFacts: v.array(v.string()), decisions: v.array(v.string()), constraints: v.array(v.string()), unresolvedQuestions: v.array(v.string()), currentObjective: v.string(), estimatedTokens: v.number(), createdAt: v.number(), manuallyEdited: v.optional(v.boolean()) })
    .index("by_conversation_version", ["conversationId", "version"]),
  transfers: defineTable({ conversationId: v.id("conversations"), sourceSessionId: v.optional(v.id("providerSessions")), destinationProvider: provider, contextSnapshotId: v.optional(v.id("contextSnapshots")), handoffId: v.string(), handoffPrompt: v.string(), transferMode: v.union(v.literal("full"), v.literal("compact"), v.literal("custom"), v.literal("smart"), v.literal("transcript"), v.literal("hybrid")), createdAt: v.number() })
    .index("by_conversation", ["conversationId"]).index("by_handoff_id", ["handoffId"]),
});
