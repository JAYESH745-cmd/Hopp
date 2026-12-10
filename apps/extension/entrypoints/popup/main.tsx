import React, { useEffect, useMemo, useState } from "react";
import { createRoot } from "react-dom/client";
import {
  createDeterministicSnapshot,
  generateIntelligentHandoff,
  identifyProvider,
  mergeMessages,
  normalizeMessages,
  parseTranscript,
  extractWithLocalModel,
  GROQ_CONTEXT_MAX_REQUEST_BYTES,
  GROQ_CONTEXT_SOURCE_TOKEN_ESTIMATE,
} from "@contextbridge/context-engine";
import type { ExtractionProvider } from "@contextbridge/context-engine";
import type { LocalDatabase, Provider, ProviderSession, UnifiedMessage } from "@contextbridge/shared-types";
import { Message } from "../../components/Message";
import { destinationUrls, providerLabels } from "../../providers/destinations";
import { chatGptFileSource } from "../../providers/source-attachments";
import { copyGuestConversations, localRepository, makeId, updateDatabase } from "../../storage/database";
import { openFileReview } from "../../storage/file-handoff";
import { restoreEmptyAccount, syncAccount } from "../../storage/sync";
import { startProviderCapture } from "../../providers/capture-chatgpt";
import { findRepeatedCapture } from "../../providers/merge-capture";
import { contextService, convexTransport } from "@contextbridge/sync";
import { currentAccount, disconnectWebsiteAccount, parseAccount, type HoppAccount, type PendingHoppAccount } from "../../storage/auth";
import "./style.css";

type CaptureSource = { url: string; accountId: string; readerTabId?: number };
type ChosenChat = { scope: string; sourceUrl: string | undefined; id: string };

function chatUrl(url?: string): string | undefined {
  if (!url) return;
  const parsed = new URL(url);
  return `${parsed.origin}${parsed.pathname}`;
}

function App() {
  const [vault, setVault] = useState<{ scope: string; state: LocalDatabase } | null>(null);
  const [activeUrl, setActiveUrl] = useState<string | undefined>();
  const [account, setAccount] = useState<HoppAccount | null>(null);
  const [pendingAccount, setPendingAccount] = useState<PendingHoppAccount | null>(null);
  const [authLoaded, setAuthLoaded] = useState(false);
  const [chosenChat, setChosenChat] = useState<ChosenChat | null>(null);
  const [selections, setSelections] = useState<Map<string, Set<string>>>(() => new Map());
  const [transcript, setTranscript] = useState("");
  const [mode, setMode] = useState<"smart" | "hybrid" | "transcript">("hybrid");
  const [destination, setDestination] = useState<Provider>("claude");
  const [prepared, setPrepared] = useState<{ key: string; prompt: string; sourceCount: number } | null>(null);
  const [budget, setBudget] = useState(8000);
  const [notice, setNotice] = useState("Messages stay on this device until you generate context, sync, or transfer them.");
  const [busy, setBusy] = useState(false);
  const [activeTabId, setActiveTabId] = useState<number | undefined>();
  const [capture, setCapture] = useState<CaptureSource>();

  const scope = account?.accountId ?? "guest";
  const state = vault?.scope === scope ? vault.state : null;
  const sourceUrl = chatUrl(activeUrl);
  const openChatId = sourceUrl ? state?.sessions.find((session) => session.captureMethod === "live" && session.sourceUrl === sourceUrl)?.conversationId : undefined;
  const chosenChatId = chosenChat?.scope === scope && chosenChat.sourceUrl === sourceUrl ? chosenChat.id : undefined;
  const conversation = state?.conversations.find((item) => item.id === (chosenChatId ?? openChatId));
  const conversationId = conversation?.id ?? "";
  const attachmentSources = new Set(state?.sessions.filter((session) => session.conversationId === conversationId && session.captureMethod === "live")
    .map((session) => chatGptFileSource(session.sourceUrl)).filter((url): url is string => url !== null));
  const attachmentSource = sourceUrl && attachmentSources.has(sourceUrl) ? sourceUrl : attachmentSources.size === 1 ? [...attachmentSources][0] : undefined;
  const capturing = Boolean(capture && capture.accountId === scope && capture.url === sourceUrl);
  const messages = useMemo(() => state?.messages.filter((message) => message.conversationId === conversationId && !message.captureCopyOf).sort((a, b) => a.sequence - b.sequence) ?? [], [state, conversationId]);
  const repeated = useMemo(() => state && conversationId ? findRepeatedCapture(state, conversationId) : undefined, [state, conversationId]);
  const setAsideCount = state?.messages.filter((message) => message.conversationId === conversationId && message.captureCopyOf).length ?? 0;
  const conversationKey = JSON.stringify([scope, conversationId]);
  const selectedIds = selections.get(conversationKey) ?? null;
  const sourceMessages = selectedIds ? messages.filter((message) => selectedIds.has(message.id)) : messages;
  const previewKey = JSON.stringify([conversationKey, mode, budget, destination, sourceMessages.map(({ id, contentHash }) => [id, contentHash])]);
  const activePreview = prepared?.key === previewKey ? prepared : null;
  const preview = activePreview?.prompt ?? "";
  const refresh = async () => {
    const scope = (await currentAccount())?.accountId ?? "guest";
    const state = await localRepository.get(scope).catch(() => null);
    if (state && ((await currentAccount())?.accountId ?? "guest") === scope) setVault({ scope, state });
  };
  useEffect(() => {
    void currentAccount().then(async (found) => {
      setAccount(found); setAuthLoaded(true);
      await refresh();
      if (!found) {
        const pending = (await chrome.storage.session.get("hoppPendingAccount")).hoppPendingAccount as PendingHoppAccount | undefined;
        if (pending && pending.expiresAt > Date.now()) setPendingAccount(pending);
        else if ((await chrome.storage.local.get("hoppRememberWebsiteSignIn")).hoppRememberWebsiteSignIn) {
          setNotice("Reconnect your Hopp website sign-in to restore conversations saved to your account. Device-only captures remain available here.");
          void openSignIn(true);
        }
      }
    });
    void chrome.storage.session.get("hoppDraftStatus").then((result) => { if (typeof result.hoppDraftStatus === "string") setNotice(result.hoppDraftStatus); });
    void chrome.tabs.query({ active: true, currentWindow: true }).then((tabs) => {
      const tab = tabs[0]; setActiveUrl(tab?.url); setActiveTabId(tab?.id);
    }).catch(() => undefined);
  }, []);
  useEffect(() => {
    if (!activeTabId) return;
    const key = `hoppCapture:${activeTabId}`;
    let mounted = true;
    void chrome.storage.session.get([key, `${key}:status`, `${key}:last`]).then((stored) => {
      if (!mounted) return;
      const current = stored[key] as CaptureSource | undefined;
      const statusSource = current ?? (stored[`${key}:last`] as CaptureSource | undefined);
      const status = stored[`${key}:status`];
      setCapture(current);
      if (statusSource?.url === sourceUrl && statusSource?.accountId === scope && typeof status === "string") setNotice(status);
    });
    const updateActiveUrl = (id: number, change: chrome.tabs.TabChangeInfo) => {
      if (id === activeTabId && change.url) {
        if (chatUrl(change.url) !== sourceUrl) setNotice("Select a saved chat or start capture on the open chat.");
        setActiveUrl(change.url);
      }
    };
    chrome.tabs.onUpdated.addListener(updateActiveUrl);
    return () => { mounted = false; chrome.tabs.onUpdated.removeListener(updateActiveUrl); };
  }, [activeTabId, scope, sourceUrl]);
  useEffect(() => {
    const listener = (changes: Record<string, chrome.storage.StorageChange>, area: string) => {
      if (area !== "session") return;
      if (changes.hoppAccount) void currentAccount().then(async (found) => {
        const previous = changes.hoppAccount?.oldValue as HoppAccount | undefined;
        if (previous?.accountId !== found?.accountId) {
          setChosenChat(null); setSelections(new Map()); setPrepared(null);
          if (!found) setNotice("Signed out. Sign in on the Hopp website to see your account conversations.");
        }
        setAccount(found);
        await refresh();
      });
      if (changes.hoppPendingAccount) setPendingAccount((changes.hoppPendingAccount.newValue as PendingHoppAccount | undefined) ?? null);
      if (!activeTabId) return;
      const config = changes[`hoppCapture:${activeTabId}`];
      if (config) setCapture(config.newValue as CaptureSource | undefined);
      const status = changes[`hoppCapture:${activeTabId}:status`]?.newValue;
      if (typeof status === "string") { setNotice(status); void refresh(); }
    };
    chrome.storage.onChanged.addListener(listener);
    return () => chrome.storage.onChanged.removeListener(listener);
  }, [activeTabId]);
  useEffect(() => { setPrepared(null); }, [previewKey]);
  useEffect(() => {
    if (!account) return;
    const timer = setTimeout(() => { void openSignIn(true); }, Math.max(1000, account.expiresAt - Date.now() - 15000));
    const expiry = setTimeout(() => {
      void currentAccount().then(async (found) => {
        if (found) return;
        setAccount(null); setChosenChat(null); setSelections(new Map()); setPrepared(null);
        await refresh();
      });
    }, Math.max(0, account.expiresAt - Date.now()));
    return () => { clearTimeout(timer); clearTimeout(expiry); };
  }, [account]);

  const platform = identifyProvider(activeUrl);
  const isCapturedChat = state?.sessions.some((item) => item.conversationId === conversationId && item.captureMethod === "live");

  function selectConversation(id: string) {
    setChosenChat({ scope, sourceUrl, id });
  }

  function toggleMessage(id: string, checked: boolean) {
    setSelections((previous) => {
      const ids = new Set(previous.get(conversationKey));
      if (checked) ids.add(id);
      else ids.delete(id);
      return new Map(previous).set(conversationKey, ids);
    });
  }

  function useAllMessages() {
    setSelections((previous) => {
      const next = new Map(previous);
      next.delete(conversationKey);
      return next;
    });
  }

  async function separateRepeatedCapture(restore = false) {
    setBusy(true);
    try {
      let count = 0;
      await updateDatabase((database) => {
        const target = database.conversations.find((item) => item.id === conversationId);
        if (!target) throw new Error("This chat is no longer saved.");
        if (restore) {
          for (const message of database.messages) {
            if (message.conversationId !== conversationId || !message.captureCopyOf) continue;
            delete message.captureCopyOf;
            count++;
          }
        } else {
          const current = findRepeatedCapture(database, conversationId);
          if (!current || !repeated || JSON.stringify(current.pairs.map(({ duplicate, original }) => [duplicate.id, original.id])) !== JSON.stringify(repeated.pairs.map(({ duplicate, original }) => [duplicate.id, original.id]))) {
            throw new Error("The saved chats changed. Review the suggested separation again.");
          }
          for (const { duplicate, original } of current.pairs) duplicate.captureCopyOf = original.id;
          count = current.pairs.length;
        }
        target.messageCount = database.messages.filter((message) => message.conversationId === target.id && !message.captureCopyOf).length;
        target.updatedAt = Date.now();
      }, scope);
      await refresh();
      useAllMessages();
      setPrepared(null);
      setNotice(restore ? `Restored ${count} messages to this chat.` : `Set aside ${count} repeated messages. The original messages remain in their own chat.`);
    } catch (error) { setNotice(error instanceof Error ? error.message : "Could not update this chat."); }
    finally { setBusy(false); }
  }

  async function openSignIn(silent = false) {
    if (silent) {
      const { hoppLoginChallenge } = await chrome.storage.session.get("hoppLoginChallenge");
      if (hoppLoginChallenge?.expiresAt > Date.now()) return;
    }
    const nonce = crypto.randomUUID();
    await chrome.storage.session.set({ hoppLoginChallenge: { nonce, expiresAt: Date.now() + (silent ? 90_000 : 600_000), silent } });
    const url = new URL("/extension/connect", __HOPP_WEB_URL__);
    url.searchParams.set("extension", chrome.runtime.id); url.searchParams.set("nonce", nonce);
    const tab = await chrome.tabs.create({ url: url.href, active: !silent });
    if (silent && tab.id) await chrome.alarms.create(`hoppLoginCleanup:${tab.id}`, { when: Date.now() + 90000 });
    setNotice(silent ? "Checking your website sign-in…" : "Sign in on the Hopp website, then return here.");
  }

  async function signOut() {
    await disconnectWebsiteAccount();
    setAccount(null); setChosenChat(null); setSelections(new Map()); setPrepared(null); await refresh();
    setNotice("Account disconnected. To end your Clerk session, sign out on the Hopp website.");
  }

  async function loadSavedChats() {
    if (!account) return;
    setBusy(true);
    try {
      const count = await restoreEmptyAccount(account);
      await refresh();
      setNotice(count ? `Loaded ${count} saved chats from the website.` : "This website account has no saved chats.");
    } catch (error) { setNotice(error instanceof Error ? error.message : "Could not load chats from the website."); }
    finally { setBusy(false); }
  }

  async function finishConnection() {
    try {
      if (!pendingAccount || !__HOPP_CONVEX_URL__) throw new Error("Open the Hopp website to sign in again.");
      const candidate = parseAccount(pendingAccount.url, pendingAccount.token);
      if (candidate.url !== new URL(__HOPP_CONVEX_URL__).origin) throw new Error("Unexpected account service.");
      const granted = await chrome.permissions.request({ origins: [`${candidate.url}/*`] });
      if (!granted) throw new Error("Account access was not granted.");
      await convexTransport(candidate.url, candidate.token).read();
      await copyGuestConversations(candidate.accountId);
      const latest = (await chrome.storage.session.get("hoppPendingAccount")).hoppPendingAccount as PendingHoppAccount | undefined;
      if (latest?.token !== candidate.token) throw new Error("The pending sign-in changed.");
      await chrome.storage.session.set({ hoppAccount: candidate, hoppContextService: { url: candidate.url, token: candidate.token } });
      await chrome.storage.session.remove("hoppPendingAccount");
      await chrome.storage.local.set({ hoppRememberWebsiteSignIn: true });
      setAccount(candidate); setPendingAccount(null);
      try { await syncAccount(candidate); setNotice("Signed in. Conversations saved to your account."); }
      catch { setNotice("Signed in, but website sync failed. Your conversations remain on this device; try Save to website."); }
      await refresh();
      if (latest.openDashboard && (await currentAccount())?.token === candidate.token) {
        await chrome.tabs.create({ url: new URL("/dashboard", __HOPP_WEB_URL__).href }).catch(() => {
          setNotice("Account connected. You can open the dashboard from the Hopp website.");
        });
      }
    } catch { setNotice("Could not connect your account. Sign in on the website and try again."); }
  }

  async function toggleCapture() {
    if (!activeTabId || !activeUrl || !sourceUrl) { setNotice("Open a supported conversation and reopen Hopp."); return; }
    const key = `hoppCapture:${activeTabId}`;
    if (capturing) {
      const readerTabId = capture?.readerTabId;
      await chrome.storage.session.remove([key, `${key}:status`, ...(readerTabId ? [`hoppCapture:${readerTabId}`] : [])]);
      if (readerTabId) await chrome.tabs.remove(readerTabId).catch(() => undefined);
      else await chrome.tabs.sendMessage(activeTabId, { kind: "hopp-stop-capture" }).catch(() => undefined);
      setCapture(undefined); setNotice("Capture stopped for this tab."); return;
    }
    const source = new URL(activeUrl);
    const supported: Record<string, { provider: Exclude<Provider, "unknown">; path: RegExp }> = {
      "https://chatgpt.com": { provider: "chatgpt", path: /^\/c\/[^/]+/ },
      "https://claude.ai": { provider: "claude", path: /^\/chat\/[^/]+/ },
      "https://gemini.google.com": { provider: "gemini", path: /^\/app\/[^/]+/ },
      "https://chat.deepseek.com": { provider: "deepseek", path: /^\/a\/chat\/s\/[^/]+/ },
      "https://www.perplexity.ai": { provider: "perplexity", path: /^\/search\/[^/]+/ },
      "https://perplexity.ai": { provider: "perplexity", path: /^\/search\/[^/]+/ },
    };
    const adapter = supported[source.origin];
    if (!adapter || !adapter.path.test(source.pathname)) { setNotice("Open an existing supported conversation before starting capture."); return; }
    let readerTabId: number | undefined;
    try {
      const granted = await chrome.permissions.request({ origins: [`${source.origin}/*`] });
      if (!granted) { setNotice("Capture access was not granted."); return; }
      let id = makeId("conv");
      let sessionId = makeId("session");
      await updateDatabase((database) => {
        const now = Date.now();
        let workspace = database.workspaces[0];
        if (!workspace) { workspace = { id: makeId("ws"), name: "Personal", createdAt: now, updatedAt: now }; database.workspaces.push(workspace); }
        const prior = database.sessions.find((item) => item.provider === adapter.provider && item.sourceUrl === sourceUrl && item.captureMethod === "live");
        if (prior) id = prior.conversationId;
        if (!database.conversations.some((item) => item.id === id)) database.conversations.push({ id, workspaceId: workspace.id, title: `${providerLabels[adapter.provider]} conversation`, activeProvider: adapter.provider, messageCount: 0, nextSequence: 1, createdAt: now, updatedAt: now });
        const previous = database.sessions.find((item) => item.conversationId === id && item.provider === adapter.provider && item.sourceUrl === sourceUrl && item.captureMethod === "live");
        if (previous) sessionId = previous.id;
        else database.sessions.push({ id: sessionId, conversationId: id, provider: adapter.provider, sourceUrl, captureMethod: "live" });
      }, scope);
      // A ChatGPT sidebar switch can leave the previous thread mounted under the new URL.
      // Navigate a separate document directly to the chosen URL and leave the user's tab intact.
      if (adapter.provider === "chatgpt") {
        readerTabId = (await chrome.tabs.create({ url: "about:blank", active: false })).id;
        if (!readerTabId) throw new Error("Chrome could not open the source chat for capture.");
      }
      const config = { conversationId: id, sessionId, url: sourceUrl, provider: adapter.provider, accountId: scope, ...(readerTabId ? { readerTabId, ownerTabId: activeTabId } : {}) };
      await chrome.storage.session.remove(`${key}:status`);
      await chrome.storage.session.set({ [key]: config, ...(readerTabId ? { [`hoppCapture:${readerTabId}`]: config } : {}) });
      setCapture(config);
      selectConversation(id); await refresh();
      if (readerTabId) {
        setNotice("Loading this ChatGPT chat for capture…");
        await chrome.tabs.update(readerTabId, { url: sourceUrl });
      } else {
        const results = await chrome.scripting.executeScript({ target: { tabId: activeTabId }, func: startProviderCapture, args: [adapter.provider] });
        setNotice(results[0]?.result ?? "Capture started. Review saved messages before generating a handoff.");
      }
    } catch (error) {
      await chrome.storage.session.remove([key, ...(readerTabId ? [`hoppCapture:${readerTabId}`] : [])]);
      if (readerTabId) await chrome.tabs.remove(readerTabId).catch(() => undefined);
      setNotice(error instanceof Error ? error.message : "Could not start capture.");
    }
  }

  async function importConversation(appendTo?: string) {
    setBusy(true);
    try {
      const parsed = parseTranscript(transcript, activeUrl);
      let result: { id: string; added: number; skipped: number } | undefined;
      await updateDatabase((database) => {
        let target = appendTo ? database.conversations.find((item) => item.id === appendTo) : undefined;
        if (appendTo && !target) throw new Error("The selected conversation is no longer available.");
        if (!target) {
          const now = Date.now();
          let workspace = database.workspaces[0];
          if (!workspace) { workspace = { id: makeId("ws"), name: "Personal", createdAt: now, updatedAt: now }; database.workspaces.push(workspace); }
          target = { id: makeId("conv"), workspaceId: workspace.id, title: parsed.title ?? "Imported conversation", activeProvider: parsed.provider, messageCount: 0, nextSequence: 1, createdAt: now, updatedAt: now };
          database.conversations.push(target);
        }
        const session: ProviderSession = { id: makeId("session"), conversationId: target.id, provider: parsed.provider, ...(parsed.sourceUrl ? { sourceUrl: parsed.sourceUrl } : {}), ...(parsed.externalConversationId ? { externalConversationId: parsed.externalConversationId } : {}) };
        const normalized = normalizeMessages(parsed.messages, { conversationId: target.id, sessionId: session.id, provider: parsed.provider, firstSequence: target.nextSequence });
        const current = database.messages.filter((message) => message.conversationId === target!.id);
        const knownHandoffs = new Set(database.transfers.filter((transfer) => transfer.conversationId === target!.id).map((transfer) => transfer.handoffId));
        const priorPrompts = new Set(database.transfers.filter((transfer) => transfer.conversationId === target!.id).map((transfer) => transfer.handoffPrompt.trim()));
        const merged = mergeMessages(current, normalized.filter((message) => !priorPrompts.has(message.content.trim())), knownHandoffs);
        if (merged.conflicts.length) throw new Error(`Import stopped: ${merged.conflicts.length} conflicting message identifiers. Review the source; nothing was added.`);
        database.sessions.push(session); database.messages.push(...merged.added);
        target.messageCount = current.filter((message) => !message.captureCopyOf).length + merged.added.length;
        target.nextSequence = Math.max(target.nextSequence, (merged.added.at(-1)?.sequence ?? 0) + 1);
        target.activeProvider = parsed.provider; target.updatedAt = Date.now();
        const previous = database.snapshots.filter((item) => item.conversationId === target!.id).at(-1);
        database.snapshots.push(createDeterministicSnapshot({ conversationId: target.id, messages: [...current, ...merged.added], ...(previous ? { previous } : {}) }));
        result = { id: target.id, added: merged.added.length, skipped: merged.skipped.length };
      }, scope);
      if (!result) throw new Error("Import failed.");
      selectConversation(result.id);
      await refresh();
      setTranscript("");
      setNotice(`Imported ${result.added} new message${result.added === 1 ? "" : "s"}; skipped ${result.skipped} previously transferred or overlapping item${result.skipped === 1 ? "" : "s"}.`);
    } catch (error) {
      setNotice(error instanceof Error ? error.message : "The transcript could not be imported.");
    } finally { setBusy(false); }
  }

  async function makePreview() {
    if (!conversation || !state || !sourceMessages.length || destination === "unknown") return;
    setPrepared(null);
    setBusy(true);
    setNotice("Preparing a source-linked handoff.");
    try {
      const latest = await localRepository.get(scope);
      const sourceIds = new Set(sourceMessages.map((message) => message.id));
      const latestMessages = latest.messages.filter((item) => item.conversationId === conversation.id && !item.captureCopyOf && sourceIds.has(item.id)).sort((a, b) => a.sequence - b.sequence);
      if (latestMessages.length !== sourceMessages.length || latestMessages.some((message, index) => message.contentHash !== sourceMessages[index]?.contentHash)) {
        await refresh();
        throw new Error("The source messages changed. Review your selection and generate again.");
      }
      const storedSnapshot = latest.snapshots.filter((item) => item.conversationId === conversation.id).at(-1);
      const selectedSnapshot = selectedIds === null ? createDeterministicSnapshot({ conversationId: conversation.id, messages: latestMessages, ...(storedSnapshot ? { previous: storedSnapshot } : {}) }) : undefined;
      const stored = await chrome.storage.session.get("hoppContextService");
      const connection = stored.hoppContextService as { url: string; token: string } | undefined;
      let extractor: ExtractionProvider | undefined;
      if (connection) {
        const connectedAccount = account?.accountId;
        extractor = async (items, options) => {
          if (!options) throw new Error("Extraction options are missing.");
          try {
            const latestAccount = await currentAccount();
            if (!latestAccount || latestAccount.accountId !== connectedAccount) throw Object.assign(new Error("Your account session expired. Sign in again."), { status: 401 });
            const result = await contextService(latestAccount.url, latestAccount.token).extract(items, options); extractor!.usage!.promptTokens += result.promptTokens; extractor!.usage!.completionTokens += result.completionTokens; return result.output;
          }
          catch (error) {
            const message = String(error);
            const match = message.match(/Context provider HTTP (\d+); retry after (\d+) ms/);
            if (match) { const status = Number(match[1]); throw Object.assign(new Error("Context provider request failed."), { status, retryable: status === 429 || status >= 500, retryAfterMs: Number(match[2]) }); }
            if (message.includes("Context service limit reached.")) throw Object.assign(new Error("Hopp's request limit was reached."), { status: 429, appQuota: true });
            if (message.includes("Context request is too large.")) throw Object.assign(new Error("Context request is too large."), { status: 413 });
            throw error;
          }
        };
        extractor.providerName = "Hopp context service";
        extractor.maxRequestBytes = GROQ_CONTEXT_MAX_REQUEST_BYTES;
        extractor.maxRequestTokens = GROQ_CONTEXT_SOURCE_TOKEN_ESTIMATE;
        extractor.usage = { promptTokens: 0, completionTokens: 0 };
      } else extractor = extractWithLocalModel;
      const result = await generateIntelligentHandoff({
        conversationId: conversation.id, messages: latestMessages, mode, tokenBudget: budget,
        ...(extractor ? { extract: extractor } : {}),
        captureMethod: latest.sessions.some((item) => item.conversationId === conversation.id && item.captureMethod === "live") ? "live" : "import",
      });
      const coverageNotice = latest.sessions.some((item) => item.conversationId === conversation.id && item.captureMethod === "live") ? "Live capture completeness is unverified: older messages or attachments may be missing." : "";
      const prompt = result.prompt;
      await updateDatabase((database) => database.transfers.push({
        id: makeId("transfer"), conversationId: conversation.id, destinationProvider: destination, ...(selectedSnapshot ? { contextSnapshotId: selectedSnapshot.id } : {}),
        handoffId: result.handoffId, handoffPrompt: prompt, transferMode: mode, createdAt: Date.now(),
      }), scope);
      if (((await currentAccount())?.accountId ?? "guest") !== scope) return;
      setPrepared({ key: previewKey, prompt, sourceCount: latestMessages.length });
      await refresh();
      const d = result.diagnostics;
      console.info("[Hopp context] diagnostics", d);
      setNotice(`Context prepared. ${d.partial ? `Some context could not be processed: ${d.reason ?? "review source"}.` : ""} ${d.fallback ? `Raw transcript fallback: ${d.reason}` : ""} ${d.successfulChunks}/${d.chunks} sections processed; ~${d.outputTokens} output tokens (estimate). ${d.overBudget ? "The transfer exceeds the selected budget." : ""} ${coverageNotice} Review before sending.`);
    } catch (error) { setNotice(error instanceof Error ? error.message : "Unable to generate handoff."); }
    finally { setBusy(false); }
  }

  async function copyPreview() {
    if (!preview) return;
    try {
      await navigator.clipboard.writeText(preview);
      setNotice("Context copied.");
    } catch {
      setNotice("Clipboard access was denied. Select and copy the preview manually.");
    }
  }

  async function copyAndOpen() {
    if (!preview || destination === "unknown") {
      setNotice("Generate and review a preview for the selected destination first.");
      return;
    }
    try {
      await navigator.clipboard.writeText(preview);
      await chrome.tabs.create({ url: destinationUrls[destination] });
      setNotice("Context copied. Paste and submit it manually in the newly opened destination tab.");
    } catch { setNotice("Could not copy or open the destination. You can copy the preview manually."); }
  }

  async function openAndFill() {
    if (!preview || destination === "unknown") return;
    try {
      const url = destinationUrls[destination];
      const origin = new URL(url).origin;
      const granted = await chrome.permissions.request({ origins: [`${origin}/*`] });
      if (!granted) { setNotice("Page access was not granted. Use Copy & open platform instead."); return; }
      await navigator.clipboard.writeText(preview);
      const result = await chrome.runtime.sendMessage({ kind: "hopp-open-draft", origin, url, prompt: preview }) as { ok: boolean; error?: string };
      if (!result.ok) throw new Error(result.error ?? "Unable to open destination.");
      setNotice("Opening the destination and attempting to fill its draft. Review and submit it yourself.");
    } catch (error) { setNotice(error instanceof Error ? error.message : "Could not open the destination. Copy the preview manually."); }
  }

  function exportConversation(format: "json" | "markdown") {
    if (!conversation || !state) return;
    const body = format === "json"
      ? JSON.stringify({ conversation, messages, sessions: state.sessions.filter((item) => item.conversationId === conversation.id) }, null, 2)
      : `# ${conversation.title}\n\n${messages.map((message) => `## ${message.role} · ${message.provider} · #${message.sequence}\n\n${message.content}`).join("\n\n")}`;
    const url = URL.createObjectURL(new Blob([body], { type: format === "json" ? "application/json" : "text/markdown" }));
    const anchor = document.createElement("a"); anchor.href = url; anchor.download = `hopp-conversation.${format === "json" ? "json" : "md"}`; anchor.click(); URL.revokeObjectURL(url);
  }

  async function removeMessage(message: UnifiedMessage) {
    if (!conversation || message.conversationId !== conversation.id || !window.confirm(`Remove message #${message.sequence} from “${conversation.title}”?`)) return;
    await updateDatabase((database) => {
      database.messages = database.messages.filter((item) => item.conversationId !== conversation.id || item.id !== message.id);
      const target = database.conversations.find((item) => item.id === conversation.id);
      if (target) { target.messageCount = database.messages.filter((item) => item.conversationId === target.id && !item.captureCopyOf).length; target.updatedAt = Date.now(); }
    }, scope);
    await refresh();
    setPrepared(null);
    setNotice("Message removed. Active capture may save it again; existing summaries and transfer history may still contain its text.");
  }

  async function removeConversation() {
    if (!state || !conversation || !window.confirm(`Delete “${conversation.title}” and its local history?`)) return;
    const id = conversation.id;
    if (capturing && id === openChatId) await toggleCapture();
    await updateDatabase((database) => { database.conversations = database.conversations.filter((item) => item.id !== id); database.messages = database.messages.filter((item) => item.conversationId !== id); database.sessions = database.sessions.filter((item) => item.conversationId !== id); database.snapshots = database.snapshots.filter((item) => item.conversationId !== id); database.transfers = database.transfers.filter((item) => item.conversationId !== id); }, scope);
    selectConversation(""); await refresh(); setNotice("Conversation and its local history deleted.");
  }

  if (!authLoaded) return <main className="popup"><p>Checking your account…</p></main>;
  if (!state) return <main className="popup"><p>Loading your conversations…</p></main>;
  return <main className="popup">
    <header><div><p className="eyebrow">YOUR AI CONVERSATIONS</p><h1>Hopp<span className="brand-dot">.</span></h1></div><button className="link" onClick={() => void (account ? signOut() : pendingAccount ? finishConnection() : openSignIn())}>{account ? "Disconnect" : pendingAccount ? "Connect account" : "Sign in / sign up"}</button></header>
    <p className="account-hint">{account ? "Signed in · your conversations can sync to the website." : "Your conversations stay on this device. Sign in to save them to the website."}</p>
    {account && (state.conversations.length
      ? <button className="secondary" disabled={busy} onClick={() => void (async () => { try { setBusy(true); await syncAccount(account); await refresh(); setNotice("Conversations saved to your account."); } catch { setNotice("Could not save to the website. Your conversations are still on this device."); } finally { setBusy(false); } })()}>Save to website</button>
      : <button className="secondary" disabled={busy} onClick={() => void loadSavedChats()}>Load saved chats from website</button>)}
    <p className="platform">Current platform: <strong>{providerLabels[platform]}</strong></p>
    <section><h2>Capture conversation</h2><p className="hint">Capture starts on the open conversation and stops automatically when it settles. Older unloaded messages or attachments may be missing.</p><button className="primary" onClick={() => void toggleCapture()}>{capturing ? "Cancel capture" : "Start capture"}</button></section>
    <label>Conversation<select value={conversationId} onChange={(event) => selectConversation(event.target.value)}><option value="">Select a conversation</option>{state.conversations.map((item) => <option key={item.id} value={item.id}>{item.title}</option>)}</select></label>
    {conversation && (
      <section className="chat-messages" key={conversationKey} aria-labelledby="chat-title">
        <h2 id="chat-title">{conversation.title}</h2>
        {repeated && <div className="notice"><p>{repeated.pairs.length} messages also appear together in “{repeated.original.title}”.</p><button type="button" className="secondary" disabled={busy} onClick={() => void separateRepeatedCapture()}>Separate repeated messages</button></div>}
        {setAsideCount > 0 && <div className="hint"><p>{setAsideCount} repeated messages set aside.</p><button type="button" className="secondary" disabled={busy} onClick={() => void separateRepeatedCapture(true)}>Restore set-aside messages</button></div>}
        {messages.length ? (
          <details>
            <summary>{isCapturedChat ? "Captured messages" : "Saved messages"} ({sourceMessages.length} of {messages.length} included)</summary>
            <p className="hint">{selectedIds ? "The handoff uses the checked messages from this chat." : "The handoff uses every message in this chat. Check a message to start a selection."}</p>
            {selectedIds && <button type="button" className="secondary" onClick={useAllMessages}>Use all messages</button>}
            <div className="history">
              {messages.map((message) => (
                <div key={message.id}>
                  <label className="source-option">
                    <input type="checkbox" checked={selectedIds?.has(message.id) ?? false} onChange={(event) => toggleMessage(message.id, event.target.checked)} />
                    Include message #{message.sequence}
                  </label>
                  <Message message={message} />
                  <button onClick={() => void removeMessage(message)}>Remove message</button>
                </div>
              ))}
            </div>
          </details>
        ) : <p className="hint">No messages saved in this chat yet.</p>}
        {isCapturedChat && <p className="hint">Older unloaded messages or attachments may be missing.</p>}
      </section>
    )}
    <details><summary>Import conversation</summary><p className="hint">Paste a supported JSON export or a transcript with <code>USER:</code> / <code>ASSISTANT:</code> labels.</p><textarea value={transcript} onChange={(event) => setTranscript(event.target.value)} placeholder={'USER: Explain cache invalidation\nASSISTANT: …'} /><button disabled={busy || !transcript.trim()} onClick={() => void importConversation()}>{busy ? "Importing…" : "Import as new conversation"}</button>{conversation && <button className="secondary" disabled={busy || !transcript.trim()} onClick={() => void importConversation(conversation.id)}>Append to {conversation.title}</button>}</details>
    <section><h2>Continue with</h2><div className="providers">{(["chatgpt", "claude", "gemini", "deepseek", "perplexity"] as Provider[]).filter((item) => item !== platform).map((item) => <button key={item} className={destination === item ? "selected" : ""} onClick={() => setDestination(item)}>{providerLabels[item]}</button>)}</div></section>
    <section><h2>Transfer mode</h2><div className="radios">{(["hybrid", "smart", "transcript"] as const).map((item) => <label key={item}><input type="radio" checked={mode === item} onChange={() => setMode(item)} /> {item === "hybrid" ? "Hybrid Context" : item === "smart" ? "Smart Context" : "Full Transcript"}</label>)}</div><label>Estimated token budget<select value={budget} onChange={(event) => setBudget(Number(event.target.value))}>{[4000, 8000, 16000, 32000, 64000].map((value) => <option key={value} value={value}>{value.toLocaleString()}</option>)}</select></label><p className="hint">Smart and Hybrid use an available on-device model, or send conversation text to Hopp's context service and its processing provider when signed in. If processing fails, the preview is labelled as a raw transcript.</p></section>

    <p className="hint">Common credential patterns are redacted automatically; review the preview for other sensitive information.</p><div className="actions"><button disabled={!conversation || !sourceMessages.length || busy} onClick={() => void makePreview()}>{busy ? "Preparing…" : "Generate & preview"}</button><button className="primary" disabled={!preview || busy} onClick={() => void openAndFill()}>Open & fill draft</button></div><button style={{ marginTop: 6 }} disabled={!preview} onClick={() => void copyAndOpen()}>Copy & open manually</button>
    {activePreview && conversation && (
      <section className="context-preview">
        <div className="context-preview-heading">
          <h2 id="context-preview-title">Context preview</h2>
          <button className="secondary" type="button" aria-label="Copy context" onClick={() => void copyPreview()}>Copy</button>
        </div>
        <p className="hint">{conversation.title} · {activePreview.sourceCount} source {activePreview.sourceCount === 1 ? "message" : "messages"}</p>
        <textarea aria-labelledby="context-preview-title" readOnly value={preview} />
        {destination !== "unknown" && attachmentSource && <button type="button" className="secondary" disabled={busy} onClick={() => void openFileReview(preview, destination, attachmentSource).catch(() => setNotice("Could not open the file review."))}>Include conversation files</button>}
      </section>
    )}
    <p role="status" className="notice">{notice}</p>
    {conversation && <><div className="actions"><button onClick={() => exportConversation("json")}>Export JSON</button><button onClick={() => exportConversation("markdown")}>Export Markdown</button></div><details><summary>Transfer history</summary>{state.transfers.filter((item) => item.conversationId === conversation.id).map((item) => <p key={item.id} className="hint">{providerLabels[item.destinationProvider]} · {item.transferMode} · {new Date(item.createdAt).toLocaleString()}</p>)}</details><button onClick={() => void removeConversation()}>Delete conversation</button></>}

  </main>;
}

createRoot(document.getElementById("root")!).render(<React.StrictMode><App /></React.StrictMode>);
