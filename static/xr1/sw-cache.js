/* Libreda V1 XR V1 Service Worker 高速化キャッシュ
   1) UV ランタイム（bundle / client / config / handler）: RAM + CacheStorage 二層キャッシュ。
   2) 書き換え済み静的アセット（script / style / font / image）:
      - RAM LRU キャッシュ（最大 16MB・150件）で再ヒットを <1ms に短縮
      - CacheStorage ハンドルを使い回し、毎回の caches.open() IPC を削減
      - 同一アセットへの同時重複フェッチを 1 本に集約（in-flight coalescing）
   3) リンクホバー先読み（Instant Click バッファ）:
      - ホバー/タッチ開始時にプロキシ経由で次ページ HTML を先読みし、クリック時に即応答（12秒TTL・1回使い切り）
*/
(function () {
  var RUNTIME_PREFIX = 'libreda-xr1-runtime-';
  var ASSET_CACHE = 'libreda-xr1-assets-v1';
  var RUNTIME = ['/xr1/xr.bundle.js', '/xr1/xr.client.js', '/xr1/xr.config.js', '/xr1/xr.handler.js'];
  var MAX_AGE_CAP = 7 * 24 * 3600;
  var MIN_MAX_AGE = 30;
  var MAX_ENTRIES = 1200;
  var MAX_BYTES = 8 * 1024 * 1024;
  var MAX_MEDIA_BYTES = 3 * 1024 * 1024;
  var EXPIRES_HEADER = 'x-tc-cache-expires';
  var noStoreUrls = new Set();
  var putCount = 0;

  // CacheStorage ハンドルを使い回す + ディスク存在インデックス（未登録キーの Disk IPC を 0ms でスキップ）
  var _runtimeCachePromise = null;
  var _assetCachePromise = null;
  var diskKnownKeys = null;
  var diskIndexReady = false;
  function runtimeCacheName() { return RUNTIME_PREFIX + String(self.__tcSwBuild || 'dev'); }
  function getRuntimeCache() {
    if (!_runtimeCachePromise) _runtimeCachePromise = caches.open(runtimeCacheName());
    return _runtimeCachePromise;
  }
  function getAssetCache() {
    if (!_assetCachePromise) _assetCachePromise = caches.open(ASSET_CACHE);
    return _assetCachePromise;
  }
  function initDiskIndex() {
    if (diskKnownKeys) return;
    diskKnownKeys = new Set();
    getAssetCache().then(function (c) { return c.keys(); }).then(function (reqs) {
      for (var i = 0; i < reqs.length; i++) diskKnownKeys.add(reqs[i].url);
      diskIndexReady = true;
    }).catch(function () { diskIndexReady = true; });
  }
  initDiskIndex();

  // RAM LRU キャッシュ（最大 32MB・350件: X 等の画像多数タイムライン向け）
  var RAM_MAX_BYTES = 32 * 1024 * 1024;
  var RAM_MAX_ITEMS = 350;
  var RAM_MAX_SINGLE = 3 * 1024 * 1024;
  var ramMap = new Map();
  var ramBytes = 0;

  function ramGet(key) {
    var entry = ramMap.get(key);
    if (!entry) return null;
    if (entry.exp <= Date.now()) {
      ramMap.delete(key);
      ramBytes -= entry.size;
      return null;
    }
    ramMap.delete(key);
    ramMap.set(key, entry);
    return new Response(entry.buf, {
      status: entry.status,
      statusText: entry.statusText,
      headers: new Headers(entry.headers),
    });
  }

  function ramSet(key, buf, status, statusText, headersList, exp) {
    if (!buf || buf.byteLength > RAM_MAX_SINGLE) return;
    var old = ramMap.get(key);
    if (old) {
      ramMap.delete(key);
      ramBytes -= old.size;
    }
    while ((ramBytes + buf.byteLength > RAM_MAX_BYTES || ramMap.size >= RAM_MAX_ITEMS) && ramMap.size > 0) {
      var k0 = ramMap.keys().next().value;
      var v0 = ramMap.get(k0);
      ramMap.delete(k0);
      if (v0) ramBytes -= v0.size;
    }
    ramMap.set(key, { buf: buf, size: buf.byteLength, status: status, statusText: statusText, headers: headersList, exp: exp });
    ramBytes += buf.byteLength;
  }

  function precacheRuntime() {
    return getRuntimeCache().then(function (c) {
      return Promise.all(RUNTIME.map(function (p) {
        return fetch(p, { cache: 'no-cache' }).then(function (r) { if (r.ok) return c.put(p, r); }).catch(function () {});
      }));
    }).catch(function () {});
  }

  function cleanupRuntime() {
    var keep = runtimeCacheName();
    return caches.keys().then(function (keys) {
      return Promise.all(keys.filter(function (k) {
        return (k.indexOf(RUNTIME_PREFIX) === 0 || k.indexOf('tc-xr1-runtime-') === 0) && k !== keep;
      }).map(function (k) { return caches.delete(k); }));
    }).catch(function () {});
  }

  function warmRuntimeRam() {
    getRuntimeCache().then(function (c) {
      return Promise.all(RUNTIME.map(function (p) {
        var rKey = 'rt:' + p;
        if (ramMap.has(rKey)) return;
        return c.match(p).then(function (hit) {
          return hit || fetch(p, { cache: 'no-cache' }).then(function (r) {
            if (r.ok) { try { c.put(p, r.clone()); } catch (e) {} return r; }
            return null;
          });
        }).then(function (res) {
          if (!res) return;
          return res.arrayBuffer().then(function (buf) {
            var hdrs = [];
            res.headers.forEach(function (v, k) {
              if (k.toLowerCase() !== 'cache-control') hdrs.push([k, v]);
            });
            hdrs.push(['cache-control', 'public, max-age=86400']);
            ramSet(rKey, buf, res.status, res.statusText, hdrs, Date.now() + 6 * 3600 * 1000);
          });
        }).catch(function () {});
      }));
    }).catch(function () {});
  }
  warmRuntimeRam();

  self.addEventListener('install', function (event) { event.waitUntil(precacheRuntime()); });
  self.addEventListener('activate', function (event) { event.waitUntil(cleanupRuntime()); warmRuntimeRam(); });

  async function runtime(request) {
    if (request.method !== 'GET') return null;
    var u = new URL(request.url);
    if (u.origin !== self.location.origin || u.search || RUNTIME.indexOf(u.pathname) < 0) return null;
    var rKey = 'rt:' + u.pathname;
    var ramHit = ramGet(rKey);
    if (ramHit) return ramHit;
    try {
      var c = await getRuntimeCache();
      var hit = await c.match(u.pathname);
      if (hit) {
        var copy = hit.clone();
        copy.arrayBuffer().then(function (buf) {
          var hdrs = [];
          copy.headers.forEach(function (v, k) { hdrs.push([k, v]); });
          ramSet(rKey, buf, copy.status, copy.statusText, hdrs, Date.now() + 3600 * 1000);
        }).catch(function () {});
        return hit;
      }
      var r = await fetch(u.pathname, { cache: 'no-cache' });
      if (r.ok) { try { await c.put(u.pathname, r.clone()); } catch (e) {} }
      return r;
    } catch (e) {
      return null;
    }
  }

  function assetKey(remote, dest) {
    return remote + (remote.indexOf('?') < 0 ? '?' : '&') + '__tc_dest=' + dest;
  }

  function isAssetRequest(request) {
    var d = request.destination;
    return request.method === 'GET' &&
      (d === 'script' || d === 'style' || d === 'font' || d === 'image') &&
      !request.headers.has('range');
  }

  function maxBytesFor(dest) {
    return (dest === 'image' || dest === 'font') ? MAX_MEDIA_BYTES : MAX_BYTES;
  }

  function cacheLifetime(res) {
    if (res.status !== 200) return 0;
    var cc = String(res.headers.get('cache-control') || '').toLowerCase();
    if (/(^|,)\s*(no-store|no-cache|private)\b/.test(cc)) return 0;
    var vary = String(res.headers.get('vary') || '').toLowerCase();
    if (/\*|cookie|authorization/.test(vary)) return 0;
    var m = /(?:^|,)\s*(?:s-maxage|max-age)\s*=\s*(\d+)/.exec(cc);
    var maxAge = m ? parseInt(m[1], 10) : 0;
    if (!maxAge) {
      var expHdr = res.headers.get('expires');
      if (expHdr) {
        var expTs = Date.parse(expHdr);
        if (!isNaN(expTs)) maxAge = Math.floor((expTs - Date.now()) / 1000);
      }
    }
    var age = parseInt(res.headers.get('age') || '0', 10) || 0;
    var life = Math.min(maxAge, MAX_AGE_CAP) - age;
    return life >= MIN_MAX_AGE ? life : 0;
  }

  function normalize(u) { try { return new URL(String(u)).href; } catch (e) { return String(u); } }
  function markNoStore(remote) { if (remote) noStoreUrls.add(normalize(remote)); }

  async function matchAsset(request, remote) {
    if (!remote || !isAssetRequest(request)) return null;
    var key = assetKey(remote, request.destination);
    var ramHit = ramGet(key);
    if (ramHit) return ramHit;
    if (diskIndexReady && diskKnownKeys && !diskKnownKeys.has(key)) return null;
    try {
      var c = await getAssetCache();
      var hit = await c.match(key);
      if (!hit) return null;
      var exp = Number(hit.headers.get(EXPIRES_HEADER) || 0);
      if (exp <= Date.now()) {
        c.delete(key);
        if (diskKnownKeys) diskKnownKeys.delete(key);
        return null;
      }
      var headers = new Headers(hit.headers);
      headers.delete(EXPIRES_HEADER);
      var res = new Response(hit.body, { status: hit.status, statusText: hit.statusText, headers: headers });
      // 次回さらに高速化するため RAM へ昇格
      var clone = res.clone();
      clone.arrayBuffer().then(function (buf) {
        var hdrs = [];
        headers.forEach(function (v, k) { hdrs.push([k, v]); });
        ramSet(key, buf, res.status, res.statusText, hdrs, exp);
      }).catch(function () {});
      return res;
    } catch (e) {
      return null;
    }
  }

  function trim(c) {
    return c.keys().then(function (keys) {
      var extra = keys.length - MAX_ENTRIES;
      var jobs = [];
      for (var i = 0; i < extra; i++) jobs.push(c.delete(keys[i]));
      return Promise.all(jobs);
    });
  }

  function storeAsset(request, remote, res, waitUntil) {
    try {
      if (!remote || !res || !isAssetRequest(request)) return res;
      var tainted = noStoreUrls.delete(String(remote)) | noStoreUrls.delete(normalize(remote));
      var life = cacheLifetime(res);
      if (tainted || !life) return res;
      var limit = maxBytesFor(request.destination);
      var len = Number(res.headers.get('content-length') || 0);
      if (len > limit) return res;
      var key = assetKey(remote, request.destination);
      var exp = Date.now() + life * 1000;
      var copy = res.clone();
      var job = (async function () {
        var buf = await copy.arrayBuffer();
        if (buf.byteLength > limit) return;
        var hdrs = [];
        copy.headers.forEach(function (v, k) { hdrs.push([k, v]); });
        ramSet(key, buf, copy.status, copy.statusText, hdrs, exp);
        var headers = new Headers(copy.headers);
        headers.set(EXPIRES_HEADER, String(exp));
        var c = await getAssetCache();
        await c.put(key, new Response(buf, { status: copy.status, statusText: copy.statusText, headers: headers }));
        if (diskKnownKeys) diskKnownKeys.add(key);
        if (++putCount % 25 === 0) await trim(c);
      })().catch(function () {});
      if (waitUntil) { try { waitUntil(job); } catch (e) {} }
    } catch (e) {}
    return res;
  }

  // 同一静的アセットの同時重複リクエスト集約（in-flight coalescing）
  var inFlight = new Map();
  async function coalesceAsset(request, remote, fetcher) {
    if (!remote || !isAssetRequest(request)) return fetcher();
    var key = assetKey(remote, request.destination);
    var existing = inFlight.get(key);
    if (existing) {
      try {
        var shared = await existing;
        if (shared) return shared.clone();
      } catch (e) {}
    }
    var p = (async function () {
      try {
        return await fetcher();
      } finally {
        inFlight.delete(key);
      }
    })();
    inFlight.set(key, p);
    var out = await p;
    return out;
  }

  // リンクホバー先読みバッファ（12秒 TTL・最大6件・1回使い切り）
  var PREFETCH_TTL = 12000;
  var PREFETCH_MAX = 6;
  var prefetchMap = new Map();

  function putPrefetchNav(remote, promise) {
    if (!remote) return;
    var key = normalize(remote);
    if (prefetchMap.has(key)) return;
    while (prefetchMap.size >= PREFETCH_MAX) {
      var oldest = prefetchMap.keys().next().value;
      prefetchMap.delete(oldest);
    }
    prefetchMap.set(key, { promise: promise, exp: Date.now() + PREFETCH_TTL });
  }

  async function takePrefetchNav(remote) {
    if (!remote) return null;
    var key = normalize(remote);
    var entry = prefetchMap.get(key);
    if (!entry) return null;
    prefetchMap.delete(key);
    if (entry.exp <= Date.now()) return null;
    try {
      var res = await entry.promise;
      if (res && res.ok) return res;
    } catch (e) {}
    return null;
  }

  self.TCSwCache = {
    runtime: runtime,
    matchAsset: matchAsset,
    storeAsset: storeAsset,
    markNoStore: markNoStore,
    coalesceAsset: coalesceAsset,
    putPrefetchNav: putPrefetchNav,
    takePrefetchNav: takePrefetchNav,
  };
})();
