import { v } from "convex/values";
import { mutation, query } from "./server";

async function authenticatedOwner(ctx: { auth: { getUserIdentity(): Promise<{ tokenIdentifier: string } | null> } }) {
  const identity = await ctx.auth.getUserIdentity();
  if (!identity) throw new Error("Unauthorized");
  return identity.tokenIdentifier;
}

export const read = query({ args: {}, handler: async (ctx) => {
  const owner = await authenticatedOwner(ctx);
  const vault = await ctx.db.query("syncVaults").withIndex("by_owner", (q) => q.eq("owner", owner)).unique();
  return vault ? { revision: vault.revision, payload: vault.payload } : { revision: 0, payload: null };
} });

export const write = mutation({ args: { expectedRevision: v.number(), payload: v.string() }, handler: async (ctx, args) => {
  const owner = await authenticatedOwner(ctx);
  if (new TextEncoder().encode(args.payload).length > 800_000) throw new Error("Sync data exceeds the 800 KB limit. Export and remove data before retrying.");
  let parsed: unknown;
  try { parsed = JSON.parse(args.payload); } catch { throw new Error("Invalid sync data."); }
  if (!parsed || typeof parsed !== "object" || (parsed as { schemaVersion?: unknown }).schemaVersion !== 1 || !["workspaces", "conversations", "sessions", "messages", "snapshots", "transfers"].every((key) => Array.isArray((parsed as Record<string, unknown>)[key]))) throw new Error("Invalid sync data.");
  const vault = await ctx.db.query("syncVaults").withIndex("by_owner", (q) => q.eq("owner", owner)).unique();
  if ((vault?.revision ?? 0) !== args.expectedRevision) throw new Error("SYNC_CONFLICT: Cloud data changed. Sync again to review conflicts.");
  const revision = args.expectedRevision + 1;
  if (vault) await ctx.db.patch(vault._id, { revision, payload: args.payload, updatedAt: Date.now() });
  else await ctx.db.insert("syncVaults", { owner, revision, payload: args.payload, updatedAt: Date.now() });
  return { revision };
} });
