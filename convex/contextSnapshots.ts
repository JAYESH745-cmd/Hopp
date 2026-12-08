import { mutation } from "./server";
import { v } from "convex/values";
import { requireOwnedConversation } from "./auth";

export const create = mutation({ args: {
  conversationId: v.id("conversations"), coveredThroughSequence: v.number(), summary: v.string(), keyFacts: v.array(v.string()), decisions: v.array(v.string()), constraints: v.array(v.string()), unresolvedQuestions: v.array(v.string()), currentObjective: v.string(), estimatedTokens: v.number(), manuallyEdited: v.optional(v.boolean()),
}, handler: async (ctx, args) => {
  await requireOwnedConversation(ctx, args.conversationId);
  if (args.summary.length > 100_000) throw new Error("Summary is too long.");
  const previous = await ctx.db.query("contextSnapshots").withIndex("by_conversation_version", (q) => q.eq("conversationId", args.conversationId)).collect();
  const version = Math.max(0, ...previous.map((item) => item.version)) + 1;
  return ctx.db.insert("contextSnapshots", { ...args, version, createdAt: Date.now() });
} });
