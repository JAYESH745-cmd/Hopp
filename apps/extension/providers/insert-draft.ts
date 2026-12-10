export type ApprovedDraftUpload = {
  destination: string;
  files: Array<{ name: string; type: string; base64: string }>;
};

/** Runs in the destination tab. Inspects the draft composer only. */
export async function insertDraft(text: string, upload?: ApprovedDraftUpload): Promise<{ message: string; filesOffered: boolean }> {
  const message = (value: string, filesOffered = false) => ({ message: value, filesOffered });
  const expected = upload ? new URL(upload.destination) : null;
  const atDestination = () => !expected || (location.origin === expected.origin &&
    location.pathname.replace(/\/$/, "") === expected.pathname.replace(/\/$/, ""));
  const deadline = Date.now() + 12000;
  while (Date.now() < deadline) {
    if (!atDestination()) return message("The destination opened a different page. Open a new chat there to paste the context and attach files manually.");
    const nodes = [...document.querySelectorAll<HTMLElement>("#prompt-textarea, textarea, [contenteditable='true'][role='textbox'], [contenteditable='true'][data-placeholder], .ql-editor[contenteditable='true']")]
      .filter((node) => node.getClientRects().length > 0 && !node.hasAttribute("disabled") && !node.hasAttribute("readonly"));
    if (nodes.length === 1) {
      const editor = nodes[0]!;
      const current = editor instanceof HTMLTextAreaElement ? editor.value : editor.textContent ?? "";
      if (current.trim()) return message(upload
        ? "The destination already has a draft. Review it before pasting the context or attaching files manually."
        : "The destination already has a draft. Hopp did not overwrite it; paste the copied context manually.");
      editor.focus();
      if (editor instanceof HTMLTextAreaElement) {
        const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")?.set;
        if (!setter) return message("Could not insert the draft. Paste the copied context manually.");
        setter.call(editor, text);
        editor.dispatchEvent(new Event("input", { bubbles: true }));
      } else {
        if (!document.execCommand("insertText", false, text)) return message("Could not insert the draft. Paste the copied context manually.");
      }
      if (!upload?.files.length) return message("Hopp inserted the context into the destination draft. Review it and submit it yourself.");

      const composer = editor.closest("form, chat-input, [data-testid='composer'], [data-testid='composer-container'], [data-testid='chat-input'], [data-type='unified-composer']");
      const inputs = [...(composer?.querySelectorAll<HTMLInputElement>("input[type='file']") ?? [])]
        .filter((input) => !input.matches(":disabled") && !input.closest("[inert]") && !input.files?.length);
      const compatible = inputs.filter((input) => {
        if (upload.files.length > 1 && !input.multiple) return false;
        const accept = input.accept.toLowerCase().split(",").map((value) => value.trim()).filter(Boolean);
        return !accept.length || upload.files.every((file) => accept.some((value) => {
          if (value.startsWith(".")) return file.name.toLowerCase().endsWith(value);
          if (value.endsWith("/*")) return file.type.toLowerCase().startsWith(value.slice(0, -1));
          return file.type.toLowerCase() === value;
        }));
      });
      const input = compatible[0];
      if (compatible.length !== 1 || !input || !input.isConnected || !atDestination()) {
        return message("The context is in the draft. Use the destination’s attachment picker to add your files manually.");
      }
      const transfer = new DataTransfer();
      for (const file of upload.files) {
        const bytes = Uint8Array.from(atob(file.base64), (character) => character.charCodeAt(0));
        transfer.items.add(new File([bytes], file.name, { type: file.type }));
      }
      input.files = transfer.files;
      input.dispatchEvent(new Event("change", { bubbles: true, composed: true }));
      return message("Context and files were handed to the destination composer. Check that the files finish uploading before sending the draft.", true);
    }
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  return message(upload
    ? "Hopp could not identify a single empty editor. Paste the context and add any files manually."
    : "Hopp could not identify a single empty editor. Paste the copied context manually.");
}
