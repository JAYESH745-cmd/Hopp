export type HoppAccount = { url: string; token: string; accountId: string; expiresAt: number };
export type PendingHoppAccount = HoppAccount & { openDashboard?: boolean };

export function parseAccount(url: string, token: string): HoppAccount {
  const endpoint = new URL(url);
  if (endpoint.protocol !== "https:" || !endpoint.hostname.endsWith(".convex.cloud")) throw new Error("Invalid service URL.");
  const encoded = token.split(".")[1];
  if (!encoded) throw new Error("Invalid sign-in token.");
  const payload = JSON.parse(atob(encoded.replace(/-/g, "+").replace(/_/g, "/"))) as { sub?: string; iss?: string; exp?: number };
  if (!payload.sub || !payload.iss || !payload.exp || payload.exp * 1000 <= Date.now()) throw new Error("Sign-in has expired.");
  return { url: endpoint.origin, token, accountId: `${payload.iss}|${payload.sub}`, expiresAt: payload.exp * 1000 };
}

export async function currentAccount(): Promise<HoppAccount | null> {
  const stored = await chrome.storage.session.get("hoppAccount");
  const account = stored.hoppAccount as HoppAccount | undefined;
  if (!account?.url || !account.token || !account.accountId || !account.expiresAt || account.expiresAt <= Date.now()) return null;
  return account;
}

export async function disconnectWebsiteAccount(): Promise<void> {
  await chrome.storage.local.remove("hoppRememberWebsiteSignIn");
  await chrome.storage.session.remove(["hoppAccount", "hoppContextService", "hoppPendingAccount", "hoppLoginChallenge", "hoppPendingDraft", "hoppDraftStatus"]);
}
