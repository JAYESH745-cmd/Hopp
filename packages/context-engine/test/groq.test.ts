import { expect, it, vi } from "vitest";
import { createGroqExtractor, GroqRequestError } from "../src";

it("sends structured extraction to Groq and tracks returned usage", async () => {
  const fetcher = vi.fn(async (_url: unknown, init?: RequestInit) => {
    const body = JSON.parse(String(init?.body));
    expect(body.model).toBe("openai/gpt-oss-20b");
    expect(body.response_format.json_schema.strict).toBe(true);
    expect(body.messages[1].content).toContain("Hello");
    expect(body.messages[0].content).toContain("MODE: HYBRID_CONTEXT");
    expect(body.messages[0].content).toContain("total handoff token budget is 4000");
    return new Response(JSON.stringify({ choices: [{ message: { content: "{}" }, finish_reason: "stop" }], usage: { prompt_tokens: 42, completion_tokens: 11 } }), { status: 200 });
  });
  const extract = createGroqExtractor("fake-key", fetcher as typeof fetch);
  expect(await extract([{ id: "s:1", sequence: 1, role: "user", content: "Hello" }], { mode: "hybrid", tokenBudget: 4000, totalMessages: 1, latestUserSequence: 1 })).toBe("{}");
  expect(extract.usage).toEqual({ promptTokens: 42, completionTokens: 11 });
  expect(fetcher).toHaveBeenCalledOnce();
});

it("reports authentication errors without including the API key or response body", async () => {
  const extract = createGroqExtractor("fake-secret-key", (async () => new Response("private error body", { status: 401 })) as typeof fetch);
  try { await extract([{ id: "s:1", sequence: 1, role: "user", content: "Hello" }]); throw new Error("expected failure"); }
  catch (error) { expect(error).toBeInstanceOf(GroqRequestError); expect(String(error)).not.toContain("fake-secret-key"); expect(String(error)).not.toContain("private error body"); }
});

it("preserves the provider's retry delay without exposing its response body", async () => {
  const extract = createGroqExtractor("fake-secret-key", (async () => new Response("private", { status: 429, headers: { "retry-after": "3" } })) as typeof fetch);
  await expect(extract([{ id: "s:1", sequence: 1, role: "user", content: "Hello" }])).rejects.toMatchObject({ status: 429, retryable: true, retryAfterMs: 3000 });
});
