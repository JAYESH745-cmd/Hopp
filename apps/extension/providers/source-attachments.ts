import type { ApprovedDraftUpload } from "./insert-draft";
import type { ConversationSource, SourceProvider } from "./conversation-source";

export type SourceAttachment = { name: string; href: string | null; image?: boolean };
export type DownloadableAttachment = SourceAttachment & { href: string };
export const maxHandoffFileBytes = 24 * 1024 * 1024;

/** Injected into the source chat. Only inspects visible attachment links and images. */
export function chatAttachments(request: { source: ConversationSource; assetHosts: string[] }): {
  attachments: SourceAttachment[];
  error?: string;
} {
  const atSource = () => `${location.origin}${location.pathname.replace(/\/$/, "")}` === request.source.url;
  if (!atSource()) return { attachments: [], error: "Open the original source conversation and try again." };
  // This function is serialized by Chrome when it is injected into the source tab.
  const layouts: Record<SourceProvider, { turns: string; cards: string; userTurn: string }> = {
    chatgpt: {
      turns: "[data-testid^='conversation-turn-'], [data-message-author-role]",
      cards: "[data-testid='file-thumbnail']",
      userTurn: "[data-message-author-role='user']",
    },
    claude: {
      turns: "[data-testid='user-message'], [data-testid='assistant-message'], .font-claude-response, .font-claude-message",
      cards: "[data-testid*='artifact'], [data-testid*='chat-file']",
      userTurn: "[data-testid='user-message']",
    },
    gemini: {
      turns: "chat-window, user-query, model-response",
      cards: "file-preview, user-query-file-preview, [data-test-id*='file-preview'], [data-test-id*='file-card'], [data-test-id*='attachment']",
      userTurn: "user-query",
    },
    deepseek: {
      turns: "[data-message-author-role], .ds-message",
      cards: ".ds-file-card, [data-file-name]",
      userTurn: "[data-message-author-role='user'], .ds-message:not(:has(.ds-markdown))",
    },
    perplexity: {
      turns: "[data-message-author-role], [data-conversation-role], [data-testid='thread-view']",
      cards: "[data-testid*='uploaded-file'], [data-testid*='download-file']",
      userTurn: "[data-message-author-role='user'], [data-conversation-role='user']",
    },
  };
  const layout = layouts[request.source.provider];
  const roots = [...document.querySelectorAll(layout.turns)];
  const fallback = document.querySelector("main, [role='main'], [data-testid='chat-messages']");
  if (!roots.length && fallback) roots.push(fallback);
  if (!roots.length) return { attachments: [] };

  const attachments: SourceAttachment[] = [];
  const outsideHistory = "[hidden], [inert], nav, aside, [role='navigation'], form, [contenteditable='true'], chat-input, rich-textarea, [data-testid*='composer']";
  const visible = (node: HTMLElement) => node.getClientRects().length > 0 &&
    !node.closest(`${outsideHistory}, [aria-hidden='true']`);
  const fileName = (value: string) => value.trim().match(/^([^/\\\n\r]{1,230}\.[a-z\d]{1,10})$/i)?.[1];
  const label = (node: HTMLElement) => {
    const leaves = [...node.querySelectorAll<HTMLElement>("span, div")].filter((child) => !child.children.length && visible(child));
    return [node.dataset.filename, node.dataset.fileName, node.title, ...leaves.map((child) => child.textContent), node.textContent]
      .map((value) => value ? fileName(value) : undefined).find(Boolean);
  };
  const allowed = (url: URL) => (url.protocol === "https:" && !url.username && !url.password && !url.port && (url.origin === location.origin ||
    request.assetHosts.some((host) => host.startsWith("*.")
      ? url.hostname === host.slice(2) || url.hostname.endsWith(host.slice(1))
      : url.hostname === host))) || (url.protocol === "blob:" && url.origin === location.origin);
  const cardSelector = `[data-testid*='attachment'], [data-testid*='file-card'], [data-testid*='file-preview'], [data-filename], ${layout.cards}`;
  function inConversation<T extends HTMLElement>(selector: string): Set<T> {
    return new Set(roots.flatMap((root) => [
      ...(root.matches(selector) ? [root as T] : []),
      ...root.querySelectorAll<T>(selector),
    ]));
  }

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

  const links = inConversation<HTMLAnchorElement>("a[href]");
  // Some providers mount a file card alongside its message body rather than inside it.
  for (const link of fallback?.querySelectorAll<HTMLAnchorElement>("a[download][href]") ?? []) links.add(link);
  for (const link of links) {
    const file = downloadLink(link);
    if (file && !attachments.some((item) => item.href === file.href)) attachments.push(file);
  }

  const uploadMarker = "[data-test-id='uploaded-img'], [data-testid*='image-attachment'], [data-testid*='image-preview'], button[aria-label*='uploaded image' i]";
  const imageMarker = `${cardSelector}, ${uploadMarker}`;
  const images = inConversation<HTMLImageElement>("img[src], img[srcset]");
  for (const image of fallback?.querySelectorAll<HTMLImageElement>("img[src], img[srcset]") ?? []) {
    if (image.closest(uploadMarker)) images.add(image);
  }
  for (const image of images) {
    if (image.closest(outsideHistory) || image.matches("[class*='avatar' i], [data-testid*='avatar' i]") ||
      image.closest(".avatar, .avatar-container, .profile-avatar, [data-testid*='avatar' i], [data-test-id*='avatar' i]")) continue;
    const card = image.closest<HTMLElement>(imageMarker);
    if (!card && !image.closest(layout.userTurn)) continue;
    const control = image.closest<HTMLElement>("button, [role='button']");
    if (!visible(image) && !(control && visible(control) && control.closest(imageMarker))) continue;
    const original = image.closest<HTMLAnchorElement>("a[download]") ?? card?.querySelector<HTMLAnchorElement>("a[download]");
    if (original && downloadLink(original)) continue;
    const url = [image.currentSrc, image.src].flatMap((value) => {
      try { return [new URL(value)]; } catch { return []; }
    }).find(allowed);
    if (!url || attachments.some((file) => file.href === url.href)) continue;
    const imageFile = /\.(?:png|jpe?g|webp|gif|avif|bmp|heic|heif|tiff?|svg)$/i;
    const name = [image.alt, image.title, card?.dataset.filename, card?.dataset.fileName, url.pathname.split("/").at(-1)]
      .map((value) => value && fileName(value)).find((value) => value && imageFile.test(value));
    attachments.push({ name: name || `Photo ${attachments.filter((file) => file.image).length + 1}`, href: url.href, image: true });
  }

  for (const node of inConversation<HTMLElement>(`button, ${cardSelector}`)) {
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

  return { attachments };
}

/** Reads an approved batch in the source tab or, for an approved file host, in the extension. */
export async function readAttachmentBytes(request: { sourceUrl?: string; files: DownloadableAttachment[]; maxBytes: number; deadline: number }): Promise<{
  files: ApprovedDraftUpload["files"];
  bytes: number;
  error?: string;
}> {
  const atSource = () => !request.sourceUrl || `${location.origin}${location.pathname.replace(/\/$/, "")}` === request.sourceUrl;
  const files: ApprovedDraftUpload["files"] = [];
  let remaining = request.maxBytes;
  try {
    for (const item of request.files) {
      if (!atSource()) throw new Error("The source chat changed. Find the files again before sharing them.");
      if (request.sourceUrl && new URL(item.href).origin !== location.origin) throw new Error("The selected file is outside the current source chat.");
      const timeLeft = request.deadline - Date.now();
      if (timeLeft <= 0) throw new Error("The attachment handoff ran out of time.");
      const response = await fetch(item.href, { credentials: request.sourceUrl ? "same-origin" : "omit", redirect: "error", cache: "no-store", signal: AbortSignal.timeout(Math.min(timeLeft, 12_000)) });
      const type = response.headers.get("content-type")?.split(";")[0]?.trim() ?? "";
      const size = Number(response.headers.get("content-length"));
      if (!response.ok || !response.body || (type === "text/html" && !/\.html?$/i.test(item.name)) || (item.image && !type.startsWith("image/"))) {
        throw new Error(`Could not read ${item.name} from the source platform.`);
      }
      if (size > remaining) throw new Error("The file exceeds the remaining space in this 24 MiB handoff.");
      const reader = response.body.getReader();
      const chunks: ArrayBuffer[] = [];
      while (true) {
        const { value, done } = await reader.read();
        if (done) break;
        remaining -= value.byteLength;
        if (remaining < 0) {
          await reader.cancel();
          throw new Error("The file exceeds the remaining space in this 24 MiB handoff.");
        }
        chunks.push(new Uint8Array(value).buffer);
      }
      const bytes = new Uint8Array(await new Blob(chunks).arrayBuffer());
      const encoded: string[] = [];
      // Encode in groups of three bytes so padding appears only at the end.
      const groupSize = 24_576;
      for (let offset = 0; offset < bytes.length; offset += groupSize) {
        encoded.push(btoa(String.fromCharCode(...bytes.subarray(offset, offset + groupSize))));
      }
      const base64 = encoded.join("");
      const extension = type.split("/")[1]?.replace(/^jpeg$/, "jpg").replace(/\+xml$/, "");
      const name = item.image && !/\.[a-z\d]+$/i.test(item.name) && extension && /^[a-z\d]+$/i.test(extension)
        ? `${item.name}.${extension}` : item.name;
      files.push({ name, type: type || "application/octet-stream", base64 });
    }
    if (!atSource()) throw new Error("The source chat changed. Find the files again before sharing them.");
    return { files, bytes: request.maxBytes - remaining };
  } catch (error) {
    const detail = error instanceof Error && !(error instanceof TypeError) && error.name === "Error" ? error.message : "The original file could not be read through its download link.";
    return { files: [], bytes: 0, error: detail };
  }
}
