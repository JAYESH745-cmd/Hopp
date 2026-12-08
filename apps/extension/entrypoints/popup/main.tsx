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
import type { Conversation, LocalDatabase, Provider, ProviderSession, UnifiedMessage } from "@contextbridge/shared-types";
import { Message } from "../../components/Message";
import { destinationUrls, providerLabels } from "../../providers/destinations";
import { copyGuestConversations, localRepository, makeId, updateDatabase } from "../../storage/database";
import { syncAccount } from "../../storage/sync";
import { startProviderCapture } from "../../providers/capture-chatgpt";
import { contextService, convexTransport } from "@contextbridge/sync";
import { currentAccount, disconnectWebsiteAccount, parseAccount, type HoppAccount } from "../../storage/auth";
import "./style.css";

async function recentConversationKey(accountId: string, sourceUrl: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(`${accountId}\n${sourceUrl}`));
  const suffix = Array.from(new Uint8Array(digest)).map((byte) => byte.toString(16).padStart(2, "0")).join("");
  return `hoppRecentConversation:${suffix}`;
}

function App() {
  const [vault, setVault] = useState<{ scope: string; state: LocalDatabase } | null>(null);
  const [activeUrl, setActiveUrl] = useState<string | undefined>();
  const [account, setAccount] = useState<HoppAccount | null>(null);
  const [pendingAccount, setPendingAccount] = useState<HoppAccount | null>(null);
  const [authLoaded, setAuthLoaded] = useState(false);
  const [conversationId, setConversationId] = useState("");
  const [selection, setSelection] = useState<{ conversationKey: string; ids: Set<string> } | null>(null);
  const [transcript, setTranscript] = useState("");
  const [mode, setMode] = useState<"smart" | "hybrid" | "transcript">("hybrid");
  const [destination, setDestination] = useState<Provider>("claude");
  const [prepared, setPrepared] = useState<{ key: string; prompt: string; sourceCount: number } | null>(null);
  const [budget, setBudget] = useState(8000);
  const [notice, setNotice] = useState("Messages stay on this device until you generate context, sync, or transfer them.");
  const [busy, setBusy] = useState(false);
  const [activeTabId, setActiveTabId] = useState<number | undefined>();
  const [capturing, setCapturing] = useState(false);

  const scope = account?.accountId ?? "guest";
  const state = vault?.scope === scope ? vault.state : null;
  const messages = useMemo(() => state?.messages.filter((message) => message.conversationId === conversationId).sort((a, b) => a.sequence - b.sequence) ?? [], [state, conversationId]);
  const conversationKey = JSON.stringify([scope, conversationId]);
  const selectedIds = selection?.conversationKey === conversationKey ? selection.ids : null;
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
        const pending = (await chrome.storage.session.get("hoppPendingAccount")).hoppPendingAccount as HoppAccount | undefined;
        if (pending && pending.expiresAt > Date.now()) setPendingAccount(pending);
        else if ((await chrome.storage.local.get("hoppRememberWebsiteSignIn")).hoppRememberWebsiteSignIn) void openSignIn(true);
      }
    });
    void chrome.storage.session.get("hoppDraftStatus").then((result) => { if (typeof result.hoppDraftStatus === "string") setNotice(result.hoppDraftStatus); });
    void chrome.tabs.query({ active: true, currentWindow: true }).then(async (tabs) => {
      const tab = tabs[0]; setActiveUrl(tab?.url); setActiveTabId(tab?.id);
      if (tab?.id) {
        const key = `hoppCapture:${tab.id}`;
        const stored = await chrome.storage.session.get([key, `${key}:status`, `${key}:last`]);
        const config = stored[key] as { conversationId?: string; accountId?: string } | undefined;
        const last = stored[`${key}:last`] as { conversationId?: string; accountId?: string } | undefined;
        const signedIn = await currentAccount();
        const scope = signedIn?.accountId ?? "guest";
        const source = tab.url ? new URL(tab.url) : null;
        const pointerUrl = source ? `${source.origin}${source.pathname}` : "";
        const pointerKey = pointerUrl ? await recentConversationKey(scope, pointerUrl) : "";
        const pointerState = pointerKey ? await chrome.storage.local.get(pointerKey) : {};
        const pointer = pointerKey ? pointerState[pointerKey] as { accountId?: string; conversationId?: string } | undefined : undefined;
        setCapturing(Boolean(config && config.accountId === scope));
        const selected = config?.accountId === scope ? config?.conversationId : last?.accountId === scope ? last?.conversationId : pointer?.accountId === scope ? pointer.conversationId : undefined;
        if (selected) setConversationId(selected);
        if (typeof stored[`${key}:status`] === "string") setNotice(stored[`${key}:status`] as string);
        else if ((await chrome.storage.local.get("hoppRememberWebsiteSignIn")).hoppRememberWebsiteSignIn && !signedIn) setNotice("Reconnect your Hopp website sign-in to restore conversations saved to your account. Device-only captures remain available here.");
      }
    }).catch(() => undefined);
  }, []);
  useEffect(() => {
    const listener = (changes: Record<string, chrome.storage.StorageChange>, area: string) => {
      if (area !== "session") return;
      if (changes.hoppAccount) void currentAccount().then(async (found) => {
        const previous = changes.hoppAccount?.oldValue as HoppAccount | undefined;
        if (previous?.accountId !== found?.accountId) {
          setConversationId(""); setCapturing(false); setPrepared(null);
          if (!found) setNotice("Signed out. Sign in on the Hopp website to see your account conversations.");
        }
        setAccount(found);
        await refresh();
        if (found && activeUrl) {
          try {
            const source = new URL(activeUrl);
            const key = await recentConversationKey(found.accountId, `${source.origin}${source.pathname}`);
            const saved = await chrome.storage.local.get(key);
            const pointer = saved[key] as { accountId?: string; conversationId?: string } | undefined;
            if (pointer?.accountId === found.accountId && pointer.conversationId) setConversationId(pointer.conversationId);
          } catch { /* The active tab may not be a web conversation. */ }
        }
      });
      if (changes.hoppPendingAccount) setPendingAccount((changes.hoppPendingAccount.newValue as HoppAccount | undefined) ?? null);
      if (!activeTabId) return;
      if (changes[`hoppCapture:${activeTabId}`]) setCapturing(Boolean(changes[`hoppCapture:${activeTabId}`]?.newValue));
      const status = changes[`hoppCapture:${activeTabId}:status`]?.newValue;
      if (typeof status === "string") { setNotice(status); void refresh(); }
    };
    chrome.storage.onChanged.addListener(listener);
    return () => chrome.storage.onChanged.removeListener(listener);
  }, [activeTabId, activeUrl]);
  useEffect(() => { setPrepared(null); }, [previewKey]);
  useEffect(() => {
    if (!account) return;
    const timer = setTimeout(() => { void openSignIn(true); }, Math.max(1000, account.expiresAt - Date.now() - 15000));
    const expiry = setTimeout(() => {
      void currentAccount().then(async (found) => {
        if (found) return;
        setAccount(null); setConversationId(""); setCapturing(false); setPrepared(null);
        await refresh();
      });
    }, Math.max(0, account.expiresAt - Date.now()));
    return () => { clearTimeout(timer); clearTimeout(expiry); };
  }, [account]);

  const platform = identifyProvider(activeUrl);
  const conversation = state?.conversations.find((item) => item.id === conversationId);
  const snapshot = state?.snapshots.filter((item) => item.conversationId === conversationId).at(-1);

  function toggleMessage(id: string, checked: boolean) {
    setSelection((previous) => {
      const ids = new Set(previous?.conversationKey === conversationKey ? previous.ids : []);
      if (checked) ids.add(id);
      else ids.delete(id);
      return { conversationKey, ids };
    });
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
    setAccount(null); setConversationId(""); setCapturing(false); setPrepared(null); await refresh();
    setNotice("Account disconnected. To end your Clerk session, sign out on the Hopp website.");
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
      const latest = (await chrome.storage.session.get("hoppPendingAccount")).hoppPendingAccount as HoppAccount | undefined;
      if (latest?.token !== candidate.token) throw new Error("The pending sign-in changed.");
      await chrome.storage.session.set({ hoppAccount: candidate, hoppContextService: { url: candidate.url, token: candidate.token } });
      await chrome.storage.session.remove("hoppPendingAccount");
      await chrome.storage.local.set({ hoppRememberWebsiteSignIn: true });
      setAccount(candidate); setPendingAccount(null);
      try { await syncAccount(candidate); setNotice("Signed in. Conversations saved to your account."); }
      catch { setNotice("Signed in, but website sync failed. Your conversations remain on this device; try Save to website."); }
      await refresh();
    } catch { setNotice("Could not connect your account. Sign in on the website and try again."); }
  }

  async function toggleCapture() {
    if (!activeTabId || !activeUrl) { setNotice("Open a supported conversation and reopen Hopp."); return; }
    const key = `hoppCapture:${activeTabId}`;
    if (capturing) {
      await chrome.storage.session.remove([key, `${key}:status`]);
      await chrome.tabs.sendMessage(activeTabId, { kind: "hopp-stop-capture" }).catch(() => undefined);
      setCapturing(false); setNotice("Capture stopped for this tab."); return;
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
    const signedIn = account;
    try {
      const granted = await chrome.permissions.request({ origins: [`${source.origin}/*`] });
      if (!granted) { setNotice("Capture access was not granted."); return; }
      let id = makeId("conv");
      let sessionId = makeId("session");
      const sourceUrl = `${source.origin}${source.pathname}`;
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
      }, signedIn?.accountId ?? "guest");
      await chrome.storage.session.set({ [key]: { conversationId: id, sessionId, url: sourceUrl, provider: adapter.provider, accountId: signedIn?.accountId ?? "guest" } });
      const results = await chrome.scripting.executeScript({ target: { tabId: activeTabId }, func: startProviderCapture, args: [adapter.provider] });
      setConversationId(id); setCapturing(true); await refresh();
      setNotice(results[0]?.result ?? "Capture started, but no result was returned. Verify saved messages before generating a handoff.");
    } catch (error) { await chrome.storage.session.remove(key); setNotice(error instanceof Error ? error.message : "Could not start capture."); }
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
        target.messageCount = current.length + merged.added.length;
        target.nextSequence = Math.max(target.nextSequence, (merged.added.at(-1)?.sequence ?? 0) + 1);
        target.activeProvider = parsed.provider; target.updatedAt = Date.now();
        const previous = database.snapshots.filter((item) => item.conversationId === target!.id).at(-1);
        database.snapshots.push(createDeterministicSnapshot({ conversationId: target.id, messages: [...current, ...merged.added], ...(previous ? { previous } : {}) }));
        result = { id: target.id, added: merged.added.length, skipped: merged.skipped.length };
      }, scope);
      if (!result) throw new Error("Import failed.");
      setConversationId(result.id);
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
      const latestMessages = latest.messages.filter((item) => item.conversationId === conversation.id && sourceIds.has(item.id)).sort((a, b) => a.sequence - b.sequence);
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
    if (!conversation || !window.confirm(`Remove message #${message.sequence} from this device?`)) return;
    await updateDatabase((database) => {
      database.messages = database.messages.filter((item) => item.id !== message.id);
      const target = database.conversations.find((item) => item.id === conversation.id);
      if (target) { target.messageCount = database.messages.filter((item) => item.conversationId === target.id).length; target.updatedAt = Date.now(); }
    });
    await refresh();
    setPrepared(null);
    setNotice("Message removed. Active capture may save it again; existing summaries and transfer history may still contain its text.");
  }

  async function removeConversation() {
    if (!state || !conversation || !window.confirm(`Delete “${conversation.title}” and its local history?`)) return;
    const id = conversation.id;
    if (capturing) await toggleCapture();
    await updateDatabase((database) => { database.conversations = database.conversations.filter((item) => item.id !== id); database.messages = database.messages.filter((item) => item.conversationId !== id); database.sessions = database.sessions.filter((item) => item.conversationId !== id); database.snapshots = database.snapshots.filter((item) => item.conversationId !== id); database.transfers = database.transfers.filter((item) => item.conversationId !== id); });
    setConversationId(""); await refresh(); setNotice("Conversation and its local history deleted.");
  }

  if (!authLoaded) return <main className="popup"><p>Checking your account…</p></main>;
  if (!state) return <main className="popup"><p>Loading your conversations…</p></main>;
  return <main className="popup">
    <header><div><p className="eyebrow">YOUR AI CONVERSATIONS</p><h1>Hopp<span className="brand-dot">.</span></h1></div><button className="link" onClick={() => void (account ? signOut() : pendingAccount ? finishConnection() : openSignIn())}>{account ? "Disconnect" : pendingAccount ? "Connect account" : "Sign in / sign up"}</button></header>
    <p className="account-hint">{account ? "Signed in · your conversations can sync to the website." : "Your conversations stay on this device. Sign in to save them to the website."}</p>
    {account && <button className="secondary" onClick={() => void (async () => { try { setBusy(true); await syncAccount(account); await refresh(); setNotice("Conversations saved to your account."); } catch { setNotice("Could not save to the website. Your conversations are still on this device."); } finally { setBusy(false); } })()}>Save to website</button>}
    <p className="platform">Current platform: <strong>{providerLabels[platform]}</strong></p>
    <label>Conversation<select value={conversationId} onChange={(event) => setConversationId(event.target.value)}><option value="">Select a conversation</option>{state.conversations.map((item) => <option key={item.id} value={item.id}>{item.title}</option>)}</select></label>
    <div className="metrics"><span>Saved messages <b>{messages.length}</b></span><span>Context <b>~{snapshot?.estimatedTokens.toLocaleString() ?? 0}</b></span></div>
    {conversation && state.sessions.some((item) => item.conversationId === conversation.id && item.captureMethod === "live") && <p className="notice">Live capture completeness is unverified. Compare with the source and import missing content before transferring.</p>}
    <section><h2>Capture conversation</h2><p className="hint">Capture starts on the open conversation and stops automatically when it settles. Older unloaded messages or attachments may be missing.</p><button className="primary" onClick={() => void toggleCapture()}>{capturing ? "Cancel capture" : "Start capture"}</button></section>
    <details><summary>Import conversation</summary><p className="hint">Paste a supported JSON export or a transcript with <code>USER:</code> / <code>ASSISTANT:</code> labels.</p><textarea value={transcript} onChange={(event) => setTranscript(event.target.value)} placeholder={'USER: Explain cache invalidation\nASSISTANT: …'} /><button disabled={busy || !transcript.trim()} onClick={() => void importConversation()}>{busy ? "Importing…" : "Import as new conversation"}</button>{conversation && <button className="secondary" disabled={busy || !transcript.trim()} onClick={() => void importConversation(conversation.id)}>Append to {conversation.title}</button>}</details>
    <section><h2>Continue with</h2><div className="providers">{(["chatgpt", "claude", "gemini", "deepseek", "perplexity"] as Provider[]).filter((item) => item !== platform).map((item) => <button key={item} className={destination === item ? "selected" : ""} onClick={() => setDestination(item)}>{providerLabels[item]}</button>)}</div></section>
    <section><h2>Transfer mode</h2><div className="radios">{(["hybrid", "smart", "transcript"] as const).map((item) => <label key={item}><input type="radio" checked={mode === item} onChange={() => setMode(item)} /> {item === "hybrid" ? "Hybrid Context" : item === "smart" ? "Smart Context" : "Full Transcript"}</label>)}</div><label>Estimated token budget<select value={budget} onChange={(event) => setBudget(Number(event.target.value))}>{[4000, 8000, 16000, 32000, 64000].map((value) => <option key={value} value={value}>{value.toLocaleString()}</option>)}</select></label><p className="hint">Smart and Hybrid use an available on-device model, or send conversation text to Hopp's context service and its processing provider when signed in. If processing fails, the preview is labelled as a raw transcript.</p></section>

    {messages.length > 0 && (
      <details key={conversationKey}>
        <summary>Choose source messages ({sourceMessages.length} of {messages.length})</summary>
        <p className="hint">{selectedIds ? "The handoff uses only the checked messages." : "All messages are in scope. Check a message to use only that message, then check any others you want to include."}</p>
        {selectedIds && <button type="button" className="secondary" onClick={() => setSelection(null)}>Use all messages</button>}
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
    )}
    <p className="hint">Common credential patterns are redacted automatically; review the preview for other sensitive information.</p><div className="actions"><button disabled={!conversation || !sourceMessages.length || busy} onClick={() => void makePreview()}>{busy ? "Preparing…" : "Generate & preview"}</button><button className="primary" disabled={!preview || busy} onClick={() => void openAndFill()}>Open & fill draft</button></div><button style={{ marginTop: 6 }} disabled={!preview} onClick={() => void copyAndOpen()}>Copy & open manually</button>
    {activePreview && conversation && (
      <section className="context-preview">
        <div className="context-preview-heading">
          <h2 id="context-preview-title">Context preview</h2>
          <button className="secondary" type="button" aria-label="Copy context" onClick={() => void copyPreview()}>Copy</button>
        </div>
        <p className="hint">{conversation.title} · {activePreview.sourceCount} source {activePreview.sourceCount === 1 ? "message" : "messages"}</p>
        <textarea aria-labelledby="context-preview-title" readOnly value={preview} />
      </section>
    )}
    <p role="status" className="notice">{notice}</p>
    {conversation && <><div className="actions"><button onClick={() => exportConversation("json")}>Export JSON</button><button onClick={() => exportConversation("markdown")}>Export Markdown</button></div><details><summary>Transfer history</summary>{state.transfers.filter((item) => item.conversationId === conversation.id).map((item) => <p key={item.id} className="hint">{providerLabels[item.destinationProvider]} · {item.transferMode} · {new Date(item.createdAt).toLocaleString()}</p>)}</details><button onClick={() => void removeConversation()}>Delete conversation</button></>}

  </main>;
}

createRoot(document.getElementById("root")!).render(<React.StrictMode><App /></React.StrictMode>);
