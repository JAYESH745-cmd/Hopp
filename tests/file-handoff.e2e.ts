import { chromium, expect, test } from "@playwright/test";
import { cp, mkdtemp, readFile, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import type { SourceProvider } from "../apps/extension/providers/conversation-source";
import { destinationUrls, providerLabels } from "../apps/extension/providers/destinations";

const sources: { provider: SourceProvider; next: SourceProvider; sourceUrl: string; turn: string; card: string; openUrl?: string; fileOrigin?: string }[] = [
  { provider: "chatgpt", next: "claude", sourceUrl: "https://chatgpt.com/c/project-document", turn: "main", card: "div data-testid='attachment-card'" },
  { provider: "claude", next: "gemini", sourceUrl: "https://claude.ai/chat/project-document", turn: "div data-testid='user-message'", card: "div data-testid='artifact-file'" },
  { provider: "gemini", next: "deepseek", sourceUrl: "https://gemini.google.com/app/project-document", turn: "user-query", card: "user-query-file-preview", fileOrigin: "https://lh3.googleusercontent.com" },
  { provider: "deepseek", next: "perplexity", sourceUrl: "https://chat.deepseek.com/a/chat/s/project-document", turn: "div class='ds-message'", card: "div class='ds-file-card'" },
  { provider: "perplexity", next: "chatgpt", sourceUrl: "https://www.perplexity.ai/search/project-document", turn: "article data-conversation-role='user'", card: "div data-testid='uploaded-file'" },
  { provider: "perplexity", next: "claude", sourceUrl: "https://perplexity.ai/search/project-document", openUrl: "https://www.perplexity.ai/search/project-document", turn: "article data-conversation-role='user'", card: "div data-testid='uploaded-file'" },
];

for (const { provider, next, sourceUrl, turn, card, openUrl = sourceUrl, fileOrigin = new URL(openUrl).origin } of sources) test(`opens the ${providerLabels[next]} draft directly from ${new URL(sourceUrl).hostname}`, async () => {
  const filesUnavailable = sourceUrl !== openUrl;
  const sourceOrigin = new URL(openUrl).origin;
  const destinationUrl = destinationUrls[next];
  const destinationLabel = providerLabels[next];
  const temp = await mkdtemp(path.join(os.tmpdir(), "hopp-file-handoff-"));
  const extensionPath = path.join(temp, "extension");
  await cp(path.resolve("apps/extension/.output/chrome-mv3"), extensionPath, { recursive: true });
  const manifestPath = path.join(extensionPath, "manifest.json");
  const manifest = JSON.parse(await readFile(manifestPath, "utf8"));
  manifest.host_permissions = [...new Set([`${sourceOrigin}/*`, `${fileOrigin}/*`, `${new URL(destinationUrl).origin}/*`])];
  await writeFile(manifestPath, JSON.stringify(manifest));

  const browser = await chromium.launchPersistentContext(path.join(temp, "profile"), { channel: "chromium", headless: true,
    args: [`--disable-extensions-except=${extensionPath}`, `--load-extension=${extensionPath}`] });
  try {
    const pdf = Buffer.from([37, 80, 68, 70, 0, 255]);
    const notes = Buffer.from("Project notes", "utf8");
    const photo = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jXhQAAAAASUVORK5CYII=", "base64");
    const imageControl = `<button aria-label="Show the uploaded image in a lightbox"><img data-test-id="uploaded-img" aria-hidden="true" alt="Uploaded image preview" width="64" height="64" src="${fileOrigin}/files/photo"></button>`;
    const gemini = provider === "gemini";
    const fileRequests: string[] = [];
    let destinationRequests = 0;
    await browser.route(openUrl, (route) => route.fulfill({ contentType: "text/html", body: `<body class="${gemini ? "enable-mweb-header-mavatar" : ""}"><nav><a download href="/files/sidebar.pdf">sidebar.pdf</a></nav>
      ${gemini ? "<main>" : ""}<${turn}>
        <a download="report.pdf" href="${fileOrigin}/files/report.pdf">Download report</a>
        <${card}><a href="${fileOrigin}/files/notes.txt">notes.txt</a></${card.split(" ")[0]}>
        ${gemini ? "" : imageControl}
        <img class="avatar" alt="Account avatar" width="64" height="64" src="${fileOrigin}/files/avatar">
        <a download href="${fileOrigin}/files/extra.txt">extra.txt</a>
        <button data-testid="attachment-card"><span>private.pdf</span><span>PDF</span></button>
        <a href="/files/plain.pdf">quoted-link.pdf</a>
        <a download href="https://other.example/foreign.pdf">foreign.pdf</a>
      </${turn.split(" ")[0]}>${gemini ? `${imageControl}</main>` : ""}</body>` }));
    await browser.route(`${fileOrigin}/files/**`, (route) => {
      const file = new URL(route.request().url()).pathname.split("/").at(-1)!;
      if (route.request().resourceType() !== "image") fileRequests.push(file);
      if (filesUnavailable && route.request().resourceType() !== "image") return route.fulfill({ status: 403 });
      if (file === "photo" || file === "avatar") return route.fulfill({ body: photo, contentType: "image/png" });
      return route.fulfill({ body: file === "report.pdf" ? pdf : notes, contentType: file === "report.pdf" ? "application/pdf" : "text/plain" });
    });
    await browser.route(destinationUrl, (route) => {
      destinationRequests++;
      return route.fulfill({ contentType: "text/html", body: `<form>
        <textarea></textarea><input type="file" multiple accept=".pdf,text/plain,image/*" hidden>
        <button type="submit">Send</button></form><script>
        document.querySelector("form").addEventListener("submit", (event) => {
          event.preventDefault(); document.body.dataset.submitted = "yes";
        });
        document.querySelector("input").addEventListener("change", async (event) => {
          const files = Array.from(event.target.files);
          document.body.dataset.draftAtUpload = document.querySelector("textarea").value;
          document.body.dataset.files = JSON.stringify(await Promise.all(files.map(async (file) => ({
            name: file.name, type: file.type, bytes: Array.from(new Uint8Array(await file.arrayBuffer()))
          }))));
        });</script>` });
    });
    const worker = browser.serviceWorkers()[0] ?? await browser.waitForEvent("serviceworker");
    const popup = await browser.newPage();
    const popupUrl = `chrome-extension://${new URL(worker.url()).host}/popup.html`;
    await popup.goto(popupUrl);
    await popup.getByText("Import conversation", { exact: true }).click();
    await popup.locator("textarea").first().fill(JSON.stringify({ sourceUrl, provider, title: "Project document",
      messages: [{ role: "user", content: "Review the project document" }, { role: "assistant", content: "I can help." }] }));
    await popup.getByRole("button", { name: "Import as new conversation" }).click();
    await expect(popup.getByRole("status")).toContainText("Imported 2 new messages");
    // Represent a saved live chat without running the unrelated capture timer.
    await popup.evaluate(() => new Promise<void>((resolve, reject) => {
      const open = indexedDB.open("contextbridge", 1);
      open.onerror = () => reject(open.error);
      open.onsuccess = () => {
        const db = open.result;
        const tx = db.transaction("local-state", "readwrite");
        const store = tx.objectStore("local-state");
        const request = store.get("state");
        request.onsuccess = () => {
          const saved = request.result;
          saved.sessions[0].captureMethod = "live";
          store.put(saved, "state");
        };
        tx.oncomplete = () => { db.close(); resolve(); };
        tx.onerror = () => reject(tx.error);
      };
    }));
    await popup.reload();
    await popup.getByRole("combobox", { name: "Conversation", exact: true }).selectOption({ label: "Project document" });
    await popup.getByRole("button", { name: destinationLabel, exact: true }).click();
    await popup.getByLabel("Full Transcript").check();
    await popup.getByRole("button", { name: "Generate & preview" }).click();
    const context = await popup.getByLabel("Context preview").inputValue();
    const open = popup.getByRole("button", { name: "Open draft with files" });
    await expect(popup.getByRole("button", { name: "Include conversation files" })).toHaveCount(0);
    expect(fileRequests).toEqual([]);
    expect(destinationRequests).toBe(0);

    await popup.evaluate(() => {
      chrome.permissions.request = async () => false;
    });
    await open.click();
    await expect(popup.getByRole("status")).toContainText("Chrome declined page access");
    expect(fileRequests).toEqual([]);
    expect(destinationRequests).toBe(0);

    // Let Playwright navigate the tabs after Hopp opens them so fixture routing controls the first request.
    await worker.evaluate(async ({ destination, source }) => {
      const create = chrome.tabs.create.bind(chrome.tabs);
      const update = chrome.tabs.update.bind(chrome.tabs);
      chrome.tabs.create = ((properties: chrome.tabs.CreateProperties) =>
        create(properties.url === source ? { ...properties, url: "about:blank" } : properties)) as typeof chrome.tabs.create;
      chrome.tabs.update = ((id: number, properties: chrome.tabs.UpdateProperties) => {
        if (properties.url !== destination) return update(id, properties);
        const { url: _, ...other } = properties;
        return update(id, other);
      }) as typeof chrome.tabs.update;
    }, { destination: destinationUrl, source: openUrl });
    await popup.evaluate(() => { chrome.permissions.request = async () => true; });
    const destinationOpened = browser.waitForEvent("page");
    await open.click();
    const destination = await destinationOpened;
    await expect.poll(() => worker.evaluate(async () => {
      const { hoppPendingDraft } = await chrome.storage.session.get("hoppPendingDraft");
      return hoppPendingDraft ? (await chrome.tabs.get(hoppPendingDraft.tabId)).active : false;
    })).toBe(true);
    const sourceOpened = browser.waitForEvent("page");
    await destination.goto(destinationUrl);
    const source = await sourceOpened;
    await source.goto(openUrl);
    await expect(destination.locator("textarea")).toHaveValue(context);
    if (filesUnavailable) {
      await expect(destination.locator("body")).not.toHaveAttribute("data-files");
    } else {
      await expect(destination.locator("body")).toHaveAttribute("data-files", JSON.stringify([
        { name: "report.pdf", type: "application/pdf", bytes: [...pdf] },
        { name: "notes.txt", type: "text/plain", bytes: [...notes] },
        { name: "extra.txt", type: "text/plain", bytes: [...notes] },
        { name: "Photo 1.png", type: "image/png", bytes: [...photo] },
      ]));
      await expect(destination.locator("body")).toHaveAttribute("data-draft-at-upload", context);
    }
    expect(fileRequests).toEqual(["report.pdf", "notes.txt", "extra.txt", "photo"]);
    await expect(destination.locator("body")).not.toHaveAttribute("data-submitted", "yes");
    await expect.poll(() => worker.evaluate(async () => (await chrome.storage.session.get("hoppDraftStatus")).hoppDraftStatus)).toContain("Some source attachments were unavailable.");
    expect(browser.pages().some((page) => page.url().includes("file-handoff.html"))).toBe(false);
  } finally { await browser.close(); }
});
