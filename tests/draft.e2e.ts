import { expect, test } from "@playwright/test";
import { insertDraft, type ApprovedDraftUpload } from "../apps/extension/providers/insert-draft";

test.use({ channel: "chromium" });

test("fills an empty draft without submitting or overwriting existing text", async ({ page }) => {
  await page.setContent('<form><textarea id="prompt-textarea"></textarea><button type="submit">Send</button></form><script>document.querySelector("form").addEventListener("submit", event => {event.preventDefault();document.body.dataset.submitted="yes"})</script>');
  expect((await page.evaluate(insertDraft, "Context\nSecond line")).message).toContain("inserted");
  await expect(page.locator("textarea")).toHaveValue("Context\nSecond line");
  await expect(page.locator("body")).not.toHaveAttribute("data-submitted", "yes");
  expect((await page.evaluate(insertDraft, "Must not replace")).message).toContain("did not overwrite");
  await expect(page.locator("textarea")).toHaveValue("Context\nSecond line");
});

test("fills a contenteditable draft", async ({ page }) => {
  await page.setContent('<div contenteditable="true" role="textbox"></div>');
  expect((await page.evaluate(insertDraft, "Hello from Hopp")).message).toContain("inserted");
  await expect(page.getByRole("textbox")).toHaveText("Hello from Hopp");
});

test("gives files only to the approved new chat and leaves incompatible pickers alone", async ({ page }) => {
  const destination = "https://claude.ai/new";
  await page.route("https://claude.ai/**", (route) => route.fulfill({ contentType: "text/html", body: `<form>
    <textarea></textarea><input type="file" multiple accept="image/*" hidden>
    </form><input type="file" multiple accept=".pdf" hidden>` }));
  const upload: ApprovedDraftUpload = { destination, files: [{ name: "notes.pdf", type: "application/pdf", base64: "UERG" }] };
  // Serialize the injected function as Chrome does so the browser cannot see test scope.
  async function tryUpload(files = upload.files) {
    return await page.evaluate(`(${insertDraft.toString()})(${JSON.stringify("Context")}, ${JSON.stringify({ ...upload, files })})`) as Awaited<ReturnType<typeof insertDraft>>;
  }
  await page.goto("https://claude.ai/chat/existing");
  expect(await tryUpload()).toMatchObject({ filesOffered: false });
  await expect(page.locator("textarea")).toHaveValue("");
  await page.goto(destination);
  expect(await tryUpload()).toMatchObject({ message: expect.stringContaining("manually"), filesOffered: false });
  await expect(page.locator("textarea")).toHaveValue("Context");
  expect(await page.locator('input[type="file"]').evaluateAll((inputs) => inputs.map((input) => (input as HTMLInputElement).files?.length))).toEqual([0, 0]);
  await page.reload();
  const photo = { name: "photo.png", type: "image/png", base64: "iVBORw0=" };
  expect(await tryUpload([...upload.files, photo])).toMatchObject({ filesOffered: true, filesNotOffered: ["notes.pdf"] });
  expect(await page.locator('form input[type="file"]').evaluate((node: HTMLInputElement) => node.files?.[0]?.name)).toBe("photo.png");
});

test("offers approved photos through the composer’s paste handler when no picker is present", async ({ page }) => {
  const destination = "https://gemini.google.com/app";
  await page.route(destination, (route) => route.fulfill({ contentType: "text/html", body: `<form><textarea></textarea></form><script>
    document.querySelector('textarea').addEventListener('paste', event => {
      event.preventDefault();
      document.body.dataset.photos = Array.from(event.clipboardData.files).map(file => file.name + ':' + file.type).join(',');
    });
  </script>` }));
  await page.goto(destination);
  const upload: ApprovedDraftUpload = { destination, files: [{ name: "attachment.png", type: "image/png", base64: "iVBORw0=" }] };
  expect(await page.evaluate(`(${insertDraft.toString()})(${JSON.stringify("Context")}, ${JSON.stringify(upload)})`)).toMatchObject({ filesOffered: true });
  await expect(page.locator("textarea")).toHaveValue("Context");
  await expect(page.locator("body")).toHaveAttribute("data-photos", "attachment.png:image/png");
});
