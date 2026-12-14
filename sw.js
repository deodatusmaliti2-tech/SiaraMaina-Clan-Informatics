const CACHE_VERSION = "siaramaina-pwa-v22";
const STATIC_CACHE = `${CACHE_VERSION}-static`;
const DATA_CACHE = `${CACHE_VERSION}-data`;

const PRECACHE_URLS = [
  "./manifest.json",
  "./icon.svg",
  "./siaramaina-logo.png",
  "./branchStructure.js",
  "./googleSheetsService.js",
  "./appEnhancements.js",
  "./clanUxSuite.js",
  "./clanHeritageSuite.js"
];

function fetchWithTimeout(req, init, timeoutMs) {
  return new Promise((resolve, reject) => {
    let settled = false;
    const timer = setTimeout(() => {
      if (!settled) {
        settled = true;
        reject(new Error("Network timeout"));
      }
    }, timeoutMs);
    fetch(req, init)
      .then((res) => {
        if (!settled) {
          settled = true;
          clearTimeout(timer);
          resolve(res);
        }
      })
      .catch((err) => {
        if (!settled) {
          settled = true;
          clearTimeout(timer);
          reject(err);
        }
      });
  });
}

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches.open(STATIC_CACHE)
      .then((cache) => Promise.allSettled(PRECACHE_URLS.map((url) => cache.add(url))))
      .then(() => self.skipWaiting())
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches.keys().then((keys) =>
      Promise.all(
        keys
          .filter((key) => key !== STATIC_CACHE && key !== DATA_CACHE)
          .map((key) => caches.delete(key))
      )
    ).then(() => self.clients.claim())
  );
});

self.addEventListener("message", (event) => {
  if (event.data && event.data.type === "SKIP_WAITING") {
    self.skipWaiting();
  }
});

self.addEventListener("fetch", (event) => {
  const req = event.request;
  if (req.method !== "GET") return;

  let url;
  try {
    url = new URL(req.url);
  } catch (_e) {
    return;
  }

  // Only handle same-origin requests
  if (url.origin !== self.location.origin) return;

  // NEVER intercept hosting proxy auth/cookie-check routes (e.g. /__cookie_check.html, /__auth/*)
  if (
    url.pathname.startsWith("/__") ||
    url.pathname.includes("cookie_check") ||
    url.search.includes("return_url=")
  ) {
    return;
  }

  // Never cache SSE streams, auth endpoints, admin endpoints, or backup downloads
  if (
    url.pathname.startsWith("/api/sync/stream") ||
    url.pathname.startsWith("/api/auth/") ||
    url.pathname.startsWith("/api/admin/") ||
    url.pathname.startsWith("/api/db/") ||
    url.pathname.startsWith("/api/users") ||
    url.pathname.startsWith("/api/contact") ||
    url.pathname.startsWith("/api/sheets/")
  ) {
    return;
  }

  // Network-first with offline cache fallback for public members dataset
  // Only cache unauthenticated (Viewer-redacted) responses so role transitions never mix cached headers/PII
  if (url.pathname === "/api/members") {
    const hasAuthHeader = Boolean(req.headers.get("authorization") || req.headers.get("x-firebase-id-token"));
    const isFreshQuery = url.searchParams.has("fresh");
    event.respondWith(
      fetch(req, { cache: "no-store" })
        .then((networkRes) => {
          if (!hasAuthHeader && networkRes && networkRes.ok && networkRes.status === 200 && !networkRes.redirected) {
            const ct = (networkRes.headers.get("content-type") || "").toLowerCase();
            if (ct.includes("application/json")) {
              const copy = networkRes.clone();
              caches.open(DATA_CACHE).then((cache) => cache.put("/api/members", copy)).catch(() => {});
            }
          }
          return networkRes;
        })
        .catch(() => (isFreshQuery ? Promise.reject(new Error("Offline during fresh fetch")) : caches.match("/api/members")))
    );
    return;
  }

  // Skip any other /api/* requests so fresh server state is always returned
  if (url.pathname.startsWith("/api/")) return;

  // Navigation requests: fast network-with-timeout (2.8s) falling back to cached shell on slow mobile links,
  // while continuing to refresh cache in the background so repeat mobile loads never stall.
  if (req.mode === "navigate") {
    event.respondWith((async () => {
      const cache = await caches.open(STATIC_CACHE);
      const networkPromise = fetch(req, { cache: "no-cache" }).then((networkRes) => {
        if (
          networkRes &&
          networkRes.ok &&
          networkRes.status === 200 &&
          !networkRes.redirected &&
          networkRes.type === "basic"
        ) {
          const checkCopy = networkRes.clone();
          const storeCopy = networkRes.clone();
          checkCopy.text().then((txt) => {
            if (txt && txt.includes("SiaraMaina Clan Informatics")) {
              cache.put("./", storeCopy).catch(() => {});
            }
          }).catch(() => {});
        }
        return networkRes;
      });

      const cached = (await cache.match("./")) || (await caches.match("./")) || (await caches.match("/"));
      if (cached) {
        // Race network against a 2.6s timeout so slow mobile connections render instantly from cache while updating in background
        try {
          return await Promise.race([
            networkPromise,
            new Promise((resolve) => setTimeout(() => resolve(cached), 2600))
          ]);
        } catch (_err) {
          return cached;
        }
      }

      try {
        return await networkPromise;
      } catch (_err) {
        return new Response(
          "<!DOCTYPE html><html><head><meta charset='utf-8'><meta name='viewport' content='width=device-width,initial-scale=1'><title>SiaraMaina Offline</title></head><body style='font-family:system-ui,sans-serif;background:#064e3b;color:#fff;display:grid;place-items:center;min-height:100vh;margin:0;padding:24px;text-align:center;'><div><h1>SiaraMaina Clan Informatics</h1><p>You are currently offline. Reconnect to refresh the clan archive.</p></div></body></html>",
          { headers: { "Content-Type": "text/html; charset=utf-8" } }
        );
      }
    })());
    return;
  }

  // Scripts & manifest: stale-while-revalidate for instant mobile startup + background freshness
  if (url.pathname.endsWith(".js") || url.pathname.endsWith("/manifest.json")) {
    event.respondWith(
      caches.open(STATIC_CACHE).then((cache) =>
        cache.match(req).then((cached) => {
          const networkFetch = fetchWithTimeout(req, { cache: "no-cache" }, 6000)
            .then((networkRes) => {
              if (networkRes && networkRes.ok && networkRes.status === 200 && !networkRes.redirected && networkRes.type === "basic") {
                cache.put(req, networkRes.clone()).catch(() => {});
              }
              return networkRes;
            })
            .catch(() => cached);
          return cached || networkFetch;
        })
      )
    );
    return;
  }

  // Icons & images: stale-while-revalidate for crisp instant rendering
  event.respondWith(
    caches.match(req).then((cached) => {
      const networkFetch = fetch(req)
        .then((networkRes) => {
          if (networkRes && networkRes.ok && networkRes.status === 200 && !networkRes.redirected && networkRes.type === "basic") {
            const copy = networkRes.clone();
            caches.open(STATIC_CACHE).then((cache) => cache.put(req, copy)).catch(() => {});
          }
          return networkRes;
        })
        .catch(() => cached);
      return cached || networkFetch;
    })
  );
});
