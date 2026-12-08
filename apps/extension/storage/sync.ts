import { baselineKey, convexTransport, emptyVault, parseVault, synchronize } from "@contextbridge/sync";
import type { HoppAccount } from "./auth";
import { readDatabase, updateDatabase } from "./database";

export async function restoreEmptyAccount(account: HoppAccount): Promise<number> {
  const { payload } = await convexTransport(account.url, account.token).read();
  if (!payload) return 0;
  const saved = parseVault(payload);
  await updateDatabase((current) => {
    if (current.conversations.length || current.messages.length || current.sessions.length || current.snapshots.length || current.transfers.length) {
      throw new Error("Local chats changed. Review them before loading website data.");
    }
    Object.assign(current, saved);
  }, account.accountId);
  const key = `hoppBaseline:${baselineKey(account.url, account.token)}`;
  await chrome.storage.local.set({ [key]: JSON.stringify(saved) });
  return saved.conversations.length;
}

export async function syncAccount(account: HoppAccount): Promise<void> {
  await chrome.storage.local.setAccessLevel({ accessLevel: "TRUSTED_CONTEXTS" });
  const key = `hoppBaseline:${baselineKey(account.url, account.token)}`;
  const stored = await chrome.storage.local.get(key);
  const baseline = typeof stored[key] === "string" ? parseVault(stored[key]) : emptyVault();
  const before = await readDatabase(account.accountId);
  const merged = await synchronize(convexTransport(account.url, account.token), before, baseline);
  await updateDatabase((current) => { if (JSON.stringify(current) !== JSON.stringify(before)) throw new Error("Data changed during sync. Try again."); Object.assign(current, merged); }, account.accountId);
  await chrome.storage.local.set({ [key]: JSON.stringify(merged) });
}
