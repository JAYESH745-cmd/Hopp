type SummarizerInstance = { summarize(input: string): Promise<string>; destroy(): void };
type SummarizerAPI = { availability(): Promise<string>; create(options: { type: "key-points"; format: "markdown"; length: "long"; monitor?: (monitor: EventTarget) => void }): Promise<SummarizerInstance> };

/** Called directly from a user gesture; Chrome may download its local model. */
export async function prepareLocalSummarizer(onProgress: (fraction: number) => void): Promise<void> {
  const api = (globalThis as typeof globalThis & { Summarizer?: SummarizerAPI }).Summarizer;
  if (!api) throw new Error("Chrome's on-device summarizer is unavailable on this device.");
  const summarizer = await api.create({ type: "key-points", format: "markdown", length: "long", monitor(monitor) { monitor.addEventListener("downloadprogress", (event) => onProgress((event as Event & { loaded: number }).loaded)); } });
  summarizer.destroy();
}

/** Uses Chrome's built-in on-device model only. Never sends content to a remote model. */
export async function summarizeLocally(text: string): Promise<string> {
  const api = (globalThis as typeof globalThis & { Summarizer?: SummarizerAPI }).Summarizer;
  if (!api) throw new Error("On-device summarization is unavailable in this Chrome version or device.");
  const availability = await api.availability();
  if (availability !== "available") throw new Error(`On-device model is ${availability}. Enable or download Chrome's built-in AI model, then try again.`);
  const summarizer = await api.create({ type: "key-points", format: "markdown", length: "long" });
  try {
    // Process the full input in bounded chunks. Intermediate summaries are combined, not silently discarded.
    const chunks = text.match(/[\s\S]{1,6000}/g) ?? [];
    if (!chunks.length) throw new Error("There are no messages to summarize.");
    const summaries: string[] = [];
    for (const chunk of chunks) summaries.push(await summarizer.summarize(chunk));
    return summaries.map((summary, index) => chunks.length > 1 ? `Part ${index + 1}:\n${summary}` : summary).join("\n\n");
  } finally { summarizer.destroy(); }
}
