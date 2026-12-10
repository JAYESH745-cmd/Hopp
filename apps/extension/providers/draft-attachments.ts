import { attachmentHosts } from "./attachment-hosts";
import type { ConversationSource } from "./conversation-source";
import type { ApprovedDraftUpload } from "./insert-draft";
import { chatAttachments, maxHandoffFileBytes, readAttachmentBytes } from "./source-attachments";

/** Read accessible files in background tabs before filling the destination draft. */
export async function collectDraftAttachments(sources: ConversationSource[], deadline: number) {
  const files: ApprovedDraftUpload["files"] = [];
  let missed = 0;
  let remaining = maxHandoffFileBytes;
  for (const source of sources) {
    if (Date.now() >= deadline) {
      missed++;
      break;
    }
    const tab = await chrome.tabs.create({ url: source.url, active: false }).catch(() => undefined);
    const tabId = tab?.id;
    if (tabId === undefined) {
      missed++;
      continue;
    }
    try {
      const readyDeadline = Math.min(deadline, Date.now() + 10_000);
      while (true) {
        const current = await chrome.tabs.get(tabId);
        if (current.status === "complete" && current.url && current.url !== "about:blank") break;
        if (Date.now() >= readyDeadline) throw new Error("The source chat did not load in time.");
        await new Promise((resolve) => setTimeout(resolve, 250));
      }

      const assetHosts = attachmentHosts[source.provider];
      const scanDeadline = Math.min(deadline, Date.now() + 7_000);
      const readPage = async () => (await chrome.scripting.executeScript({
        target: { tabId }, func: chatAttachments, args: [{ source, assetHosts }],
      }))[0];
      let scan = await readPage();
      let stableSince = Date.now();
      while (!scan?.result?.error && Date.now() < scanDeadline &&
        (!scan?.result?.attachments.length || Date.now() - stableSince < 1_000)) {
        await new Promise((resolve) => setTimeout(resolve, 350));
        const next = await readPage();
        if (JSON.stringify(scan?.result?.attachments) !== JSON.stringify(next?.result?.attachments)) stableSince = Date.now();
        scan = next;
      }
      if (!scan?.result || scan.result.error) throw new Error("The source chat could not be read.");
      const target = { tabId, ...(scan.documentId ? { documentIds: [scan.documentId] } : {}) };
      for (const attachment of scan.result.attachments) {
        if (!attachment.href || remaining <= 0 || Date.now() >= deadline) {
          missed++;
          continue;
        }
        const input = { files: [{ ...attachment, href: attachment.href }], maxBytes: remaining, deadline };
        const sameOrigin = new URL(attachment.href).origin === new URL(source.url).origin;
        const result = sameOrigin
          ? (await chrome.scripting.executeScript({
            target, func: readAttachmentBytes, args: [{ ...input, sourceUrl: source.url }],
          }).catch(() => []))[0]?.result
          : await readAttachmentBytes(input);
        if (result?.files[0]) {
          files.push(result.files[0]);
          remaining -= result.bytes;
        } else {
          missed++;
        }
      }
    } catch {
      missed++;
    } finally {
      await chrome.tabs.remove(tabId).catch(() => undefined);
    }
  }
  return { files, missed };
}
