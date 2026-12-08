"use client";

import { SignIn, useAuth } from "@clerk/nextjs";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect } from "react";

export function WebsiteSignIn() {
  const { isLoaded, isSignedIn } = useAuth();
  const router = useRouter();

  useEffect(() => {
    if (isLoaded && isSignedIn) router.replace("/dashboard");
  }, [isLoaded, isSignedIn, router]);

  if (!isLoaded) return <p role="status">Loading sign-in…</p>;
  if (isSignedIn) return <p role="status">You’re signed in. <Link href="/dashboard">Open your dashboard</Link>.</p>;
  return <SignIn path="/sign-in" routing="path" fallbackRedirectUrl="/dashboard" signUpFallbackRedirectUrl="/dashboard" />;
}
