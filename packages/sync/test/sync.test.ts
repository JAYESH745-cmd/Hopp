import { afterEach, describe, expect, it, vi } from "vitest";
import { makeFunctionReference } from "convex/server";
import { convexTest } from "convex-test";
import schema from "../../../convex/schema";
import { emptyVault, mergeVault, synchronize } from "../src";
import type { SyncTransport } from "../src";

const workspace = (name: string) => ({ id: "one", name, createdAt: 1, updatedAt: 1 });
const vault = (name?: string) => ({ ...emptyVault(), workspaces: name ? [workspace(name)] : [] });
const read = makeFunctionReference<"query", Record<string, never>, { revision: number; payload: string | null }>("sync:read");
const write = makeFunctionReference<"mutation", { expectedRevision: number; payload: string }, { revision: number }>("sync:write");
const extract = makeFunctionReference<"action", { messages: Array<{ id: string; role: "user" | "assistant"; content: string; sequence: number }> }, { output: string }>("contextGeneration:extract");

describe("three-way cloud sync", () => {
  it("merges additions and propagates a deletion from either device", () => {
    const base = vault("first");
    expect(mergeVault(base, vault(), base).workspaces).toEqual([]);
    const remote = { ...base, workspaces: [...base.workspaces, { ...workspace("second"), id: "two" }] };
    expect(mergeVault(base, base, remote).workspaces).toHaveLength(2);
  });
  it("rejects simultaneous edits and edit-versus-delete", () => {
    expect(() => mergeVault(vault("original"), vault("local"), vault("remote"))).toThrow(/conflict/);
    expect(() => mergeVault(vault("original"), vault(), vault("remote"))).toThrow(/conflict/);
    expect(mergeVault(vault("original"), vault("local"), vault("remote"), "cloud").workspaces[0]?.name).toBe("remote");
    expect(mergeVault(vault("original"), vault(), vault("remote"), "local").workspaces).toEqual([]);
  });
  it("retries a stale revision and preserves local data", async () => {
    let writes = 0;
    const transport: SyncTransport = { read: async () => ({ revision: writes, payload: null }), write: async () => { writes++; if (writes === 1) throw new Error("SYNC_CONFLICT"); return { revision: writes }; } };
    expect((await synchronize(transport, vault("local"), emptyVault())).workspaces[0]?.name).toBe("local");
    expect(writes).toBe(2);
  });
});

describe("Convex sync authorization", () => {
  const modules = { "./_generated/api.js": async () => ({}), "./sync.ts": () => import("../../../convex/sync"), "./workspaces.ts": () => import("../../../convex/workspaces"), "./conversations.ts": () => import("../../../convex/conversations") };
  it("rejects anonymous access and isolates signed-in users", async () => {
    const t = convexTest(schema, modules);
    await expect(t.query(read, {})).rejects.toThrow("Unauthorized");
    await expect(t.mutation(write, { expectedRevision: 0, payload: JSON.stringify(vault()) })).rejects.toThrow("Unauthorized");
    const alice = t.withIdentity({ subject: "alice", issuer: "https://issuer.example" });
    const bob = t.withIdentity({ subject: "bob", issuer: "https://issuer.example" });
    await alice.mutation(write, { expectedRevision: 0, payload: JSON.stringify(vault("private")) });
    expect((await bob.query(read, {})).payload).toBeNull();
    expect((await alice.query(read, {})).payload).toContain("private");
    await expect(alice.mutation(write, { expectedRevision: 0, payload: JSON.stringify(vault()) })).rejects.toThrow("SYNC_CONFLICT");
  });
  it("syncs two device stores and propagates deletion through the authenticated backend", async () => {
    const t = convexTest(schema, modules).withIdentity({ subject: "alice", issuer: "https://issuer.example" });
    const transport: SyncTransport = { read: () => t.query(read, {}), write: (expectedRevision, payload) => t.mutation(write, { expectedRevision, payload }) };
    const extension = await synchronize(transport, vault("from extension"), emptyVault());
    const dashboard = await synchronize(transport, emptyVault(), emptyVault());
    expect(dashboard.workspaces[0]?.name).toBe("from extension");
    await synchronize(transport, vault(), extension);
    const updatedDashboard = await synchronize(transport, dashboard, dashboard);
    expect(updatedDashboard.workspaces).toEqual([]);
  });
  it("blocks access to another user's workspace and conversation", async () => {
    const t = convexTest(schema, modules);
    const alice = t.withIdentity({ subject: "alice", issuer: "https://issuer.example" });
    const bob = t.withIdentity({ subject: "bob", issuer: "https://issuer.example" });
    const createWorkspace = makeFunctionReference<"mutation", { name: string }, string>("workspaces:create");
    const createConversation = makeFunctionReference<"mutation", { workspaceId: string; title: string; activeProvider: "chatgpt" }, string>("conversations:create");
    const getConversation = makeFunctionReference<"query", { id: string }, unknown>("conversations:get");
    const workspaceId = await alice.mutation(createWorkspace, { name: "Private" });
    const id = await alice.mutation(createConversation, { workspaceId, title: "Private", activeProvider: "chatgpt" });
    await expect(bob.query(getConversation, { id })).rejects.toThrow();
    await expect(bob.mutation(createConversation, { workspaceId, title: "Intrusion", activeProvider: "chatgpt" })).rejects.toThrow();
    await expect(t.query(getConversation, { id })).rejects.toThrow("Unauthorized");
  });
});

describe("context service authorization", () => {
  const modules = { "./_generated/api.js": async () => ({}), "./contextGeneration.ts": () => import("../../../convex/contextGeneration"), "./contextLimits.ts": () => import("../../../convex/contextLimits") };
  const messages = [{ id: "m1", role: "user" as const, content: "Hello", sequence: 1 }];
  afterEach(() => { vi.unstubAllGlobals(); vi.unstubAllEnvs(); });
  it("rejects anonymous requests and accepts only authenticated bounded requests", async () => {
    vi.stubEnv("GROQ_API_KEY", "test-only-key");
    const fetcher = vi.fn(async () => new Response(JSON.stringify({ choices: [{ message: { content: "{}" }, finish_reason: "stop" }], usage: {} }), { status: 200 }));
    vi.stubGlobal("fetch", fetcher);
    const t = convexTest(schema, modules);
    await expect(t.action(extract, { messages })).rejects.toThrow("Sign in");
    expect(fetcher).not.toHaveBeenCalled();
    const alice = t.withIdentity({ subject: "alice", issuer: "https://issuer.example" });
    await expect(alice.action(extract, { messages: [{ ...messages[0]!, content: "x".repeat(25000) }] })).rejects.toThrow("too large");
    expect(fetcher).not.toHaveBeenCalled();
    expect((await alice.action(extract, { messages })).output).toBe("{}");
    expect(fetcher).toHaveBeenCalledOnce();
  });
  it("rate limits repeated authenticated requests before reaching the provider", async () => {
    vi.stubEnv("GROQ_API_KEY", "test-only-key");
    const fetcher = vi.fn(async () => new Response(JSON.stringify({ choices: [{ message: { content: "{}" }, finish_reason: "stop" }], usage: {} }), { status: 200 }));
    vi.stubGlobal("fetch", fetcher);
    const alice = convexTest(schema, modules).withIdentity({ subject: "alice", issuer: "https://issuer.example" });
    for (let i = 0; i < 10; i++) await alice.action(extract, { messages });
    await expect(alice.action(extract, { messages })).rejects.toThrow("limit reached");
    expect(fetcher).toHaveBeenCalledTimes(10);
  });
});
