import { chromium, expect, test } from "@playwright/test";
import { cp, mkdtemp, readFile, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";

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
    const sourceTab = await worker.evaluate(async (url) => (await chrome.tabs.query({})).find((tab) => tab.url === url)?.id, sourceUrl);
    await popup.close();
    await expect.poll(() => worker.evaluate(async (tabId) => (await chrome.storage.session.get(`hoppCapture:${tabId}:status`))[`hoppCapture:${tabId}:status`], sourceTab), { timeout: 20000 }).toContain(signedIn ? "Saved to your account" : "Saved on this device");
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
      await source.goto(secondUrl);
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
