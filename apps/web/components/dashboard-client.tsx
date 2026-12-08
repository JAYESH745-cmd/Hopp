"use client";

import Link from "next/link";
import { useAuth } from "@clerk/nextjs";
import { useEffect, useMemo, useState } from "react";
import { createDeterministicSnapshot, estimateMessagesTokens, generateIntelligentHandoff, extractWithLocalModel } from "@contextbridge/context-engine";
import type { Conversation, LocalDatabase, Provider, UnifiedMessage, } from "@contextbridge/shared-types";
import { download, loadState, localId, saveState } from "../lib/local-store";
import { CloudSync } from "./cloud-sync";
import { convexTransport, parseVault } from "@contextbridge/sync";

type View = "overview" | "workspaces" | "conversations" | "settings" | "detail";
const providers: Provider[] = ["chatgpt", "claude", "gemini", "deepseek", "perplexity", "unknown"];

function labelProvider(provider: Provider) { return provider === "chatgpt" ? "ChatGPT" : provider[0]!.toUpperCase() + provider.slice(1); }
function isoTime(timestamp: number) { return timestamp ? new Date(timestamp).toLocaleString() : "Timestamp not supplied"; }

export function DashboardClient(props: { view: View; conversationId?: string }) {
  if (!process.env.NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY) return <Empty title="Sign-in is not configured" text="Configure the account service to view saved conversations." />;
  return <SignedInDashboard {...props} />;
}

function SignedInDashboard(props: { view: View; conversationId?: string }) {
  const { isLoaded, isSignedIn, userId, sessionId, getToken } = useAuth();
  if (!isLoaded) return <div className="empty">Checking your account…</div>;
  if (!isSignedIn || !userId) return <div className="empty"><h2>Sign in to see your conversations</h2><Link href="/sign-in">Sign in on the Hopp website</Link></div>;
  return <DashboardContent key={`${sessionId ?? userId}:${props.conversationId ?? props.view}`} {...props} userId={userId} getToken={getToken} />;
}

function DashboardContent({ view, conversationId, userId, getToken }: { view: View; conversationId?: string; userId: string; getToken: ReturnType<typeof useAuth>["getToken"] }) {
  const [state, setState] = useState<LocalDatabase | null>(null);
  const [notice, setNotice] = useState("");
  const [query, setQuery] = useState("");
  const [provider, setProvider] = useState<Provider | "all">("all");
  const [selection, setSelection] = useState<Set<string> | null>(null);
  const [prepared, setPrepared] = useState<{ key: string; prompt: string } | null>(null);
  const [generating, setGenerating] = useState(false);
  const [mode, setMode] = useState<"smart" | "hybrid" | "transcript">("hybrid");
  const [budget, setBudget] = useState(8000);
  const [summaryText, setSummaryText] = useState("");

  useEffect(() => {
    let live = true;
    const initial = loadState(userId);
    setState(initial);
    void (async () => {
      try {
        const url = process.env.NEXT_PUBLIC_CONVEX_URL;
        if (!url) return;
        const token = await getToken({ template: "convex" });
        if (!token) throw new Error("Your sign-in expired. Please sign in again.");
        const remote = await convexTransport(url, token).read();
        if (remote.payload && live && JSON.stringify(loadState(userId)) === JSON.stringify(initial)) {
          const saved = parseVault(remote.payload); saveState(saved, userId); setState(saved);
        }
      } catch { if (live) setNotice("Could not load saved conversations. Your local account data is unchanged."); }
    })();
    return () => { live = false; };
  }, [userId, getToken]);
  const commit = (next: LocalDatabase) => { setState(next); saveState(next, userId); };
  const conversations = state?.conversations ?? [];
  const target = conversations.find((item) => item.id === conversationId);
  const messages = useMemo(() => state?.messages.filter((item) => item.conversationId === conversationId && !item.captureCopyOf).sort((a, b) => a.sequence - b.sequence) ?? [], [state, conversationId]);
  const sourceMessages = selection ? messages.filter((message) => selection.has(message.id)) : messages;
  const previewKey = JSON.stringify([mode, budget, sourceMessages.map(({ id, contentHash }) => [id, contentHash])]);
  const handoff = prepared?.key === previewKey ? prepared.prompt : "";
  const snapshot = useMemo(() => state?.snapshots.filter((item) => item.conversationId === conversationId).at(-1), [state, conversationId]);

  useEffect(() => { setSummaryText(snapshot?.summary ?? ""); }, [snapshot?.id, snapshot?.summary]);

  function toggleMessage(id: string, checked: boolean) {
    setSelection((previous) => {
      const next = new Set(previous);
      if (checked) next.add(id);
      else next.delete(id);
      return next;
    });
    setPrepared(null);
  }

  function updateConversation(patch: Partial<Conversation>) {
    if (!state || !target) return;
    commit({ ...state, conversations: state.conversations.map((item) => item.id === target.id ? { ...item, ...patch, updatedAt: Date.now() } : item) });
  }

  function removeConversation() {
    if (!state || !target || !window.confirm(`Delete “${target.title}” and its local messages?`)) return;
    commit({ ...state, conversations: state.conversations.filter((item) => item.id !== target.id), messages: state.messages.filter((item) => item.conversationId !== target.id), sessions: state.sessions.filter((item) => item.conversationId !== target.id), snapshots: state.snapshots.filter((item) => item.conversationId !== target.id), transfers: state.transfers.filter((item) => item.conversationId !== target.id) });
    window.location.assign("/dashboard/conversations");
  }

  function deleteMessage(id: string) {
    if (!state || !target) return;
    const remaining = state.messages.filter((item) => item.id !== id);
    const count = remaining.filter((item) => item.conversationId === target.id && !item.captureCopyOf).length;
    commit({ ...state, messages: remaining, conversations: state.conversations.map((item) => item.id === target.id ? { ...item, messageCount: count, updatedAt: Date.now() } : item) });
  }

  function togglePin(id: string) {
    if (!state) return;
    commit({ ...state, messages: state.messages.map((item) => item.id === id ? { ...item, pinned: !item.pinned } : item) });
  }

  function saveSummary() {
    if (!state || !target) return;
    const next = { id: localId("snapshot"), conversationId: target.id, version: (snapshot?.version ?? 0) + 1, coveredThroughSequence: messages.at(-1)?.sequence ?? 0, summary: summaryText, keyFacts: snapshot?.keyFacts ?? [], decisions: snapshot?.decisions ?? [], constraints: snapshot?.constraints ?? [], unresolvedQuestions: snapshot?.unresolvedQuestions ?? [], currentObjective: snapshot?.currentObjective ?? "", estimatedTokens: snapshot?.estimatedTokens ?? 0, createdAt: Date.now(), manuallyEdited: true };
    commit({ ...state, snapshots: [...state.snapshots, next] }); setNotice("Manual context summary saved.");
  }

  async function generateContext() {
    if (!state || !target || !sourceMessages.length || generating) return;
    setPrepared(null);
    setGenerating(true);
    try {
    const result = await generateIntelligentHandoff({ conversationId: target.id, messages: sourceMessages, mode, tokenBudget: budget, extract: extractWithLocalModel, captureMethod: state.sessions.some((item) => item.conversationId === target.id && item.captureMethod === "live") ? "live" : "import" });
    const latest = loadState(userId);
    if (!latest.conversations.some((item) => item.id === target.id)) return;
    const currentSnapshot = selection === null ? latest.snapshots.filter((item) => item.conversationId === target.id).at(-1)
      ?? createDeterministicSnapshot({ conversationId: target.id, messages: sourceMessages }) : undefined;
    const transfer = { id: localId("transfer"), conversationId: target.id, destinationProvider: "unknown" as Provider, ...(currentSnapshot ? { contextSnapshotId: currentSnapshot.id } : {}), handoffId: result.handoffId, handoffPrompt: result.prompt, transferMode: mode, createdAt: Date.now() };
    const snapshots = currentSnapshot && !latest.snapshots.some((item) => item.id === currentSnapshot.id) ? [...latest.snapshots, currentSnapshot] : latest.snapshots;
    commit({ ...latest, snapshots, transfers: [...latest.transfers, transfer] });
    setPrepared({ key: previewKey, prompt: result.prompt });
    const d = result.diagnostics; console.info("[Hopp context] diagnostics", d);
    setNotice(`Mode: ${d.mode}; stages: ${d.stages.join(", ")}; model: ${d.llm}; validation: ${d.validation}; fallback: ${d.fallback ? `raw transcript — ${d.reason}` : "no"}; input ~${d.inputTokens}, output ~${d.outputTokens} tokens (estimates). ${d.overBudget ? "Warning: the raw transfer exceeds the selected budget." : ""} Review before copying.`);
    } catch (error) { setNotice(error instanceof Error ? error.message : "Unable to generate context."); }
    finally { setGenerating(false); }
  }

  function copyContext() {
    if (!handoff) return;
    void navigator.clipboard.writeText(handoff).then(() => setNotice("Context copied. Paste it manually in the AI platform you choose."), () => setNotice("Clipboard access was denied; select and copy the preview manually."));
  }

  if (!state) return <div className="empty">Loading local dashboard…</div>;
  if (view === "overview") return <Overview state={state} />;
  if (view === "workspaces") return <Empty title="Conversations" text="Open Conversations to see your saved chats." />;
  if (view === "settings") return <section><Header title="Settings" description="Control where Hopp keeps your conversations." /><CloudSync /><article className="card" style={{ marginTop: 12 }}><h3>Export all local data</h3><p>Download a portable JSON copy. This does not send data anywhere.</p><button className="button small" style={{ marginTop: 12 }} onClick={() => download("hopp-export.json", JSON.stringify(state, null, 2), "application/json")}>Export JSON</button></article>{notice && <p className="notice">{notice}</p>}</section>;
  if (view === "conversations") {
    const filtered = conversations.filter((item) => (provider === "all" || item.activeProvider === provider) && item.title.toLowerCase().includes(query.toLowerCase()));
    return <section><Header title="Conversations" description="Search and filter your saved cross-platform history." /><div className="toolbar"><label className="field"><span>Search</span><input value={query} onChange={(event) => setQuery(event.target.value)} placeholder="Search title" /></label><label className="field"><span>Provider</span><select value={provider} onChange={(event) => setProvider(event.target.value as Provider | "all")}><option value="all">All providers</option>{providers.map((item) => <option key={item} value={item}>{labelProvider(item)}</option>)}</select></label></div>{filtered.length ? filtered.map((item) => <ConversationRow key={item.id} conversation={item} />) : <Empty title="No matching conversations" text="Capture a conversation in the extension to save it to your account." />}{notice && <p className="notice">{notice}</p>}</section>;
  }
  if (!target) return <Empty title="Conversation not found" text="It may have been deleted or is not stored in this browser." />;
  return <section><div className="page-heading"><div><p className="eyebrow">UNIFIED CONVERSATION</p><h1>{target.title}</h1><p>{messages.length} messages · {estimateMessagesTokens(messages).toLocaleString()} estimated tokens</p></div><div className="toolbar"><button className="button small" onClick={() => updateConversation({ title: window.prompt("Conversation title", target.title)?.trim() || target.title })}>Rename</button><button className="button danger small" onClick={removeConversation}>Delete</button></div></div><div className="detail-layout"><aside className="detail-pane"><h2>Navigation</h2><p className="notice">{state.sessions.filter((item) => item.conversationId === target.id).length} provider sessions</p><Link className="button small" href="/dashboard/conversations">All conversations</Link><h2 style={{ marginTop: 18 }}>Sessions</h2>{state.sessions.filter((item) => item.conversationId === target.id).map((item) => <p key={item.id} className="pill" style={{ display: "inline-block", margin: "0 4px 5px 0" }}>{labelProvider(item.provider)}</p>)}</aside><main className="detail-pane"><h2>Unified conversation history</h2>
      {messages.length > 0 && <div className="toolbar">
        <p className="hint">{sourceMessages.length} of {messages.length} source messages. {selection ? "The handoff uses only the checked messages." : "Check a message to start a selection."}</p>
        {selection && <button className="button small" onClick={() => { setSelection(null); setPrepared(null); }}>Use all messages</button>}
      </div>}
      {messages.length ? messages.map((message) => <article className="message" key={message.id}><div className="message-head"><span>{message.role} · {labelProvider(message.provider)} · #{message.sequence}</span><span>{isoTime(message.createdAt)}</span></div><label className="source-option">
        <input type="checkbox" checked={selection?.has(message.id) ?? false} onChange={(event) => toggleMessage(message.id, event.target.checked)} />
        Include message #{message.sequence}
      </label><pre>{message.content}</pre><div className="toolbar" style={{ marginTop: 7 }}><button className="button small" onClick={() => togglePin(message.id)}>{message.pinned ? "Unpin" : "Pin"}</button><button className="button small" onClick={() => deleteMessage(message.id)}>Remove</button></div></article>) : <Empty title="No messages in this local view" text="Import the conversation through Hopp's extension, or refresh your account data." />}</main><aside className="detail-pane"><h2>Persistent context</h2><label className="field"><span>Manual summary (stored separately; not verified for handoffs)</span><textarea value={summaryText} onChange={(event) => setSummaryText(event.target.value)} placeholder="Write a concise, user-maintained summary." /></label><button className="button small" onClick={saveSummary}>Save summary</button><h2 style={{ marginTop: 18 }}>Transfer options</h2><label className="field"><span>Mode</span><select value={mode} onChange={(event) => setMode(event.target.value as "smart" | "hybrid" | "transcript")}><option value="hybrid">Hybrid Context</option><option value="smart">Smart Context</option><option value="transcript">Full Transcript</option></select></label><label className="field"><span>Transfer budget (estimate)</span><select value={budget} onChange={(event) => setBudget(Number(event.target.value))}>{[4000, 8000, 16000, 32000, 64000].map((item) => <option key={item} value={item}>{item.toLocaleString()} tokens</option>)}</select></label><button className="button primary" disabled={generating || !sourceMessages.length} onClick={() => void generateContext()}>{generating ? "Preparing…" : "Generate handoff"}</button>{handoff && <><label className="field" style={{ marginTop: 10 }}><span>Preview before transferring</span><textarea readOnly value={handoff} /></label><button className="button small" onClick={copyContext}>Copy context</button></>}<h2 style={{ marginTop: 18 }}>Transfer history</h2>{state.transfers.filter((item) => item.conversationId === target.id).slice(-4).reverse().map((item) => <p key={item.id} className="notice">{item.transferMode} · {isoTime(item.createdAt)}</p>)}</aside></div>{notice && <p className="notice">{notice}</p>}</section>;
}

function Header({ title, description }: { title: string; description: string }) { return <div className="page-heading"><div><h1>{title}</h1><p>{description}</p></div></div>; }
function Empty({ title, text }: { title: string; text: string }) { return <div className="empty"><h2>{title}</h2><p>{text}</p></div>; }
function ConversationRow({ conversation }: { conversation: Conversation }) { return <Link href={`/dashboard/conversations/${conversation.id}`} className="conversation-row"><div><h3>{conversation.title}</h3><p>{conversation.messageCount} messages · updated {isoTime(conversation.updatedAt)}</p></div><span className="pill">{labelProvider(conversation.activeProvider)}</span></Link>; }
function Overview({ state }: { state: LocalDatabase }) { const messages = state.messages.filter((message) => !message.captureCopyOf); const tokenEstimate = estimateMessagesTokens(messages); return <section><Header title="Welcome back" description="Your saved conversation memory at a glance." /><div className="stats"><div className="stat"><small>Stored messages</small><strong>{messages.length}</strong></div><div className="stat"><small>Conversations</small><strong>{state.conversations.length}</strong></div><div className="stat"><small>Completed transfers</small><strong>{state.transfers.length}</strong></div></div><article className="card"><h3>Estimated stored context</h3><p>About {tokenEstimate.toLocaleString()} tokens across your browser-local messages. This is only an approximation, not a provider limit.</p></article><div style={{ marginTop: 14 }}>{state.conversations.length ? state.conversations.slice(0, 5).map((item) => <ConversationRow key={item.id} conversation={item} />) : <Empty title="Start in the extension" text="Install Hopp, paste a transcript, then generate a handoff to continue on another platform." />}</div></section>; }
