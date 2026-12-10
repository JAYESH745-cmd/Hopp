import { chromium, expect, test, type BrowserContext, type Page, type Worker } from "@playwright/test";
import { cp, mkdtemp, readFile, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";

async function seedAccount(worker: Worker, user = "alice") {
  await worker.evaluate(async (subject) => {
    const expiresAt = Date.now() + 3600000;
    const payload = btoa(JSON.stringify({ iss: "https://issuer.example", sub: subject, exp: Math.floor(expiresAt / 1000) })).replace(/=/g, "");
    const token = `x.${payload}.x`;
    await chrome.storage.session.set({ hoppAccount: { accountId: `https://issuer.example|${subject}`, token, url: "https://example.convex.cloud", expiresAt }, hoppContextService: { token, url: "https://example.convex.cloud" } });
  }, user);
}

async function openWebsiteFixture(browser: BrowserContext, popup: Page) {
  await popup.evaluate(() => {
    const create = chrome.tabs.create.bind(chrome.tabs);
    const state = window as Window & { hoppTestConnectUrl?: string };
    chrome.tabs.create = ((options: chrome.tabs.CreateProperties) => {
      state.hoppTestConnectUrl = options.url;
      return create({ ...options, url: "about:blank" });
    }) as typeof chrome.tabs.create;
  });
  await popup.getByRole("button", { name: "Sign in / sign up" }).click();
  const requestedUrl = () => popup.evaluate(() => (window as Window & { hoppTestConnectUrl?: string }).hoppTestConnectUrl ?? "");
  await expect.poll(requestedUrl).toMatch(/\/extension\/connect\?.*nonce=/);
  // Navigate a Playwright-owned page so the route fixture controls its first request.
  const website = await browser.newPage();
  await website.goto(await requestedUrl(), { waitUntil: "domcontentloaded" });
  await expect(website.getByText("Test Hopp website")).toBeVisible();
  return website;
}

test("signed-out users can use Hopp locally and optionally open website sign-in", async () => {
  const extensionPath = path.resolve("apps/extension/.output/chrome-mv3");
  const browser = await chromium.launchPersistentContext(await mkdtemp(path.join(os.tmpdir(), "hopp-login-test-")), { channel: "chromium", headless: true, args: [`--disable-extensions-except=${extensionPath}`, `--load-extension=${extensionPath}`] });
  try {
    const worker = browser.serviceWorkers()[0] ?? await browser.waitForEvent("serviceworker");
    await browser.route("http://localhost:3000/**", (route) => route.fulfill({ contentType: "text/html", body: "<html><body>Test Hopp website</body></html>" }));
    const page = await browser.newPage(); await page.goto(`chrome-extension://${new URL(worker.url()).host}/popup.html`);
    await expect(page.getByRole("button", { name: "Sign in / sign up" })).toBeVisible();
    await expect(page.getByRole("button", { name: "Start capture" })).toBeVisible();
    await page.getByText("Import conversation", { exact: true }).first().click();
    await page.locator("textarea").first().fill("USER: I want to build a useful guest experience\nASSISTANT: Let's do it.");
    await page.getByRole("button", { name: "Import as new conversation", exact: true }).click();
    await expect(page.getByText("Saved messages (2 of 2 included)")).toBeVisible();
    await page.getByLabel("Full Transcript").check();
    await page.getByRole("button", { name: "Generate & preview" }).click();
    await expect(page.locator("textarea[readonly]")).toHaveValue(/build a useful guest experience/);
    await expect(page.locator("textarea[readonly]")).not.toHaveValue(/contextbridge:handoff|session_/);
    await page.evaluate(() => {
      const state = window as Window & { copiedContext?: string };
      navigator.clipboard.writeText = async (text) => { state.copiedContext = text; };
    });
    const preview = await page.getByLabel("Context preview").inputValue();
    const tabCount = await page.evaluate(async () => (await chrome.tabs.query({})).length);
    await page.getByRole("button", { name: "Copy context" }).click();
    await expect(page.getByRole("status")).toHaveText("Context copied.");
    expect(await page.evaluate(() => (window as Window & { copiedContext?: string }).copiedContext)).toBe(preview);
    expect(await page.evaluate(async () => (await chrome.tabs.query({})).length)).toBe(tabCount);
    const firstConversation = await page.getByRole("combobox", { name: "Conversation", exact: true }).inputValue();
    await page.locator("textarea").first().fill("USER: Plan a different project\nASSISTANT: Start with a sketch.");
    await page.getByRole("button", { name: "Import as new conversation" }).click();
    await expect(page.getByRole("combobox", { name: "Conversation", exact: true })).not.toHaveValue(firstConversation);
    await expect(page.getByText("Saved messages (2 of 2 included)")).toBeVisible();
    await page.getByRole("button", { name: "Generate & preview" }).click();
    await expect(page.getByLabel("Context preview")).toHaveValue(/Plan a different project/);
    await expect(page.getByLabel("Context preview")).not.toHaveValue(/build a useful guest experience/);
    await page.getByRole("combobox", { name: "Conversation", exact: true }).selectOption(firstConversation);
    await expect(page.getByLabel("Context preview")).toHaveCount(0);
    await expect(page.getByText("Workspace", { exact: true })).toHaveCount(0);
    const website = await openWebsiteFixture(browser, page);
    const rejected = await website.evaluate(async (extensionId) => await new Promise<{ ok?: boolean } | undefined>((resolve) => chrome.runtime.sendMessage(extensionId, { kind: "hopp-website-sign-in", nonce: "wrong", url: "https://example.convex.cloud", token: "invalid" }, resolve)), new URL(worker.url()).host);
    expect(rejected?.ok).toBe(false);
    expect(await worker.evaluate(async () => (await chrome.storage.session.get("hoppAccount")).hoppAccount)).toBeUndefined();
  } finally { await browser.close(); }
});

for (const hasPermission of [true, false]) test(`extension sign-in opens the dashboard ${hasPermission ? "after connecting" : "after granting account access"}`, async () => {
  const env = await readFile(".env.local", "utf8").catch(() => "");
  const configured = process.env.WXT_CONVEX_URL ?? env.match(/^CONVEX_URL=(.+)$/m)?.[1]?.trim().replace(/^["']|["']$/g, "");
  test.skip(!configured, "A public test deployment URL is needed to exercise the website bridge.");
  const origin = new URL(configured!).origin;
  const temp = await mkdtemp(path.join(os.tmpdir(), "hopp-website-auth-test-"));
  const extensionPath = path.join(temp, "extension");
  await cp(path.resolve("apps/extension/.output/chrome-mv3"), extensionPath, { recursive: true });
  const manifestPath = path.join(extensionPath, "manifest.json");
  const manifest = JSON.parse(await readFile(manifestPath, "utf8"));
  if (hasPermission) manifest.host_permissions = [`${origin}/*`];
  await writeFile(manifestPath, JSON.stringify(manifest));
  const browser = await chromium.launchPersistentContext(path.join(temp, "profile"), { channel: "chromium", headless: true, args: [`--disable-extensions-except=${extensionPath}`, `--load-extension=${extensionPath}`] });
  try {
    const worker = browser.serviceWorkers()[0] ?? await browser.waitForEvent("serviceworker");
    await worker.evaluate(() => { globalThis.fetch = async () => new Response(JSON.stringify({ status: "success", value: { revision: 0, payload: null } }), { status: 200, headers: { "Content-Type": "application/json" } }); });
    await browser.route("http://localhost:3000/**", (route) => route.fulfill({ contentType: "text/html", body: "<html><body>Test Hopp website</body></html>" }));
    const popup = await browser.newPage(); await popup.goto(`chrome-extension://${new URL(worker.url()).host}/popup.html`);
    await popup.getByText("Import conversation", { exact: true }).first().click();
    await popup.locator("textarea").first().fill("USER: Preserve my guest conversation\nASSISTANT: Yes.");
    await popup.getByRole("button", { name: "Import as new conversation", exact: true }).click();
    await expect(popup.getByText("Saved messages (2 of 2 included)")).toBeVisible();
    const website = await openWebsiteFixture(browser, popup);
    const sendSignIn = (nonceOverride?: string) => website.evaluate(async ({ extensionId, serviceUrl, nonceOverride }) => {
      const nonce = nonceOverride ?? new URL(location.href).searchParams.get("nonce");
      const payload = btoa(JSON.stringify({ iss: "https://issuer.example", sub: "website-user", exp: Math.floor(Date.now() / 1000) + 3600 })).replace(/=/g, "");
      return await new Promise<{ ok?: boolean; pending?: boolean; openDashboard?: boolean } | undefined>((resolve) => chrome.runtime.sendMessage(extensionId, { kind: "hopp-website-sign-in", nonce, url: serviceUrl, token: `x.${payload}.x` }, resolve));
    }, { extensionId: new URL(worker.url()).host, serviceUrl: origin, nonceOverride });
    expect(await sendSignIn()).toMatchObject({ ok: true, pending: !hasPermission, openDashboard: hasPermission });
    if (hasPermission) {
      const renewalNonce = await worker.evaluate(async () => {
        const nonce = crypto.randomUUID();
        await chrome.storage.session.set({ hoppLoginChallenge: { nonce, expiresAt: Date.now() + 90_000, silent: true } });
        return nonce;
      });
      expect(await sendSignIn(renewalNonce)).toMatchObject({ ok: true, pending: false, openDashboard: false });
    } else {
      await popup.evaluate(() => {
        chrome.permissions.request = async () => true;
        window.fetch = async () => new Response(JSON.stringify({ status: "success", value: { revision: 0, payload: null } }), { status: 200, headers: { "Content-Type": "application/json" } });
      });
      await popup.getByRole("button", { name: "Connect account", exact: true }).click();
      await expect.poll(() => popup.evaluate(() => (window as Window & { hoppTestConnectUrl?: string }).hoppTestConnectUrl)).toBe("http://localhost:3000/dashboard");
    }
    await expect(popup.getByRole("button", { name: "Disconnect", exact: true })).toBeVisible();
    await expect(popup.getByRole("button", { name: "Start capture", exact: true })).toBeVisible();
    await popup.getByRole("combobox", { name: "Conversation", exact: true }).selectOption({ label: "Imported conversation" });
    await expect(popup.getByText("Saved messages (2 of 2 included)")).toBeVisible();
    await expect(popup.getByText("Groq settings", { exact: false })).toHaveCount(0);
  } finally { await browser.close(); }
});

test("signed-in users can import and generate context, and account data stays isolated", async () => {
  const extensionPath = path.resolve("apps/extension/.output/chrome-mv3");
  const browser = await chromium.launchPersistentContext(await mkdtemp(path.join(os.tmpdir(), "hopp-context-test-")), { channel: "chromium", headless: true, args: [`--disable-extensions-except=${extensionPath}`, `--load-extension=${extensionPath}`] });
  try {
    const worker = browser.serviceWorkers()[0] ?? await browser.waitForEvent("serviceworker");
    await seedAccount(worker);
    const page = await browser.newPage();
    await page.addInitScript(() => {
      window.fetch = async (_input, init) => {
        const request = JSON.parse(String(init?.body));
        const source = request.args[0].messages as Array<{ id: string; content: string }>;
        (window as Window & { contextRequest?: string[] }).contextRequest = source.map((message) => message.content);
        const content = JSON.stringify({ topic: "Hopp project", objective: { text: "Build Hopp", sourceMessageId: source[0].id, evidence: source[0].content }, facts: [], preferences: [], constraints: [], decisions: [], suggestions: [], progress: [], questions: [], nextAction: null, selectedMessageIds: source.map((message: { id: string }) => message.id) });
        return new Response(JSON.stringify({ status: "success", value: { output: content, promptTokens: 30, completionTokens: 10 } }), { status: 200, headers: { "Content-Type": "application/json" } });
      };
    });
    await page.goto(`chrome-extension://${new URL(worker.url()).host}/popup.html`);
    await expect(page.getByText("Groq settings", { exact: false })).toHaveCount(0);
    await expect(page.getByText("Workspace", { exact: true })).toHaveCount(0);
    await page.getByText("Import conversation", { exact: true }).first().click();
    await page.locator("textarea").first().fill("USER: Build Hopp\nASSISTANT: Let's plan it.\nUSER: Use a blue theme.\nASSISTANT: I can do that.");
    await page.getByRole("button", { name: "Import as new conversation", exact: true }).click();
    await expect(page.getByRole("status")).toContainText("Imported 4 new messages");
    await expect(page.getByLabel("Hybrid Context")).toBeChecked();
    await page.getByRole("button", { name: "Generate & preview" }).click();
    await expect(page.locator("textarea[readonly]")).toHaveValue(/HYBRID CONTEXT/);
    await expect(page.locator("textarea[readonly]")).toHaveValue(/USER OBJECTIVE/);
    await expect(page.locator("textarea[readonly]")).not.toHaveValue(/contextbridge:handoff|session_/);
    await page.getByText("Saved messages (4 of 4 included)", { exact: true }).click();
    await page.getByLabel("Include message #1", { exact: true }).check();
    await expect(page.getByText("Saved messages (1 of 4 included)", { exact: true })).toBeVisible();
    await expect(page.getByLabel("Context preview")).toHaveCount(0);
    for (const mode of ["Smart Context", "Hybrid Context", "Full Transcript"]) {
      await page.getByLabel(mode, { exact: true }).check();
      await page.getByRole("button", { name: "Generate & preview" }).click();
      await expect(page.getByLabel("Context preview")).toHaveValue(/Build Hopp/);
      await expect(page.getByLabel("Context preview")).not.toHaveValue(/plan it|blue theme|I can do that/i);
      await expect(page.getByText("Imported conversation · 1 source message", { exact: true })).toBeVisible();
      if (mode !== "Full Transcript") {
        expect(await page.evaluate(() => (window as Window & { contextRequest?: string[] }).contextRequest)).toEqual(["Build Hopp"]);
      }
    }
    await page.getByLabel("Include message #1", { exact: true }).uncheck();
    await expect(page.getByRole("button", { name: "Generate & preview" })).toBeDisabled();
    await page.getByRole("button", { name: "Use all messages" }).click();
    await page.getByRole("button", { name: "Generate & preview" }).click();
    await expect(page.getByLabel("Context preview")).toHaveValue(/Use a blue theme/);
    const site = await browser.newPage();
    await site.route("http://localhost:3000/**", (route) => route.fulfill({ contentType: "text/html", body: "<html><body>Hopp account site</body></html>" }));
    await site.goto("http://localhost:3000/");
    async function signOutFromWebsite(userId: string) {
      return site.evaluate(async ({ extensionId, userId }) => {
        return new Promise<{ ok?: boolean } | undefined>((resolve) => {
          chrome.runtime.sendMessage(extensionId, { kind: "hopp-website-sign-out", userId }, resolve);
        });
      }, { extensionId: new URL(worker.url()).host, userId });
    }
    expect(await signOutFromWebsite("bob")).toMatchObject({ ok: true });
    await expect(page.locator("textarea[readonly]")).toHaveValue(/Build Hopp/);
    expect(await signOutFromWebsite("alice")).toMatchObject({ ok: true });
    await expect(page.getByRole("button", { name: "Sign in / sign up" })).toBeVisible();
    await expect(page.getByRole("combobox", { name: "Conversation", exact: true }).locator("option")).toHaveCount(1);
    await expect(page.locator("textarea[readonly]")).toHaveCount(0);
    await expect(page.getByText(/^Saved messages/)).toHaveCount(0);
    await seedAccount(worker, "bob");
    await page.reload();
    await expect(page.getByText(/^Saved messages/)).toHaveCount(0);
    await expect(page.getByText("Build Hopp", { exact: true })).toHaveCount(0);
    await seedAccount(worker, "alice");
    await page.reload();
    await page.getByRole("combobox", { name: "Conversation", exact: true }).selectOption({ label: "Imported conversation" });
    await expect(page.getByText("Saved messages (4 of 4 included)")).toBeVisible();
  } finally { await browser.close(); }
});
