import { useEffect, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import { destinationUrls, providerLabels } from "../../providers/destinations";
import { insertDraft } from "../../providers/insert-draft";
import { chatAttachments, chatGptFileSource, maxHandoffFileBytes, type SourceAttachment } from "../../providers/source-attachments";
import { takeFileHandoff, type FileHandoff } from "../../storage/file-handoff";
import "../popup/style.css";
import "./style.css";

async function waitForPage(tabId: number): Promise<void> {
  const deadline = Date.now() + 30_000;
  while (Date.now() < deadline) {
    const tab = await chrome.tabs.get(tabId);
    if (tab.status === "complete" && tab.url && tab.url !== "about:blank") return;
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  throw new Error("The page took too long to open. Check that you’re signed in to the platform and try again.");
}

function FileReview({ handoff }: { handoff: FileHandoff }) {
  const [attachments, setAttachments] = useState<SourceAttachment[]>([]);
  const [selected, setSelected] = useState<Set<string>>(() => new Set());
  const [notice, setNotice] = useState("");
  const [busy, setBusy] = useState(false);
  const [attempted, setAttempted] = useState(false);
  const [destinationTabId, setDestinationTabId] = useState<number>();
  const [canOpenSource, setCanOpenSource] = useState(false);
  const sourceTab = useRef<number>(undefined);
  const sourceDocument = useRef<string>(undefined);
  const transferring = useRef(false);
  const url = new URL(destinationUrls[handoff.destination]);
  const destination = providerLabels[handoff.destination];

  useEffect(() => {
    const closeReader = () => {
      const tabId = sourceTab.current;
      if (tabId === undefined) return;
      void chrome.tabs.get(tabId).then((tab) => {
        if (!tab.active && chatGptFileSource(tab.url) === handoff.sourceUrl) return chrome.tabs.remove(tabId);
      }).catch(() => undefined);
    };
    window.addEventListener("pagehide", closeReader);
    return () => window.removeEventListener("pagehide", closeReader);
  }, [handoff.sourceUrl]);

  async function findFiles() {
    if (transferring.current || attempted) return;
    transferring.current = true;
    setBusy(true);
    setNotice("Looking for files in the source chat…");
    setAttachments([]);
    setSelected(new Set());
    try {
      const granted = await chrome.permissions.request({ origins: ["https://chatgpt.com/*"] });
      if (!granted) throw new Error("Allow ChatGPT page access to look for its conversation attachments.");
      const existing = sourceTab.current === undefined ? undefined : await chrome.tabs.get(sourceTab.current).catch(() => undefined);
      if (existing?.id === undefined || chatGptFileSource(existing.url) !== handoff.sourceUrl) {
        const reader = await chrome.tabs.create({ url: handoff.sourceUrl, active: false });
        if (reader.id === undefined) throw new Error("Chrome could not open the source chat.");
        sourceTab.current = reader.id;
      }
      const tabId = sourceTab.current;
      if (tabId === undefined) throw new Error("Chrome could not open the source chat.");
      setCanOpenSource(true);
      await waitForPage(tabId);
      const [injection] = await chrome.scripting.executeScript({
        target: { tabId },
        func: chatAttachments,
        args: [{ sourceUrl: handoff.sourceUrl, maxBytes: maxHandoffFileBytes }],
      });
      if (!injection?.result || injection.result.error) throw new Error(injection?.result?.error ?? "Hopp could not read the source chat.");
      sourceDocument.current = injection.documentId;
      setAttachments(injection.result.attachments);
      setNotice(injection.result.attachments.length ? "" : "No downloadable attachments were found in this chat. Open the source chat, load the turns with the files, then try again.");
    } catch (error) {
      setNotice(error instanceof Error ? error.message : "Could not find files in ChatGPT.");
    } finally {
      setBusy(false);
      transferring.current = false;
    }
  }

  async function approveUpload() {
    const tabId = sourceTab.current;
    const chosen = attachments.filter((file) => file.href && selected.has(file.href));
    if (tabId === undefined || transferring.current || attempted || !chosen.length) return;
    transferring.current = true;
    setBusy(true);
    setNotice("");
    try {
      const granted = await chrome.permissions.request({ origins: [`${url.origin}/*`] });
      if (!granted) throw new Error("Page access was declined. The files are still in the source chat.");
      setNotice("Reading the approved files from ChatGPT…");
      const documentId = sourceDocument.current;
      const [read] = await chrome.scripting.executeScript({
        target: { tabId, ...(documentId ? { documentIds: [documentId] } : {}) },
        func: chatAttachments,
        args: [{ sourceUrl: handoff.sourceUrl, selected: chosen, maxBytes: maxHandoffFileBytes }],
      });
      if (!read?.result?.files || read.result.files.length !== chosen.length) {
        throw new Error(read?.result?.error ?? "Hopp could not read the selected originals. Find the files again before retrying.");
      }
      const tab = await chrome.tabs.create({ url: url.href, active: false });
      if (tab.id === undefined) throw new Error("Chrome could not open the destination.");
      setDestinationTabId(tab.id);
      setAttempted(true);
      setNotice(`Waiting for the ${destination} draft…`);
      await waitForPage(tab.id);
      const [injection] = await chrome.scripting.executeScript({
        target: { tabId: tab.id },
        func: insertDraft,
        args: [handoff.text, { destination: url.href, files: read.result.files }],
      });
      if (!injection?.result) throw new Error("Hopp could not reach the destination composer.");
      setNotice(injection.result.message);
      if (injection.result.filesOffered) {
        await chrome.tabs.remove(tabId).catch(() => undefined);
        sourceTab.current = undefined;
        setCanOpenSource(false);
        await chrome.tabs.update(tab.id, { active: true });
      }
    } catch (error) {
      setNotice(error instanceof Error ? error.message : "Could not offer the files to the destination.");
    } finally {
      setBusy(false);
      transferring.current = false;
    }
  }

  async function copyContext() {
    try { await navigator.clipboard.writeText(handoff.text); setNotice("Context copied."); }
    catch { setNotice("Select and copy the context from the preview."); }
  }

  async function openDestination() {
    if (destinationTabId !== undefined) {
      const existing = await chrome.tabs.update(destinationTabId, { active: true }).catch(() => undefined);
      if (existing) return;
    }
    await chrome.tabs.create({ url: url.href });
  }

  return <main className="popup file-review">
    <header><h1>Transfer conversation files to {destination}</h1></header>
    <section>
      <p>Choose the attachments you want to share from this ChatGPT conversation. Hopp will send the originals to <strong>{url.hostname}</strong> only after you approve.</p>
      {!attempted && <button type="button" className="secondary" disabled={busy} onClick={() => void findFiles()}>Find conversation files</button>}
      {canOpenSource && <button type="button" className="link" disabled={busy} onClick={() => {
        if (sourceTab.current !== undefined) void chrome.tabs.update(sourceTab.current, { active: true }).catch(() => setNotice("The source tab closed. Find the files again."));
      }}>Open source chat</button>}
      {attachments.length > 0 && <ul className="file-list" aria-label="Conversation attachments">
        {attachments.map((file, index) => <li key={index}>{file.href ? (
          <label className="source-option"><input type="checkbox" disabled={busy || attempted} checked={selected.has(file.href)} onChange={(event) => {
            const href = file.href!;
            const checked = event.target.checked;
            setSelected((current) => {
              const next = new Set(current);
              if (checked) next.add(href);
              else next.delete(href);
              return next;
            });
          }} />{file.name}</label>
        ) : <span>{file.name} <span className="hint">Download link unavailable</span></span>}</li>)}
      </ul>}
      {!attempted && <button type="button" className="primary" disabled={!selected.size || busy} onClick={() => void approveUpload()}>Approve upload to {destination}</button>}
    </section>
    <section>
      <label>Context preview<textarea readOnly value={handoff.text} /></label>
      <div className="actions">
        <button type="button" className="secondary" disabled={busy} onClick={() => void copyContext()}>Copy context</button>
        <button type="button" className="secondary" disabled={busy} onClick={() => void openDestination().catch(() => setNotice("Could not open the destination tab."))}>Open {destination}</button>
      </div>
    </section>
    {notice && <p role="status" className="notice">{notice}</p>}
  </main>;
}

const root = createRoot(document.getElementById("root")!);
root.render(<main className="popup file-review"><p role="status">Loading handoff…</p></main>);
void takeFileHandoff(new URLSearchParams(location.search).get("id")).then((handoff) => {
  if (!handoff) throw new Error("The handoff expired.");
  root.render(<FileReview handoff={handoff} />);
}).catch(() => {
  root.render(<main className="popup file-review"><h1>File handoff unavailable</h1><p className="notice">Open Hopp and choose Include conversation files from a ChatGPT handoff preview.</p></main>);
});
