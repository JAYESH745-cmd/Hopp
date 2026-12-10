type ExtensionReply = { ok?: boolean; pending?: boolean; openDashboard?: boolean };
type ExtensionRuntime = {
  sendMessage?: (extensionId: string, message: unknown, callback: (response?: ExtensionReply) => void) => void;
  lastError?: { message?: string };
};

const EXTENSION_ID_KEY = "hoppConnectedExtension";

export function sendToHopp(extensionId: string, message: unknown): Promise<ExtensionReply> {
  const runtime = (window as Window & { chrome?: { runtime?: ExtensionRuntime } }).chrome?.runtime;
  const sendMessage = runtime?.sendMessage;
  if (!runtime || !sendMessage || !/^[a-p]{32}$/.test(extensionId)) {
    return Promise.reject(new Error("Hopp is not available in this browser."));
  }
  return new Promise((resolve, reject) => {
    sendMessage.call(runtime, extensionId, message, (reply) => {
      if (runtime.lastError || !reply?.ok) reject(new Error("The extension could not connect. Open Hopp and try again."));
      else resolve(reply);
    });
  });
}

export function rememberHoppExtension(extensionId: string): void {
  try { localStorage.setItem(EXTENSION_ID_KEY, extensionId); } catch { /* Browser storage may be disabled. */ }
}

export async function disconnectHoppExtension(userId: string): Promise<void> {
  const extensionId = localStorage.getItem(EXTENSION_ID_KEY);
  if (extensionId) await sendToHopp(extensionId, { kind: "hopp-website-sign-out", userId });
}
