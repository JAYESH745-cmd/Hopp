import { mutation } from "./server";
import { v } from "convex/values";
import { requireOwnedConversation } from "./auth";

const provider = v.union(v.literal("chatgpt"), v.literal("claude"), v.literal("gemini"), v.literal("deepseek"), v.literal("perplexity"), v.literal("unknown"));
export const create = mutation({ args: { conversationId: v.id("conversations"), provider, externalConversationId: v.optional(v.string()), sourceUrl: v.optional(v.string()), startedAt: v.optional(v.number()), parentSessionId: v.optional(v.id("providerSessions")) }, handler: async (ctx, args) => {
  const { user } = await requireOwnedConversation(ctx, args.conversationId);
  if (args.parentSessionId) {
    const parent = await ctx.db.get(args.parentSessionId);
    if (!parent || parent.conversationId !== args.conversationId) throw new Error("Invalid parent session.");
  }
  return ctx.db.insert("providerSessions", { ownerId: user._id, ...args });
} });

export const end = mutation({ args: { id: v.id("providerSessions"), endedAt: v.number() }, handler: async (ctx, args) => {
  const session = await ctx.db.get(args.id);
  if (!session) throw new Error("Session not found.");
  await requireOwnedConversation(ctx, session.conversationId);
  await ctx.db.patch(args.id, { endedAt: args.endedAt });
} });
