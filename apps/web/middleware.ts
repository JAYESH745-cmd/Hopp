import { clerkMiddleware } from "@clerk/nextjs/server";
import { NextResponse } from "next/server";

const authenticate = clerkMiddleware(async (auth, request) => {
  const pathname = request.nextUrl.pathname;
  if (pathname !== "/dashboard" && !pathname.startsWith("/dashboard/")) return;
  if (!(await auth()).userId) {
    return NextResponse.redirect(new URL("/sign-in", request.url));
  }
});

export default process.env.NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY ? authenticate : () => NextResponse.next();

export const config = { matcher: ["/dashboard/:path*", "/sign-in/:path*", "/extension/connect"] };
