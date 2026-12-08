import { currentAccount } from "./auth";
import type {
  Conversation,
  ContextSnapshot,
  LocalDatabase,
  ProviderSession,
  TransferRecord,
  UnifiedMessage,
  Workspace,
} from "@contextbridge/shared-types";

const DATABASE_NAME = "contextbridge";
const STORE_NAME = "local-state";
const STATE_KEY = "state";

export const emptyDatabase = (): LocalDatabase => ({
  schemaVersion: 1,
  syncEnabled: false,
  workspaces: [],
  conversations: [],
  sessions: [],
  messages: [],
  snapshots: [],
  transfers: [],
});

async function openDatabase(expectedAccountId?: string): Promise<IDBDatabase> {
  const account = await currentAccount();
  const scope = account?.accountId ?? "guest";
  if (expectedAccountId && scope !== expectedAccountId) throw new Error("The active account changed during capture.");
  return openScope(scope);
}

async function openScope(scope: string): Promise<IDBDatabase> {
  if (scope === "guest") return openNamedDatabase(DATABASE_NAME);
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(scope));
  const suffix = Array.from(new Uint8Array(digest)).map((byte) => byte.toString(16).padStart(2, "0")).join("");
  return openNamedDatabase(`${DATABASE_NAME}:${suffix}`);
}

function openNamedDatabase(name: string): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(name, 1);
    request.onerror = () => reject(request.error ?? new Error("Unable to open local Hopp storage."));
    request.onupgradeneeded = () => request.result.createObjectStore(STORE_NAME);
    request.onsuccess = () => resolve(request.result);
  });
}

/** Copy previously unsigned conversations once into the chosen account; keep originals intact. */
export async function copyGuestConversations(accountId: string): Promise<void> {
  const guestDb = await openScope("guest");
  let guest: LocalDatabase;
  try { guest = await new Promise((resolve, reject) => { const req = guestDb.transaction(STORE_NAME, "readonly").objectStore(STORE_NAME).get(STATE_KEY); req.onsuccess = () => resolve((req.result as LocalDatabase | undefined) ?? emptyDatabase()); req.onerror = () => reject(req.error); }); }
  finally { guestDb.close(); }
  const db = await openScope(accountId);
  try { await new Promise<void>((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, "readwrite"); const store = tx.objectStore(STORE_NAME); const req = store.get(STATE_KEY);
    req.onsuccess = () => {
      const target = (req.result as LocalDatabase | undefined) ?? emptyDatabase();
      const known = new Set(target.conversations.map((item) => item.id));
      const added = new Set(guest.conversations.filter((item) => !known.has(item.id)).map((item) => item.id));
      const workspaces = new Set(target.workspaces.map((item) => item.id));
      for (const item of guest.workspaces) if (!workspaces.has(item.id) && guest.conversations.some((c) => added.has(c.id) && c.workspaceId === item.id)) target.workspaces.push(item);
      target.conversations.push(...guest.conversations.filter((item) => added.has(item.id)));
      target.sessions.push(...guest.sessions.filter((item) => added.has(item.conversationId)));
      target.messages.push(...guest.messages.filter((item) => added.has(item.conversationId)));
      target.snapshots.push(...guest.snapshots.filter((item) => added.has(item.conversationId)));
      target.transfers.push(...guest.transfers.filter((item) => added.has(item.conversationId)));
      store.put(target, STATE_KEY);
    };
    tx.oncomplete = () => resolve(); tx.onerror = () => reject(tx.error); tx.onabort = () => reject(tx.error);
  }); } finally { db.close(); }
}

export async function readDatabase(expectedAccountId?: string): Promise<LocalDatabase> {
  const db = await openDatabase(expectedAccountId);
  try {
    return await new Promise<LocalDatabase>((resolve, reject) => {
      const request = db.transaction(STORE_NAME, "readonly").objectStore(STORE_NAME).get(STATE_KEY);
      request.onerror = () => reject(request.error ?? new Error("Unable to read local Hopp storage."));
      request.onsuccess = () => resolve((request.result as LocalDatabase | undefined) ?? emptyDatabase());
    });
  } finally { db.close(); }
}

export async function writeDatabase(state: LocalDatabase): Promise<void> {
  const db = await openDatabase();
  try {
    await new Promise<void>((resolve, reject) => {
      const transaction = db.transaction(STORE_NAME, "readwrite");
      transaction.objectStore(STORE_NAME).put(state, STATE_KEY);
      transaction.onerror = () => reject(transaction.error ?? new Error("Unable to save local Hopp storage."));
      transaction.oncomplete = () => resolve();
    });
  } finally { db.close(); }
}

/** Modify the vault in one IndexedDB transaction so capture updates cannot overwrite one another. */
export async function updateDatabase(update: (state: LocalDatabase) => void, expectedAccountId?: string): Promise<void> {
  const db = await openDatabase(expectedAccountId);
  try {
    await new Promise<void>((resolve, reject) => {
      const transaction = db.transaction(STORE_NAME, "readwrite");
      const store = transaction.objectStore(STORE_NAME);
      const request = store.get(STATE_KEY);
      let failure: unknown;
      request.onsuccess = () => {
        try { const state = (request.result as LocalDatabase | undefined) ?? emptyDatabase(); update(state); store.put(state, STATE_KEY); }
        catch (error) { failure = error; transaction.abort(); }
      };
      transaction.onerror = () => reject(transaction.error ?? new Error("Unable to update local Hopp storage."));
      transaction.onabort = () => reject(failure ?? transaction.error ?? new Error("Local update was cancelled."));
      transaction.oncomplete = () => resolve();
    });
  } finally { db.close(); }
}

export function makeId(prefix: string): string {
  return `${prefix}_${crypto.randomUUID()}`;
}

export interface LocalRepository {
  get(expectedAccountId?: string): Promise<LocalDatabase>;
  save(state: LocalDatabase): Promise<void>;
  createWorkspace(name: string, description?: string): Promise<Workspace>;
  upsertConversation(data: Conversation): Promise<void>;
  addSession(session: ProviderSession): Promise<void>;
  replaceConversationMessages(conversationId: string, messages: UnifiedMessage[]): Promise<void>;
  addSnapshot(snapshot: ContextSnapshot): Promise<void>;
  addTransfer(transfer: TransferRecord): Promise<void>;
}

export const localRepository: LocalRepository = {
  get: readDatabase,
  save: writeDatabase,
  async createWorkspace(name, description) {
    const now = Date.now();
    const workspace: Workspace = { id: makeId("ws"), name, ...(description ? { description } : {}), createdAt: now, updatedAt: now };
    await updateDatabase((state) => { state.workspaces.push(workspace); });
    return workspace;
  },
  async upsertConversation(conversation) {
    await updateDatabase((state) => { const index = state.conversations.findIndex((item) => item.id === conversation.id); if (index < 0) state.conversations.push(conversation); else state.conversations[index] = conversation; });
  },
  async addSession(session) {
    await updateDatabase((state) => { state.sessions.push(session); });
  },
  async replaceConversationMessages(conversationId, messages) {
    await updateDatabase((state) => {
      state.messages = [...state.messages.filter((message) => message.conversationId !== conversationId), ...messages];
      const conversation = state.conversations.find((item) => item.id === conversationId);
      if (conversation) { conversation.messageCount = messages.length; conversation.nextSequence = Math.max(conversation.nextSequence, ...messages.map((item) => item.sequence + 1)); conversation.updatedAt = Date.now(); }
    });
  },
  async addSnapshot(snapshot) {
    await updateDatabase((state) => { state.snapshots.push(snapshot); });
  },
  async addTransfer(transfer) {
    await updateDatabase((state) => { state.transfers.push(transfer); });
  },
};
