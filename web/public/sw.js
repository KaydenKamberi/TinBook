// Tinbook service worker: lets the app open and play saved books offline.
// - The page itself: network first, cached copy when offline.
// - Built files (/assets/, hashed names), the speech runtimes (/vendor/),
//   icons and fonts: cache first.
// - /api/ (Gutenberg) and voice downloads from other sites: never touched here
//   (voice models are cached by the speech libraries themselves).
const CACHE = "tinbook-v1";

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches
      .open(CACHE)
      .then((cache) => cache.addAll(["/", "/manifest.webmanifest", "/icons/icon-192.png"]))
      .then(() => self.skipWaiting()),
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) => Promise.all(keys.filter((k) => k.startsWith("tinbook-") && k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim()),
  );
});

self.addEventListener("fetch", (event) => {
  const request = event.request;
  if (request.method !== "GET") return;
  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;
  if (url.pathname.startsWith("/api/")) return;

  if (request.mode === "navigate") {
    event.respondWith(
      fetch(request)
        .then((response) => {
          const copy = response.clone();
          caches.open(CACHE).then((cache) => cache.put("/", copy));
          return response;
        })
        .catch(() => caches.match("/")),
    );
    return;
  }

  if (/^\/(assets|vendor|icons)\//.test(url.pathname) || url.pathname === "/manifest.webmanifest") {
    event.respondWith(
      caches.match(request).then(
        (hit) =>
          hit ??
          fetch(request).then((response) => {
            if (response.ok) {
              const copy = response.clone();
              caches.open(CACHE).then(async (cache) => {
                await cache.put(request, copy);
                if (url.pathname.startsWith("/vendor/")) await dropOldVendor(cache, url.pathname);
              });
            }
            return response;
          }),
      ),
    );
  }
});

// The speech runtimes live in /vendor/<version>/ (see web/src/lib/vendor.js).
// When a new version is fetched, the cached copies of older ones (60+ MB) go.
async function dropOldVendor(cache, pathname) {
  const current = pathname.split("/").slice(0, 3).join("/") + "/";
  for (const request of await cache.keys()) {
    const path = new URL(request.url).pathname;
    if (path.startsWith("/vendor/") && !path.startsWith(current)) await cache.delete(request);
  }
}
