import { v } from "convex/values";
import { internalMutation } from "./server";

/** Atomic, per-identity budget before a paid external request. */
export const reserve = internalMutation({ args: { owner: v.string() }, handler: async (ctx, { owner }) => {
  const now = Date.now();
  const day = new Date(now).toISOString().slice(0, 10);
  const minute = Math.floor(now / 60000);
  const row = await ctx.db.query("contextUsage").withIndex("by_owner_day", (q) => q.eq("owner", owner).eq("day", day)).unique();
  const minuteRequests = row?.minute === minute ? row.minuteRequests : 0;
  if ((row?.requests ?? 0) >= 60 || minuteRequests >= 10) throw new Error("Context service limit reached. Please try again later.");
  if (row) await ctx.db.patch(row._id, { requests: row.requests + 1, minute, minuteRequests: minuteRequests + 1 });
  else await ctx.db.insert("contextUsage", { owner, day, requests: 1, minute, minuteRequests: 1 });
  return null;
} });
