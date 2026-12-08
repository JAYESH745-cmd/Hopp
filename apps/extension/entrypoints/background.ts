import { defineBackground } from "wxt/utils/define-background";
import { insertDraft } from "../providers/insert-draft";
import { copyGuestConversations, readDatabase, updateDatabase } from "../storage/database";
import { mergeCapturedMessages } from "../providers/merge-capture";
import type { CapturedMessage } from "../providers/merge-capture";
import { currentAccount, disconnectWebsiteAccount, parseAccount, type HoppAccount } from "../storage/auth";
import { baselineKey, convexTransport, emptyVault, parseVault, synchronize } from "@contextbridge/sync";
import { syncAccount } from "../storage/sync";

type PasteJob = { tabId: number; origin: string; prompt: string; expiresAt: number };
const JOB = "hoppPendingDraft";
const STATUS = "hoppDraftStatus";

async function recentConversationKey(accountId: string, sourceUrl: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(`${accountId}\n${sourceUrl}`));
  const suffix = Array.from(new Uint8Array(digest)).map((byte) => byte.toString(16).padStart(2, "0")).join("");
  return `hoppRecentConversation:${suffix}`;
}

export default defineBackground(() => {
  chrome.runtime.onMessageExternal.addListener((message: unknown, sender, sendResponse) => {
    void (async () => {
      try {
        const expectedOrigin = new URL(__HOPP_WEB_URL__).origin;
        if (!sender.url || new URL(sender.url).origin !== expectedOrigin) throw new Error("Untrusted website.");
        const request = message as { kind?: string; nonce?: string; url?: string; token?: string; userId?: string };
        if (request.kind === "hopp-website-sign-out") {
          const stored = await chrome.storage.session.get(["hoppAccount", "hoppPendingAccount"]);
          const linked = (stored.hoppAccount ?? stored.hoppPendingAccount) as HoppAccount | undefined;
          if (request.userId && linked?.accountId.split("|").at(-1) === request.userId) await disconnectWebsiteAccount();
          sendResponse({ ok: true });
          return;
        }
        const stored = await chrome.storage.session.get("hoppLoginChallenge");
        const challenge = stored.hoppLoginChallenge as { nonce: string; expiresAt: number; silent?: boolean } | undefined;
        if (request.kind !== "hopp-website-sign-in" || !challenge || challenge.nonce !== request.nonce || challenge.expiresAt <= Date.now() || !request.url || !request.token) throw new Error("Sign-in request expired.");
        const account = parseAccount(request.url, request.token);
        if (!__HOPP_CONVEX_URL__ || account.url !== new URL(__HOPP_CONVEX_URL__).origin) throw new Error("Unexpected account service.");
        const existing = (await chrome.storage.session.get("hoppAccount")).hoppAccount as HoppAccount | undefined;
        if (challenge.silent && existing && existing.accountId !== account.accountId) {
          await disconnectWebsiteAccount();
          throw new Error("The website account changed. Open Hopp to reconnect.");
        }
        const hasPermission = await chrome.permissions.contains({ origins: [`${account.url}/*`] });
        const assertActiveChallenge = async () => {
          const latest = await chrome.storage.session.get("hoppLoginChallenge");
          if (latest.hoppLoginChallenge?.nonce !== challenge.nonce) throw new Error("Sign-in request expired.");
        };
        if (hasPermission) {
          await convexTransport(account.url, account.token).read();
          await assertActiveChallenge();
          if (!challenge.silent) await copyGuestConversations(account.accountId);
          await assertActiveChallenge();
          await chrome.storage.session.set({ hoppAccount: account, hoppContextService: { url: account.url, token: account.token } });
          await chrome.storage.local.set({ hoppRememberWebsiteSignIn: true });
        } else {
          // The popup requests the site permission and verifies the token itself.
          await assertActiveChallenge();
          await chrome.storage.session.set({ hoppPendingAccount: account });
        }
        await chrome.storage.session.remove("hoppLoginChallenge");
        sendResponse({ ok: true, pending: !hasPermission });
        if (hasPermission && !challenge.silent) {
          const status = await syncAccount(account).then(
            () => "Signed in. Conversations are saved to your account.",
            () => "Signed in, but website sync failed. Your conversations remain on this device; try Save to website.",
          );
          if ((await currentAccount())?.accountId === account.accountId) await chrome.storage.session.set({ hoppDraftStatus: status });
        }
      } catch { sendResponse({ ok: false, error: "Unable to connect this sign-in request." }); }
    })();
    return true;
  });
  chrome.runtime.onMessage.addListener((message: unknown, _sender, sendResponse) => {
    const request = message as { kind?: string; origin?: string; url?: string; prompt?: string; provider?: string; title?: unknown; messages?: CapturedMessage[]; count?: number; timedOut?: boolean };
    if (request.kind === "hopp-capture-complete" && _sender.tab?.id) {
      const tabId = _sender.tab.id;
      void (async () => {
        const key = `hoppCapture:${tabId}`;
        const data = await chrome.storage.session.get(key);
        const config = data[key] as { accountId?: string; url?: string; conversationId?: string } | undefined;
        const account = await currentAccount();
        if (!config?.url || !_sender.url || new URL(_sender.url).origin !== new URL(config.url).origin || new URL(_sender.url).pathname !== new URL(config.url).pathname) return;
        if (config.accountId !== (account?.accountId ?? "guest")) { await chrome.storage.session.remove(key); await chrome.storage.session.set({ [`${key}:status`]: "Capture stopped because the active account changed." }); return; }
        if (config.conversationId) await chrome.storage.session.set({ [`${key}:last`]: { conversationId: config.conversationId, accountId: account?.accountId ?? "guest" } });
        await chrome.storage.session.remove(key);
        const prefix = request.timedOut ? "Capture timed out; some messages may be missing." : `Captured ${request.count ?? 0} visible messages.`;
        if (!request.count) { await chrome.storage.session.set({ [`${key}:status`]: "No messages found. Open a loaded conversation and try again." }); return; }
        if (!account) { await chrome.storage.session.set({ [`${key}:status`]: `${prefix} Saved on this device. Sign in to save to the website. Capture completeness is unverified.` }); return; }
        try {
          await chrome.storage.local.setAccessLevel({ accessLevel: "TRUSTED_CONTEXTS" });
          const baselineId = `hoppBaseline:${baselineKey(account.url, account.token)}`;
          const stored = await chrome.storage.local.get(baselineId);
          const baseline = typeof stored[baselineId] === "string" ? parseVault(stored[baselineId]) : emptyVault();
          const before = await readDatabase(account.accountId);
          const merged = await synchronize(convexTransport(account.url, account.token), before, baseline);
          await updateDatabase((current) => { if (JSON.stringify(current) !== JSON.stringify(before)) throw new Error("Saved data changed during sync."); Object.assign(current, merged); }, account.accountId);
          await chrome.storage.local.set({ [baselineId]: JSON.stringify(merged) });
          await chrome.storage.local.set({ [await recentConversationKey(account.accountId, config.url)]: { accountId: account.accountId, conversationId: config.conversationId, sourceUrl: config.url } });
          await chrome.storage.session.set({ [`${key}:status`]: `${prefix} Saved to your account. Capture completeness is unverified.` });
        } catch {
          await chrome.storage.session.set({ [`${key}:status`]: `${prefix} Saved on this device, but account sync failed. Sign in again or try sync from the website.` });
        }
      })().then(() => sendResponse({ ok: true }), () => sendResponse({ ok: false }));
      return true;
    }
    if (request.kind === "hopp-capture-stopped" && _sender.tab?.id) {
      const key = `hoppCapture:${_sender.tab.id}`;
      void chrome.storage.session.remove(key).then(() => chrome.storage.session.set({ [`${key}:status`]: "Capture stopped because the conversation changed." }));
      return;
    }
    if (request.kind === "hopp-capture-update") {
      void (async () => {
        try {
          const account = await currentAccount();
          const tabId = _sender.tab?.id;
          if (!tabId || !_sender.url || !request.url || !Array.isArray(request.messages) || request.messages.length > 5000) throw new Error("Invalid capture.");
          const configKey = `hoppCapture:${tabId}`;
          const data = await chrome.storage.session.get(configKey);
          const config = data[configKey] as { conversationId: string; sessionId: string; url: string; provider: string; accountId?: string } | undefined;
          const source = new URL(request.url);
          const senderUrl = new URL(_sender.url);
          const allowedOrigins: Record<string, string[]> = { chatgpt: ["https://chatgpt.com"], claude: ["https://claude.ai"], gemini: ["https://gemini.google.com"], deepseek: ["https://chat.deepseek.com"], perplexity: ["https://www.perplexity.ai", "https://perplexity.ai"] };
          if (!config || config.accountId !== (account?.accountId ?? "guest") || request.provider !== config.provider || !allowedOrigins[config.provider]?.includes(source.origin) || source.origin !== senderUrl.origin || source.pathname !== senderUrl.pathname || source.origin !== new URL(config.url).origin || source.pathname !== new URL(config.url).pathname) throw new Error("Capture is not enabled for this conversation.");
          const entries = request.messages;
          if (entries.some((item) => !item || !["user", "assistant"].includes(item.role) || typeof item.content !== "string" || !item.content.trim() || item.content.length > 2_000_000 || !(typeof item.externalMessageId === "string" && item.externalMessageId || typeof item.captureId === "string" && item.captureId))) throw new Error("Invalid captured message.");
          if (!entries.length) { const status = "No messages found. The site layout may have changed or history has not loaded; capture is unverified."; await chrome.storage.session.set({ [`${configKey}:status`]: status }); sendResponse({ ok: true, status }); return; }
          let changedWithoutMerge = 0;
          await updateDatabase((state) => {
            changedWithoutMerge = mergeCapturedMessages(state, config.conversationId, config.sessionId, entries, typeof request.title === "string" ? request.title : undefined);
          }, account?.accountId ?? "guest");
          const scope = account?.accountId ?? "guest";
          await chrome.storage.local.set({ [await recentConversationKey(scope, config.url)]: { accountId: scope, conversationId: config.conversationId, sourceUrl: config.url } });
          const status = `Found ${entries.length} visible messages. ${changedWithoutMerge ? `${changedWithoutMerge} older or changed message(s) were not merged; review or import manually. ` : ""}Earlier messages may not be loaded; code formatting and attachments may be incomplete.`;
          await chrome.storage.session.set({ [`${configKey}:status`]: status });
          sendResponse({ ok: true, status });
        } catch (error) { const detail = error instanceof Error ? error.message : "Capture failed."; if (_sender.tab?.id) await chrome.storage.session.set({ [`hoppCapture:${_sender.tab.id}:status`]: `Capture stopped or needs attention: ${detail}` }); sendResponse({ ok: false, error: detail }); }
      })();
      return true;
    }
    if (request.kind !== "hopp-open-draft") return;
    void (async () => {
      try {
        const allowed = ["https://chatgpt.com", "https://claude.ai", "https://gemini.google.com", "https://chat.deepseek.com", "https://www.perplexity.ai"];
        if (!request.url || !request.origin || !allowed.includes(request.origin) || new URL(request.url).origin !== request.origin || !request.prompt) throw new Error("Invalid destination.");
        const old = await chrome.storage.session.get(JOB);
        const previous = old[JOB] as PasteJob | undefined;
        if (previous && previous.expiresAt > Date.now()) throw new Error("Another handoff is still opening. Try again in a moment.");
        const tab = await chrome.tabs.create({ url: "about:blank", active: false });
        if (!tab.id) throw new Error("Could not create destination tab.");
        const job: PasteJob = { tabId: tab.id, origin: request.origin, prompt: request.prompt, expiresAt: Date.now() + 60000 };
        await chrome.storage.session.set({ [JOB]: job, [STATUS]: "Opening destination…" });
        await chrome.alarms.create("hoppDraftExpiry", { when: job.expiresAt });
        await chrome.tabs.update(tab.id, { url: request.url, active: true });
        sendResponse({ ok: true });
      } catch (error) { sendResponse({ ok: false, error: error instanceof Error ? error.message : "Could not open destination." }); }
    })();
    return true;
  });
  chrome.tabs.onUpdated.addListener((tabId, change, tab) => {
    if (change.status === "loading") {
      const key = `hoppCapture:${tabId}`;
      void chrome.storage.session.get(key).then(async (data) => { if (data[key]) { await chrome.storage.session.remove(key); await chrome.storage.session.set({ [`${key}:status`]: "Capture stopped because the page reloaded or navigated." }); } });
    }
    if (change.status !== "complete" || !tab.url) return;
    void (async () => {
      const stored = await chrome.storage.session.get(JOB);
      const job = stored[JOB] as PasteJob | undefined;
      if (!job || job.tabId !== tabId) return;
      if (Date.now() > job.expiresAt) { await chrome.storage.session.remove(JOB); await chrome.storage.session.set({ [STATUS]: "Handoff expired. Open Hopp and try again." }); return; }
      if (new URL(tab.url!).origin !== job.origin) return;
      await chrome.storage.session.remove(JOB);
      await chrome.alarms.clear("hoppDraftExpiry");
      try {
        const results = await chrome.scripting.executeScript({ target: { tabId }, func: insertDraft, args: [job.prompt] });
        await chrome.storage.session.set({ [STATUS]: results[0]?.result ?? "Paste the copied context manually." });
      } catch { await chrome.storage.session.set({ [STATUS]: "Could not access the destination. Paste the copied context manually." }); }
    })();
  });
  chrome.alarms.onAlarm.addListener((alarm) => { if (alarm.name === "hoppDraftExpiry") void chrome.storage.session.get(JOB).then(async (stored) => { const job = stored[JOB] as PasteJob | undefined; if (job && job.expiresAt <= Date.now()) { await chrome.storage.session.remove(JOB); await chrome.storage.session.set({ [STATUS]: "Handoff expired. Open Hopp and try again." }); } }); });
  chrome.alarms.onAlarm.addListener((alarm) => {
    if (!alarm.name.startsWith("hoppLoginCleanup:")) return;
    const tabId = Number(alarm.name.slice("hoppLoginCleanup:".length));
    if (!Number.isSafeInteger(tabId)) return;
    void chrome.tabs.get(tabId).then((tab) => { if (!tab.active) return chrome.tabs.remove(tabId); }).catch(() => undefined);
  });
  chrome.tabs.onRemoved.addListener((tabId) => { void chrome.storage.session.remove([`hoppCapture:${tabId}`, `hoppCapture:${tabId}:status`, `hoppCapture:${tabId}:last`]); void chrome.storage.session.get(JOB).then(async (stored) => { if ((stored[JOB] as PasteJob | undefined)?.tabId === tabId) await chrome.storage.session.remove(JOB); }); });
});
