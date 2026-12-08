import { expect, test } from "@playwright/test";
import { insertDraft } from "../apps/extension/providers/insert-draft";

test.use({ channel: "chromium" });

test("fills an empty draft without submitting or overwriting existing text", async ({ page }) => {
  await page.setContent('<form><textarea id="prompt-textarea"></textarea><button type="submit">Send</button></form><script>document.querySelector("form").addEventListener("submit", event => {event.preventDefault();document.body.dataset.submitted="yes"})</script>');
  expect(await page.evaluate(insertDraft, "Context\nSecond line")).toContain("inserted");
  await expect(page.locator("textarea")).toHaveValue("Context\nSecond line");
  await expect(page.locator("body")).not.toHaveAttribute("data-submitted", "yes");
  expect(await page.evaluate(insertDraft, "Must not replace")).toContain("did not overwrite");
  await expect(page.locator("textarea")).toHaveValue("Context\nSecond line");
});

test("fills a contenteditable draft", async ({ page }) => {
  await page.setContent('<div contenteditable="true" role="textbox"></div>');
  expect(await page.evaluate(insertDraft, "Hello from Hopp")).toContain("inserted");
  await expect(page.getByRole("textbox")).toHaveText("Hello from Hopp");
});
