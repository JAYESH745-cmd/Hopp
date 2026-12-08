import { mutation } from "./server";
import { v } from "convex/values";
import { requireOwnedConversation } from "./auth";

const provider = v.union(v.literal("chatgpt"), v.literal("claude"), v.literal("gemini"), v.literal("deepseek"), v.literal("perplexity"), v.literal("unknown"));
export const record = mutation({ args: {
  conversationId: v.id("conversations"), sourceSessionId: v.optional(v.id("providerSessions")), destinationProvider: provider, contextSnapshotId: v.optional(v.id("contextSnapshots")), handoffId: v.string(), handoffPrompt: v.string(), transferMode: v.union(v.literal("full"), v.literal("compact"), v.literal("custom"), v.literal("smart"), v.literal("transcript"), v.literal("hybrid")),
}, handler: async (ctx, args) => {
  await requireOwnedConversation(ctx, args.conversationId);
  if (!/^cb_[a-zA-Z0-9_-]+$/.test(args.handoffId)) throw new Error("Invalid handoff identifier.");
  if (args.handoffPrompt.length > 2_000_000) throw new Error("Handoff is too large.");
  const existing = await ctx.db.query("transfers").withIndex("by_handoff_id", (q) => q.eq("handoffId", args.handoffId)).unique();
  if (existing) throw new Error("This handoff was already recorded.");
  return ctx.db.insert("transfers", { ...args, createdAt: Date.now() });
} });
