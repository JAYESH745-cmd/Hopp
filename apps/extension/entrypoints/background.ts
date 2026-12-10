import { defineBackground } from "wxt/utils/define-background";
import { insertDraft } from "../providers/insert-draft";
import { conversationSource, type ConversationSource } from "../providers/conversation-source";
import { destinationUrls } from "../providers/destinations";
import { collectDraftAttachments } from "../providers/draft-attachments";
import { copyGuestConversations, readDatabase, updateDatabase } from "../storage/database";
import { mergeCapturedMessages } from "../providers/merge-capture";
import type { CapturedMessage } from "../providers/merge-capture";
import { startProviderCapture } from "../providers/capture-chatgpt";
import { currentAccount, disconnectWebsiteAccount, parseAccount, type HoppAccount } from "../storage/auth";
import { baselineKey, convexTransport, emptyVault, parseVault, synchronize } from "@contextbridge/sync";
import { syncAccount } from "../storage/sync";

type PasteJob = { tabId: number; origin: string; url: string; prompt: string; sources: ConversationSource[]; expiresAt: number };
type CaptureJob = { accountId: string; url: string; provider: string; conversationId: string; sessionId: string; ownerTabId?: number; readerTabId?: number };
const JOB = "hoppPendingDraft";
const STATUS = "hoppDraftStatus";

async function readCapture(tabId: number): Promise<CaptureJob | undefined> {
  const key = `hoppCapture:${tabId}`;
  return (await chrome.storage.session.get(key))[key] as CaptureJob | undefined;
}

async function clearCapture(tabId: number, job: CaptureJob): Promise<void> {
  const ownerId = job.ownerTabId ?? tabId;
  const current = await readCapture(ownerId);
  const keys = job.readerTabId ? [`hoppCapture:${job.readerTabId}`] : [];
  if (current?.sessionId === job.sessionId && current.readerTabId === job.readerTabId) keys.push(`hoppCapture:${ownerId}`);
  if (keys.length) await chrome.storage.session.remove(keys);
  if (job.readerTabId) await chrome.tabs.remove(job.readerTabId).catch(() => undefined);
}

function sameChat(url: string | undefined, expected: string): boolean {
  if (!url) return false;
  const parsed = new URL(url);
  return `${parsed.origin}${parsed.pathname}` === expected;
}

export default defineBackground(() => {
  let openingDraft = false;
  const fillingDrafts = new Set<number>();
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
          await chrome.storage.session.set({ hoppPendingAccount: { ...account, openDashboard: !challenge.silent } });
        }
        await chrome.storage.session.remove("hoppLoginChallenge");
        if (hasPermission && !challenge.silent) {
          const status = await syncAccount(account).then(
            () => "Signed in. Conversations are saved to your account.",
            () => "Signed in, but website sync failed. Your conversations remain on this device; try Save to website.",
          );
          if ((await currentAccount())?.accountId === account.accountId) await chrome.storage.session.set({ hoppDraftStatus: status });
        }
        sendResponse({ ok: true, pending: !hasPermission, openDashboard: hasPermission && !challenge.silent });
      } catch { sendResponse({ ok: false, error: "Unable to connect this sign-in request." }); }
    })();
    return true;
  });
  chrome.runtime.onMessage.addListener((message: unknown, _sender, sendResponse) => {
    const request = message as { kind?: string; origin?: string; url?: string; prompt?: string; sources?: ConversationSource[]; provider?: string; title?: unknown; messages?: CapturedMessage[]; count?: number; timedOut?: boolean };
    if (request.kind === "hopp-capture-complete" && _sender.tab?.id) {
      const tabId = _sender.tab.id;
      void (async () => {
        const config = await readCapture(tabId);
        if (!config || config.url !== request.url || !sameChat(_sender.url, config.url) || (config.readerTabId && config.readerTabId !== tabId)) return;
        const key = `hoppCapture:${config.ownerTabId ?? tabId}`;
        const account = await currentAccount();
        if (config.accountId !== (account?.accountId ?? "guest")) { await clearCapture(tabId, config); await chrome.storage.session.set({ [`${key}:status`]: "Capture stopped because the active account changed." }); return; }
        await chrome.storage.session.set({ [`${key}:last`]: { url: config.url, accountId: config.accountId } });
        await clearCapture(tabId, config);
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
          await chrome.storage.session.set({ [`${key}:status`]: `${prefix} Saved to your account. Capture completeness is unverified.` });
        } catch {
          await chrome.storage.session.set({ [`${key}:status`]: `${prefix} Saved on this device, but account sync failed. Sign in again or try sync from the website.` });
        }
      })().then(() => sendResponse({ ok: true }), () => sendResponse({ ok: false }));
      return true;
    }
    if (request.kind === "hopp-capture-stopped" && _sender.tab?.id) {
      const tabId = _sender.tab.id;
      void (async () => {
        const config = await readCapture(tabId);
        if (!config || config.url !== request.url || (config.readerTabId && config.readerTabId !== tabId)) return;
        const key = `hoppCapture:${config.ownerTabId ?? tabId}`;
        await clearCapture(tabId, config);
        await chrome.storage.session.set({ [`${key}:status`]: "Capture stopped because the conversation changed." });
      })();
      return;
    }
    if (request.kind === "hopp-capture-update") {
      void (async () => {
        let statusKey: string | undefined;
        try {
          const account = await currentAccount();
          const tabId = _sender.tab?.id;
          if (!tabId || !_sender.url || !request.url || !Array.isArray(request.messages) || request.messages.length > 5000) throw new Error("Invalid capture.");
          const config = await readCapture(tabId);
          statusKey = `hoppCapture:${config?.ownerTabId ?? tabId}:status`;
          const allowedOrigins: Record<string, string[]> = { chatgpt: ["https://chatgpt.com"], claude: ["https://claude.ai"], gemini: ["https://gemini.google.com"], deepseek: ["https://chat.deepseek.com"], perplexity: ["https://www.perplexity.ai", "https://perplexity.ai"] };
          if (!config || config.accountId !== (account?.accountId ?? "guest") || request.provider !== config.provider || !allowedOrigins[config.provider]?.includes(new URL(config.url).origin) || !sameChat(request.url, config.url) || !sameChat(_sender.url, config.url) || (config.readerTabId && config.readerTabId !== tabId)) throw new Error("Capture is not enabled for this conversation.");
          const entries = request.messages;
          if (entries.some((item) => !item || !["user", "assistant"].includes(item.role) || typeof item.content !== "string" || !item.content.trim() || item.content.length > 2_000_000 || !(typeof item.externalMessageId === "string" && item.externalMessageId || typeof item.captureId === "string" && item.captureId))) throw new Error("Invalid captured message.");
          if (!entries.length) { const status = "No messages found. The site layout may have changed or history has not loaded; capture is unverified."; await chrome.storage.session.set({ [statusKey]: status }); sendResponse({ ok: true, status }); return; }
          let changedWithoutMerge = 0;
          await updateDatabase((state) => {
            const session = state.sessions.find((session) => session.id === config.sessionId);
            if (session?.sourceUrl !== config.url || session.provider !== config.provider || session.captureMethod !== "live") throw new Error("The saved capture belongs to a different chat.");
            changedWithoutMerge = mergeCapturedMessages(state, config.conversationId, config.sessionId, entries, typeof request.title === "string" ? request.title : undefined);
          }, account?.accountId ?? "guest");
          const status = `Found ${entries.length} visible messages. ${changedWithoutMerge ? `${changedWithoutMerge} older or changed message(s) were not merged; review or import manually. ` : ""}Earlier messages may not be loaded; code formatting and attachments may be incomplete.`;
          await chrome.storage.session.set({ [statusKey]: status });
          sendResponse({ ok: true, status });
        } catch (error) { const detail = error instanceof Error ? error.message : "Capture failed."; if (statusKey) await chrome.storage.session.set({ [statusKey]: `Capture stopped or needs attention: ${detail}` }); sendResponse({ ok: false, error: detail }); }
      })();
      return true;
    }
    if (request.kind !== "hopp-open-draft") return;
    if (_sender.url !== chrome.runtime.getURL("/popup.html")) {
      sendResponse({ ok: false, error: "Open Hopp to start a handoff." });
      return;
    }
    if (openingDraft) {
      sendResponse({ ok: false, error: "Another handoff is still opening." });
      return;
    }
    openingDraft = true;
    void (async () => {
      let tabId: number | undefined;
      try {
        if (!request.url || !request.origin || !Object.values(destinationUrls).includes(request.url) || new URL(request.url).origin !== request.origin || !request.prompt) throw new Error("Invalid destination.");
        const sources = (Array.isArray(request.sources) ? request.sources : []).flatMap((item) => {
          const source = conversationSource(item?.url);
          return source ? [source] : [];
        });
        const old = await chrome.storage.session.get(JOB);
        const previous = old[JOB] as PasteJob | undefined;
        if (previous && previous.expiresAt > Date.now()) throw new Error("Another handoff is still opening. Try again in a moment.");
        const tab = await chrome.tabs.create({ url: "about:blank", active: false });
        if (!tab.id) throw new Error("Could not create destination tab.");
        tabId = tab.id;
        const job: PasteJob = { tabId, origin: request.origin, url: request.url, prompt: request.prompt, sources, expiresAt: Date.now() + 60_000 };
        await chrome.storage.session.set({ [JOB]: job, [STATUS]: "Opening destination…" });
        await chrome.alarms.create("hoppDraftExpiry", { when: job.expiresAt });
        await chrome.tabs.update(tab.id, { url: request.url, active: true });
        sendResponse({ ok: true });
      } catch (error) {
        if (tabId !== undefined) await chrome.tabs.remove(tabId).catch(() => undefined);
        sendResponse({ ok: false, error: error instanceof Error ? error.message : "Could not open destination." });
      } finally { openingDraft = false; }
    })();
    return true;
  });
  chrome.tabs.onUpdated.addListener((tabId, change, tab) => {
    if (change.status === "loading") {
      void readCapture(tabId).then(async (capture) => {
        if (!capture || capture.readerTabId === tabId) return;
        await clearCapture(tabId, capture);
        await chrome.storage.session.set({ [`hoppCapture:${tabId}:status`]: "Capture stopped because the page reloaded or navigated." });
      });
    }
    if (change.status !== "complete" || !tab.url) return;
    void (async () => {
      const capture = await readCapture(tabId);
      if (capture?.readerTabId === tabId && tab.url !== "about:blank") {
        try {
          if (!sameChat(tab.url, capture.url)) throw new Error("ChatGPT did not open the selected chat.");
          await chrome.scripting.executeScript({ target: { tabId }, func: startProviderCapture, args: [capture.provider] });
        } catch {
          await clearCapture(tabId, capture);
          await chrome.storage.session.set({ [`hoppCapture:${capture.ownerTabId}:status`]: "Could not read the selected ChatGPT chat. Open it while signed in and try again." });
        }
      }
      const stored = await chrome.storage.session.get(JOB);
      const job = stored[JOB] as PasteJob | undefined;
      if (!job || job.tabId !== tabId || fillingDrafts.has(tabId)) return;
      if (Date.now() > job.expiresAt) { await chrome.storage.session.remove(JOB); await chrome.storage.session.set({ [STATUS]: "Handoff expired. Open Hopp and try again." }); return; }
      if (new URL(tab.url!).origin !== job.origin) return;
      fillingDrafts.add(tabId);
      try {
        const { files, missed } = await collectDraftAttachments(job.sources ?? [], Math.min(Date.now() + 22_000, job.expiresAt - 13_000));
        const pending = (await chrome.storage.session.get(JOB))[JOB] as PasteJob | undefined;
        if (pending?.tabId !== tabId || pending.expiresAt <= Date.now()) return;
        const [injection] = await chrome.scripting.executeScript({
          target: { tabId }, func: insertDraft, args: [job.prompt, job.url ? { destination: job.url, files } : undefined],
        });
        const result = injection?.result;
        const extra = result?.textInserted && missed ? " Some source attachments were unavailable." : "";
        await chrome.storage.session.set({ [STATUS]: (result?.message ?? "Paste the copied context manually.") + extra });
      } catch {
        await chrome.storage.session.set({ [STATUS]: "Could not fill the destination draft. Paste the copied context there." });
      } finally {
        const pending = (await chrome.storage.session.get(JOB))[JOB] as PasteJob | undefined;
        if (pending?.tabId === tabId) {
          await chrome.alarms.clear("hoppDraftExpiry");
          await chrome.storage.session.remove(JOB);
        }
        fillingDrafts.delete(tabId);
      }
    })();
  });
  chrome.alarms.onAlarm.addListener((alarm) => { if (alarm.name === "hoppDraftExpiry") void chrome.storage.session.get(JOB).then(async (stored) => { const job = stored[JOB] as PasteJob | undefined; if (job && job.expiresAt <= Date.now()) { await chrome.storage.session.remove(JOB); await chrome.storage.session.set({ [STATUS]: "Handoff expired. Open Hopp and try again." }); } }); });
  chrome.alarms.onAlarm.addListener((alarm) => {
    if (!alarm.name.startsWith("hoppLoginCleanup:")) return;
    const tabId = Number(alarm.name.slice("hoppLoginCleanup:".length));
    if (!Number.isSafeInteger(tabId)) return;
    void chrome.tabs.get(tabId).then((tab) => { if (!tab.active) return chrome.tabs.remove(tabId); }).catch(() => undefined);
  });
  chrome.tabs.onRemoved.addListener((tabId) => {
    void (async () => {
      const capture = await readCapture(tabId);
      if (capture) await clearCapture(tabId, capture);
      await chrome.storage.session.remove([`hoppCapture:${tabId}:status`, `hoppCapture:${tabId}:last`]);
      const stored = await chrome.storage.session.get(JOB);
      if ((stored[JOB] as PasteJob | undefined)?.tabId === tabId) await chrome.storage.session.remove(JOB);
    })();
  });
});
