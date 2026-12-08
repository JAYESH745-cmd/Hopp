import { ConvexHttpClient } from "convex/browser";
import { makeFunctionReference } from "convex/server";
import { z } from "zod";
import type { LocalDatabase } from "@contextbridge/shared-types";

const id = z.string().min(1).max(512);
const time = z.number().finite().nonnegative();
const provider = z.enum(["chatgpt", "claude", "gemini", "deepseek", "perplexity", "unknown"]);
const workspace = z.object({ id, name: z.string(), description: z.string().optional(), createdAt: time, updatedAt: time }).passthrough();
const conversation = z.object({ id, workspaceId: id, title: z.string(), activeProvider: provider, messageCount: z.number().int().nonnegative(), nextSequence: z.number().int().positive(), createdAt: time, updatedAt: time }).passthrough();
const session = z.object({ id, conversationId: id, provider, externalConversationId: z.string().optional(), sourceUrl: z.string().optional(), startedAt: time.optional(), endedAt: time.optional(), parentSessionId: id.optional() }).passthrough();
const attachment = z.object({ name: z.string(), mimeType: z.string(), size: z.number().nonnegative().optional(), available: z.boolean() }).passthrough();
const message = z.object({ id, conversationId: id, sessionId: id, provider, role: z.enum(["user", "assistant"]), content: z.string(), sequence: z.number().int().positive(), createdAt: time, contentHash: z.string(), externalMessageId: z.string().optional(), attachments: z.array(attachment).optional(), captureCopyOf: id.optional(), pinned: z.boolean().optional() }).passthrough();
const snapshot = z.object({ id, conversationId: id, version: z.number().int().positive(), coveredThroughSequence: z.number().int().nonnegative(), summary: z.string(), keyFacts: z.array(z.string()), decisions: z.array(z.string()), constraints: z.array(z.string()), unresolvedQuestions: z.array(z.string()), currentObjective: z.string(), estimatedTokens: z.number().nonnegative(), createdAt: time, manuallyEdited: z.boolean().optional() }).passthrough();
const transfer = z.object({ id, conversationId: id, sourceSessionId: id.optional(), destinationProvider: provider, contextSnapshotId: id.optional(), handoffId: id, handoffPrompt: z.string(), transferMode: z.enum(["full", "compact", "custom", "smart", "transcript", "hybrid"]), createdAt: time }).passthrough();
const dataSchema = z.object({ schemaVersion: z.literal(1), syncEnabled: z.boolean(), workspaces: z.array(workspace), conversations: z.array(conversation), sessions: z.array(session), messages: z.array(message), snapshots: z.array(snapshot), transfers: z.array(transfer) });
const keys = ["workspaces", "conversations", "sessions", "messages", "snapshots", "transfers"] as const;
export function parseVault(payload: string): LocalDatabase {
  const data: unknown = JSON.parse(payload);
  return dataSchema.parse(data) as unknown as LocalDatabase;
}
export function emptyVault(): LocalDatabase { return { schemaVersion: 1, syncEnabled: false, workspaces: [], conversations: [], sessions: [], messages: [], snapshots: [], transfers: [] }; }
function same(a: unknown, b: unknown) { return JSON.stringify(a) === JSON.stringify(b); }

/** Three-way merge tracks deletions and refuses divergent edits to the same record. */
export type ConflictResolution = "stop" | "local" | "cloud";
export function mergeVault(base: LocalDatabase, local: LocalDatabase, remote: LocalDatabase, resolution: ConflictResolution = "stop"): LocalDatabase {
  const output = emptyVault();
  for (const key of keys) {
    const baseMap = new Map(base[key].map((item) => [item.id, item]));
    const localMap = new Map(local[key].map((item) => [item.id, item]));
    const remoteMap = new Map(remote[key].map((item) => [item.id, item]));
    const combined: { id: string }[] = [];
    for (const id of new Set([...baseMap.keys(), ...localMap.keys(), ...remoteMap.keys()])) {
      const previous = baseMap.get(id), mine = localMap.get(id), theirs = remoteMap.get(id);
      const localChanged = !same(previous, mine), remoteChanged = !same(previous, theirs);
      const conflict = localChanged && remoteChanged && !same(mine, theirs);
      if (conflict && resolution === "stop") throw new Error(`Sync conflict in ${key} (${id}). Export both copies, then choose which side to keep for conflicting records.`);
      const value = conflict ? (resolution === "local" ? mine : theirs) : localChanged ? mine : theirs;
      if (value) combined.push(value);
    }
    // Each source is already typed by the corresponding collection key.
    (output[key] as { id: string }[]) = combined;
  }
  output.syncEnabled = local.syncEnabled;
  return output;
}

export interface SyncTransport {
  read(): Promise<{ revision: number; payload: string | null }>;
  write(expectedRevision: number, payload: string): Promise<{ revision: number }>;
}
export function convexTransport(url: string, token: string): SyncTransport {
  const parsed = new URL(url);
  if (parsed.protocol !== "https:" || !parsed.hostname.endsWith(".convex.cloud")) throw new Error("Enter an HTTPS Convex cloud deployment URL.");
  if (!token.trim()) throw new Error("Sign in and provide a current Convex token.");
  const client = new ConvexHttpClient(parsed.origin);
  client.setAuth(token.trim());
  const read = makeFunctionReference<"query", Record<string, never>, { revision: number; payload: string | null }>("sync:read");
  const write = makeFunctionReference<"mutation", { expectedRevision: number; payload: string }, { revision: number }>("sync:write");
  return { read: () => client.query(read, {}), write: (expectedRevision, payload) => client.mutation(write, { expectedRevision, payload }) };
}

export function contextService(url: string, token: string) {
  const parsed = new URL(url);
  if (parsed.protocol !== "https:" || !parsed.hostname.endsWith(".convex.cloud")) throw new Error("Enter an HTTPS Convex cloud deployment URL.");
  if (!token.trim()) throw new Error("Sign in to the context service first.");
  const client = new ConvexHttpClient(parsed.origin, { logger: false });
  client.setAuth(token.trim());
  type ContextMessage = { id: string; role: "user" | "assistant"; content: string; sequence: number; chunkIndex?: number; chunkCount?: number; startOffset?: number; endOffset?: number; codeFragment?: boolean };
  type ExtractionOptions = { mode: "smart" | "hybrid"; tokenBudget: number; totalMessages: number; latestUserSequence: number | null };
  const action = makeFunctionReference<"action", { messages: ContextMessage[]; options: ExtractionOptions }, { output: string; promptTokens: number; completionTokens: number }>("contextGeneration:extract");
  return { extract: (messages: ContextMessage[], options: ExtractionOptions) => client.action(action, { messages, options }) };
}

export async function synchronize(transport: SyncTransport, local: LocalDatabase, baseline: LocalDatabase, resolution: ConflictResolution = "stop"): Promise<LocalDatabase> {
  for (let attempt = 0; attempt < 3; attempt += 1) {
    const remote = await transport.read();
    const merged = mergeVault(baseline, local, remote.payload ? parseVault(remote.payload) : emptyVault(), resolution);
    try { await transport.write(remote.revision, JSON.stringify(merged)); return merged; }
    catch (error) { if (!(error instanceof Error) || !error.message.includes("SYNC_CONFLICT") || attempt === 2) throw error; }
  }
  throw new Error("Sync failed after retries.");
}

/** JWT claims identify the local baseline only; Convex verifies the token for authorization. */
export function baselineKey(url: string, token: string): string {
  try {
    const payload = token.split(".")[1];
    if (!payload) throw new Error();
    const claims = JSON.parse(atob(payload.replace(/-/g, "+").replace(/_/g, "/"))) as { iss?: string; sub?: string };
    if (!claims.iss || !claims.sub) throw new Error();
    return `contextbridge-sync:${new URL(url).origin}:${claims.iss}:${claims.sub}`;
  } catch { throw new Error("Invalid or expired-looking token; request a new one from the dashboard."); }
}
