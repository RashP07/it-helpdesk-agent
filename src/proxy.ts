import { NextResponse, type NextRequest } from "next/server";
import { SESSION_COOKIE } from "@/lib/auth/cookie";

/**
 * Quick check before a page renders: no session cookie means go to /login.
 * This only checks the cookie is there. The real check (is it valid, which role) happens
 * on the server in every page and action, via requireUser / requirePage.
 */
export function proxy(request: NextRequest) {
  const signedIn = request.cookies.has(SESSION_COOKIE);
  const { pathname } = request.nextUrl;

  if (pathname === "/") return NextResponse.redirect(new URL(signedIn ? "/chat" : "/login", request.url));
  if (!signedIn) return NextResponse.redirect(new URL("/login", request.url));
  return NextResponse.next();
}

export const config = {
  matcher: ["/", "/home/:path*", "/devices/:path*", "/articles/:path*", "/chat/:path*", "/requests/:path*", "/profile/:path*", "/feedback/:path*", "/analytics/:path*", "/approvals/:path*", "/tickets/:path*", "/people/:path*", "/audit/:path*", "/settings/:path*"],
};
