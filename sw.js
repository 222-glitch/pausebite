// PauseBite service worker.
//
// Strategy: stale-while-revalidate for same-origin GETs, WITH a versioned cache.
// The version matters: app.js/storage.js/triage.js/i18n.js are separate ES-module
// requests, so revalidating them independently could otherwise leave a mixed-version
// module graph cached (new app.js + old storage.js = blank screen on next launch).
// Bumping CACHE wipes the whole generation atomically in activate().
//
// >>> BUMP THIS ON EVERY DEPLOY THAT CHANGES ANY .js FILE. <<<
const CACHE = "pausebite-v6";
const SHELL = "./index.html";
const ASSETS = ["./", SHELL, "./styles.css", "./app.js", "./triage.js",
  "./storage.js", "./i18n.js", "./share.js", "./qr.js",
  "./manifest.json", "./icon-192.png", "./icon-512.png"];

self.addEventListener("install", (e) => {
  e.waitUntil(
    caches.open(CACHE)
      // cache:"reload" bypasses the HTTP cache so a bump never re-caches stale assets
      .then((c) => c.addAll(ASSETS.map((u) => new Request(u, { cache: "reload" }))))
      .then(() => self.skipWaiting())
  );
});

self.addEventListener("activate", (e) => {
  e.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener("fetch", (e) => {
  if (e.request.method !== "GET" || !e.request.url.startsWith(self.location.origin)) return;
  e.respondWith(
    caches.match(e.request).then((hit) => {
      const refetch = fetch(e.request)
        .then((res) => {
          // only cache healthy same-origin responses — never 4xx/5xx/opaque
          if (res.ok && res.type === "basic") {
            const copy = res.clone();
            caches.open(CACHE).then((c) => c.put(e.request, copy));
          }
          return res;
        })
        // Offline: fall back to the cache, then to the app shell for navigations
        // (a URL with a query string is never a cache hit, and resolving to
        // undefined would make respondWith throw instead of opening the app).
        .catch(() => hit || caches.match(SHELL));
      // Keep the SW alive until the background refresh lands; on a cache hit
      // respondWith settles immediately and the browser may otherwise kill us.
      e.waitUntil(refetch);
      return hit || refetch.then((r) => r || Response.error());
    })
  );
});
