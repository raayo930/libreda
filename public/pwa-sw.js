const CACHE = "libreda-v1-shell-v6";

const SHELL = [
  "/",
  "/index.html",
  "/manifest.webmanifest",
  "/icons/icon-192.png",
  "/icons/icon-512.png",
  "/icons/icon.svg",
];

self.addEventListener("install", (event) => {
  self.skipWaiting();
  event.waitUntil(
    caches.open(CACHE).then((cache) =>
      Promise.allSettled(SHELL.map((url) => cache.add(url)))
    )
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    (async () => {
      const keys = await caches.keys();
      await Promise.all(
        keys.filter((k) => k.startsWith("libreda-v1-shell-") && k !== CACHE).map((k) => caches.delete(k))
      );
      await self.clients.claim();
    })()
  );
});

function shouldBypass(url) {
  const p = url.pathname;
  return (
    p.startsWith("/bare/") ||
    p.startsWith("/velo/") ||
    p.startsWith("/velo-service/") ||
    p.startsWith("/xr1/") ||
    p.startsWith("/xr1-service/") ||
    p.startsWith("/baremux/") ||
    p.startsWith("/pages/") ||
    p.startsWith("/css/") ||
    p.startsWith("/js/") ||
    p.startsWith("/worksheets/") ||
    p.startsWith("/api/") ||
    p.startsWith("/wisp")
  );
}

self.addEventListener("fetch", (event) => {
  const req = event.request;
  if (req.method !== "GET") return;

  let url;
  try {
    url = new URL(req.url);
  } catch {
    return;
  }

  if (url.origin !== self.location.origin) return;
  if (shouldBypass(url)) return;

  if (req.mode === "navigate") {
    event.respondWith(
      fetch(req)
        .then((res) => {
          const copy = res.clone();
          caches.open(CACHE).then((c) => c.put("/", copy)).catch(() => {});
          return res;
        })
        .catch(async () => {
          const cached = (await caches.match(req)) || (await caches.match("/index.html")) || (await caches.match("/"));
          return cached || Response.error();
        })
    );
    return;
  }

  event.respondWith(
    caches.match(req).then((cached) => {
      const network = fetch(req)
        .then((res) => {
          if (res && res.status === 200 && res.type === "basic") {
            const copy = res.clone();
            caches.open(CACHE).then((c) => c.put(req, copy)).catch(() => {});
          }
          return res;
        })
        .catch(() => cached);
      return cached || network;
    })
  );
});

self.addEventListener("push", (event) => {
  event.waitUntil((async () => {
    let title = "Libreda";
    let body = "";
    let icon = "/icons/icon-192.png";
    let data = {};
    try {
      if (event.data) {
        const text = event.data.text();
        try {
          const json = JSON.parse(text);
          title = json.title || title;
          body = json.body || json.message || "";
          if (json.icon) icon = json.icon;
          data = json.data || json;
        } catch {
          body = text;
        }
      }
    } catch {}
    try {
      await self.registration.showNotification(title, { body, icon, badge: "/icons/icon-192.png", data });
    } catch {}
  })());
});

self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  const targetUrl = (event.notification && event.notification.data && event.notification.data.__libredaUrl) || "";
  event.waitUntil((async () => {
    try {
      const list = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
      const goClient = list.find((c) => c.url && (c.url.indexOf("/pages/browser.html") !== -1 || c.url.indexOf("/worksheets/go.html") !== -1)) || list[0];
      if (goClient) {
        if (targetUrl) {
          try { goClient.postMessage({ type: "tc-notification-click", url: targetUrl }); } catch {}
        }
        if (typeof goClient.focus === "function") await goClient.focus();
        return;
      }
      if (typeof self.clients.openWindow === "function") {
        await self.clients.openWindow("/pages/browser.html");
      }
    } catch {}
  })());
});
