import type { NextConfig } from "next";
import pkg from "./package.json";

const nextConfig: NextConfig = {
  // module frames' CSP: proxy.ts
  // the desktop app (scripts/desktop.mjs) ships the self-contained server
  output: process.env.STANDALONE ? "standalone" : undefined,
  // shown on the desktop splash and in the sidebar footer
  env: { APP_VERSION: pkg.version },
  cacheComponents: true,
  partialPrefetching: true,
  turbopack: {
    // pin to this checkout: in a worktree (.claude/worktrees/*) Next otherwise picks the parent repo's workspace as
    // root, watches this .next/ as source, and the dev log it writes on each request triggers an endless reload
    root: import.meta.dirname,
    rules: {
      "*.css": {
        loaders: ["@tailwindcss/turbopack"],
        as: "*.css",
      },
    },
  },
};

export default nextConfig;
