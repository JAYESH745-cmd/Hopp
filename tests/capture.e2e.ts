import { expect, test } from "@playwright/test";
import { startProviderCapture } from "../apps/extension/providers/capture-chatgpt";

test.use({ channel: "chromium" });

test("captures the matching conversation title and follows a later title change", async ({ page }) => {
  await page.route("https://chatgpt.com/c/title", (route) => route.fulfill({ contentType: "text/html", body: '<title>ChatGPT</title><nav><a href="/c/other">Wrong chat</a><a href="/c/title"><span>Project launch plan</span><button>More</button></a></nav><main><div data-message-author-role="user" data-message-id="m1">Hello</div></main>' }));
  await page.goto("https://chatgpt.com/c/title");
  await page.evaluate(() => {
    const state = window as unknown as { captured: unknown[]; chrome: { runtime: unknown } };
    state.captured = [];
    state.chrome.runtime = { sendMessage: async (message: unknown) => { state.captured.push(message); return { ok: true }; }, onMessage: { addListener: () => {}, removeListener: () => {} } };
  });
  await page.evaluate(startProviderCapture, "chatgpt");
  expect(await page.evaluate(() => (window as unknown as { captured: Array<{ title?: string }> }).captured[0]?.title)).toBe("Project launch plan");
  await page.locator('a[href="/c/title"] span').evaluate((node) => { node.textContent = "Updated launch plan"; });
  await expect.poll(() => page.evaluate(() => (window as unknown as { captured: Array<{ title?: string }> }).captured.at(-1)?.title)).toBe("Updated launch plan");
});

test("uses a specific browser title but ignores a generic platform title", async ({ page }) => {
  await page.route("https://gemini.google.com/app/title", (route) => route.fulfill({ contentType: "text/html", body: '<title>Research notes - Google Gemini</title><user-query>Question</user-query>' }));
  await page.goto("https://gemini.google.com/app/title");
  await page.evaluate(() => {
    const state = window as unknown as { captured: unknown[]; chrome: { runtime: unknown } };
    state.captured = [];
    state.chrome.runtime = { sendMessage: async (message: unknown) => { state.captured.push(message); return { ok: true }; }, onMessage: { addListener: () => {}, removeListener: () => {} } };
  });
  await page.evaluate(startProviderCapture, "gemini");
  expect(await page.evaluate(() => (window as unknown as { captured: Array<{ title?: string }> }).captured[0]?.title)).toBe("Research notes");
  await page.evaluate(() => { document.title = "Google Gemini"; });
  await expect.poll(() => page.evaluate(() => (window as unknown as { captured: Array<{ title?: string }> }).captured.length)).toBe(2);
  expect(await page.evaluate(() => (window as unknown as { captured: Array<{ title?: string }> }).captured[1]?.title)).toBeUndefined();
});

test("waits for a generating response and stops automatically after it settles", async ({ page }) => {
  await page.clock.install();
  await page.route("https://chatgpt.com/c/stream", (route) => route.fulfill({ contentType: "text/html", body: '<main><div data-message-author-role="user">Hello</div><div data-message-author-role="assistant">A response</div><button data-testid="stop-button">Stop</button></main>' }));
  await page.goto("https://chatgpt.com/c/stream");
  await page.evaluate(() => {
    const state = window as unknown as { captured: Array<{ kind: string }>; chrome: { runtime: unknown } };
    state.captured = [];
    state.chrome.runtime = { sendMessage: async (message: { kind: string }) => { state.captured.push(message); return { ok: true }; }, onMessage: { addListener: () => {}, removeListener: () => {} } };
  });
  await page.evaluate(startProviderCapture, "chatgpt");
  await page.clock.fastForward(8000);
  expect(await page.evaluate(() => (window as unknown as { captured: Array<{ kind: string }> }).captured.some((item) => item.kind === "hopp-capture-complete"))).toBe(false);
  await page.locator('[data-testid="stop-button"]').evaluate((node) => node.remove());
  await page.clock.fastForward(8000);
  await expect.poll(() => page.evaluate(() => (window as unknown as { captured: Array<{ kind: string }> }).captured.some((item) => item.kind === "hopp-capture-complete"))).toBe(true);
});

test("preserves code and table boundaries without UI controls", async ({ page }) => {
  await page.route("https://chatgpt.com/c/code", (route) => route.fulfill({ contentType: "text/html", body: '<main><article data-message-author-role="assistant"><p>Example:</p><pre><code class="language-js">if (!ready) {\n  return 6;\n}</code></pre><table><tr><th>Phase</th><th>Name</th></tr><tr><td>6</td><td>Close callbacks</td></tr></table><button>Copy</button></article></main>' }));
  await page.goto("https://chatgpt.com/c/code");
  await page.evaluate(() => {
    const state = window as unknown as { captured: unknown[]; chrome: { runtime: unknown } };
    state.captured = [];
    state.chrome.runtime = { sendMessage: async (message: unknown) => { state.captured.push(message); return { ok: true }; }, onMessage: { addListener: () => {}, removeListener: () => {} } };
  });
  await page.evaluate(startProviderCapture, "chatgpt");
  const captured = await page.evaluate(() => (window as unknown as { captured: Array<{ messages: Array<{ content: string }> }> }).captured[0]?.messages[0]?.content);
  expect(captured).toContain("```js\nif (!ready) {\n  return 6;\n}\n```");
  expect(captured).toContain("Phase\tName");
  expect(captured).toContain("6\tClose callbacks");
  expect(captured).not.toContain("Copy");
});

test("captures ChatGPT turns labelled by accessible headings", async ({ page }) => {
  await page.route("https://chatgpt.com/c/headings", (route) => route.fulfill({ contentType: "text/html", body: '<main><article><h4>You said:<span hidden>You</span></h4><div>Plan a launch</div><button>Copy message</button></article><article><h4>ChatGPT said:<span hidden>ChatGPT</span></h4><div><h3>Launch plan</h3><p>Start with research.</p></div><button>Copy</button></article></main>' }));
  await page.goto("https://chatgpt.com/c/headings");
  await page.evaluate(() => {
    const state = window as unknown as { captured: unknown[]; chrome: { runtime: unknown } };
    state.captured = [];
    state.chrome.runtime = { sendMessage: async (message: unknown) => { state.captured.push(message); return { ok: true }; }, onMessage: { addListener: () => {}, removeListener: () => {} } };
  });
  await page.evaluate(startProviderCapture, "chatgpt");
  const messages = await page.evaluate(() => (window as unknown as { captured: Array<{ messages: Array<{ role: string; content: string }> }> }).captured[0]?.messages);
  expect(messages?.map((item) => item.role)).toEqual(["user", "assistant"]);
  expect(messages?.[0]?.content).toContain("Plan a launch");
  expect(messages?.[1]?.content).toContain("Launch plan");
  expect(messages?.[1]?.content).toContain("Start with research");
  expect(messages?.[1]?.content).not.toContain("Copy");
});

test("captures visible messages and observes new messages without inventing metadata", async ({ page }) => {
  await page.route("https://chatgpt.com/c/test", (route) => route.fulfill({ contentType: "text/html", body: '<nav><div data-message-author-role="user">Preview of another chat</div></nav><main><div hidden><div data-message-author-role="user">Previously open chat</div></div><div data-message-author-role="user" data-message-id="m1">Hello</div><div data-message-author-role="assistant" data-message-id="m2">Hi</div></main>' }));
  await page.goto("https://chatgpt.com/c/test");
  await page.evaluate(() => {
    const state = window as unknown as { captured: unknown[]; stopListener?: (message: { kind: string }) => void; chrome: { runtime: unknown } };
    state.captured = [];
    state.chrome.runtime = { sendMessage: async (message: unknown) => { state.captured.push(message); return { ok: true }; }, onMessage: { addListener: (listener: (message: { kind: string }) => void) => { state.stopListener = listener; }, removeListener: () => {} } };
  });
  expect(await page.evaluate(startProviderCapture, "chatgpt")).toContain("Found 2 visible messages");
  await expect.poll(() => page.evaluate(() => (window as unknown as { captured: unknown[] }).captured.length)).toBe(1);
  const first = await page.evaluate(() => (window as unknown as { captured: Array<{ messages: Array<{ role: string; externalMessageId: string; content: string }> }> }).captured[0]);
  expect(first?.messages).toEqual([{ role: "user", externalMessageId: "m1", content: "Hello" }, { role: "assistant", externalMessageId: "m2", content: "Hi" }]);
  await page.locator("main").evaluate((node) => { node.insertAdjacentHTML("beforeend", '<div data-message-author-role="user" data-message-id="m3">Next</div>'); });
  await expect.poll(() => page.evaluate(() => (window as unknown as { captured: unknown[] }).captured.length)).toBe(2);
  await page.evaluate(() => {
    history.pushState(null, "", "/c/second");
    document.querySelector("main")!.innerHTML = '<div data-message-author-role="user" data-message-id="m1">New chat only</div>';
  });
  expect(await page.evaluate(startProviderCapture, "chatgpt")).toContain("Found 1 visible messages");
  const secondChat = await page.evaluate(() => (window as unknown as { captured: Array<{ url: string; messages: Array<{ content: string }> }> }).captured.at(-1));
  expect(secondChat?.url).toBe("https://chatgpt.com/c/second");
  expect(secondChat?.messages.map(({ content }) => content)).toEqual(["New chat only"]);
  await page.evaluate(() => (window as unknown as { stopListener: (message: { kind: string }) => void }).stopListener({ kind: "hopp-stop-capture" }));
});

for (const fixture of [
  { provider: "claude", url: "https://claude.ai/chat/test", html: '<div data-testid="user-message">Question</div><div data-testid="assistant-message">Answer</div>' },
  { provider: "gemini", url: "https://gemini.google.com/app/test", html: '<user-query>Question</user-query><model-response>Answer</model-response>' },
  { provider: "deepseek", url: "https://chat.deepseek.com/a/chat/s/test", html: '<div class="ds-message">Question</div><div class="ds-message"><div class="ds-markdown">Answer</div></div>' },
  { provider: "perplexity", url: "https://www.perplexity.ai/search/test", html: '<div data-conversation-role="user">Question</div><div data-conversation-role="assistant">Answer</div>' },
]) {
  test(`${fixture.provider} captures identified visible message elements`, async ({ page }) => {
    await page.route(fixture.url, (route) => route.fulfill({ contentType: "text/html", body: `<main>${fixture.html}</main>` }));
    await page.goto(fixture.url);
    await page.evaluate(() => {
      const state = window as unknown as { captured: unknown[]; chrome: { runtime: unknown } };
      state.captured = [];
      state.chrome.runtime = { sendMessage: async (message: unknown) => { state.captured.push(message); return { ok: true }; }, onMessage: { addListener: () => {}, removeListener: () => {} } };
    });
    await page.evaluate(startProviderCapture, fixture.provider);
    const captured = await page.evaluate(() => (window as unknown as { captured: Array<{ provider: string; messages: Array<{ role: string; content: string; captureId: string; externalMessageId?: string }> }> }).captured[0]);
    expect(captured?.provider).toBe(fixture.provider);
    expect(captured?.messages.map(({ role, content }) => ({ role, content }))).toEqual([{ role: "user", content: "Question" }, { role: "assistant", content: "Answer" }]);
    expect(captured?.messages.every((item) => item.captureId && !item.externalMessageId)).toBe(true);
  });
}
