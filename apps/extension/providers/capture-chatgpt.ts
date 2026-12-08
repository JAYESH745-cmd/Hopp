/** Injected only after permission. Reads rendered message elements, never network traffic or tokens. */
export async function startProviderCapture(provider: string): Promise<string> {
  const world = globalThis as typeof globalThis & { __hoppCapture?: { path: string; stop(): void; capture(): Promise<string> } };
  const initialPath = location.pathname;
  const sourceUrl = `${location.origin}${initialPath}`;
  if (world.__hoppCapture?.path === initialPath) return world.__hoppCapture.capture();
  world.__hoppCapture?.stop();
  let timer: ReturnType<typeof setInterval> | undefined;
  let last = "";
  let stopped = false;
  let messageCount = 0;
  let lastChanged = Date.now();
  let checking = false;
  const startedAt = Date.now();
  const syntheticIds = new WeakMap<Element, string>();
  const capture = async (): Promise<string> => {
    if (stopped) return "Capture is stopped.";
    if (location.pathname !== initialPath) {
      world.__hoppCapture?.stop();
      void chrome.runtime.sendMessage({ kind: "hopp-capture-stopped", url: sourceUrl }).catch(() => undefined);
      return "Capture stopped because the conversation changed.";
    }
    const selectors: Record<string, string> = {
      chatgpt: '[data-message-author-role]',
      claude: '[data-testid="user-message"], [data-testid="assistant-message"], .font-claude-response, .font-claude-message',
      gemini: 'user-query, model-response',
      deepseek: '[data-message-author-role], .ds-message',
      perplexity: '[data-message-author-role], [data-conversation-role]',
    };
    const selector = selectors[provider];
    if (!selector) return "This platform does not have a capture adapter.";
    const withinChat = (node: HTMLElement) => !node.closest('[hidden], [inert], [aria-hidden="true"], nav, [role="navigation"], [role="dialog"]') &&
      node.checkVisibility({ visibilityProperty: true });
    const thread = provider === "chatgpt" ? document.querySelector('main, [role="main"]') ?? document : document;
    let candidates = [...thread.querySelectorAll<HTMLElement>(selector)].filter(withinChat);
    // Some ChatGPT layouts label turns with accessible headings rather than
    // data-message-author-role. Limit the fallback to containers with exactly
    // one such heading, so that navigation and neighboring turns are excluded.
    const headingRoles = new Map<HTMLElement, string>();
    const cleanHeadingTurn = (node: HTMLElement): string => {
      const copy = node.cloneNode(true) as HTMLElement;
      copy.querySelectorAll('h1,h2,h3,h4,h5,h6,[role="heading"]').forEach((item) => {
        if (/^(?:you said\s*:?\s*(?:you)?|chatgpt said\s*:?\s*(?:chatgpt)?)$/i.test(item.textContent?.trim() ?? "")) item.remove();
      });
      copy.querySelectorAll('button,[role="button"],script,style,svg,[hidden],[aria-hidden="true"],.sr-only').forEach((item) => item.remove());
      // Detached nodes do not have layout, so innerText falls back to textContent
      // and silently joins paragraphs, table cells and code. Serialize blocks
      // explicitly and retain code text verbatim.
      const render = (element: Node): string => {
        if (element.nodeType === Node.TEXT_NODE) return element.textContent ?? "";
        if (!(element instanceof HTMLElement)) return "";
        const tag = element.tagName.toLowerCase();
        if (tag === "pre") {
          const code = element.querySelector("code");
          const language = [...(code?.classList ?? [])].find((name) => name.startsWith("language-"))?.slice(9) ?? "";
          return `\n\n\`\`\`${language}\n${(code ?? element).textContent?.replace(/\n$/, "") ?? ""}\n\`\`\`\n\n`;
        }
        if (tag === "br") return "\n";
        const content = [...element.childNodes].map(render).join("");
        if (tag === "td" || tag === "th") return `${content.trim()}\t`;
        if (tag === "tr") return `${content.trimEnd()}\n`;
        if (["p", "div", "section", "article", "li", "h1", "h2", "h3", "h4", "h5", "h6", "table"].includes(tag)) return `\n${content}\n`;
        return content;
      };
      return render(copy).replace(/\n{3,}/g, "\n\n").trim();
    };
    if (provider === "chatgpt" && candidates.length === 0) {
      const headings = [...thread.querySelectorAll<HTMLElement>('h1,h2,h3,h4,h5,h6,[role="heading"]')]
        .filter((node) => withinChat(node) && /^(?:you said\s*:?\s*(?:you)?|chatgpt said\s*:?\s*(?:chatgpt)?)$/i.test(node.textContent?.trim() ?? ""));
      for (const heading of headings) {
        let node = heading.parentElement;
        while (node && node !== document.body && node !== thread && headings.filter((other) => node!.contains(other)).length === 1) {
          if (cleanHeadingTurn(node).trim()) { headingRoles.set(node, /^you/i.test(heading.textContent ?? "") ? "user" : "assistant"); break; }
          node = node.parentElement;
        }
      }
      candidates = [...headingRoles.keys()];
    }
    const messages = candidates.filter((node) => !candidates.some((other) => other !== node && node.contains(other))).flatMap<{ role: string; content: string; externalMessageId?: string; captureId?: string }>((node) => {
      let role = headingRoles.get(node) ?? node.dataset.messageAuthorRole ?? node.dataset.conversationRole;
      if (provider === "claude") role = node.matches('[data-testid="user-message"]') ? "user" : "assistant";
      if (provider === "gemini") role = node.tagName.toLowerCase() === "user-query" ? "user" : "assistant";
      if (provider === "deepseek" && !role && node.matches('.ds-message')) role = node.querySelector('.ds-markdown') ? "assistant" : "user";
      if (role !== "user" && role !== "assistant") return [];
      const content = cleanHeadingTurn(node);
      if (!content?.trim()) return [];
      const externalMessageId = node.dataset.messageId;
      if (externalMessageId) return [{ externalMessageId, role, content }];
      let captureId = syntheticIds.get(node);
      if (!captureId) { captureId = crypto.randomUUID(); syntheticIds.set(node, captureId); }
      return [{ captureId, role, content }];
    });
    // Prefer the page's conversation heading or its matching sidebar entry.
    // A provider's generic browser title is not a conversation name.
    const cleanTitle = (value: string | null | undefined): string | undefined => {
      const title = (value ?? "").replace(/\s+/g, " ").trim()
        .replace(/\s*[|–—-]\s*(?:ChatGPT|Claude|Google Gemini|Gemini|DeepSeek|Perplexity)(?:\s+AI)?\s*$/i, "").trim();
      if (!title || title.length > 200 || /^(?:ChatGPT|Claude|Google Gemini|Gemini|DeepSeek|Perplexity(?: AI)?|New chat|New conversation|Untitled|Loading(?:\.\.\.)?)$/i.test(title)) return undefined;
      return title;
    };
    const mainHeading = provider === "perplexity" ? document.querySelector<HTMLElement>('main h1') : null;
    const heading = document.querySelector<HTMLElement>('header [data-testid="conversation-title"], header h1, [data-testid="conversation-title"]')
      ?? (mainHeading && !mainHeading.closest('[data-message-author-role], [data-conversation-role]') ? mainHeading : null);
    const sidebarLink = [...document.querySelectorAll<HTMLAnchorElement>('nav a[href], aside a[href], [role="navigation"] a[href]')].find((link) => {
      try { const target = new URL(link.href, location.href); return target.origin === location.origin && target.pathname.replace(/\/$/, "") === initialPath.replace(/\/$/, ""); } catch { return false; }
    });
    const sidebarText = sidebarLink?.cloneNode(true) as HTMLElement | undefined;
    sidebarText?.querySelectorAll('button,[role="button"],svg,[hidden],[aria-hidden="true"],.sr-only').forEach((node) => node.remove());
    const title = cleanTitle(heading?.textContent) ?? cleanTitle(sidebarText?.textContent) ?? cleanTitle(document.title);
    const payload = JSON.stringify({ messages, title });
    messageCount = messages.length;
    if (payload === last) return "Capture is active. No new changes were found.";
    last = payload;
    lastChanged = Date.now();
    try {
      const result = await chrome.runtime.sendMessage({ kind: "hopp-capture-update", provider, url: location.href, messages, ...(title ? { title } : {}) }) as { ok?: boolean; status?: string; error?: string };
      if (!result?.ok) { last = ""; return result?.error ?? "Capture could not be saved."; }
      return result.status ?? `Found ${messages.length} visible messages.`;
    } catch { last = ""; return "Hopp could not save messages from this page. Reload the extension and try again."; }
  };
  // Capture is a bounded snapshot: wait for visible output to settle, then stop.
  // This does not establish that unloaded provider history was captured.
  timer = setInterval(() => {
    if (checking || stopped) return;
    checking = true;
    void (async () => {
      try {
        await capture();
        const streaming = Boolean(document.querySelector('[data-testid="stop-button"], button[aria-label="Stop generating"], button[aria-label="Stop response"]'));
        const timedOut = Date.now() - startedAt >= 90000;
        if (!stopped && ((messageCount > 0 && !streaming && Date.now() - lastChanged >= 6000) || timedOut)) {
          world.__hoppCapture?.stop();
          await chrome.runtime.sendMessage({ kind: "hopp-capture-complete", url: sourceUrl, count: messageCount, timedOut }).catch(() => undefined);
        }
      } finally { checking = false; }
    })();
  }, 1500);
  const onMessage = (message: { kind?: string }) => { if (message.kind === "hopp-stop-capture") world.__hoppCapture?.stop(); };
  chrome.runtime.onMessage.addListener(onMessage);
  world.__hoppCapture = { path: initialPath, capture, stop() { stopped = true; if (timer) clearInterval(timer); chrome.runtime.onMessage.removeListener(onMessage); delete world.__hoppCapture; } };
  return capture();
}
