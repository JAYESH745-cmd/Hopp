import { chromium, expect, test } from "@playwright/test";
import { cp, mkdtemp, readFile, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { mergeCapturedMessages } from "../apps/extension/providers/merge-capture";
import type { LocalDatabase } from "../packages/shared-types/src";

test("reuses existing synthetic turns when a fresh document adds a reply", () => {
  const state: LocalDatabase = { schemaVersion: 1, syncEnabled: false, workspaces: [], conversations: [], sessions: [], messages: [], snapshots: [], transfers: [] };
  state.conversations.push({ id: "chat", workspaceId: "fixture", title: "Video editing guide", activeProvider: "chatgpt", messageCount: 0, nextSequence: 1, createdAt: 0, updatedAt: 0 });
  state.sessions.push({ id: "session", conversationId: "chat", provider: "chatgpt", captureMethod: "live", sourceUrl: "https://chatgpt.com/c/video" });
  const original = [{ role: "user", content: "Plan a rough cut" }, { role: "assistant", content: "Start with the main sequence" }];
  mergeCapturedMessages(state, "chat", "session", original.map((item, index) => ({ ...item, captureId: `first-${index}` })));
  const firstIds = state.messages.map((message) => message.id);
  const recaptured = [...original, { role: "user", content: "Add a title card" }];
  mergeCapturedMessages(state, "chat", "session", recaptured.map((item, index) => ({ ...item, captureId: `second-${index}` })));
  expect(state.messages.map((message) => message.content)).toEqual(recaptured.map((item) => item.content));
  expect(state.messages.slice(0, firstIds.length).map((message) => message.id)).toEqual(firstIds);
});

for (const signedIn of [false, true]) test(`a ${signedIn ? "signed-in" : "guest"} capture stops automatically and saves`, async () => {
  const temp = await mkdtemp(path.join(os.tmpdir(), "hopp-capture-test-"));
  const extensionPath = path.join(temp, "extension");
  await cp(path.resolve("apps/extension/.output/chrome-mv3"), extensionPath, { recursive: true });
  const manifestPath = path.join(extensionPath, "manifest.json");
  const manifest = JSON.parse(await readFile(manifestPath, "utf8"));
  manifest.host_permissions = ["https://chatgpt.com/*", "https://example.convex.cloud/*"];
  manifest.optional_host_permissions = (manifest.optional_host_permissions as string[]).filter((item) => item !== "https://chatgpt.com/*");
  await writeFile(manifestPath, JSON.stringify(manifest));
  const browser = await chromium.launchPersistentContext(path.join(temp, "profile"), { channel: "chromium", headless: true, args: [`--disable-extensions-except=${extensionPath}`, `--load-extension=${extensionPath}`] });
  try {
    const worker = browser.serviceWorkers()[0] ?? await browser.waitForEvent("serviceworker");
    const extensionId = new URL(worker.url()).host;
    if (signedIn) await worker.evaluate(async () => {
      const expiresAt = Date.now() + 3600000;
      const payload = btoa(JSON.stringify({ iss: "https://issuer.example", sub: "alice", exp: Math.floor(expiresAt / 1000) })).replace(/=/g, "");
      const token = `x.${payload}.x`;
      await chrome.storage.session.set({ hoppAccount: { accountId: "https://issuer.example|alice", token, url: "https://example.convex.cloud", expiresAt }, hoppContextService: { token, url: "https://example.convex.cloud" } });
      globalThis.fetch = async (_input, init) => {
        const body = JSON.parse(String(init?.body));
        return new Response(JSON.stringify({ status: "success", value: body.path === "sync:read" ? { revision: 0, payload: null } : { revision: 1 } }), { status: 200, headers: { "Content-Type": "application/json" } });
      };
    });
    const sourceUrl = "https://chatgpt.com/c/hopp-fixture";
    await browser.route(sourceUrl, (route) => route.fulfill({ contentType: "text/html; charset=utf-8", body: '<title>Hopp project plan - ChatGPT</title><main><div data-message-author-role="user" data-message-id="m1">My project is Hopp</div><div data-message-author-role="assistant" data-message-id="m2">Let’s plan the project.</div></main>' }));
    const source = await browser.newPage(); await source.goto(sourceUrl);
    const sourceTab = await worker.evaluate(async (url) => (await chrome.tabs.query({})).find((tab) => tab.url === url)?.id, sourceUrl);
    const popup = await browser.newPage();
    await popup.addInitScript((url) => {
      const original = chrome.tabs.query.bind(chrome.tabs);
      chrome.tabs.query = ((query: chrome.tabs.QueryInfo) => query.active ? original({}).then((tabs) => tabs.filter((tab) => tab.url === url)) : original(query)) as typeof chrome.tabs.query;
      chrome.permissions.request = async () => true;
      window.fetch = async () => new Response(JSON.stringify({ status: "success", value: { revision: 0, payload: null } }), { status: 200, headers: { "Content-Type": "application/json" } });
    }, sourceUrl);
    await popup.goto(`chrome-extension://${extensionId}/popup.html`);
    await popup.getByRole("button", { name: "Start capture", exact: true }).click();
    await expect(popup.getByText("Captured messages (2 of 2 included)")).toBeVisible();
    await expect(popup.getByRole("combobox", { name: "Conversation", exact: true })).toContainText("Hopp project plan");
    await popup.close();
    await expect.poll(() => worker.evaluate(async (tabId) => (await chrome.storage.session.get(`hoppCapture:${tabId}:status`))[`hoppCapture:${tabId}:status`], sourceTab), { timeout: 20000 }).toContain(signedIn ? "Saved to your account" : "Saved on this device");
    expect(await worker.evaluate(async (url) => (await chrome.tabs.query({})).filter((tab) => tab.url === url).length, sourceUrl)).toBe(1);
    const reopened = await browser.newPage();
    await reopened.addInitScript((tabId) => {
      const original = chrome.tabs.query.bind(chrome.tabs);
      chrome.tabs.query = ((query: chrome.tabs.QueryInfo) => query.active ? original({}).then((tabs) => tabs.filter((tab) => tab.id === tabId)) : original(query)) as typeof chrome.tabs.query;
      chrome.permissions.request = async () => true;
    }, sourceTab);
    await reopened.goto(`chrome-extension://${extensionId}/popup.html`);
    await expect(reopened.getByRole("button", { name: "Start capture", exact: true })).toBeVisible();
    await expect(reopened.getByRole("status")).toContainText("unverified");
    await expect(reopened.getByText("Captured messages (2 of 2 included)")).toBeVisible();
    await expect(reopened.getByText("Workspace", { exact: true })).toHaveCount(0);

    if (!signedIn) {
      const secondUrl = "https://chatgpt.com/c/llm-fixture";
      await browser.route(secondUrl, (route) => route.fulfill({ contentType: "text/html", body: '<title>LLM notes - ChatGPT</title><main><div data-message-author-role="user" data-message-id="m1">How do language models tokenize?</div><div data-message-author-role="assistant" data-message-id="m2">Tokenizers split text into tokens.</div></main>' }));
      await source.evaluate((url) => history.pushState(null, "", url), secondUrl);
      await expect(source.getByText("My project is Hopp")).toBeVisible();
      await reopened.reload();
      const picker = reopened.getByRole("combobox", { name: "Conversation", exact: true });
      await expect(picker).toHaveValue("");
      await expect(reopened.getByRole("region", { name: "Hopp project plan" })).toHaveCount(0);
      await expect(reopened.getByRole("button", { name: "Generate & preview" })).toBeDisabled();

      await reopened.getByRole("button", { name: "Start capture", exact: true }).click();
      const llm = reopened.getByRole("region", { name: "LLM notes" });
      await llm.getByText("Captured messages (2 of 2 included)").click();
      await expect(llm.locator(".message")).toHaveCount(2);
      await expect(llm).not.toContainText("My project is Hopp");
      await llm.getByLabel("Include message #2", { exact: true }).check();
      await reopened.getByLabel("Full Transcript").check();
      await reopened.getByRole("button", { name: "Generate & preview" }).click();
      await expect(reopened.getByLabel("Context preview")).toHaveValue(/Tokenizers split text into tokens/);
      await expect(reopened.getByLabel("Context preview")).not.toHaveValue(/How do language models tokenize|My project is Hopp/);

      await picker.selectOption({ label: "Hopp project plan" });
      const plan = reopened.getByRole("region", { name: "Hopp project plan" });
      await plan.getByText("Captured messages (2 of 2 included)").click();
      await expect(plan.locator(".message")).toHaveCount(2);
      await expect(plan).not.toContainText("Tokenizers split text into tokens");
      reopened.once("dialog", (dialog) => dialog.accept());
      await plan.locator(".history > div").filter({ hasText: "My project is Hopp" }).getByRole("button", { name: "Remove message" }).click();
      await expect(plan.locator(".message")).toHaveCount(1);

      await picker.selectOption({ label: "LLM notes" });
      await llm.getByText("Captured messages (1 of 2 included)").click();
      await expect(llm.locator(".message")).toHaveCount(2);
      await expect(llm.getByLabel("Include message #2", { exact: true })).toBeChecked();
      await expect(reopened.getByLabel("Context preview")).toHaveCount(0);

      await source.goto(sourceUrl);
      await reopened.reload();
      await expect(plan.getByText("Captured messages (1 of 1 included)")).toBeVisible();
      await expect(llm).toHaveCount(0);
    }
  } finally { await browser.close(); }
});

test("separates a confirmed block copied into the wrong saved chat and supports restoring it", async () => {
  const extensionPath = path.resolve("apps/extension/.output/chrome-mv3");
  const profile = await mkdtemp(path.join(os.tmpdir(), "hopp-mixed-capture-"));
  const browser = await chromium.launchPersistentContext(profile, { channel: "chromium", headless: true, args: [`--disable-extensions-except=${extensionPath}`, `--load-extension=${extensionPath}`] });
  try {
    const worker = browser.serviceWorkers()[0] ?? await browser.waitForEvent("serviceworker");
    await worker.evaluate(async () => {
      const expiresAt = Date.now() + 3600000;
      const claims = btoa(JSON.stringify({ iss: "https://issuer.example", sub: "alice", exp: Math.floor(expiresAt / 1000) })).replace(/=/g, "");
      await chrome.storage.session.set({ hoppAccount: { accountId: "https://issuer.example|alice", token: `x.${claims}.x`, url: "https://example.convex.cloud", expiresAt } });
    });
    const popup = await browser.newPage();
    await popup.addInitScript(() => {
      const state = window as Window & { syncRequests?: string[] };
      state.syncRequests = [];
      window.fetch = async (_input, init) => {
        const request = JSON.parse(String(init?.body));
        state.syncRequests!.push(request.path);
        if (request.path !== "sync:read") throw new Error("Loading saved chats should only read the account.");
        const rows = (chat: string, contents: string[]) => contents.map((content, index) => ({ id: `${chat}-${index}`, conversationId: chat, sessionId: `${chat}-session`, provider: "chatgpt", role: index % 2 ? "assistant" : "user", content, contentHash: content, sequence: index + 1, createdAt: 0 }));
        const physics = ["Describe the Thomson model", "Electrons in positive charge", "Where does it fall short?", "It has no nucleus", "Give me a comic idea", "Show the plum pudding analogy"];
        const video = ["Plan a video edit", "Start with a rough cut", "Add captions", "Use the video editor's caption track", "Add music", "Balance music under the dialog", "Set export quality", "Export in 1080p"];
        const messages = [...rows("physics", physics), ...rows("video", [...physics, ...video])];
        const payload = JSON.stringify({ schemaVersion: 1, syncEnabled: false, workspaces: [], snapshots: [], transfers: [], messages,
          conversations: [["physics", "Thomson Atom Model Comic", 6], ["video", "Video editing guide", 14]].map(([id, title, count]) => ({ id, title, messageCount: count, nextSequence: Number(count) + 1, activeProvider: "chatgpt", workspaceId: "fixture", createdAt: 0, updatedAt: 0 })),
          sessions: ["physics", "video"].map((id) => ({ id: `${id}-session`, conversationId: id, provider: "chatgpt", captureMethod: "live", sourceUrl: `https://chatgpt.com/c/${id}` })),
        });
        return new Response(JSON.stringify({ status: "success", value: { revision: 1, payload } }), { status: 200, headers: { "Content-Type": "application/json" } });
      };
    });
    await popup.goto(`chrome-extension://${new URL(worker.url()).host}/popup.html`);
    await popup.getByRole("button", { name: "Load saved chats from website" }).click();
    const picker = popup.getByRole("combobox", { name: "Conversation", exact: true });
    await picker.selectOption({ label: "Video editing guide" });
    await expect(popup.getByText("Captured messages (14 of 14 included)")).toBeVisible();
    await popup.getByRole("button", { name: "Separate repeated messages" }).click();
    await popup.getByText("Captured messages (8 of 8 included)").click();
    await expect(popup.locator(".message")).toHaveCount(8);
    await popup.getByLabel("Full Transcript").check();
    await popup.getByRole("button", { name: "Generate & preview" }).click();
    await expect(popup.getByLabel("Context preview")).toHaveValue(/Plan a video edit/);
    await expect(popup.getByLabel("Context preview")).not.toHaveValue(/Thomson|plum pudding/);
    await picker.selectOption({ label: "Thomson Atom Model Comic" });
    await popup.getByText("Captured messages (6 of 6 included)").click();
    await expect(popup.locator(".message")).toHaveCount(6);
    await expect(popup.locator(".history")).toContainText("Show the plum pudding analogy");
    await expect(popup.getByRole("button", { name: "Separate repeated messages" })).toHaveCount(0);
    expect(await popup.evaluate(() => (window as Window & { syncRequests?: string[] }).syncRequests)).toEqual(["sync:read"]);
    await popup.reload();
    await picker.selectOption({ label: "Video editing guide" });
    await expect(popup.getByText("Captured messages (8 of 8 included)")).toBeVisible();
    await popup.getByRole("button", { name: "Restore set-aside messages" }).click();
    await expect(popup.getByText("Captured messages (14 of 14 included)")).toBeVisible();
  } finally { await browser.close(); }
});
