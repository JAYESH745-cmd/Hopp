import { destinationUrls } from "../providers/destinations";
import { chatGptFileSource } from "../providers/source-attachments";

type Destination = keyof typeof destinationUrls;
export type FileHandoff = { text: string; destination: Destination; sourceUrl: string; expiresAt: number };
const storageKey = (id: string) => `hoppFileHandoff:${id}`;

export async function openFileReview(text: string, destination: Destination, sourceUrl: string): Promise<void> {
  const id = crypto.randomUUID();
  const key = storageKey(id);
  const handoff: FileHandoff = { text, destination, sourceUrl, expiresAt: Date.now() + 60_000 };
  await chrome.storage.session.set({ [key]: handoff });
  try {
    const page = chrome.runtime.getURL("/file-handoff.html");
    await chrome.tabs.create({ url: `${page}?id=${id}` });
  } catch (error) {
    await chrome.storage.session.remove(key);
    throw error;
  }
}

export async function takeFileHandoff(id: string | null): Promise<FileHandoff | null> {
  if (!id || !/^[0-9a-f-]{36}$/.test(id)) return null;
  const key = storageKey(id);
  const handoff = (await chrome.storage.session.get(key))[key] as FileHandoff | undefined;
  if (handoff) await chrome.storage.session.remove(key);
  return handoff?.text && handoff.expiresAt > Date.now() && Object.hasOwn(destinationUrls, handoff.destination) &&
    chatGptFileSource(handoff.sourceUrl) === handoff.sourceUrl ? handoff : null;
}
