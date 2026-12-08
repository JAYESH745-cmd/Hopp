import { baselineKey, convexTransport, emptyVault, parseVault, synchronize } from "@contextbridge/sync";
import type { HoppAccount } from "./auth";
import { readDatabase, updateDatabase } from "./database";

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
