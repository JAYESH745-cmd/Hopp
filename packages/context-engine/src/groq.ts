import type { ExtractionProvider } from "./intelligent";
import { responseConstraint } from "./local-model";
import { extractionPrompt } from "./extraction-prompt";

export const GROQ_CONTEXT_MAX_REQUEST_BYTES = 24_000;
// Leave room for the instructions, schema and completion in each request.
export const GROQ_CONTEXT_SOURCE_TOKEN_ESTIMATE = 4_000;

export class GroqRequestError extends Error {
  constructor(public readonly status: number, public readonly retryable: boolean, public readonly retryAfterMs = 0) {
    super(status === 401 ? "Groq rejected the API key." : status === 429 ? "Groq rate limit reached." : status === 413 ? "Groq request is too large." : "Groq request failed.");
  }
}

/** Uses a user-supplied key. Conversation data goes only to the configured Groq endpoint. */
export function createGroqExtractor(key: string, fetcher: typeof fetch = fetch): ExtractionProvider {
  const extract: ExtractionProvider = async (messages, request) => {
    const options = request ?? { mode: "smart", tokenBudget: 8000, totalMessages: messages.length, latestUserSequence: null };
    const response = await fetcher("https://api.groq.com/openai/v1/chat/completions", {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${key}` },
      body: JSON.stringify({
        model: "openai/gpt-oss-20b", max_completion_tokens: 2048, reasoning_effort: "low",
        messages: [
          { role: "system", content: extractionPrompt(options) },
          { role: "user", content: JSON.stringify(messages) },
        ],
        response_format: { type: "json_schema", json_schema: { name: "hopp_context", strict: true, schema: responseConstraint } },
      }),
    });
    if (!response.ok) {
      const seconds = Number(response.headers.get("retry-after"));
      const retryAfterMs = Number.isFinite(seconds) && seconds > 0 ? Math.ceil(seconds * 1000) : 0;
      throw new GroqRequestError(response.status, response.status === 429 || response.status >= 500, retryAfterMs);
    }
    const body = await response.json() as { choices?: Array<{ message?: { content?: string | null; refusal?: string | null }; finish_reason?: string }>; usage?: { prompt_tokens?: number; completion_tokens?: number } };
    if (body.usage) { extract.usage!.promptTokens += body.usage.prompt_tokens ?? 0; extract.usage!.completionTokens += body.usage.completion_tokens ?? 0; }
    const choice = body.choices?.[0];
    if (!choice?.message?.content || choice.finish_reason === "length" || choice.message.refusal) throw new GroqRequestError(422, false);
    return choice.message.content;
  };
  extract.providerName = "Groq / openai/gpt-oss-20b";
  // App-side conservative byte budget, not a claim about the model's tokenizer.
  extract.maxRequestBytes = GROQ_CONTEXT_MAX_REQUEST_BYTES;
  extract.maxRequestTokens = GROQ_CONTEXT_SOURCE_TOKEN_ESTIMATE;
  extract.usage = { promptTokens: 0, completionTokens: 0 };
  return extract;
}
