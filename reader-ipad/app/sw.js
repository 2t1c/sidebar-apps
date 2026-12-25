// Keeps the app working offline. The app's own files are cached when installed and refreshed in the
// background; the API always goes to the network (the app keeps books and audio itself, in
// IndexedDB, in the "reader-audio-v1" cache and, for the live cloud voice, "listen-cloud-v1", and
// falls back to them when offline).
const VERSION = "reader-shell-v8";
const SHELL = [
  "./", "index.html", "manifest.webmanifest", "css/app.css",
  "js/theme-boot.js", "js/sync-model.js", "js/article-model.js", "js/highlight-model.js", "js/net.js", "js/narration-model.js", "js/narrator.js", "js/cloud-narrator.js", "js/audio.js", "js/reader.js", "js/library.js", "js/app.js",
  "shared/listen-model.js", "shared/book-model.js", "shared/book-store.js", "shared/audio-export-model.js", "shared/cloud-voice-model.js", "shared/pdf-view-model.js", "shared/book-parse.js",
  "shared/fonts/spectral.css", "shared/fonts/spectral-400-normal-latin.woff2", "shared/fonts/spectral-400-italic-latin.woff2", "shared/fonts/spectral-600-normal-latin.woff2",
  "shared/fonts/spectral-400-normal-latin-ext.woff2", "shared/fonts/spectral-400-normal-vietnamese.woff2",
  "icons/icon-192.png", "icons/icon-512.png", "icons/apple-touch-icon.png",
];

self.addEventListener("install", (event) => {
  event.waitUntil(caches.open(VERSION).then((cache) => cache.addAll(SHELL)).then(() => self.skipWaiting()));
});
self.addEventListener("activate", (event) => {
  event.waitUntil(caches.keys().then((keys) => Promise.all(keys.filter((k) => k.startsWith("reader-shell-") && k !== VERSION).map((k) => caches.delete(k)))).then(() => self.clients.claim()));
});

self.addEventListener("fetch", (event) => {
  const req = event.request;
  const url = new URL(req.url);
  if (req.method !== "GET" || url.origin !== location.origin) return;
  const scope = new URL(self.registration.scope);
  if (!url.pathname.startsWith(scope.pathname) || url.pathname.startsWith(scope.pathname + "api/")) return;
  // Opening the app (any page inside it) is the cached index.html.
  const key = req.mode === "navigate" ? new URL("index.html", scope).href : req;
  event.respondWith((async () => {
    const cache = await caches.open(VERSION);
    const hit = await cache.match(key, { ignoreSearch: req.mode === "navigate" });
    // Stale while revalidate: answer from the cache, refresh it from the network for next time.
    const fresh = fetch(req.mode === "navigate" ? new URL("index.html", scope).href : req).then((res) => {
      if (res.ok) cache.put(key, res.clone());
      return res;
    }).catch(() => null);
    if (hit) { event.waitUntil(fresh); return hit; }
    return (await fresh) || new Response("Offline", { status: 503, headers: { "Content-Type": "text/plain" } });
  })());
});
