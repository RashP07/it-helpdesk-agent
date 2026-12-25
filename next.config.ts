import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  // Dev-only badge: keep it clear of the sidebar (bottom left).
  devIndicators: process.env.DEMO_VIDEO ? false : { position: "bottom-right" },
  cacheComponents: true,
  partialPrefetching: true,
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
