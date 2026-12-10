import type { ApprovedDraftUpload } from "./insert-draft";

export type SourceAttachment = { name: string; href: string | null };
export const maxHandoffFileBytes = 24 * 1024 * 1024;

export function chatGptFileSource(value?: string): string | null {
  if (!value) return null;
  try {
    const url = new URL(value);
    if (url.origin !== "https://chatgpt.com" || !/^\/c\/[^/]+\/?$/.test(url.pathname)) return null;
    return `${url.origin}${url.pathname.replace(/\/$/, "")}`;
  } catch { return null; }
}

/** Injected into the source chat. Only reads download links present in its rendered conversation. */
export async function chatAttachments(request: { sourceUrl: string; selected?: SourceAttachment[]; maxBytes: number }): Promise<{
  attachments: SourceAttachment[];
  files?: ApprovedDraftUpload["files"];
  error?: string;
}> {
  const atSource = () => `${location.origin}${location.pathname.replace(/\/$/, "")}` === request.sourceUrl;
  if (!atSource()) return { attachments: [], error: "Open the original ChatGPT conversation and try again." };
  const root = document.querySelector("main, [role='main']");
  if (!root) return { attachments: [] };

  const attachments: SourceAttachment[] = [];
  const visible = (node: HTMLElement) => node.getClientRects().length > 0 &&
    !node.closest("[hidden], [inert], [aria-hidden='true'], nav, aside, [role='navigation'], form, [contenteditable='true']");
  const fileName = (value: string) => value.trim().match(/^([^/\\\n\r]{1,230}\.[a-z\d]{1,10})$/i)?.[1];
  const label = (node: HTMLElement) => {
    const leaves = [...node.querySelectorAll<HTMLElement>("span, div")].filter((child) => !child.children.length && visible(child));
    return [node.dataset.filename, node.title, ...leaves.map((child) => child.textContent), node.textContent]
      .map((value) => value ? fileName(value) : undefined).find(Boolean);
  };
  const allowed = (url: URL) => (url.protocol === "https:" && (url.origin === location.origin || url.hostname.endsWith(".oaiusercontent.com"))) ||
    (url.protocol === "blob:" && url.origin === location.origin);
  const cardSelector = "[data-testid*='attachment'], [data-testid*='file-card'], [data-testid*='file-preview'], [data-filename]";

  function downloadLink(link: HTMLAnchorElement) {
    if (!visible(link)) return;
    let url: URL;
    try { url = new URL(link.href); } catch { return; }
    if (!allowed(url)) return;
    const card = link.closest<HTMLElement>(cardSelector);
    // A link in chat prose is not an attachment. Require an explicit download or a file card.
    if (!link.hasAttribute("download") && !card) return;
    let basename = "";
    try { basename = decodeURIComponent(url.pathname.split("/").at(-1) ?? ""); } catch { /* Invalid filename encoding. */ }
    const name = fileName(link.download) ?? label(link) ?? (card ? label(card) : undefined) ?? fileName(basename);
    if (name) return { name, href: url.href };
  }

  for (const link of root.querySelectorAll<HTMLAnchorElement>("a[href]")) {
    const file = downloadLink(link);
    if (file && !attachments.some((item) => item.href === file.href)) attachments.push(file);
  }

  for (const node of root.querySelectorAll<HTMLElement>(`button, ${cardSelector}`)) {
    if (!visible(node)) continue;
    const name = label(node);
    if (name && !attachments.some((item) => item.name === name)) attachments.push({ name, href: null });
  }

  // Some cards reveal a download link only when the user opens the file preview.
  for (const link of document.querySelectorAll<HTMLAnchorElement>("[role='dialog'] a[download][href], dialog[open] a[download][href]")) {
    const download = downloadLink(link);
    if (!download) continue;
    const card = attachments.find((file) => file.href === null && file.name === download.name);
    if (card) card.href = download.href;
  }

  if (!request.selected) return { attachments };
  const files: ApprovedDraftUpload["files"] = [];
  let remaining = request.maxBytes;
  try {
    for (const item of request.selected) {
      if (!atSource() || !item.href || !attachments.some((file) => file.name === item.name && file.href === item.href)) {
        throw new Error("The attachment list changed. Find the files again before sharing them.");
      }
      const response = await fetch(item.href, { credentials: "same-origin", redirect: "error", cache: "no-store", signal: AbortSignal.timeout(20_000) });
      const type = response.headers.get("content-type")?.split(";")[0]?.trim() ?? "";
      const size = Number(response.headers.get("content-length"));
      if (!response.ok || !response.body || (type === "text/html" && !/\.html?$/i.test(item.name))) throw new Error("ChatGPT did not return the original file.");
      if (size > remaining) throw new Error("The selected files exceed 24 MiB. Approve a smaller selection.");
      const reader = response.body.getReader();
      const chunks: ArrayBuffer[] = [];
      while (true) {
        const { value, done } = await reader.read();
        if (done) break;
        remaining -= value.byteLength;
        if (remaining < 0) {
          await reader.cancel();
          throw new Error("The selected files exceed 24 MiB. Approve a smaller selection.");
        }
        chunks.push(new Uint8Array(value).buffer);
      }
      const base64 = await new Promise<string>((resolve, reject) => {
        const encoder = new FileReader();
        encoder.onload = () => resolve(String(encoder.result).split(",")[1] ?? "");
        encoder.onerror = () => reject(new Error("The original file could not be prepared."));
        encoder.readAsDataURL(new Blob(chunks));
      });
      files.push({ name: item.name, type: type || "application/octet-stream", base64 });
    }
    if (!atSource()) throw new Error("The source chat changed. Find the files again before sharing them.");
    return { attachments: [], files };
  } catch (error) {
    const detail = error instanceof Error && !(error instanceof TypeError) && error.name === "Error" ? error.message : "The original file could not be read through its ChatGPT download link.";
    return { attachments: [], error: detail };
  }
}
