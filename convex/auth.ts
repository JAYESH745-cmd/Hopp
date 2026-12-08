import type { MutationCtx, QueryCtx } from "./server";
import type { GenericId as Id } from "convex/values";

type AuthCtx = QueryCtx | MutationCtx;

export async function requireUser(ctx: AuthCtx) {
  const identity = await ctx.auth.getUserIdentity();
  if (!identity) throw new Error("Unauthorized");
  const user = await ctx.db.query("users").withIndex("by_external_id", (q) => q.eq("externalId", identity.subject)).unique();
  if (!user) throw new Error("No Hopp user record exists for this authenticated identity.");
  return user;
}

export async function ensureUser(ctx: MutationCtx) {
  const identity = await ctx.auth.getUserIdentity();
  if (!identity) throw new Error("Unauthorized");
  const existing = await ctx.db.query("users").withIndex("by_external_id", (q) => q.eq("externalId", identity.subject)).unique();
  if (existing) return existing;
  const id = await ctx.db.insert("users", { externalId: identity.subject, ...(identity.name ? { name: identity.name } : {}), ...(identity.email ? { email: identity.email } : {}), createdAt: Date.now() });
  return (await ctx.db.get(id))!;
}

export async function requireOwnedConversation(ctx: AuthCtx, conversationId: Id<"conversations">) {
  const user = await requireUser(ctx);
  const conversation = await ctx.db.get(conversationId);
  if (!conversation || conversation.ownerId !== user._id) throw new Error("Conversation not found.");
  return { user, conversation };
}
