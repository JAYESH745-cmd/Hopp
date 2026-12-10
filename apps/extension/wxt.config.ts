import { defineConfig } from "wxt";
import react from "@vitejs/plugin-react";
import { resolve } from "node:path";
import { readFileSync } from "node:fs";
import { attachmentHosts } from "./providers/attachment-hosts";

let localEnv = "";
try { localEnv = readFileSync(resolve(process.cwd(), "../../.env.local"), "utf8"); } catch { /* Optional local development configuration. */ }
const localValue = (name: string) => localEnv.split(/\r?\n/).find((line) => line.startsWith(`${name}=`))?.slice(name.length + 1).trim().replace(/^["']|["']$/g, "");
const website = new URL(process.env.WXT_HOPP_WEB_URL || localValue("WXT_HOPP_WEB_URL") || "http://localhost:3000");
const convexUrl = process.env.WXT_CONVEX_URL || process.env.NEXT_PUBLIC_CONVEX_URL || localValue("WXT_CONVEX_URL") || localValue("NEXT_PUBLIC_CONVEX_URL") || localValue("CONVEX_URL") || "";
if (website.protocol !== "https:" && website.hostname !== "localhost") throw new Error("WXT_HOPP_WEB_URL must use HTTPS outside localhost.");
if (convexUrl && (new URL(convexUrl).protocol !== "https:" || !new URL(convexUrl).hostname.endsWith(".convex.cloud"))) throw new Error("WXT_CONVEX_URL must be an HTTPS Convex cloud URL.");

export default defineConfig({
  zip: { artifactTemplate: "hopp-chrome.zip" },
  modules: ["@wxt-dev/module-react"],
  vite: () => ({ plugins: [react()], define: { __HOPP_WEB_URL__: JSON.stringify(website.origin), __HOPP_CONVEX_URL__: JSON.stringify(convexUrl) } }),
  manifest: {
    name: "Hopp",
    description: "Local-first conversation handoffs between AI platforms.",
    permissions: ["activeTab", "storage", "scripting", "alarms"],
    externally_connectable: { matches: [`${website.protocol}//${website.hostname}/*`] },
    optional_host_permissions: ["https://*.convex.cloud/*", "https://chatgpt.com/*", "https://claude.ai/*", "https://gemini.google.com/*", "https://chat.deepseek.com/*", "https://www.perplexity.ai/*", "https://perplexity.ai/*",
      ...Object.values(attachmentHosts).flat().map((host) => `https://${host}/*`)],
  },
});
