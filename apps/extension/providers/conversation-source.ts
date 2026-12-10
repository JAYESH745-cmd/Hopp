import type { Provider } from "@contextbridge/shared-types";

export type SourceProvider = Exclude<Provider, "unknown">;
export type ConversationSource = { provider: SourceProvider; url: string };

const routes: Record<string, { provider: SourceProvider; path: RegExp }> = {
  "https://chatgpt.com": { provider: "chatgpt", path: /^\/c\/[^/]+$/ },
  "https://claude.ai": { provider: "claude", path: /^\/chat\/[^/]+$/ },
  "https://gemini.google.com": { provider: "gemini", path: /^\/app\/[^/]+$/ },
  "https://chat.deepseek.com": { provider: "deepseek", path: /^\/a\/chat\/s\/[^/]+$/ },
  "https://www.perplexity.ai": { provider: "perplexity", path: /^\/search\/[^/]+$/ },
  "https://perplexity.ai": { provider: "perplexity", path: /^\/search\/[^/]+$/ },
};

export function conversationSource(value?: string): ConversationSource | null {
  if (!value) return null;
  try {
    const url = new URL(value);
    const route = routes[url.origin];
    const path = url.pathname.replace(/\/$/, "");
    const origin = url.hostname === "perplexity.ai" ? "https://www.perplexity.ai" : url.origin;
    return route?.path.test(path) ? { provider: route.provider, url: `${origin}${path}` } : null;
  } catch { return null; }
}
