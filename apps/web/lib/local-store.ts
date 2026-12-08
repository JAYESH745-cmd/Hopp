import type { LocalDatabase } from "@contextbridge/shared-types";

const key = "contextbridge-web-state-v1";

export function emptyState(): LocalDatabase {
  return { schemaVersion: 1, syncEnabled: false, workspaces: [], conversations: [], sessions: [], messages: [], snapshots: [], transfers: [] };
}

export function loadState(userId: string): LocalDatabase {
  if (typeof window === "undefined") return emptyState();
  try {
    const value = window.localStorage.getItem(`${key}:${userId}`);
    if (!value) return emptyState();
    const parsed = JSON.parse(value) as Partial<LocalDatabase>;
    return { ...emptyState(), ...parsed };
  } catch { return emptyState(); }
}

export function saveState(state: LocalDatabase, userId: string): void {
  window.localStorage.setItem(`${key}:${userId}`, JSON.stringify(state));
}

export function localId(prefix: string): string {
  return `${prefix}_${crypto.randomUUID()}`;
}

export function download(name: string, body: string, contentType: string): void {
  const blob = new Blob([body], { type: contentType });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = name;
  anchor.click();
  URL.revokeObjectURL(url);
}
