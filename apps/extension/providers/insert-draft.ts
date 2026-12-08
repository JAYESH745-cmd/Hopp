/** Runs in the destination tab. Inspects the editor only, never the conversation history. */
export async function insertDraft(text: string): Promise<string> {
  const deadline = Date.now() + 12000;
  while (Date.now() < deadline) {
    const nodes = [...document.querySelectorAll<HTMLElement>("#prompt-textarea, textarea, [contenteditable='true'][role='textbox'], [contenteditable='true'][data-placeholder], .ql-editor[contenteditable='true']")]
      .filter((node) => node.getClientRects().length > 0 && !node.hasAttribute("disabled") && !node.hasAttribute("readonly"));
    if (nodes.length === 1) {
      const editor = nodes[0]!;
      const current = editor instanceof HTMLTextAreaElement ? editor.value : editor.textContent ?? "";
      if (current.trim()) return "The destination already has a draft. Hopp did not overwrite it; paste the copied context manually.";
      editor.focus();
      if (editor instanceof HTMLTextAreaElement) {
        const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")?.set;
        if (!setter) return "Could not insert the draft. Paste the copied context manually.";
        setter.call(editor, text);
        editor.dispatchEvent(new Event("input", { bubbles: true }));
      } else {
        if (!document.execCommand("insertText", false, text)) return "Could not insert the draft. Paste the copied context manually.";
      }
      return "Hopp inserted the context into the destination draft. Review it and submit it yourself.";
    }
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  return "Hopp could not identify a single empty editor. Paste the copied context manually.";
}
