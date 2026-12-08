import { defineConfig } from "@playwright/test";

export default defineConfig({ testDir: "./tests", testMatch: "**/*.e2e.ts", fullyParallel: true, reporter: "list", use: { browserName: "chromium" } });
