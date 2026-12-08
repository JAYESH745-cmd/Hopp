import { v } from "convex/values";
import { makeFunctionReference } from "convex/server";
import type { FunctionReference } from "convex/server";
import { createGroqExtractor, GROQ_CONTEXT_MAX_REQUEST_BYTES, GroqRequestError } from "@contextbridge/context-engine";
import { action } from "./server";

const reserve = makeFunctionReference<"mutation", { owner: string }, null>("contextLimits:reserve") as unknown as FunctionReference<"mutation", "internal", { owner: string }, null>;
const message = v.object({ id: v.string(), role: v.union(v.literal("user"), v.literal("assistant")), content: v.string(), sequence: v.number(), chunkIndex: v.optional(v.number()), chunkCount: v.optional(v.number()), startOffset: v.optional(v.number()), endOffset: v.optional(v.number()), codeFragment: v.optional(v.boolean()) });

/** Only authenticated callers can use the application-funded provider. */
export const extract = action({ args: { messages: v.array(message), options: v.optional(v.object({ mode: v.union(v.literal("smart"), v.literal("hybrid")), tokenBudget: v.number(), totalMessages: v.number(), latestUserSequence: v.union(v.number(), v.null()) })) }, handler: async (ctx, { messages, options: suppliedOptions }) => {
  const identity = await ctx.auth.getUserIdentity();
  if (!identity) throw new Error("Sign in to generate context.");
  if (!messages.length || messages.length > 250 || new TextEncoder().encode(JSON.stringify(messages)).length > GROQ_CONTEXT_MAX_REQUEST_BYTES) throw new Error("Context request is too large.");
  const options = suppliedOptions ?? { mode: "smart" as const, tokenBudget: 8000, totalMessages: messages.length, latestUserSequence: null };
  if (!Number.isSafeInteger(options.tokenBudget) || options.tokenBudget < 1 || options.tokenBudget > 64000 || !Number.isSafeInteger(options.totalMessages) || options.totalMessages < 1 || options.totalMessages > 10000 || (options.latestUserSequence !== null && (!Number.isSafeInteger(options.latestUserSequence) || options.latestUserSequence < 1))) throw new Error("Invalid extraction options.");
  const key = process.env.GROQ_API_KEY;
  if (!key) throw new Error("Context service is not configured.");
  if (process.env.HOPP_CONTEXT_SKIP_QUOTA !== "true") await ctx.runMutation(reserve, { owner: identity.tokenIdentifier });
  const provider = createGroqExtractor(key);
  try {
    const output = await provider(messages, options);
    return { output, promptTokens: provider.usage?.promptTokens ?? 0, completionTokens: provider.usage?.completionTokens ?? 0 };
  } catch (error) {
    // Never log response bodies or conversation text; a status is sufficient
    // to distinguish quota, size and provider failures.
    if (error instanceof GroqRequestError) { console.warn("Context provider status", error.status); throw new Error(`Context provider HTTP ${error.status}; retry after ${error.retryAfterMs} ms.`); }
    throw new Error("Context service request failed. Please try again.");
  }
} });
