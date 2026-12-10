export type ApprovedDraftUpload = {
  destination: string;
  files: Array<{ name: string; type: string; base64: string }>;
};

/** Runs in the destination tab. Inspects the draft composer only. */
export async function insertDraft(text: string, upload?: ApprovedDraftUpload): Promise<{ message: string; filesOffered: boolean; textInserted: boolean; filesNotOffered: string[] }> {
  const message = (value: string, filesOffered = false, textInserted = false, filesNotOffered = upload?.files.map((file) => file.name) ?? []) => ({
    message: value, filesOffered, textInserted, filesNotOffered,
  });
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
      if (!upload?.files.length) return message("Hopp inserted the context into the destination draft. Review it and submit it yourself.", false, true);

      const composerSelector = "form, chat-input, rich-textarea, [data-testid='composer'], [data-testid='composer-container'], [data-testid='chat-input'], [data-type='unified-composer']";
      const firstComposer = editor.closest(composerSelector);
      let composer = firstComposer;
      while (composer && !composer.querySelector("input[type='file']")) {
        composer = composer.parentElement?.closest(composerSelector) ?? null;
      }
      const allInputs = [...(composer?.querySelectorAll<HTMLInputElement>("input[type='file']") ?? [])];
      const inputs = allInputs
        .filter((input) => !input.matches(":disabled") && !input.closest("[inert]") && !input.files?.length);
      const compatible = inputs.map((input) => {
        const accept = input.accept.toLowerCase().split(",").map((value) => value.trim()).filter(Boolean);
        const files = upload.files.filter((file) => !accept.length || accept.some((value) => {
          if (value.startsWith(".")) return file.name.toLowerCase().endsWith(value);
          if (value.endsWith("/*")) return file.type.toLowerCase().startsWith(value.slice(0, -1));
          return file.type.toLowerCase() === value;
        }));
        return { input, files: input.multiple ? files : files.slice(0, 1) };
      }).filter(({ files }) => files.length > 0).sort((a, b) => b.files.length - a.files.length);
      const best = compatible[0];
      const canUsePicker = best?.input.isConnected && best.files.length !== compatible[1]?.files.length;
      // Some composers accept pasted images but create their file picker only when clicked.
      const canPasteImages = !!firstComposer && !allInputs.length && editor.isConnected && upload.files.every((file) => file.type.startsWith("image/"));
      const manual = "The context is in the draft. Use the destination’s attachment picker to add your files manually.";
      if ((!canUsePicker && !canPasteImages) || !atDestination()) return message(manual, false, true);
      const files = canUsePicker ? best.files : upload.files;
      const transfer = new DataTransfer();
      for (const file of files) {
        const bytes = Uint8Array.from(atob(file.base64), (character) => character.charCodeAt(0));
        transfer.items.add(new File([bytes], file.name, { type: file.type }));
      }
      if (canUsePicker) {
        best.input.files = transfer.files;
        best.input.dispatchEvent(new Event("change", { bubbles: true, composed: true }));
      } else {
        const unhandled = editor.dispatchEvent(new ClipboardEvent("paste", { clipboardData: transfer, bubbles: true, cancelable: true, composed: true }));
        if (unhandled) return message(manual, false, true);
      }
      const missed = upload.files.filter((file) => !files.includes(file)).map((file) => file.name);
      return message("Context and files were handed to the destination composer. Check that the files finish uploading before sending the draft.", true, true, missed);
    }
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  return message(upload
    ? "Hopp could not identify a single empty editor. Paste the context and add any files manually."
    : "Hopp could not identify a single empty editor. Paste the copied context manually.");
}
