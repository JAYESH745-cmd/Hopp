import type { Provider } from "@contextbridge/shared-types";

export const destinationUrls: Record<Exclude<Provider, "unknown">, string> = {
  chatgpt: "https://chatgpt.com/",
  claude: "https://claude.ai/new",
  gemini: "https://gemini.google.com/app",
  deepseek: "https://chat.deepseek.com/",
  perplexity: "https://www.perplexity.ai/",
};

export const providerLabels: Record<Provider, string> = {
  chatgpt: "ChatGPT", claude: "Claude", gemini: "Gemini", deepseek: "DeepSeek", perplexity: "Perplexity", unknown: "Unknown platform",
};
