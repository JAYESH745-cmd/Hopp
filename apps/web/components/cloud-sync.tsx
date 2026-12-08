"use client";

import { useAuth } from "@clerk/nextjs";
import Link from "next/link";
import { useState } from "react";
import { baselineKey, convexTransport, emptyVault, parseVault, synchronize } from "@contextbridge/sync";
import type { ConflictResolution } from "@contextbridge/sync";
import { loadState, saveState } from "../lib/local-store";

export function CloudSync() {
  if (!process.env.NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY || !process.env.NEXT_PUBLIC_CONVEX_URL) return <article className="card"><h3>Cloud synchronization</h3><p>Configure Clerk and Convex to enable sync. See the README for setup.</p></article>;
  return <ConfiguredCloudSync />;
}

function ConfiguredCloudSync() {
  const { isSignedIn, getToken, userId } = useAuth();
  const [consent, setConsent] = useState(false);
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);
  const [resolution, setResolution] = useState<ConflictResolution>("stop");
  const url = process.env.NEXT_PUBLIC_CONVEX_URL!;

  async function getConvexToken() {
    const token = await getToken({ template: "convex" });
    if (!token) throw new Error("Your session has expired. Sign in again.");
    return token;
  }
  async function sync() {
    if (!isSignedIn || !userId) return;
    setBusy(true);
    try {
      const token = await getConvexToken();
      const key = baselineKey(url, token);
      const saved = localStorage.getItem(key);
      const baseline = saved ? parseVault(saved) : emptyVault();
      const before = loadState(userId);
      const merged = await synchronize(convexTransport(url, token), before, baseline, resolution);
      if (JSON.stringify(loadState(userId)) !== JSON.stringify(before)) throw new Error("Local data changed during sync. Your local changes were retained; sync again.");
      saveState(merged, userId);
      localStorage.setItem(key, JSON.stringify(merged));
      setMessage("Sync complete. Reloading the dashboard…");
      window.location.reload();
    } catch (error) { setMessage(error instanceof Error ? error.message : "Sync failed. Your local data is unchanged."); }
    finally { setBusy(false); }
  }
  return <article className="card"><h3>Cloud synchronization</h3>{!isSignedIn ? <p><Link href="/sign-in">Sign in</Link> to use cloud sync.</p> : <><p>Sync sends your local conversations, summaries, and transfer history to your Convex deployment. Changes and deletions propagate between devices when you sync each one. Divergent edits stop for review by default.</p><label className="field" style={{ margin: "12px 0" }}><span>When the same record has conflicting changes</span><select value={resolution} onChange={(event) => setResolution(event.target.value as ConflictResolution)}><option value="stop">Stop and report the conflict</option><option value="local">Keep this device&apos;s version</option><option value="cloud">Keep the cloud version</option></select></label><p>Choosing a side replaces the other side only for conflicting records. Export your data first if needed.</p><label className="field" style={{ margin: "12px 0" }}><span><input type="checkbox" checked={consent} onChange={(event) => setConsent(event.target.checked)} /> I consent to syncing this data to my cloud deployment.</span></label><div className="toolbar"><button className="button" disabled={!consent || busy} onClick={() => void sync()}>{busy ? "Syncing…" : "Sync now"}</button></div><p>To connect the extension, open Hopp and choose Sign in on website.</p></>}{message && <p className="notice" role="status">{message}</p>}</article>;
}
