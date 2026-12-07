/* ── Libreda V1 PWA Service Worker ──────────────────────────────
   ホーム画面に追加 (PWA インストール) を成立させ、
   アプリシェル(トップページ)をオフラインでも開けるようにするための
   最小限のキャッシュを担当する。

   プロキシ用の XR V1 サービスワーカー (/xr1/sw.js, scope:/xr1-service/)
   とは完全に別物。プロキシ通信・Bare・WebSocket・API・ユーザーデータには
   一切手を出さない。
*/

const CACHE = "libreda-v1-shell-v5";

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
    p.startsWith("/bare/") ||         // Bare サーバー
    p.startsWith("/xr1/") ||          // XR V1 アセット / SW
    p.startsWith("/xr1-service/") ||  // XR V1 プロキシ
    p.startsWith("/baremux/") ||      // bare-mux
    p.startsWith("/pages/") ||        // ブラウザUI画面
    p.startsWith("/css/") ||          // ブラウザUIスタイル
    p.startsWith("/js/") ||           // ブラウザUIスクリプト
    p.startsWith("/worksheets/") ||   // 旧互換パス
    p.startsWith("/api/") ||          // News / Version API
    p.startsWith("/wisp")             // wisp WebSocket 等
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
