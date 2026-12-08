"use client";

import { SignInButton, useAuth, useClerk } from "@clerk/nextjs";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { useState } from "react";
import { disconnectHoppExtension } from "../lib/extension-auth";

export function AccountLink() {
  if (!process.env.NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY) return <Link href="/sign-in">Sign in</Link>;
  return <ClerkAccountLink />;
}

export function DashboardLink({ className = "", label = "Dashboard" }: { className?: string; label?: string }) {
  if (!process.env.NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY) return null;
  return <SignedInDashboardLink className={className} label={label} />;
}

function SignedInDashboardLink({ className, label }: { className: string; label: string }) {
  const { isLoaded, isSignedIn } = useAuth();
  if (!isLoaded || !isSignedIn) return null;
  return <Link href="/dashboard" className={className}>{label}</Link>;
}

function ClerkAccountLink() {
  const { isLoaded, isSignedIn, userId } = useAuth();
  const { signOut } = useClerk();
  const pathname = usePathname();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(false);

  async function endSession() {
    if (!userId) return;
    setBusy(true);
    setError(false);
    try {
      await signOut(async () => {
        await disconnectHoppExtension(userId).catch(() => undefined);
        window.location.replace("/");
      });
    } catch {
      setError(true);
      setBusy(false);
    }
  }

  if (!isLoaded) return <span role="status">Checking account…</span>;
  if (!isSignedIn && pathname === "/extension/connect") return null;
  if (!isSignedIn) return (
    <SignInButton mode="modal" fallbackRedirectUrl="/dashboard" signUpFallbackRedirectUrl="/dashboard">
      <button type="button" className="button small">Sign in</button>
    </SignInButton>
  );
  return <><button type="button" className="button small" disabled={busy} onClick={() => void endSession()}>{busy ? "Signing out…" : "Sign out"}</button>{error && <span role="alert">Sign-out failed. Try again.</span>}</>;
}
