import { defaultCache } from "@serwist/next/worker";
import type { PrecacheEntry, RuntimeCaching, SerwistGlobalConfig } from "serwist";
import { NetworkFirst, NetworkOnly, Serwist } from "serwist";

declare global {
  interface WorkerGlobalScope extends SerwistGlobalConfig {
    // Change this attribute's name to your `injectionPoint`.
    // `injectionPoint` is an InjectManifest option.
    // See https://serwist.pages.dev/docs/build/configuring
    __SW_MANIFEST: (PrecacheEntry | string)[] | undefined;
  }
}

declare const self: ServiceWorkerGlobalScope;

// HARD REQUIREMENT (docs/DESIGN.md §3 PWA row): never cache financial API
// responses offline. This NetworkOnly rule must come BEFORE `...defaultCache`
// below — Serwist/Workbox routing matches in array order, and defaultCache's
// own handling for these paths would otherwise take precedence.
//
// NOTE: `matcher` is matched against the full request URL (`url.href`), not
// just the pathname — a pathname-anchored RegExp like /^\/api\// will never
// match a real absolute URL and would silently fail to exclude anything. Use
// a RouteMatchCallback function and check `url.pathname` explicitly instead.
const networkOnlyApiRoutes: RuntimeCaching[] = [
  {
    matcher: ({ sameOrigin, url }) => sameOrigin && url.pathname.startsWith("/api/"),
    handler: new NetworkOnly(),
  },
];

/**
 * Navigations must go to the network first, ahead of `defaultCache`'s own
 * page handling below (routing matches in array order).
 *
 * Every page in this app is `force-dynamic` and renders live Prisma data, so
 * a cached HTML shell has almost no offline value — but it has a very real
 * cost: the cached document keeps referencing the PREVIOUS build's
 * content-hashed CSS/JS URLs. That is what made a fully-deployed redesign
 * stay invisible on an installed phone indefinitely, since the stale document
 * simply never asked for the new stylesheet. Network-first means a deploy
 * reaches the phone on its next online load, with no cache-version bump and
 * no reinstall; the cache is still there as an offline fallback.
 */
const freshNavigations: RuntimeCaching[] = [
  {
    matcher: ({ request, sameOrigin }) => sameOrigin && request.mode === "navigate",
    handler: new NetworkFirst({
      cacheName: "pages",
      networkTimeoutSeconds: 10,
    }),
  },
];

const serwist = new Serwist({
  precacheEntries: self.__SW_MANIFEST,
  skipWaiting: true,
  clientsClaim: true,
  navigationPreload: true,
  runtimeCaching: [...networkOnlyApiRoutes, ...freshNavigations, ...defaultCache],
});

serwist.addEventListeners();

/**
 * One-time forced cache purge for already-installed PWAs.
 *
 * `skipWaiting`/`clientsClaim` above make a NEW service worker take control
 * immediately, but they do nothing about the RUNTIME caches: those are keyed
 * by a stable `cacheName` ("pages", "static-style-assets", ...) and therefore
 * survive every service-worker update. A phone with the app on its home
 * screen keeps serving the cached HTML shell, which still references the
 * previous build's content-hashed CSS/JS URLs — so a redesign can be fully
 * deployed and still be invisible on that device indefinitely, no matter how
 * many times the app is closed and reopened.
 *
 * Bump PURGE_VERSION to force every installed client to drop its cached shell
 * once. The marker cache makes this run exactly once per version rather than
 * on every activation (which would defeat runtime caching entirely).
 *
 * Deliberately does NOT purge font/image caches — those are content-addressed
 * and expensive to refetch over cellular, and they can't hold a stale layout.
 */
const PURGE_VERSION = "purge-marker-v3-reskin";

const STALE_SHELL_CACHES = [
  "pages",
  "pages-rsc",
  "pages-rsc-prefetch",
  "next-data",
  "static-style-assets",
  "static-js-assets",
  "next-static-js-assets",
  "static-data-assets",
  "others",
];

self.addEventListener("activate", (event) => {
  event.waitUntil(
    (async () => {
      if (await caches.has(PURGE_VERSION)) return;

      await Promise.all(STALE_SHELL_CACHES.map((name) => caches.delete(name)));
      await caches.open(PURGE_VERSION);

      // Re-navigate any open window so it re-fetches through the now-empty
      // caches instead of sitting on the already-rendered stale document.
      const clients = (await self.clients.matchAll({
        type: "window",
      })) as readonly WindowClient[];
      for (const client of clients) {
        try {
          await client.navigate(client.url);
        } catch {
          // A client can refuse navigation (e.g. it's mid-unload). The purge
          // above still stands, so its next load is fresh regardless.
        }
      }
    })(),
  );
});
