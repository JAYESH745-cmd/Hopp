import { mutation, query } from "./server";
import { v } from "convex/values";
import { ensureUser, requireUser } from "./auth";

export const list = query({ args: {}, handler: async (ctx) => {
  const user = await requireUser(ctx);
  return ctx.db.query("workspaces").withIndex("by_owner", (q) => q.eq("ownerId", user._id)).collect();
} });

export const create = mutation({ args: { name: v.string(), description: v.optional(v.string()) }, handler: async (ctx, args) => {
  const user = await ensureUser(ctx);
  const name = args.name.trim();
  if (!name || name.length > 120) throw new Error("Workspace name must be between 1 and 120 characters.");
  const now = Date.now();
  return ctx.db.insert("workspaces", { ownerId: user._id, name, ...(args.description?.trim() ? { description: args.description.trim() } : {}), createdAt: now, updatedAt: now });
} });

export const update = mutation({ args: { id: v.id("workspaces"), name: v.optional(v.string()), description: v.optional(v.string()) }, handler: async (ctx, args) => {
  const user = await requireUser(ctx);
  const workspace = await ctx.db.get(args.id);
  if (!workspace || workspace.ownerId !== user._id) throw new Error("Workspace not found.");
  if (args.name !== undefined && (!args.name.trim() || args.name.trim().length > 120)) throw new Error("Invalid workspace name.");
  await ctx.db.patch(args.id, { ...(args.name !== undefined ? { name: args.name.trim() } : {}), ...(args.description !== undefined ? { description: args.description.trim() || undefined } : {}), updatedAt: Date.now() });
} });
