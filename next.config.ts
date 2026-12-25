import type { NextConfig } from "next";

const dev = process.env.NODE_ENV === "development";

// What a browser may do with our pages. Next.js puts small scripts inside the page, so inline scripts stay
// allowed; React escaping all text is what stops injected ones. Everything else must come from this app.
// form-action names Google and Microsoft because the sign-in buttons send people there.
const contentSecurityPolicy = [
  "default-src 'self'",
  `script-src 'self' 'unsafe-inline'${dev ? " 'unsafe-eval'" : ""}`,
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob:",
  "font-src 'self' data:",
  `connect-src 'self'${dev ? " ws:" : ""}`,
  "object-src 'none'",
  "base-uri 'none'",
  "frame-ancestors 'none'",
  "form-action 'self' https://accounts.google.com https://login.microsoftonline.com",
].join("; ");

const securityHeaders = [
  { key: "Content-Security-Policy", value: contentSecurityPolicy },
  { key: "X-Frame-Options", value: "DENY" },
  { key: "X-Content-Type-Options", value: "nosniff" },
  { key: "Referrer-Policy", value: "strict-origin" },
  { key: "Permissions-Policy", value: "camera=(), microphone=(), geolocation=(), payment=()" },
  { key: "Cross-Origin-Opener-Policy", value: "same-origin" },
  // Browsers ignore this one on http, so it does nothing on your own computer.
  ...(dev ? [] : [{ key: "Strict-Transport-Security", value: "max-age=31536000" }]),
];

const nextConfig: NextConfig = {
  poweredByHeader: false,
  headers: async () => [{ source: "/:path*", headers: securityHeaders }],
  // Dev-only badge: keep it clear of the sidebar (bottom left).
  devIndicators: process.env.DEMO_VIDEO ? false : { position: "bottom-right" },
  cacheComponents: true,
  partialPrefetching: true,
  // An uploaded list may be 2 MB (src/lib/upload/read.ts), plus the choices sent with it.
  experimental: { serverActions: { bodySizeLimit: "3mb" } },
  turbopack: {
    rules: {
      "*.css": {
        loaders: ["@tailwindcss/turbopack"],
        as: "*.css",
      },
    },
  },
};

export default nextConfig;
