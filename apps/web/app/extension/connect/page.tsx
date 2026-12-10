"use client";

import { useAuth, useClerk } from "@clerk/nextjs";
import { convexTransport } from "@contextbridge/sync";
import { useSearchParams } from "next/navigation";
import { Suspense, useCallback, useEffect, useRef, useState } from "react";
import { rememberHoppExtension, sendToHopp } from "../../../lib/extension-auth";

function Connect() {
  const { isLoaded, isSignedIn, getToken } = useAuth();
  const { openSignIn, openSignUp } = useClerk();
  const [status, setStatus] = useState("Checking your sign-in…");
  const started = useRef(false);
  const opened = useRef<string | null>(null);
  const params = useSearchParams();
  const extensionId = params.get("extension") ?? "";
  const nonce = params.get("nonce") ?? "";
  const validRequest = /^[a-p]{32}$/.test(extensionId) && /^[a-f0-9-]{36}$/.test(nonce);
  const returnTo = `/extension/connect?${new URLSearchParams({ extension: extensionId, nonce })}`;
  const signingUp = params.get("flow") === "signup";

  const openDialog = useCallback(() => {
    if (signingUp) {
      openSignUp({ forceRedirectUrl: returnTo, signInForceRedirectUrl: returnTo });
    } else {
      openSignIn({ forceRedirectUrl: returnTo, signUpForceRedirectUrl: returnTo });
    }
  }, [openSignIn, openSignUp, returnTo, signingUp]);

  useEffect(() => {
    if (!isLoaded || isSignedIn || !validRequest) return;
    function openWhenVisible() {
      // The extension also opens this route in a background tab to renew a session.
      if (document.visibilityState !== "visible" || opened.current === returnTo) return;
      opened.current = returnTo;
      openDialog();
    }
    openWhenVisible();
    document.addEventListener("visibilitychange", openWhenVisible);
    return () => document.removeEventListener("visibilitychange", openWhenVisible);
  }, [isLoaded, isSignedIn, openDialog, returnTo, validRequest]);

  useEffect(() => {
    if (!isLoaded || !isSignedIn || !validRequest || started.current) return;
    started.current = true;
    void (async () => {
      try {
        const url = process.env.NEXT_PUBLIC_CONVEX_URL;
        if (!url) throw new Error("The account service is not configured yet.");
        let token: string | null;
        try { token = await getToken({ template: "convex" }); }
        catch { throw new Error("Your website account is signed in, but the account service is not configured. Ask the Hopp administrator to enable the Convex integration."); }
        if (!token) throw new Error("Your sign-in expired. Please sign in again.");
        // Verify the token with the configured backend before sending it to Hopp.
        try { await convexTransport(url, token).read(); }
        catch { throw new Error("Signed in, but Hopp could not verify your account with the account service. Please try again later."); }
        const { pending, openDashboard } = await sendToHopp(extensionId, { kind: "hopp-website-sign-in", nonce, url, token });
        rememberHoppExtension(extensionId);
        if (!pending && openDashboard) {
          window.location.replace("/dashboard");
          return;
        }
        setStatus(pending ? "Sign-in succeeded. Return to Hopp and select Connect account to finish." : "Connected. You can close this tab and return to Hopp.");
      } catch (error) { setStatus(error instanceof Error ? error.message : "Could not connect Hopp."); }
    })();
  }, [extensionId, nonce, isLoaded, isSignedIn, getToken, validRequest]);
  if (!validRequest) return <p>Open this page from the Hopp extension to connect it.</p>;
  if (!isLoaded) return <p role="status">{status}</p>;
  if (!isSignedIn) {
    return <button type="button" className="button primary" onClick={openDialog}>{signingUp ? "Create account" : "Sign in"}</button>;
  }
  return <p role="status">{status}</p>;
}

export default function ExtensionConnectPage() {
  if (!process.env.NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY) return <main className="container"><h1>Sign-in is not configured</h1><p>Hopp needs its account service before it can connect the extension.</p></main>;
  return (
    <main className="auth-page">
      <section className="auth-connect">
        <h1>Connect Hopp</h1>
        <Suspense fallback={<p role="status">Checking your sign-in…</p>}><Connect /></Suspense>
      </section>
    </main>
  );
}
