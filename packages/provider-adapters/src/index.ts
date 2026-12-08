import { parseTranscript } from "@contextbridge/context-engine";
import type { ParsedTranscript } from "@contextbridge/context-engine";
import type { Provider } from "@contextbridge/shared-types";

/**
 * Provider adapters intentionally handle only data the user explicitly pastes or imports.
 * They do not scrape pages, invoke private APIs, read tokens/cookies, or submit prompts.
 */
export interface ProviderAdapter {
  provider: Provider;
  displayName: string;
  officialExportHelp?: string;
  canParse(input: unknown, sourceUrl?: string): boolean;
  parse(input: string | unknown, sourceUrl?: string): ParsedTranscript;
}

function adapter(provider: Exclude<Provider, "unknown">, displayName: string): ProviderAdapter {
  return {
    provider,
    displayName,
    canParse: (_input, sourceUrl) => sourceUrl ? new URL(sourceUrl).hostname.includes(provider === "chatgpt" ? "chatgpt.com" : provider === "deepseek" ? "deepseek.com" : provider === "perplexity" ? "perplexity.ai" : provider === "gemini" ? "gemini.google.com" : "claude.ai") : true,
    parse: (input, sourceUrl) => ({ ...parseTranscript(input, sourceUrl), provider }),
  };
}

export const providerAdapters: ProviderAdapter[] = [
  adapter("chatgpt", "ChatGPT"), adapter("claude", "Claude"), adapter("gemini", "Gemini"), adapter("deepseek", "DeepSeek"), adapter("perplexity", "Perplexity"),
];

export function getProviderAdapter(provider: Provider): ProviderAdapter | undefined {
  return providerAdapters.find((adapter) => adapter.provider === provider);
}
