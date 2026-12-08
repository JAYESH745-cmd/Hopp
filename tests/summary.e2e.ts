import { expect, test } from "@playwright/test";
import { summarizeLocally } from "../apps/extension/providers/local-summary";

test.use({ channel: "chromium" });

test("summarizes all chunks with an on-device summarizer", async ({ page }) => {
  await page.goto("about:blank");
  await page.evaluate(() => {
    const state = window as unknown as { Summarizer: unknown; chunks: string[]; disposed: boolean };
    state.chunks = [];
    state.disposed = false;
    state.Summarizer = { availability: async () => "available", create: async () => ({ summarize: async (input: string) => { state.chunks.push(input); return `summary-${state.chunks.length}`; }, destroy: () => { state.disposed = true; } }) };
  });
  const text = "A".repeat(6000) + "B".repeat(3000);
  expect(await page.evaluate(summarizeLocally, text)).toContain("summary-2");
  const state = await page.evaluate(() => ({ chunks: (window as unknown as { chunks: string[] }).chunks, disposed: (window as unknown as { disposed: boolean }).disposed }));
  expect(state.chunks.join("")).toBe(text);
  expect(state.disposed).toBe(true);
});

test("reports when the on-device model is unavailable", async ({ page }) => {
  await page.goto("about:blank");
  await page.evaluate(() => { (window as unknown as { Summarizer: unknown }).Summarizer = { availability: async () => "unavailable" }; });
  await expect(page.evaluate(summarizeLocally, "Hello")).rejects.toThrow(/unavailable/);
});
