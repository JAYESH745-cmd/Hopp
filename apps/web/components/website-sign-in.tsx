"use client";

import { SignIn, useAuth } from "@clerk/nextjs";
import { useRouter } from "next/navigation";
import { useEffect } from "react";

export function WebsiteSignIn() {
  const { isLoaded, isSignedIn } = useAuth();
  const router = useRouter();

  useEffect(() => {
    if (isLoaded && isSignedIn) router.replace("/");
  }, [isLoaded, isSignedIn, router]);

  if (!isLoaded) return <p role="status">Loading sign-in…</p>;
  if (isSignedIn) return <p role="status">Returning to Hopp…</p>;
  return <SignIn path="/sign-in" routing="path" forceRedirectUrl="/" signUpForceRedirectUrl="/" />;
}
