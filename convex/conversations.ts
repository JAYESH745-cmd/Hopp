import { mutation, query } from "./server";
import { v } from "convex/values";
import { ensureUser, requireOwnedConversation, requireUser } from "./auth";

const provider = v.union(v.literal("chatgpt"), v.literal("claude"), v.literal("gemini"), v.literal("deepseek"), v.literal("perplexity"), v.literal("unknown"));

export const list = query({ args: { workspaceId: v.optional(v.id("workspaces")), provider: v.optional(provider) }, handler: async (ctx, args) => {
  const user = await requireUser(ctx);
  const conversations = await ctx.db.query("conversations").withIndex("by_owner", (q) => q.eq("ownerId", user._id)).collect();
  return conversations.filter((item) => (!args.workspaceId || item.workspaceId === args.workspaceId) && (!args.provider || item.activeProvider === args.provider));
} });

export const get = query({ args: { id: v.id("conversations") }, handler: async (ctx, args) => {
  const { conversation } = await requireOwnedConversation(ctx, args.id);
  const [messages, sessions, snapshots, transfers] = await Promise.all([
    ctx.db.query("messages").withIndex("by_conversation_sequence", (q) => q.eq("conversationId", args.id)).collect(),
    ctx.db.query("providerSessions").withIndex("by_conversation", (q) => q.eq("conversationId", args.id)).collect(),
    ctx.db.query("contextSnapshots").withIndex("by_conversation_version", (q) => q.eq("conversationId", args.id)).collect(),
    ctx.db.query("transfers").withIndex("by_conversation", (q) => q.eq("conversationId", args.id)).collect(),
  ]);
  return { conversation, messages, sessions, snapshots, transfers };
} });

export const create = mutation({ args: { workspaceId: v.id("workspaces"), title: v.string(), activeProvider: provider }, handler: async (ctx, args) => {
  const user = await ensureUser(ctx);
  const workspace = await ctx.db.get(args.workspaceId);
  if (!workspace || workspace.ownerId !== user._id) throw new Error("Workspace not found.");
  const title = args.title.trim();
  if (!title || title.length > 300) throw new Error("Conversation title must be between 1 and 300 characters.");
  const now = Date.now();
  return ctx.db.insert("conversations", { ownerId: user._id, workspaceId: args.workspaceId, title, activeProvider: args.activeProvider, messageCount: 0, nextSequence: 1, createdAt: now, updatedAt: now });
} });

export const rename = mutation({ args: { id: v.id("conversations"), title: v.string() }, handler: async (ctx, args) => {
  await requireOwnedConversation(ctx, args.id);
  const title = args.title.trim();
  if (!title || title.length > 300) throw new Error("Conversation title must be between 1 and 300 characters.");
  await ctx.db.patch(args.id, { title, updatedAt: Date.now() });
} });

export const remove = mutation({ args: { id: v.id("conversations") }, handler: async (ctx, args) => {
  await requireOwnedConversation(ctx, args.id);
  const [messages, sessions, snapshots, transfers] = await Promise.all([
    ctx.db.query("messages").withIndex("by_conversation_sequence", (q) => q.eq("conversationId", args.id)).collect(),
    ctx.db.query("providerSessions").withIndex("by_conversation", (q) => q.eq("conversationId", args.id)).collect(),
    ctx.db.query("contextSnapshots").withIndex("by_conversation_version", (q) => q.eq("conversationId", args.id)).collect(),
    ctx.db.query("transfers").withIndex("by_conversation", (q) => q.eq("conversationId", args.id)).collect(),
  ]);
  await Promise.all([...messages.map((item) => ctx.db.delete(item._id)), ...sessions.map((item) => ctx.db.delete(item._id)), ...snapshots.map((item) => ctx.db.delete(item._id)), ...transfers.map((item) => ctx.db.delete(item._id))]);
  await ctx.db.delete(args.id);
} });
