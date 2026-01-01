import type { NextConfig } from "next";
import withSerwistInit from "@serwist/next";

// PWA service worker (docs/DESIGN.md §3 PWA row + CLAUDE.md Phase 0 bar).
//
// Next.js 16 defaults to Turbopack, which does not support webpack plugins
// (Serwist's Next integration wraps webpack). This project therefore runs
// `next dev --webpack` / `next build --webpack` (see package.json scripts)
// so this plugin works. Disabled entirely in development so the SW never
// interferes with HMR/RSC payloads.
const withSerwist = withSerwistInit({
  swSrc: "src/app/sw.ts",
  swDest: "public/sw.js",
  // Only ever active for real production builds (Serwist's own recommended
  // condition) — this also keeps it out of the way of `next typegen`/`next
  // dev --turbopack`, which run under a non-"production" NODE_ENV and don't
  // support webpack plugins at all.
  disable: process.env.NODE_ENV !== "production",
});

const nextConfig: NextConfig = {
  // `better-sqlite3` (pulled in transitively via
  // `@prisma/adapter-better-sqlite3`, docs/DESIGN.md §3/§6) ships a native
  // N-API addon (a `.node` binary). Without this, webpack bundles it like
  // ordinary JS, which breaks the addon's own binding-path resolution at
  // runtime ("Could not locate the bindings file") and 500s every server
  // request that touches `src/server/db.ts` — i.e. every page, since the
  // Import screen (and the dashboard) are server components that query
  // Prisma. `serverExternalPackages` (stable top-level option since
  // Next.js 15) tells Next to `require()` these packages from
  // node_modules at runtime instead of bundling them, matching how a
  // native addon actually needs to be loaded.
  serverExternalPackages: ["better-sqlite3", "@prisma/adapter-better-sqlite3"],
  experimental: {
    serverActions: {
      // Default is 1MB, too small for the Receipt
      // Capture upload (docs/DESIGN.md §8, Phase 4) — a compressed JPEG from
      // a modern phone camera is typically 1-8MB, so 15mb leaves comfortable
      // headroom above that range. Still namespaced under `experimental` in
      // Next.js 16 even though Server Actions themselves are stable.
      bodySizeLimit: "15mb",
    },
  },
};

export default withSerwist(nextConfig);
