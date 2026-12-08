import { mutation } from "./server";
import { v } from "convex/values";
import { requireOwnedConversation } from "./auth";

const provider = v.union(v.literal("chatgpt"), v.literal("claude"), v.literal("gemini"), v.literal("deepseek"), v.literal("perplexity"), v.literal("unknown"));
const attachment = v.object({ name: v.string(), mimeType: v.string(), size: v.optional(v.number()), available: v.boolean() });

export const importBatch = mutation({
  args: {
    conversationId: v.id("conversations"), sessionId: v.id("providerSessions"),
    messages: v.array(v.object({ provider, role: v.union(v.literal("user"), v.literal("assistant")), content: v.string(), contentHash: v.string(), externalMessageId: v.optional(v.string()), createdAt: v.number(), attachments: v.optional(v.array(attachment)) })),
  },
  handler: async (ctx, args) => {
    const { conversation } = await requireOwnedConversation(ctx, args.conversationId);
    const session = await ctx.db.get(args.sessionId);
    if (!session || session.conversationId !== args.conversationId) throw new Error("Session not found for this conversation.");
    if (args.messages.length > 10_000) throw new Error("Imports are limited to 10,000 messages.");
    const existing = await ctx.db.query("messages").withIndex("by_conversation_sequence", (q) => q.eq("conversationId", args.conversationId)).collect();
    const knownExternal = new Set(existing.filter((message) => message.externalMessageId).map((message) => `${message.sessionId}:${message.externalMessageId}`));
    let nextSequence = conversation.nextSequence;
    let inserted = 0;
    for (const message of args.messages) {
      if (!message.content.trim() || message.content.length > 2_000_000) throw new Error("Invalid message content.");
      if (message.externalMessageId && knownExternal.has(`${args.sessionId}:${message.externalMessageId}`)) continue;
      await ctx.db.insert("messages", { conversationId: args.conversationId, sessionId: args.sessionId, ...message, sequence: nextSequence });
      nextSequence += 1;
      inserted += 1;
    }
    if (inserted) await ctx.db.patch(args.conversationId, { messageCount: conversation.messageCount + inserted, nextSequence, updatedAt: Date.now(), activeProvider: session.provider });
    return { inserted, nextSequence };
  },
});

export const remove = mutation({ args: { id: v.id("messages") }, handler: async (ctx, args) => {
  const message = await ctx.db.get(args.id);
  if (!message) throw new Error("Message not found.");
  const { conversation } = await requireOwnedConversation(ctx, message.conversationId);
  await ctx.db.delete(args.id);
  await ctx.db.patch(conversation._id, { messageCount: Math.max(0, conversation.messageCount - 1), updatedAt: Date.now() });
} });
