import { chromium, expect, test } from "@playwright/test";
import { cp, mkdtemp, readFile, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";

test("passes approved source-chat attachments to the new destination draft", async () => {
  const temp = await mkdtemp(path.join(os.tmpdir(), "hopp-file-handoff-"));
  const extensionPath = path.join(temp, "extension");
  await cp(path.resolve("apps/extension/.output/chrome-mv3"), extensionPath, { recursive: true });
  const manifestPath = path.join(extensionPath, "manifest.json");
  const manifest = JSON.parse(await readFile(manifestPath, "utf8"));
  manifest.host_permissions = ["https://chatgpt.com/*", "https://claude.ai/*"];
  await writeFile(manifestPath, JSON.stringify(manifest));

  const browser = await chromium.launchPersistentContext(path.join(temp, "profile"), { channel: "chromium", headless: true,
    args: [`--disable-extensions-except=${extensionPath}`, `--load-extension=${extensionPath}`] });
  try {
    const sourceUrl = "https://chatgpt.com/c/project-document";
    const pdf = Buffer.from([37, 80, 68, 70, 0, 255]);
    const notes = Buffer.from("Project notes", "utf8");
    let fileRequests: string[] = [];
    let destinationRequests = 0;
    await browser.route(sourceUrl, (route) => route.fulfill({ contentType: "text/html", body: `<nav><a download href="/files/sidebar.pdf">sidebar.pdf</a></nav>
      <main><article>
        <a download="report.pdf" href="/files/report.pdf">Download report</a>
        <div data-testid="attachment-card"><a href="/files/notes.txt">notes.txt</a></div>
        <a download href="/files/skip.txt">skip.txt</a>
        <button data-testid="attachment-card"><span>private.pdf</span><span>PDF</span></button>
        <a href="/files/plain.pdf">quoted-link.pdf</a>
        <a download href="https://other.example/foreign.pdf">foreign.pdf</a>
      </article></main>` }));
    await browser.route("https://chatgpt.com/files/**", (route) => {
      const file = new URL(route.request().url()).pathname.split("/").at(-1)!;
      fileRequests.push(file);
      return route.fulfill({ body: file === "report.pdf" ? pdf : notes, contentType: file === "report.pdf" ? "application/pdf" : "text/plain" });
    });
    await browser.route("https://claude.ai/new", (route) => {
      destinationRequests++;
      return route.fulfill({ contentType: "text/html", body: `<form>
        <textarea></textarea><input type="file" multiple accept=".pdf,text/plain" hidden>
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
    await popup.locator("textarea").first().fill(JSON.stringify({ sourceUrl, provider: "chatgpt", title: "Project document",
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
    await popup.getByLabel("Full Transcript").check();
    await popup.getByRole("button", { name: "Generate & preview" }).click();
    const context = await popup.getByLabel("Context preview").inputValue();
    const reviewing = browser.waitForEvent("page");
    await popup.getByRole("button", { name: "Include conversation files" }).click();
    const review = await reviewing;
    await expect(review.getByRole("heading", { name: "Transfer conversation files to Claude" })).toBeVisible();
    await expect(review.getByLabel("Context preview")).toHaveValue(context);
    await expect(review.locator("input[type=file]")).toHaveCount(0);
    const approve = review.getByRole("button", { name: "Approve upload to Claude" });
    await expect(approve).toBeDisabled();

    await review.evaluate(() => {
      const create = chrome.tabs.create.bind(chrome.tabs);
      chrome.tabs.create = ((properties: chrome.tabs.CreateProperties) => {
        (window as Window & { handoffTabUrl?: string }).handoffTabUrl = properties.url;
        return create({ ...properties, url: "about:blank" });
      }) as typeof chrome.tabs.create;
    });
    const sourceOpened = browser.waitForEvent("page");
    await review.getByRole("button", { name: "Find conversation files" }).click();
    const source = await sourceOpened;
    const requestedTab = () => review.evaluate(() => (window as Window & { handoffTabUrl?: string }).handoffTabUrl);
    expect(await requestedTab()).toBe(sourceUrl);
    await source.goto(sourceUrl);
    await expect(review.getByText("private.pdf")).toBeVisible();
    await expect(review.getByText("Download link unavailable")).toBeVisible();
    await expect(review.getByText(/sidebar\.pdf|quoted-link\.pdf|foreign\.pdf/)).toHaveCount(0);
    await source.evaluate(() => document.body.insertAdjacentHTML("beforeend", '<dialog open><a download="private.pdf" href="/files/private.pdf">Download</a></dialog>'));
    await review.getByRole("button", { name: "Find conversation files" }).click();
    await expect(review.getByRole("checkbox", { name: "private.pdf" })).toBeVisible();
    await review.getByRole("checkbox", { name: "report.pdf" }).check();
    await review.getByRole("checkbox", { name: "notes.txt" }).check();
    expect(fileRequests).toEqual([]);
    expect(destinationRequests).toBe(0);

    await review.evaluate(() => {
      const request = chrome.permissions.request.bind(chrome.permissions);
      chrome.permissions.request = (() => {
        chrome.permissions.request = request;
        return Promise.resolve(false);
      }) as typeof chrome.permissions.request;
    });
    await approve.click();
    await expect(review.getByRole("status")).toContainText("access was declined");
    expect(fileRequests).toEqual([]);
    expect(destinationRequests).toBe(0);

    const destinationOpened = browser.waitForEvent("page");
    await approve.click();
    const destination = await destinationOpened;
    expect(await requestedTab()).toBe("https://claude.ai/new");
    await destination.goto("https://claude.ai/new");
    await expect(destination.locator("body")).toHaveAttribute("data-files", JSON.stringify([
      { name: "report.pdf", type: "application/pdf", bytes: [...pdf] },
      { name: "notes.txt", type: "text/plain", bytes: [...notes] },
    ]));
    expect(fileRequests).toEqual(["report.pdf", "notes.txt"]);
    await expect(destination.locator("body")).toHaveAttribute("data-draft-at-upload", context);
    await expect(destination.locator("body")).not.toHaveAttribute("data-submitted", "yes");
    await expect(review.getByRole("status")).toContainText("Check that the files finish uploading");
  } finally { await browser.close(); }
});
