(function () {
  var RUNTIME_PREFIX = 'libreda-velo-runtime-';
  var ASSET_CACHE = 'libreda-velo-assets-v1';
  var RUNTIME = ['/velo/velo.bundle.js', '/velo/velo.client.js', '/velo/velo.config.js', '/velo/velo.handler.js'];
  var MAX_AGE_CAP = 7 * 24 * 3600;
  var MIN_MAX_AGE = 30;
  var MAX_ENTRIES = 1200;
  var MAX_BYTES = 8 * 1024 * 1024;
  var MAX_MEDIA_BYTES = 3 * 1024 * 1024;
  var EXPIRES_HEADER = 'x-tc-cache-expires';
  var SWR_HEADER = 'x-tc-cache-swr';
  var ETAG_HEADER = 'x-tc-cache-etag';
  var LM_HEADER = 'x-tc-cache-lm';
  var noStoreUrls = new Set();
  var revalidatingKeys = new Set();
  var putCount = 0;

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

  var RAM_MAX_BYTES = 32 * 1024 * 1024;
  var RAM_MAX_ITEMS = 350;
  var RAM_MAX_SINGLE = 3 * 1024 * 1024;
  var ramMap = new Map();
  var ramBytes = 0;
  var cacheHits = 0;
  var cacheMisses = 0;
  var swrHits = 0;

  function ramLookup(key) {
    var entry = ramMap.get(key);
    if (!entry) return null;
    var now = Date.now();
    var maxExp = entry.swrExp || entry.exp || 0;
    if (maxExp <= now) {
      ramMap.delete(key);
      ramBytes -= entry.size;
      return null;
    }
    ramMap.delete(key);
    ramMap.set(key, entry);
    return {
      fresh: now < entry.exp,
      entry: entry,
      response: new Response(entry.buf, {
        status: entry.status,
        statusText: entry.statusText,
        headers: new Headers(entry.headers),
      }),
    };
  }

  function ramGet(key) {
    var hit = ramLookup(key);
    return (hit && hit.fresh) ? hit.response : null;
  }

  function ramSet(key, buf, status, statusText, headersList, exp, swrExp, etag, lastMod) {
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
    ramMap.set(key, {
      buf: buf,
      size: buf.byteLength,
      status: status,
      statusText: statusText,
      headers: headersList,
      exp: exp,
      swrExp: swrExp || exp,
      etag: etag || '',
      lastMod: lastMod || '',
    });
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
        return (k.indexOf(RUNTIME_PREFIX) === 0 || k.indexOf('libreda-xr1-runtime-') === 0 || k.indexOf('tc-xr1-runtime-') === 0) && k !== keep;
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

  function computeCacheWindows(request, remote, res) {
    if (!res || res.status !== 200) return { freshSec: 0, swrSec: 0 };
    if (res.headers.has('set-cookie')) return { freshSec: 0, swrSec: 0 };
    if (/accounts\.google\.com|challenges\.cloudflare\.com|\/cdn-cgi\//i.test(String(remote || ''))) {
      return { freshSec: 0, swrSec: 0 };
    }
    var cc = String(res.headers.get('cache-control') || '').toLowerCase();
    if (/(^|,)\s*(no-store|private)\b/.test(cc)) return { freshSec: 0, swrSec: 0 };
    var vary = String(res.headers.get('vary') || '').toLowerCase();
    if (/\*|cookie|authorization/.test(vary)) return { freshSec: 0, swrSec: 0 };

    var hasNoCache = /(^|,)\s*(no-cache|must-revalidate)\b/.test(cc);
    var m = /(?:^|,)\s*(?:s-maxage|max-age)\s*=\s*(\d+)/.exec(cc);
    var maxAge = m ? parseInt(m[1], 10) : -1;
    var swrM = /(?:^|,)\s*stale-while-revalidate\s*=\s*(\d+)/.exec(cc);
    var explicitSwr = swrM ? parseInt(swrM[1], 10) : 0;

    if (maxAge < 0) {
      var expHdr = res.headers.get('expires');
      if (expHdr) {
        var expTs = Date.parse(expHdr);
        if (!isNaN(expTs)) maxAge = Math.max(0, Math.floor((expTs - Date.now()) / 1000));
      }
    }
    var age = parseInt(res.headers.get('age') || '0', 10) || 0;
    if (!hasNoCache && maxAge >= MIN_MAX_AGE) {
      var life = Math.min(maxAge, MAX_AGE_CAP) - age;
      if (life >= MIN_MAX_AGE) {
        var swr = explicitSwr > 0 ? Math.min(explicitSwr, MAX_AGE_CAP) : Math.min(Math.max(life, 3600), 24 * 3600);
        return { freshSec: life, swrSec: swr };
      }
    }

    var hasValidator = !!(res.headers.get('etag') || res.headers.get('last-modified'));
    if (hasValidator) {
      return { freshSec: 20, swrSec: 12 * 3600 };
    }

    if (!hasNoCache && maxAge < 0) {
      var dest = (request && request.destination) || '';
      var remStr = String(remote || '');
      if (dest === 'font' || /\.(?:woff2?|ttf|otf)(\?|$)/i.test(remStr) || /[._-][0-9a-f]{8,}\.(?:m?js|css|png|jpe?g|webp|avif|svg)(\?|$)/i.test(remStr)) {
        return { freshSec: 3600, swrSec: 24 * 3600 };
      }
      if (dest === 'script' || dest === 'style' || dest === 'image') {
        return { freshSec: 120, swrSec: 1800 };
      }
    }
    return { freshSec: 0, swrSec: 0 };
  }

  function normalize(u) { try { return new URL(String(u)).href; } catch (e) { return String(u); } }
  function markNoStore(remote) { if (remote) noStoreUrls.add(normalize(remote)); }

  function stripInternalHeaders(srcHeaders) {
    var headers = new Headers(srcHeaders);
    headers.delete(EXPIRES_HEADER);
    headers.delete(SWR_HEADER);
    headers.delete(ETAG_HEADER);
    headers.delete(LM_HEADER);
    return headers;
  }

  function triggerSwrRevalidate(key, request, remote, meta, revalidateOpts) {
    if (!revalidateOpts || typeof revalidateOpts.revalidate !== 'function') return;
    if (revalidatingKeys.has(key)) return;
    revalidatingKeys.add(key);
    var job = (async function () {
      try {
        var out = await revalidateOpts.revalidate({
          etag: (meta && meta.etag) || '',
          lastMod: (meta && meta.lastMod) || '',
        });
        if (!out) return;
        if (out.notModified) {
          var nextExp = Date.now() + 300 * 1000;
          var nextSwr = Date.now() + 12 * 3600 * 1000;
          var ramEntry = ramMap.get(key);
          if (ramEntry) {
            ramEntry.exp = nextExp;
            ramEntry.swrExp = nextSwr;
          }
          try {
            var c = await getAssetCache();
            var cur = await c.match(key);
            if (cur) {
              var buf = await cur.arrayBuffer();
              var h = new Headers(cur.headers);
              h.set(EXPIRES_HEADER, String(nextExp));
              h.set(SWR_HEADER, String(nextSwr));
              await c.put(key, new Response(buf, { status: cur.status, statusText: cur.statusText, headers: h }));
            }
          } catch (e) {}
          return;
        }
        if (out.gone) {
          var goneRam = ramMap.get(key);
          if (goneRam) {
            ramMap.delete(key);
            ramBytes -= goneRam.size;
          }
          if (diskKnownKeys) diskKnownKeys.delete(key);
          try { var cg = await getAssetCache(); await cg.delete(key); } catch (e) {}
          return;
        }
        if (out.response && out.response.status === 200) {
          storeAsset(request, remote, out.response);
        }
      } catch (e) {
      } finally {
        revalidatingKeys.delete(key);
      }
    })();
    if (revalidateOpts.waitUntil) { try { revalidateOpts.waitUntil(job); } catch (e) {} }
  }

  async function matchAsset(request, remote, revalidateOpts) {
    if (!remote || !isAssetRequest(request)) return null;
    var key = assetKey(remote, request.destination);
    var ramHit = ramLookup(key);
    if (ramHit) {
      cacheHits++;
      if (!ramHit.fresh) {
        swrHits++;
        triggerSwrRevalidate(key, request, remote, ramHit.entry, revalidateOpts);
      }
      return ramHit.response;
    }
    if (diskIndexReady && diskKnownKeys && !diskKnownKeys.has(key)) { cacheMisses++; return null; }
    try {
      var c = await getAssetCache();
      var hit = await c.match(key);
      if (!hit) { cacheMisses++; return null; }
      var now = Date.now();
      var exp = Number(hit.headers.get(EXPIRES_HEADER) || 0);
      var swrExp = Number(hit.headers.get(SWR_HEADER) || exp);
      var etag = hit.headers.get(ETAG_HEADER) || '';
      var lastMod = hit.headers.get(LM_HEADER) || '';
      if (swrExp <= now) {
        c.delete(key);
        if (diskKnownKeys) diskKnownKeys.delete(key);
        cacheMisses++;
        return null;
      }
      cacheHits++;
      var headers = stripInternalHeaders(hit.headers);
      var res = new Response(hit.body, { status: hit.status, statusText: hit.statusText, headers: headers });

      var clone = res.clone();
      clone.arrayBuffer().then(function (buf) {
        var hdrs = [];
        headers.forEach(function (v, k) { hdrs.push([k, v]); });
        ramSet(key, buf, res.status, res.statusText, hdrs, exp, swrExp, etag, lastMod);
      }).catch(function () {});

      if (exp <= now) {
        swrHits++;
        triggerSwrRevalidate(key, request, remote, { etag: etag, lastMod: lastMod }, revalidateOpts);
      }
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
      var win = computeCacheWindows(request, remote, res);
      if (tainted || (!win.freshSec && !win.swrSec)) return res;
      var limit = maxBytesFor(request.destination);
      var len = Number(res.headers.get('content-length') || 0);
      if (len > limit) return res;
      var key = assetKey(remote, request.destination);
      var now = Date.now();
      var exp = now + win.freshSec * 1000;
      var swrExp = exp + win.swrSec * 1000;
      var etag = res.headers.get('etag') || '';
      var lastMod = res.headers.get('last-modified') || '';
      var copy = res.clone();
      var job = (async function () {
        var buf = await copy.arrayBuffer();
        if (buf.byteLength > limit) return;
        var cleanHeaders = stripInternalHeaders(copy.headers);
        var hdrs = [];
        cleanHeaders.forEach(function (v, k) { hdrs.push([k, v]); });
        ramSet(key, buf, copy.status, copy.statusText, hdrs, exp, swrExp, etag, lastMod);
        var diskHeaders = new Headers(cleanHeaders);
        diskHeaders.set(EXPIRES_HEADER, String(exp));
        diskHeaders.set(SWR_HEADER, String(swrExp));
        if (etag) diskHeaders.set(ETAG_HEADER, etag);
        if (lastMod) diskHeaders.set(LM_HEADER, lastMod);
        var c = await getAssetCache();
        await c.put(key, new Response(buf, { status: copy.status, statusText: copy.statusText, headers: diskHeaders }));
        if (diskKnownKeys) diskKnownKeys.add(key);
        if (++putCount % 25 === 0) await trim(c);
      })().catch(function () {});
      if (waitUntil) { try { waitUntil(job); } catch (e) {} }
    } catch (e) {}
    return res;
  }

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

  function getStats() {
    return {
      ramItems: ramMap.size,
      ramBytes: ramBytes,
      diskItems: diskKnownKeys ? diskKnownKeys.size : 0,
      hits: cacheHits,
      swrHits: swrHits,
      misses: cacheMisses,
    };
  }

  self.TCSwCache = {
    runtime: runtime,
    matchAsset: matchAsset,
    storeAsset: storeAsset,
    markNoStore: markNoStore,
    coalesceAsset: coalesceAsset,
    putPrefetchNav: putPrefetchNav,
    takePrefetchNav: takePrefetchNav,
    getStats: getStats,
  };
})();

// 書き換え済み JS の再利用。UV の JS 書き換えは 1MB で数百ms〜1秒かかり、その間 SW 全体が止まる。
// 中身・URL・SW ビルドがすべて同じなら前回の結果を返す。
(function () {
  var NAME = 'libreda-velo-rewrite-v1';
  var MIN_LEN = 20000;
  var MAX_LEN = 8 * 1024 * 1024;
  var MAX_ENTRIES = 150;
  var puts = 0;

  async function lookup(src, context) {
    var bytes = new TextEncoder().encode(String(self.__tcSwBuild || '') + '\n' + context + '\n' + src);
    var digest = new Uint8Array(await crypto.subtle.digest('SHA-1', bytes));
    var hex = '';
    for (var i = 0; i < digest.length; i++) hex += digest[i].toString(16).padStart(2, '0');
    var key = self.location.origin + '/__tc_rw/' + hex;
    var hit = await (await caches.open(NAME)).match(key);
    return { src: src, key: key, out: hit ? await hit.text() : null };
  }

  async function save(key, out) {
    try {
      var c = await caches.open(NAME);
      await c.put(key, new Response(out));
      if (++puts % 20 === 0) {
        var keys = await c.keys();
        for (var i = 0; i < keys.length - MAX_ENTRIES; i++) await c.delete(keys[i]);
      }
    } catch (e) {}
  }

  function attach(resCtx) {
    var uv = resCtx.ultraviolet;
    var raw = resCtx.raw;
    if (!uv || !uv.js || !raw || typeof raw.text !== 'function') return;
    if (/\b(no-store|private)\b/i.test(String(resCtx.getHeader('cache-control') || ''))) return;

    var origRewrite = uv.js.rewrite;
    var origText = raw.text.bind(raw);
    var job = null;

    raw.text = async function () {
      var src = await origText();
      if (src.length >= MIN_LEN && src.length <= MAX_LEN) {
        try { job = await lookup(src, String(uv.meta.url) + '\n' + String(uv.meta.base)); } catch (e) {}
      }
      return src;
    };
    // uv.sw.js は js.rewrite(await raw.text()) の順で呼ぶので、差し替えは text() より前に行う
    uv.js.rewrite = function (src, data) {
      if (!job || src !== job.src) return origRewrite.call(this, src, data);
      if (job.out !== null) return job.out;
      var out = origRewrite.call(this, src, data);
      save(job.key, out);
      return out;
    };
  }

  self.TCRewriteCache = { attach: attach };
})();
