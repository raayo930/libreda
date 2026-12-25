importScripts('/velo/velo.bundle.js');
importScripts('/velo/velo.config.js');
importScripts(__uv$config.sw || '/velo/velo.sw.js');
importScripts('/js/adblock-rules.js');
importScripts('/js/adblock-sw.js');
importScripts('/velo/yt-diag.js');
importScripts('/velo/yt-pot.js');
importScripts('/velo/yt-fallback.js');
importScripts('/velo/sw-cache.js');

const xr = new UVServiceWorker();

(function attachDirectSwBareClient() {
  if (!xr || !xr.bareClient || typeof xr.bareClient.fetch !== 'function') return;
  const origBareFetch = xr.bareClient.fetch.bind(xr.bareClient);
  const HOP_BY_HOP = new Set([
    'connection', 'keep-alive', 'transfer-encoding', 'content-length',
    'upgrade', 'proxy-authenticate', 'proxy-authorization', 'te', 'trailer',
  ]);
  const NULL_BODY_STATUS = new Set([101, 204, 205, 304]);

  const MUX_TYPE_REQ = 1;
  const MUX_TYPE_HDR = 2;
  const MUX_TYPE_DATA = 3;
  const MUX_TYPE_END = 4;
  const MUX_TYPE_ERR = 5;
  const MUX_TYPE_CANCEL = 6;
  const _te = new TextEncoder();
  const _td = new TextDecoder();
  const _MUX_SUPPORTED_ENCODINGS = (() => {
    const out = [];
    if (typeof DecompressionStream === 'function') {
      for (const enc of ['gzip', 'deflate']) {
        try { new DecompressionStream(enc); out.push(enc); } catch (e) {}
      }
    }
    return out;
  })();
  const _MUX_ENC_SET = new Set(_MUX_SUPPORTED_ENCODINGS);
  let _muxWs = null;
  let _muxNextId = 1;
  let _muxBackoffUntil = 0;
  let _muxRequests = 0;
  let _bareRequests = 0;
  let _lastTransport = null;
  const _muxStreams = new Map();

  function _failAllMuxStreams(reason) {
    for (const [id, st] of _muxStreams.entries()) {
      _muxStreams.delete(id);
      if (!st.headersResolved) {
        st.headersResolved = true;
        st.rejectHeaders(new Error(reason));
      } else if (st.controller) {
        try { st.controller.error(new Error(reason)); } catch (e) {}
      }
    }
  }

  function _ensureMuxSocket() {
    if (typeof WebSocket === 'undefined') return null;
    if (_muxWs && (_muxWs.readyState === WebSocket.OPEN || _muxWs.readyState === WebSocket.CONNECTING)) {
      return _muxWs;
    }
    if (Date.now() < _muxBackoffUntil) return null;
    try {
      const wsProto = self.location.protocol === 'https:' ? 'wss:' : 'ws:';
      const ws = new WebSocket(wsProto + '//' + self.location.host + '/velo-mux');
      ws.binaryType = 'arraybuffer';
      ws.onmessage = (ev) => {
        if (!(ev.data instanceof ArrayBuffer) || ev.data.byteLength < 5) return;
        const dv = new DataView(ev.data);
        const type = dv.getUint8(0);
        const id = dv.getUint32(1, false);
        const st = _muxStreams.get(id);
        if (!st) return;

        if (type === MUX_TYPE_HDR) {
          if (ev.data.byteLength < 9) return;
          const metaLen = dv.getUint32(5, false);
          if (9 + metaLen > ev.data.byteLength) return;
          try {
            const meta = JSON.parse(_td.decode(new Uint8Array(ev.data, 9, metaLen)));
            const status = Number(meta.status || 200);
            const respHeaders = new Headers();
            const rawHeaders = meta.headers || {};
            for (const [k, v] of Object.entries(rawHeaders)) {
              if (Array.isArray(v)) {
                for (const item of v) { try { respHeaders.append(k, String(item)); } catch (e) {} }
              } else if (v != null) {
                try { respHeaders.set(k, String(v)); } catch (e) {}
              }
            }
            let body = null;
            if (!NULL_BODY_STATUS.has(status) && st.method !== 'HEAD') {
              body = new ReadableStream({
                start(controller) {
                  st.controller = controller;
                  if (st.queued.length) {
                    for (const chunk of st.queued) controller.enqueue(chunk);
                    st.queued.length = 0;
                  }
                  if (st.ended) {
                    try { controller.close(); } catch (e) {}
                  }
                },
                cancel() {
                  _muxStreams.delete(id);
                  if (_muxWs && _muxWs.readyState === WebSocket.OPEN) {
                    const cbuf = new ArrayBuffer(5);
                    const cdv = new DataView(cbuf);
                    cdv.setUint8(0, MUX_TYPE_CANCEL);
                    cdv.setUint32(1, id, false);
                    try { _muxWs.send(cbuf); } catch (e) {}
                  }
                },
              });
              if (meta.muxEncoding && _MUX_ENC_SET.has(meta.muxEncoding)) {
                body = body.pipeThrough(new DecompressionStream(meta.muxEncoding));
              }
            }
            const resolvedUrl = meta.finalUrl || st.url;
            const out = new Response(body, { status, statusText: meta.statusText || '', headers: respHeaders });
            Object.defineProperty(out, 'rawHeaders', { value: rawHeaders, configurable: true });
            Object.defineProperty(out, 'finalURL', { value: resolvedUrl, configurable: true });
            st.headersResolved = true;
            st.resolveHeaders(out);
          } catch (err) {
            _muxStreams.delete(id);
            if (!st.headersResolved) { st.headersResolved = true; st.rejectHeaders(err); }
          }
          return;
        }
        if (type === MUX_TYPE_DATA) {
          const chunk = new Uint8Array(ev.data.slice(5));
          if (st.controller) {
            try { st.controller.enqueue(chunk); } catch (e) {}
          } else {
            st.queued.push(chunk);
          }
          return;
        }
        if (type === MUX_TYPE_END) {
          _muxStreams.delete(id);
          st.ended = true;
          if (st.controller) {
            try { st.controller.close(); } catch (e) {}
          }
          return;
        }
        if (type === MUX_TYPE_ERR) {
          _muxStreams.delete(id);
          const msg = ev.data.byteLength > 5 ? _td.decode(new Uint8Array(ev.data, 5)) : 'mux error';
          if (!st.headersResolved) {
            st.headersResolved = true;
            st.rejectHeaders(new Error(msg));
          } else if (st.controller) {
            try { st.controller.error(new Error(msg)); } catch (e) {}
          }
        }
      };
      ws.onclose = () => {
        if (_muxWs === ws) _muxWs = null;
        _muxBackoffUntil = Date.now() + 2000;
        _failAllMuxStreams('mux closed');
      };
      ws.onerror = () => {
        if (_muxWs === ws) _muxWs = null;
        _muxBackoffUntil = Date.now() + 3000;
        _failAllMuxStreams('mux error');
      };
      _muxWs = ws;
      return ws;
    } catch (e) {
      _muxBackoffUntil = Date.now() + 5000;
      return null;
    }
  }

  function _muxFetch(urlHref, method, headersObj, followRedirects) {
    const ws = _ensureMuxSocket();
    if (!ws || ws.readyState !== WebSocket.OPEN) return null;
    const id = (_muxNextId = (_muxNextId + 1) & 0x7fffffff) || 1;
    const metaPayload = { url: urlHref, method, headers: headersObj };
    if (_MUX_SUPPORTED_ENCODINGS.length) metaPayload.acceptMuxEnc = _MUX_SUPPORTED_ENCODINGS;
    if (followRedirects) metaPayload.followRedirects = true;
    const metaBytes = _te.encode(JSON.stringify(metaPayload));
    const frame = new Uint8Array(9 + metaBytes.length);
    const dv = new DataView(frame.buffer);
    dv.setUint8(0, MUX_TYPE_REQ);
    dv.setUint32(1, id, false);
    dv.setUint32(5, metaBytes.length, false);
    frame.set(metaBytes, 9);

    return new Promise((resolve, reject) => {
      const st = {
        url: urlHref,
        method,
        headersResolved: false,
        resolveHeaders: resolve,
        rejectHeaders: reject,
        controller: null,
        queued: [],
        ended: false,
      };
      _muxStreams.set(id, st);
      try {
        ws.send(frame);
      } catch (e) {
        _muxStreams.delete(id);
        reject(e);
      }
    });
  }

  function splitBareHeaders(base, jsonStr) {
    const MAX_CHUNK = 3072;
    if (jsonStr.length <= MAX_CHUNK) {
      base['x-bare-headers'] = jsonStr;
      return base;
    }
    let idx = 0;
    for (let pos = 0; pos < jsonStr.length; pos += MAX_CHUNK) {
      base['x-bare-headers-' + idx] = ';' + jsonStr.slice(pos, pos + MAX_CHUNK);
      idx++;
    }
    return base;
  }

  function readBareResponseHeaders(resHeaders) {
    let raw = resHeaders.get('x-bare-headers');
    if (!raw) {
      const parts = [];
      for (let i = 0; ; i++) {
        const part = resHeaders.get('x-bare-headers-' + i);
        if (part == null) break;
        parts.push(part.startsWith(';') ? part.slice(1) : part);
      }
      raw = parts.join('');
    }
    if (!raw) return {};
    try { return JSON.parse(raw) || {}; } catch (e) { return {}; }
  }

  xr.bareClient.fetch = async function directSwBareFetch(remote, init) {
    const urlStr = String(remote || '');
    if (!/^https?:\/\//i.test(urlStr)) {
      return origBareFetch(remote, init);
    }
    try {
      const u = new URL(urlStr);
      const opts = init || {};
      const method = String(opts.method || 'GET').toUpperCase();
      const h = {};
      const srcHeaders = opts.headers;
      if (srcHeaders && typeof srcHeaders.forEach === 'function') {
        srcHeaders.forEach((v, k) => {
          const lk = String(k).toLowerCase();
          if (!HOP_BY_HOP.has(lk) && v != null) h[lk] = String(v);
        });
      } else if (srcHeaders && typeof srcHeaders === 'object') {
        for (const [k, v] of Object.entries(srcHeaders)) {
          const lk = String(k).toLowerCase();
          if (!HOP_BY_HOP.has(lk) && v != null) h[lk] = Array.isArray(v) ? v.join(', ') : String(v);
        }
      }
      h['host'] = u.host;
      h['accept-encoding'] = 'gzip, deflate, br';
      const destHdr = String(h['sec-fetch-dest'] || '').toLowerCase();
      const canFollowSub = (method === 'GET' || method === 'HEAD') && !h['range'] && !!destHdr &&
        destHdr !== 'document' && destHdr !== 'iframe' && destHdr !== 'frame';

      if ((method === 'GET' || method === 'HEAD') && !h['range']) {
        const muxPromise = _muxFetch(u.href, method, h, canFollowSub);
        if (muxPromise) {
          try {
            const muxOut = await muxPromise;
            _muxRequests++;
            _lastTransport = 'mux';
            return muxOut;
          } catch (muxErr) {

          }
        }
      }

      const bareBase = {
        'x-bare-url': u.href,
        'x-bare-pass-status': '206, 304',
      };
      if (canFollowSub) bareBase['x-velo-follow-redirects'] = '1';
      const bareHeaders = splitBareHeaders(bareBase, JSON.stringify(h));

      const fetchInit = {
        method,
        headers: bareHeaders,
        redirect: 'manual',
      };
      if (method !== 'GET' && method !== 'HEAD' && opts.body != null) {
        if (typeof ReadableStream !== 'undefined' && opts.body instanceof ReadableStream) {
          fetchInit.body = opts.body;
          fetchInit.duplex = 'half';
        } else {
          fetchInit.body = opts.body;
        }
      }

      const bareRes = await fetch('/bare/v3/', fetchInit);
      _bareRequests++;
      _lastTransport = 'bare';
      const status = Number(bareRes.headers.get('x-bare-status') || bareRes.status || 200);
      const statusText = bareRes.headers.get('x-bare-status-text') || '';
      const finalUrl = bareRes.headers.get('x-velo-final-url') || u.href;
      const rawHeaders = readBareResponseHeaders(bareRes.headers);

      const respHeaders = new Headers();
      for (const [k, v] of Object.entries(rawHeaders)) {
        if (Array.isArray(v)) {
          for (const item of v) { try { respHeaders.append(k, String(item)); } catch (e) {} }
        } else if (v != null) {
          try { respHeaders.set(k, String(v)); } catch (e) {}
        }
      }

      const body = NULL_BODY_STATUS.has(status) ? null : bareRes.body;
      const out = new Response(body, { status, statusText, headers: respHeaders });
      Object.defineProperty(out, 'rawHeaders', { value: rawHeaders, configurable: true });
      Object.defineProperty(out, 'finalURL', { value: finalUrl, configurable: true });
      return out;
    } catch (e) {
      return origBareFetch(remote, init);
    }
  };

  self.__xr1EnsureMux = _ensureMuxSocket;
  self.__veloMuxFetch = (urlHref, method, headersObj, followRedirects) => {
    const p = _muxFetch(urlHref, method, headersObj, followRedirects);
    if (!p) return null;
    return p.then((r) => { _muxRequests++; _lastTransport = 'mux'; return r; });
  };
  self.__veloCountBare = () => { _bareRequests++; _lastTransport = 'bare'; };
  self.__veloGetTransportStats = () => {
    let muxState = 'closed';
    if (_muxWs) {
      if (_muxWs.readyState === WebSocket.OPEN) muxState = 'open';
      else if (_muxWs.readyState === WebSocket.CONNECTING) muxState = 'connecting';
    }
    return {
      muxState,
      activeStreams: _muxStreams.size,
      muxRequests: _muxRequests,
      bareRequests: _bareRequests,
      lastTransport: _lastTransport,
    };
  };
  try { _ensureMuxSocket(); } catch (e) {}
})();

self.addEventListener('install', () => { self.skipWaiting(); });
self.addEventListener('activate', (event) => {
  event.waitUntil((async () => {
    try { await self.clients.claim(); } catch (e) {}
    try { if (typeof self.__xr1EnsureMux === 'function') self.__xr1EnsureMux(); } catch (e) {}
  })());
});

self.addEventListener('message', (event) => {
  const d = event && event.data;
  if (!d || typeof d !== 'object') return;
  if (d.type === 'xr1-warm-mux') {
    try { if (typeof self.__xr1EnsureMux === 'function') self.__xr1EnsureMux(); } catch (e) {}
  } else if (d.type === 'velo-get-status') {
    const replyPort = event.ports && event.ports[0];
    const replySource = event.source;
    const p = (async () => {
      const transport = (typeof self.__veloGetTransportStats === 'function')
        ? self.__veloGetTransportStats()
        : { muxState: 'closed', activeStreams: 0, muxRequests: 0, bareRequests: 0, lastTransport: null };
      const cache = (self.TCSwCache && typeof self.TCSwCache.getStats === 'function')
        ? self.TCSwCache.getStats()
        : null;
      const adblockOn = (self.TCAdblock && typeof self.TCAdblock.isEnabled === 'function')
        ? await self.TCAdblock.isEnabled()
        : false;
      const payload = {
        type: 'velo-status',
        engine: 'Velo V1',
        build: self.__tcSwBuild || '',
        swActive: true,
        transport,
        cache,
        adblockEnabled: adblockOn,
      };
      if (replyPort) replyPort.postMessage(payload);
      else if (replySource && typeof replySource.postMessage === 'function') replySource.postMessage(payload);
    })().catch(() => {});
    if (event.waitUntil) event.waitUntil(p);
  }
});

const SITE_UA_CACHE = 'tc-ext-v1';
const SITE_UA_KEY = '/__tc_site_ua';
const UA_DESKTOP = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
const UA_MOBILE = 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_6 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.6 Mobile/15E148 Safari/604.1';
let _siteUaModes = {};
let _siteUaLoaded = false;

async function loadSiteUaModes() {
  if (_siteUaLoaded) return;
  try {
    const c = await caches.open(SITE_UA_CACHE);
    const r = await c.match(SITE_UA_KEY);
    if (r) {
      const parsed = JSON.parse(await r.text());
      if (parsed && typeof parsed === 'object') _siteUaModes = parsed;
    }
  } catch (e) {}
  _siteUaLoaded = true;
}

function getSiteUaOverride(hostname, refHostname) {
  if (!_siteUaModes) return null;
  const candidates = [];
  if (hostname) candidates.push(String(hostname).toLowerCase().replace(/^www\./, ''));
  if (refHostname) {
    const rh = String(refHostname).toLowerCase().replace(/^www\./, '');
    if (rh && !candidates.includes(rh)) candidates.push(rh);
  }
  for (const h of candidates) {
    for (const [k, mode] of Object.entries(_siteUaModes)) {
      const d = String(k).toLowerCase().replace(/^www\./, '');
      if (h === d || h.endsWith('.' + d)) {
        if (mode === 'desktop') return UA_DESKTOP;
        if (mode === 'mobile') return UA_MOBILE;
      }
    }
  }
  return null;
}

self.addEventListener('message', (e) => {
  const d = e.data;
  if (!d) return;
  if (d.type === 'tc-site-ua') {
    _siteUaModes = (d.modes && typeof d.modes === 'object') ? d.modes : {};
    _siteUaLoaded = true;
    const p = caches.open(SITE_UA_CACHE)
      .then((c) => c.put(SITE_UA_KEY, new Response(JSON.stringify(_siteUaModes))))
      .catch(() => {});
    if (e.waitUntil) e.waitUntil(p);
    return;
  }

  if ((d.type === 'libreda-prefetch' || d.type === 'velo-prefetch-nav' || d.type === 'xr1-prefetch-nav') && typeof d.url === 'string' && d.url.indexOf(self.location.origin + __uv$config.prefix) === 0) {
    try {
      const remote = __uv$config.decodeUrl(d.url.slice((self.location.origin + __uv$config.prefix).length).split('#')[0]);
      if (!remote || !/^https?:\/\//i.test(remote)) return;

      if (/accounts\.google\.com|challenges\.cloudflare\.com|\/cdn-cgi\/|logout|signout/i.test(remote)) return;
      const req = new Request(d.url, { method: 'GET', credentials: 'same-origin', redirect: 'follow' });
      const fakeEvent = { request: req, waitUntil: (pr) => { if (e.waitUntil) e.waitUntil(pr); } };
      const job = (async () => {
        if (!_siteUaLoaded) await loadSiteUaModes();
        const res = await xr.fetch(fakeEvent);
        return sanitizeFinalResponse(res, 'document');
      })().catch(() => null);
      self.TCSwCache.putPrefetchNav(remote, job);
      if (e.waitUntil) e.waitUntil(job);
    } catch (err) {}
  }
});

const STRIP_SEC_RESPONSE_HEADERS = [
  'content-security-policy',
  'content-security-policy-report-only',
  'x-webkit-csp',
  'x-content-security-policy',
  'cross-origin-embedder-policy',
  'cross-origin-embedder-policy-report-only',
  'cross-origin-opener-policy',
  'cross-origin-opener-policy-report-only',
  'cross-origin-resource-policy',
  'x-frame-options',
  'x-content-type-options',
  'strict-transport-security',
  'permissions-policy',
  'feature-policy',
  'document-policy',
  'clear-site-data',
  'integrity-policy',
  'integrity-policy-report-only',
  'origin-isolation',
  'origin-agent-cluster',
  'speculation-rules',
  'nel',
  'report-to',
  'reporting-endpoints',
];

const VELO_TWO_LEVEL_SLDS = new Set([
  'co.jp', 'or.jp', 'ne.jp', 'ac.jp', 'go.jp', 'ed.jp', 'gr.jp', 'ad.jp',
  'co.uk', 'org.uk', 'ac.uk', 'gov.uk', 'me.uk',
  'com.au', 'net.au', 'org.au', 'edu.au', 'gov.au',
  'com.br', 'net.br', 'org.br', 'co.kr', 'or.kr',
  'com.cn', 'net.cn', 'org.cn', 'com.tw', 'org.tw',
  'com.hk', 'com.sg', 'co.nz', 'co.in', 'co.za',
]);

function _veloSiteRoot(hostname) {
  const h = String(hostname || '').toLowerCase().replace(/\.$/, '');
  if (!h || /^[\d.]+$/.test(h) || h.indexOf(':') >= 0) return h;
  const parts = h.split('.');
  if (parts.length <= 2) return h;
  const last2 = parts.slice(-2).join('.');
  if (VELO_TWO_LEVEL_SLDS.has(last2) && parts.length >= 3) {
    return parts.slice(-3).join('.');
  }
  return last2;
}

function _veloProxyHref(rawUrl, baseUrl) {
  try {
    const abs = new URL(String(rawUrl || '').trim(), baseUrl).href;
    if (!/^https?:\/\//i.test(abs)) return rawUrl;
    return self.location.origin + __uv$config.prefix + __uv$config.encodeUrl(abs);
  } catch (e) {
    return rawUrl;
  }
}

function _veloRewriteImportMapJson(jsonStr, baseUrl) {
  let map;
  try { map = JSON.parse(jsonStr); } catch (e) { return jsonStr; }
  if (!map || typeof map !== 'object' || Array.isArray(map)) return jsonStr;

  const isUrlLike = (spec) => /^(?:\/|\.\/|\.\.\/|https?:\/\/)/i.test(spec);
  const rewriteAddr = (val, isPrefix) => {
    if (typeof val !== 'string') return val;
    let parsed;
    try { parsed = new URL(val, baseUrl); } catch (e) { return val; }
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return val;
    parsed.hash = '';
    const href = parsed.href;
    if (isPrefix && href.endsWith('/')) {
      return self.location.origin + __uv$config.prefix + __uv$config.encodeUrl(href.slice(0, -1)) + '/';
    }
    return self.location.origin + __uv$config.prefix + __uv$config.encodeUrl(href);
  };
  const rewriteMapObj = (obj) => {
    if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return obj;
    const out = {};
    for (const [k, v] of Object.entries(obj)) {
      const isPrefix = k.endsWith('/');
      const rk = isUrlLike(k) ? rewriteAddr(k, isPrefix) : k;
      out[rk] = typeof v === 'string' ? rewriteAddr(v, isPrefix) : v;
    }
    return out;
  };

  if (map.imports && typeof map.imports === 'object') {
    map.imports = rewriteMapObj(map.imports);
  }
  if (map.scopes && typeof map.scopes === 'object') {
    const outScopes = {};
    for (const [scopeKey, scopeVal] of Object.entries(map.scopes)) {
      let parsedScope = null;
      try { parsedScope = new URL(scopeKey, baseUrl); } catch (e) {}
      const isRoot = parsedScope && parsedScope.pathname === '/' && !parsedScope.search && parsedScope.origin === new URL(baseUrl).origin;
      const rk = isRoot
        ? (self.location.origin + __uv$config.prefix)
        : rewriteAddr(scopeKey, false);
      const entries = rewriteMapObj(scopeVal);
      outScopes[rk] = rk in outScopes ? Object.assign({}, outScopes[rk], entries) : entries;
    }
    map.scopes = outScopes;
  }
  if (map.integrity) delete map.integrity;
  try { return JSON.stringify(map); } catch (e) { return jsonStr; }
}

function _veloRewriteRefreshValue(val, baseUrl) {
  return String(val || '').replace(/(url\s*=\s*)(["']?)([^"';\s]+)\2/i, (m, head, q, u) => {
    return head + q + _veloProxyHref(u, baseUrl) + q;
  });
}

function _veloPreprocessHtml(html, baseUrl) {
  if (typeof html !== 'string' || !html) return html;
  let out = html;
  if (/content-security-policy/i.test(out)) {
    out = out.replace(/<meta\b([^>]*?)\bhttp-equiv\s*=\s*(["']?)content-security-policy\2([^>]*)>/gi, '<meta$1data-velo-csp="1"$3>');
  }
  if (/\bintegrity\s*=/i.test(out)) {
    out = out.replace(/<(script|link)\b([^>]*?)>/gi, (tag, name, attrs) => {
      if (!/\bintegrity\s*=/i.test(attrs)) return tag;
      const cleaned = attrs.replace(/\s+\bintegrity\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi, '');
      return '<' + name + cleaned + '>';
    });
  }
  if (/importmap/i.test(out)) {
    out = out.replace(/(<script\b[^>]*\btype\s*=\s*["']?importmap["']?[^>]*>)([\s\S]*?)(<\/script>)/gi, (m, open, body, close) => {
      return open + _veloRewriteImportMapJson(body, baseUrl) + close;
    });
  }
  if (/http-equiv\s*=\s*["']?refresh\b/i.test(out)) {
    out = out.replace(/<meta\b[^>]*\bhttp-equiv\s*=\s*["']?refresh["']?[^>]*>/gi, (tag) => {
      return tag.replace(/(\bcontent\s*=\s*)(["'])([^"']*)\2/i, (cm, ch, q, cv) => {
        return ch + q + _veloRewriteRefreshValue(cv, baseUrl) + q;
      });
    });
  }
  return out;
}

const XR_HIGH_ENTROPY_HINTS = {
  'sec-ch-ua-arch': { key: 'architecture', kind: 'string' },
  'sec-ch-ua-bitness': { key: 'bitness', kind: 'string' },
  'sec-ch-ua-form-factors': { key: 'formFactors', kind: 'list' },
  'sec-ch-ua-full-version': { key: 'uaFullVersion', kind: 'string' },
  'sec-ch-ua-full-version-list': { key: 'fullVersionList', kind: 'list' },
  'sec-ch-ua-model': { key: 'model', kind: 'string' },
  'sec-ch-ua-platform-version': { key: 'platformVersion', kind: 'string' },
  'sec-ch-ua-wow64': { key: 'wow64', kind: 'boolean' },
};
const _xrAcceptedHints = new Map();
let _xrHintValues = null;
let _xrHintInitPromise = null;

function _xrSfString(v) {
  return '"' + String(v).replace(/\\/g, '\\\\').replace(/"/g, '\\"') + '"';
}
function _xrSfList(v) {
  if (!Array.isArray(v)) return null;
  if (v.length === 0) return '';
  return v.map((e) => (e && typeof e === 'object' && 'brand' in e)
    ? `${_xrSfString(e.brand)};v=${_xrSfString(e.version)}`
    : _xrSfString(String(e))).join(', ');
}
function _xrInitClientHints() {
  if (_xrHintValues !== null) return Promise.resolve();
  if (_xrHintInitPromise) return _xrHintInitPromise;
  const uaData = self.navigator && self.navigator.userAgentData;
  if (!uaData || typeof uaData.getHighEntropyValues !== 'function') {
    _xrHintValues = {};
    return Promise.resolve();
  }
  _xrHintInitPromise = uaData.getHighEntropyValues(Object.values(XR_HIGH_ENTROPY_HINTS).map((x) => x.key))
    .then((raw) => {
      const out = {};
      for (const [hdr, spec] of Object.entries(XR_HIGH_ENTROPY_HINTS)) {
        if (!raw || !(spec.key in raw)) continue;
        const val = raw[spec.key];
        if (spec.kind === 'list') {
          const s = _xrSfList(val);
          if (s !== null) out[hdr] = s;
        } else if (spec.kind === 'boolean') {
          out[hdr] = val ? '?1' : '?0';
        } else if (val !== undefined && val !== null) {
          out[hdr] = _xrSfString(String(val));
        }
      }
      _xrHintValues = out;
    })
    .catch(() => { _xrHintValues = {}; });
  return _xrHintInitPromise;
}
_xrInitClientHints();

function _xrIsTrustworthyUrl(u) {
  if (!u) return false;
  if (u.protocol === 'https:') return true;
  if (u.protocol !== 'http:') return false;
  const h = u.hostname;
  return h === 'localhost' || h.endsWith('.localhost') || h === '[::1]' || h.startsWith('127.');
}
function _xrRecordAcceptCH(targetUrl, acceptChHeader) {
  if (!acceptChHeader || !_xrIsTrustworthyUrl(targetUrl)) return;
  const wanted = new Set(
    String(acceptChHeader).split(',').map((t) => t.trim().toLowerCase()).filter((t) => t in XR_HIGH_ENTROPY_HINTS)
  );
  if (_xrAcceptedHints.size > 200) _xrAcceptedHints.clear();
  _xrAcceptedHints.set(targetUrl.origin, wanted);
}
function _xrStripUaHintsFromHeader(val) {
  return String(val).split(',').map((t) => t.trim()).filter((t) => t && !t.toLowerCase().startsWith('sec-ch-ua')).join(', ');
}
const XR_PRIORITY_BY_DEST = {
  document: 'u=0, i',
  iframe: 'u=0, i',
  frame: 'u=0, i',
  embed: 'u=0, i',
  object: 'u=0, i',
  style: 'u=0',
  font: 'u=1',
  empty: 'u=1, i',
};

const JS_MIME_RE = /^(application\/(javascript|x-javascript|ecmascript)|text\/(javascript|ecmascript|jscript|js))\b/i;

const YT_ATT_HOST_RE = /(^|\.)(youtube\.com|youtube-nocookie\.com)$/i;
const YT_ATT_LITERAL_RE = /(ytAtN\(\s*\{\s*'R'\s*:\s*')((?:[^'\\]|\\[\s\S])*)(')/;
const YT_BG_HOST_RE = /(^|\.)(youtube\.com|youtube-nocookie\.com|googleapis\.com)$/i;
const YT_BG_PATH_RE = /\/(api\/jnn\/v1|\$rpc\/google\.internal\.waa\.v1\.Waa)\/(Create|GenerateIT)$/;
const YT_SHARED_BG_FLAG_RE = /(html5_use_shared_owl_instance(?:=|%3D|\\u003d|\\x3d))true/gi;

function decodeJsStringLiteral(lit) {
  return lit.replace(/\\(x[0-9a-fA-F]{2}|u[0-9a-fA-F]{4}|[\s\S])/g, (m, esc) => {
    if (esc[0] === 'x' || esc[0] === 'u') {
      return esc.length > 1 ? String.fromCharCode(parseInt(esc.slice(1), 16)) : esc;
    }
    switch (esc) {
      case 'n': return '\n';
      case 'r': return '\r';
      case 't': return '\t';
      case 'b': return '\b';
      case 'f': return '\f';
      case 'v': return '\v';
      case '0': return '\0';
      default: return esc;
    }
  });
}

function encodeJsStringLiteral(str) {
  return str.replace(/[^A-Za-z0-9 _.,:;!?*+@#$%^()~\-]/g, (ch) => {
    const code = ch.charCodeAt(0);
    return code < 0x100
      ? '\\x' + code.toString(16).padStart(2, '0')
      : '\\u' + code.toString(16).padStart(4, '0');
  });
}

function stripYtBgChallengeFromJson(text) {
  try {
    if (text.indexOf('bgChallenge') === -1) return text;
    const data = JSON.parse(text);
    if (!data || typeof data !== 'object' || !data.bgChallenge) return text;
    delete data.bgChallenge;
    return JSON.stringify(data);
  } catch (e) {
    return text;
  }
}

function patchYtBotGuardHtml(html) {
  try {
    html = html.replace(YT_SHARED_BG_FLAG_RE, '$1false');
    if (html.indexOf('ytAtN') === -1 || html.indexOf('bgChallenge') === -1) return html;
    return html.replace(YT_ATT_LITERAL_RE, (m, head, lit, tail) => {
      const json = decodeJsStringLiteral(lit);
      const stripped = stripYtBgChallengeFromJson(json);
      return stripped === json ? m : head + encodeJsStringLiteral(stripped) + tail;
    });
  } catch (e) {
    return html;
  }
}

xr.on('request', (event) => {
  try {
    const ctx = event.data;
    if (!ctx || !ctx.headers || !ctx.url) return;
    const targetUrl = ctx.url instanceof URL ? ctx.url : new URL(String(ctx.url));
    const h = ctx.headers;

    if (h.referer && (/^about:/i.test(h.referer) || h.referer.startsWith(self.location.origin))) {
      delete h.referer;
    }
    if (h.origin && (/^(about:|null$)/i.test(h.origin) || h.origin === self.location.origin)) {
      delete h.origin;
    }

    const method = String(ctx.method || 'GET').toUpperCase();
    const isMutating = !['GET', 'HEAD'].includes(method);
    const origReq = (ctx.request && typeof ctx.request.destination === 'string')
      ? ctx.request
      : (ctx.request && ctx.request.request);
    const reqDest = (origReq && origReq.destination) || '';
    const reqMode = (origReq && origReq.mode) || '';
    const origRef = (origReq && origReq.referrer) || '';
    const isGoogleTopAuthNav = (reqDest === 'document' || reqDest === 'iframe') &&
      targetUrl.hostname === 'accounts.google.com' &&
      !/^\/(_\/bscframe|RotateCookiesPage|o\/oauth2\/iframe)/i.test(targetUrl.pathname);
    let isSameOriginFrameNav = false;
    if (reqDest === 'iframe' && h.referer) {
      try {
        isSameOriginFrameNav = new URL(h.referer).origin === targetUrl.origin;
      } catch (e) {}
    }
    const isAppTopFrameNav = (reqDest === 'document') || isGoogleTopAuthNav || isSameOriginFrameNav ||
      (reqDest === 'iframe' && (!origRef || origRef.indexOf(self.location.origin + __uv$config.prefix) !== 0));

    if (!h.referer && (isMutating || !isAppTopFrameNav)) {
      h.referer = targetUrl.origin + '/';
    }
    if (isMutating && !h.origin) {
      try {
        h.origin = new URL(h.referer).origin;
      } catch (e) {
        h.origin = targetUrl.origin;
      }
    }

    const isTrustworthy = _xrIsTrustworthyUrl(targetUrl);
    if (!isTrustworthy) {

      delete h['sec-fetch-dest'];
      delete h['sec-fetch-mode'];
      delete h['sec-fetch-site'];
      delete h['sec-fetch-user'];
      delete h['sec-fetch-storage-access'];
      delete h['sec-ch-ua'];
      delete h['sec-ch-ua-mobile'];
      delete h['sec-ch-ua-platform'];
      for (const name in XR_HIGH_ENTROPY_HINTS) delete h[name];
    } else {
      if (isAppTopFrameNav) {
        h['sec-fetch-dest'] = 'document';
        h['sec-fetch-mode'] = 'navigate';
        h['sec-fetch-user'] = '?1';
      } else if (!h['sec-fetch-dest']) {
        h['sec-fetch-dest'] = reqDest || 'empty';
      }
      if (!h['sec-fetch-mode']) {
        if (isAppTopFrameNav || reqDest === 'iframe' || reqDest === 'frame') {
          h['sec-fetch-mode'] = 'navigate';
        } else if (reqMode === 'no-cors' || reqMode === 'cors' || reqMode === 'same-origin') {
          h['sec-fetch-mode'] = reqMode;
        } else {
          h['sec-fetch-mode'] = 'cors';
        }
      }
      if (!h['sec-fetch-site']) {
        if (!h.referer) {
          h['sec-fetch-site'] = 'none';
        } else {
          try {
            const refUrl = new URL(h.referer);
            if (refUrl.origin === targetUrl.origin) {
              h['sec-fetch-site'] = 'same-origin';
            } else {
              const refRoot = _veloSiteRoot(refUrl.hostname);
              const tgtRoot = _veloSiteRoot(targetUrl.hostname);
              h['sec-fetch-site'] = (refUrl.protocol === targetUrl.protocol && refRoot && refRoot === tgtRoot) ? 'same-site' : 'cross-site';
            }
          } catch (e) {
            h['sec-fetch-site'] = 'cross-site';
          }
        }
      }
      if (isAppTopFrameNav && !h['sec-fetch-user']) {
        h['sec-fetch-user'] = '?1';
      }
      if (h['sec-fetch-site'] === 'cross-site' && !h['sec-fetch-storage-access']) {
        h['sec-fetch-storage-access'] = 'none';
      }

      if (!h.priority) {
        const effDest = isAppTopFrameNav ? 'document' : (reqDest || 'empty');
        if (XR_PRIORITY_BY_DEST[effDest]) h.priority = XR_PRIORITY_BY_DEST[effDest];
      }

      const hintsAllowed = isAppTopFrameNav || h['sec-fetch-site'] === 'same-origin' || h['sec-fetch-site'] === 'none';
      if (!hintsAllowed) {
        for (const name in XR_HIGH_ENTROPY_HINTS) delete h[name];
      } else if (_xrHintValues) {
        const wanted = _xrAcceptedHints.get(targetUrl.origin);
        if (wanted) {
          for (const name of wanted) {
            if (_xrHintValues[name] !== undefined) h[name] = _xrHintValues[name];
          }
        }
      }
    }

    if (method === 'POST' && YT_BG_HOST_RE.test(targetUrl.hostname) && YT_BG_PATH_RE.test(targetUrl.pathname)) {
      delete h.origin;
      delete h.referer;
    }

    if (!h['accept-language'] && navigator.language) {
      const langs = Array.isArray(navigator.languages) && navigator.languages.length
        ? navigator.languages.join(',')
        : navigator.language;
      h['accept-language'] = langs;
    }

    let refHostname = '';
    if (h.referer) {
      try { refHostname = new URL(h.referer).hostname; } catch (e) {}
    }
    const uaOverride = getSiteUaOverride(targetUrl.hostname, refHostname);
    if (uaOverride) {
      h['user-agent'] = uaOverride;
      if (uaOverride === UA_DESKTOP) {
        h['sec-ch-ua-mobile'] = '?0';
        h['sec-ch-ua-platform'] = '"Windows"';
      } else if (uaOverride === UA_MOBILE) {
        h['sec-ch-ua-mobile'] = '?1';
        h['sec-ch-ua-platform'] = '"iOS"';
      }
    }
  } catch (e) {}
});

xr.on('beforemod', async (event) => {
  try {
    const resCtx = event.data;
    if (!resCtx || !resCtx.headers) return;
    const req = resCtx.request && resCtx.request.request;
    const dest = (req && req.destination) || '';
    const targetUrl = resCtx.url instanceof URL ? resCtx.url : new URL(String(resCtx.url));
    if (resCtx.raw && resCtx.raw.finalURL && dest !== 'document' && dest !== 'iframe' && dest !== 'frame') {
      try {
        const resolvedBase = new URL(String(resCtx.raw.finalURL));
        if (resolvedBase.href !== targetUrl.href) resCtx.base = resolvedBase;
      } catch (e) {}
    }
    const ct = String(resCtx.getHeader('content-type') || '');

    if (dest === 'script' || dest === 'worker') {
      try { self.TCRewriteCache.attach(resCtx); } catch (e) {}
    }

    if (resCtx.headers['set-cookie'] && resCtx.ultraviolet && resCtx.ultraviolet.cookie) {
      const uv = resCtx.ultraviolet;
      const rawSetCookie = resCtx.headers['set-cookie'];
      try { self.TCSwCache.markNoStore(targetUrl.href); } catch (_) {}
      delete resCtx.headers['set-cookie'];

      if (typeof uv.cookie.withSetCookies === 'function') {
        const serialize = uv.cookie.serialize;
        uv.cookie.serialize = (cookies, meta, js) => {
          let list = cookies;
          try { list = uv.cookie.withSetCookies(cookies, rawSetCookie, uv.meta); } catch (_) {}
          return serialize(list, meta, js);
        };
      }
      resCtx.__cookieCommitPromise = (async () => {
        try {
          const db = await uv.cookie.db();
          await uv.cookie.setCookies(rawSetCookie, db, uv.meta);
          const clients = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
          for (const client of clients) {
            try { client.postMessage({ msg: 'updateCookies', url: uv.meta.url.href, setCookie: rawSetCookie }); } catch (_) {}
          }
        } catch (_) {}
      })();
    }

    if (resCtx.status === 202 && /text\/html/i.test(ct) && (dest === 'document' || dest === 'iframe' || dest === 'frame')) {
      resCtx.status = 200;
      resCtx.statusText = 'OK';
    }

    if (/text\/html/i.test(ct) && (dest === 'document' || dest === 'iframe' || dest === 'frame') &&
        resCtx.raw && typeof resCtx.raw.text === 'function') {
      const raw = resCtx.raw;
      const origText = raw.text.bind(raw);
      const isYtHost = YT_ATT_HOST_RE.test(targetUrl.hostname);
      raw.text = async () => {
        let html = _veloPreprocessHtml(await origText(), targetUrl.href);
        if (isYtHost) {
          html = patchYtBotGuardHtml(html);
          try {
            if (self.TCYtFallback.isMobileHost(targetUrl.hostname) && await self.TCYtFallback.active()) {
              html = self.TCYtFallback.patchHtml(html);
            }
          } catch (e) {}
        }
        return html;
      };
    }

    const rawCd = String(resCtx.getHeader('content-disposition') || '');
    if (/^\s*attachment\b/i.test(rawCd)) {
      const headers = { ...resCtx.headers };
      delete headers['content-encoding'];
      delete headers['transfer-encoding'];
      for (const h of STRIP_SEC_RESPONSE_HEADERS) delete headers[h];
      headers['access-control-allow-origin'] = '*';
      event.respondWith(new Response(resCtx.body, {
        status: resCtx.status,
        statusText: resCtx.statusText,
        headers,
      }));
      return;
    }

    const isJsPath = /\.(m?js|cjs)(\?|$)/i.test(targetUrl.pathname);
    if (dest === 'script' || dest === 'worker' || dest === 'sharedworker') {
      if (!ct || !JS_MIME_RE.test(ct)) {
        if (isJsPath || /javascript|ecmascript|text\/plain|octet-stream/i.test(ct)) {
          resCtx.headers['content-type'] = 'text/javascript; charset=utf-8';
        }
      }
    }
  } catch (e) {}
});

xr.on('response', (event) => {
  try {
    const resCtx = event.data;
    if (!resCtx || !resCtx.headers) return;
    const req = resCtx.request && resCtx.request.request;
    const dest = (req && req.destination) || '';
    const isDoc = dest === 'document' || dest === 'iframe' || dest === 'frame';

    const ctResp = String(resCtx.getHeader('content-type') || '').toLowerCase();
    const isRewrittenText = /^(text\/|application\/(javascript|x-javascript|ecmascript|xhtml))/.test(ctResp);
    try {
      if ((dest === 'script' || dest === 'worker' || dest === 'sharedworker') &&
          typeof resCtx.body === 'string' && resCtx.body.length > 200 &&
          self.TC_AD_RULES && typeof self.TC_AD_RULES.scriptIsAd === 'function') {
        const abOn = !self.TCAdblock || typeof self.TCAdblock.isEnabledSync !== 'function' || self.TCAdblock.isEnabledSync();
        const srcUrl = (req && req.url) || '';
        let pageTarget = '';
        try {
          const ref = (req && req.referrer) || '';
          const pfx = self.location.origin + __uv$config.prefix;
          if (ref.indexOf(pfx) === 0) pageTarget = __uv$config.decodeUrl(ref.slice(pfx.length).split('#')[0]);
        } catch (e) {}
        const hostOff = self.TCAdblock && typeof self.TCAdblock.isHostDisabledSync === 'function' &&
          ((srcUrl && self.TCAdblock.isHostDisabledSync(srcUrl)) ||
           (pageTarget && self.TCAdblock.isHostDisabledSync(pageTarget)));
        if (abOn && !hostOff && self.TC_AD_RULES.scriptIsAd(resCtx.body, '')) {
          resCtx.body = '/* blocked by Libreda */';
          delete resCtx.headers['content-length'];
          resCtx.headers['content-type'] = 'application/javascript; charset=utf-8';
        }
      }
    } catch (e) {}
    delete resCtx.headers['content-encoding'];
    if (resCtx.status !== 206 && isRewrittenText) {
      delete resCtx.headers['content-length'];
    }
    delete resCtx.headers['transfer-encoding'];

    for (const h of STRIP_SEC_RESPONSE_HEADERS) {
      delete resCtx.headers[h];
    }

    try {
      const targetUrl = resCtx.request && resCtx.request.url;
      const acceptCh = resCtx.getHeader('accept-ch');
      if (acceptCh && targetUrl) _xrRecordAcceptCH(targetUrl, acceptCh);
      for (const chName of ['accept-ch', 'critical-ch']) {
        const val = resCtx.getHeader(chName);
        if (val) {
          const rest = _xrStripUaHintsFromHeader(val);
          if (rest) resCtx.headers[chName] = rest;
          else delete resCtx.headers[chName];
        }
      }
    } catch (e) {}

    if (isDoc) {
      const cd = String(resCtx.getHeader('content-disposition') || '');
      if (/^\s*inline\b/i.test(cd)) {
        delete resCtx.headers['content-disposition'];
      }
      const refreshHdr = resCtx.getHeader('refresh');
      if (refreshHdr) {
        const targetUrl = (resCtx.request && resCtx.request.url) ? String(resCtx.request.url) : '';
        if (targetUrl) resCtx.headers['refresh'] = _veloRewriteRefreshValue(refreshHdr, targetUrl);
      }
      if (typeof resCtx.body === 'string' && self.TCAdblock && typeof self.TCAdblock.injectHtmlSync === 'function') {
        const targetHref = (resCtx.request && resCtx.request.url) ? String(resCtx.request.url) : '';
        resCtx.body = self.TCAdblock.injectHtmlSync(resCtx.body, targetHref);
      }
    }

    resCtx.headers['access-control-allow-origin'] = '*';
    resCtx.headers['access-control-allow-credentials'] = 'true';
    resCtx.headers['access-control-allow-methods'] = 'GET, POST, PUT, DELETE, PATCH, OPTIONS, HEAD';
    resCtx.headers['access-control-allow-headers'] = '*';
    resCtx.headers['access-control-expose-headers'] = '*';

    if ((dest === 'worker' || dest === 'sharedworker') && typeof resCtx.body === 'string' &&
        resCtx.body.indexOf('importScripts(') !== -1 &&
        /(?:^|[;\n])\s*(?:import|export)\s+(?:\*|\{|[\w$]+\s+from|default\b|const\b|let\b|var\b|function\b|class\b|async\b|['"])/m.test(resCtx.body)) {
      resCtx.body = resCtx.body.replace(/^[\s\S]*?importScripts\([^)]*\);\s*/, '');
      delete resCtx.headers['content-length'];
    }

    if (resCtx.__cookieCommitPromise) {
      const commitPromise = resCtx.__cookieCommitPromise;
      const status = resCtx.status;
      const statusText = resCtx.statusText;
      const headers = { ...resCtx.headers };
      const body = resCtx.body;
      event.respondWith((async () => {
        await commitPromise;
        return new Response(body, { status, statusText, headers });
      })());
    }
  } catch (e) {}
});

const IMA_SDK_RE = /^https?:\/\/imasdk\.googleapis\.com\/js\/sdkloader\//i;
const NICO_HOST_RE = /(^|\.)nicovideo\.jp$/i;

async function requestPageHost(event) {
  const base = self.location.origin + __uv$config.prefix;
  const hostOf = (url) => {
    try {
      if (!url || url.indexOf(base) !== 0) return '';
      return new URL(__uv$config.decodeUrl(url.slice(base.length).split('#')[0])).hostname;
    } catch (e) {
      return '';
    }
  };
  try {
    const client = event.clientId ? await self.clients.get(event.clientId) : null;
    const host = hostOf(client && client.url);
    if (host) return host;
  } catch (e) {}
  return hostOf(event.request.referrer);
}

function sanitizeFinalResponse(res, dest) {
  if (!res || !res.headers) return res;
  const isDoc = dest === 'document' || dest === 'iframe' || dest === 'frame';
  const hasBadEnc = res.headers.has('content-encoding') || res.headers.has('transfer-encoding');
  const cd = (isDoc && res.headers.get('content-disposition')) || '';
  const hasInlineCd = isDoc && /^\s*inline\b/i.test(cd);
  if (!hasBadEnc && !hasInlineCd) return res;
  const headers = new Headers(res.headers);
  headers.delete('content-encoding');
  if (res.status !== 206) headers.delete('content-length');
  headers.delete('transfer-encoding');
  if (hasInlineCd) headers.delete('content-disposition');
  return new Response(res.body, {
    status: res.status,
    statusText: res.statusText,
    headers,
  });
}

const APP_OWN_PREFIXES = [
  '/velo/',
  '/velo-service/',
  '/xr1/',
  '/xr1-service/',
  '/bare/',
  '/baremux/',
  '/worksheets/',
  '/pages/browser.html',
  '/pages/news.html',
  '/pages/settings.html',
  '/css/browser.css',
  '/css/devtools.css',
  '/js/browser.js',
  '/js/account.js',
  '/js/prefs.js',
  '/js/shortcuts.js',
  '/js/devtools.js',
  '/js/adblock-rules.js',
  '/js/adblock-sw.js',
  '/icons/',
  '/backgrounds/',
  '/api/news',
  '/api/version',
  '/api/auth/',
  '/api/user-data/',
  '/api/favicon',
  '/api/preconnect',
  '/api/prewarm',
  '/api/translate',
  '/api/yt-pot',
  '/pwa-sw.js',
  '/manifest.webmanifest',
  '/favicon.ico',
  '/__diag/',
];

function tryRescueUnrewrittenRequest(event) {
  try {
    const req = event.request;
    const reqUrl = new URL(req.url);
    if (reqUrl.origin !== self.location.origin) return null;
    const p = reqUrl.pathname;
    if (p === '/' || p === '/index.html') return null;
    for (const own of APP_OWN_PREFIXES) {
      if (p === own || p.startsWith(own)) return null;
    }
    const ref = req.referrer || '';
    if (!ref.startsWith(self.location.origin + __uv$config.prefix)) return null;
    const refTarget = __uv$config.decodeUrl(ref.slice((self.location.origin + __uv$config.prefix).length));
    if (!refTarget || !/^https?:\/\//i.test(refTarget)) return null;
    const refOrigin = new URL(refTarget).origin;
    const rescuedRemote = refOrigin + reqUrl.pathname + reqUrl.search;
    const rescuedProxyUrl = self.location.origin + __uv$config.prefix + __uv$config.encodeUrl(rescuedRemote);
    const init = {
      method: req.method,
      headers: req.headers,
      mode: req.mode === 'navigate' ? 'same-origin' : req.mode,
      credentials: req.credentials,
      redirect: req.redirect,
      referrer: req.referrer,
    };
    if (!['GET', 'HEAD'].includes(req.method.toUpperCase())) {
      init.body = req.body;
      init.duplex = 'half';
    }
    return new Request(rescuedProxyUrl, init);
  } catch (e) {
    return null;
  }
}

const FAST_CDN_HOST_RE = /(^|\.)(twimg\.com|ytimg\.com|ggpht\.com|googleusercontent\.com|discordapp\.com|discordapp\.net|githubusercontent\.com|imgur\.com|redd\.it|pximg\.net|nimg\.jp|wikimedia\.org|cloudfront\.net|akamaized\.net|fastly\.net|jsdelivr\.net|unpkg\.com|cdnjs\.cloudflare\.com)$/i;

async function fastFetchMediaAsset(req, remote, dest) {
  if (!req || req.method !== 'GET') return null;
  if (dest !== 'image' && dest !== 'font') return null;
  if (req.headers && req.headers.has('range')) return null;
  let curUrl;
  try {
    curUrl = new URL(remote);
    if (curUrl.protocol !== 'http:' && curUrl.protocol !== 'https:') return null;
    if (curUrl.pathname.indexOf('/cdn-cgi/') === 0) return null;
  } catch (e) {
    return null;
  }

  let refStr = '';
  try {
    const rawRef = req.referrer || '';
    const pref = self.location.origin + __uv$config.prefix;
    if (rawRef.indexOf(pref) === 0) {
      const dec = __uv$config.decodeUrl(rawRef.slice(pref.length));
      if (dec && /^https?:\/\//i.test(dec)) refStr = dec;
    }
  } catch (e) {}

  const acceptVal = (req.headers && req.headers.get('accept')) ||
    (dest === 'image' ? 'image/avif,image/webp,image/apng,image/*,*/*;q=0.8' : '*/*');

  const upHeaders = {
    host: curUrl.host,
    accept: acceptVal,
    'accept-encoding': 'gzip, deflate, br',
    'user-agent': (self.navigator && self.navigator.userAgent) || UA_DESKTOP,
  };
  if (refStr) {
    try {
      upHeaders.referer = FAST_CDN_HOST_RE.test(curUrl.hostname)
        ? (new URL(refStr).origin + '/')
        : refStr;
    } catch (e) {}
  }
  if (curUrl.protocol === 'https:') {
    upHeaders['sec-fetch-dest'] = dest;
    upHeaders['sec-fetch-mode'] = 'no-cors';
    upHeaders['sec-fetch-site'] = 'cross-site';
    if (dest === 'font') upHeaders.priority = 'u=1';
  }

  const sanitizeMediaHeaders = (srcHdrs) => {
    const outHeaders = new Headers();
    const applyPair = (k, v) => {
      const lk = String(k).toLowerCase();
      if (
        lk === 'content-encoding' || lk === 'transfer-encoding' || lk === 'set-cookie' ||
        lk === 'content-security-policy' || lk === 'cross-origin-resource-policy' ||
        lk === 'x-frame-options' || lk === 'strict-transport-security'
      ) return;
      if (Array.isArray(v)) {
        for (const item of v) { try { outHeaders.append(k, String(item)); } catch (e) {} }
      } else if (v != null) {
        try { outHeaders.set(k, String(v)); } catch (e) {}
      }
    };
    if (srcHdrs && typeof srcHdrs.forEach === 'function') {
      srcHdrs.forEach((v, k) => applyPair(k, v));
    } else if (srcHdrs && typeof srcHdrs === 'object') {
      for (const [k, v] of Object.entries(srcHdrs)) applyPair(k, v);
    }
    outHeaders.set('access-control-allow-origin', '*');
    outHeaders.set('access-control-allow-credentials', 'true');
    return outHeaders;
  };

  if (typeof self.__veloMuxFetch === 'function') {
    const muxPromise = self.__veloMuxFetch(curUrl.href, 'GET', upHeaders, true);
    if (muxPromise) {
      try {
        const muxRes = await muxPromise;
        const st = muxRes.status || 200;
        if (st === 401 || st === 403 || st >= 500 || (st >= 300 && st < 400)) return null;
        if (muxRes.rawHeaders && muxRes.rawHeaders['set-cookie']) return null;
        const outHeaders = sanitizeMediaHeaders(muxRes.rawHeaders || muxRes.headers);
        const nullBody = st === 204 || st === 304;
        return new Response(nullBody ? null : muxRes.body, {
          status: st,
          statusText: muxRes.statusText || '',
          headers: outHeaders,
        });
      } catch (e) {}
    }
  }

  const bareRes = await fetch('/bare/v3/', {
    method: 'GET',
    headers: {
      'x-bare-url': curUrl.href,
      'x-velo-follow-redirects': '1',
      'x-bare-headers': JSON.stringify(upHeaders),
    },
  });
  if (typeof self.__veloCountBare === 'function') self.__veloCountBare();
  const status = Number(bareRes.headers.get('x-bare-status') || bareRes.status || 200);
  if (status === 401 || status === 403 || status >= 500 || (status >= 300 && status < 400)) return null;
  let rawHdrs = {};
  try {
    rawHdrs = JSON.parse(bareRes.headers.get('x-bare-headers') || '{}');
  } catch (e) {}
  if (rawHdrs['set-cookie'] || rawHdrs['Set-Cookie']) return null;

  const outHeaders = sanitizeMediaHeaders(rawHdrs);
  const nullBody = status === 204 || status === 304;
  return new Response(nullBody ? null : bareRes.body, {
    status,
    statusText: bareRes.headers.get('x-bare-status-text') || '',
    headers: outHeaders,
  });
}

async function conditionalAssetCheck(remote, etag, lastMod) {
  let u;
  try { u = new URL(remote); } catch (e) { return 0; }
  const h = {
    host: u.host,
    'user-agent': (self.navigator && self.navigator.userAgent) || UA_DESKTOP,
  };
  if (etag) h['if-none-match'] = etag;
  if (lastMod) h['if-modified-since'] = lastMod;
  if (typeof self.__veloMuxFetch === 'function') {
    const mp = self.__veloMuxFetch(u.href, 'HEAD', h, true);
    if (mp) {
      try {
        const mr = await mp;
        return mr.status || 0;
      } catch (e) {}
    }
  }
  try {
    const br = await fetch('/bare/v3/', {
      method: 'HEAD',
      headers: {
        'x-bare-url': u.href,
        'x-bare-pass-status': '206, 304',
        'x-velo-follow-redirects': '1',
        'x-bare-headers': JSON.stringify(h),
      },
    });
    return Number(br.headers.get('x-bare-status') || br.status || 0);
  } catch (e) {
    return 0;
  }
}

// 新しいタブ（ブラウザ本体のタブ）で開いたページでは browser.js が動かないので、
// 履歴に残す分をここで控えておき、Libreda 側で取り込む。
const TC_HIST_QUEUE = 'tc-hist-queue';
const TC_HTML_ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' };

function tcHtmlTitle(html) {
  const m = /<title\b[^>]*>([\s\S]*?)<\/title\s*>/i.exec(html);
  if (!m) return '';
  return m[1].replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (all, e) => {
    if (e[0] !== '#') return TC_HTML_ENTITIES[e.toLowerCase()] || all;
    const n = /^#x/i.test(e) ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
    return n > 0 && n <= 0x10ffff ? String.fromCodePoint(n) : all;
  }).replace(/\s+/g, ' ').trim().slice(0, 300);
}

function tcIsHistoryPage(res) {
  if (!res || !res.ok || res.headers.has('x-tc-adblock')) return false;
  if (/^\s*attachment\b/i.test(res.headers.get('content-disposition') || '')) return false;
  return /text\/html|application\/xhtml/i.test(res.headers.get('content-type') || '');
}

async function tcQueueHistory(url, res) {
  const time = Date.now();
  try {
    let title = '';
    try { title = tcHtmlTitle(await res.text()); } catch (e) {}
    const favicon = 'https://www.google.com/s2/favicons?domain=' + new URL(url).hostname + '&sz=32';
    const cache = await caches.open(TC_HIST_QUEUE);
    await cache.put(
      self.location.origin + '/__tc_hist/' + time + '-' + Math.random().toString(36).slice(2),
      new Response(JSON.stringify({ title: title || url, url, favicon, time })),
    );
    const list = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    for (const c of list) {
      if (c.url.indexOf(self.location.origin + '/pages/') === 0 || c.url.indexOf(self.location.origin + '/worksheets/') === 0) {
        c.postMessage({ type: 'tc-history-queued' });
      }
    }
  } catch (e) {}
}

async function handleRequest(event) {
  if (event.request.method === 'OPTIONS' && xr.route(event)) {
    return new Response(null, {
      status: 204,
      headers: {
        'access-control-allow-origin': '*',
        'access-control-allow-methods': 'GET, POST, PUT, DELETE, PATCH, OPTIONS, HEAD',
        'access-control-allow-headers': '*',
        'access-control-allow-credentials': 'true',
        'access-control-max-age': '86400',
      },
    });
  }

  if (xr.route(event)) {

    let remote = '';
    let rescuedSelfOriginReq = null;
    try {
      const pref = self.location.origin + __uv$config.prefix;
      const rawSeg = event.request.url.slice(pref.length);
      remote = __uv$config.decodeUrl(rawSeg);

      if ((!remote || !/^https?:\/\//i.test(remote)) && rawSeg) {
        const ref = event.request.referrer || '';
        if (ref.indexOf(pref) === 0) {
          const decRef = __uv$config.decodeUrl(ref.slice(pref.length).split('#')[0]);
          if (decRef && /^https?:\/\//i.test(decRef)) {
            const resolved = new URL(rawSeg, decRef).href;
            if (/^https?:\/\//i.test(resolved)) {
              remote = resolved;
              const fixedUrl = pref + __uv$config.encodeUrl(remote);
              const init = {
                method: event.request.method,
                headers: event.request.headers,
                mode: event.request.mode === 'navigate' ? 'same-origin' : event.request.mode,
                credentials: event.request.credentials,
                redirect: event.request.redirect,
                referrer: event.request.referrer,
              };
              if (!['GET', 'HEAD'].includes(event.request.method.toUpperCase())) {
                init.body = event.request.body;
                init.duplex = 'half';
              }
              rescuedSelfOriginReq = new Request(fixedUrl, init);
            }
          }
        }
      }

      if (!rescuedSelfOriginReq && remote && remote.indexOf(self.location.origin + '/') === 0) {
        const selfPath = remote.slice(self.location.origin.length);
        if (!/^\/(velo\/|velo-service\/|xr1\/|xr1-service\/|worksheets\/|pages\/(?:browser|news|settings)\.html|icons\/|bare\/|api\/)/.test(selfPath)) {
          const ref = event.request.referrer || '';
          if (ref.indexOf(pref) === 0) {
            const decRef = __uv$config.decodeUrl(ref.slice(pref.length));
            if (decRef && /^https?:\/\//i.test(decRef)) {
              const refOrigin = new URL(decRef).origin;
              remote = refOrigin + selfPath;
              const fixedUrl = pref + __uv$config.encodeUrl(remote);
              const init = {
                method: event.request.method,
                headers: event.request.headers,
                mode: event.request.mode === 'navigate' ? 'same-origin' : event.request.mode,
                credentials: event.request.credentials,
                redirect: event.request.redirect,
                referrer: event.request.referrer,
              };
              if (!['GET', 'HEAD'].includes(event.request.method.toUpperCase())) {
                init.body = event.request.body;
                init.duplex = 'half';
              }
              rescuedSelfOriginReq = new Request(fixedUrl, init);
            }
          }
        }
      }
      if (/\/web-animations-next(-lite)?(\.min)?[^/]*\.js(\?|$)/i.test(remote) || /web-animations-next-lite\.min\.js/i.test(remote)) {
        return new Response('/* Libreda V1: web-animations polyfill disabled (native Web Animations used) */', {
          status: 200,
          headers: { 'content-type': 'text/javascript; charset=utf-8', 'cache-control': 'public, max-age=86400' },
        });
      }

      if (self.TCYtFallback.isFailSignal(remote)) {
        const code = (/[?&]code=(\d+)/.exec(remote) || [])[1] || '?';
        await self.TCYtFallback.fail('video error ' + code);
        return new Response(null, { status: 204 });
      }

      if (IMA_SDK_RE.test(remote) && NICO_HOST_RE.test(await requestPageHost(event))) {
        return new Response('/* Libreda V1: IMA SDK disabled (video ads cannot play through the proxy) */', {
          status: 200,
          headers: { 'content-type': 'text/javascript; charset=utf-8', 'cache-control': 'no-store' },
        });
      }
    } catch (e) {}
    const dest = event.request.destination;

    let proxied = rescuedSelfOriginReq ? { request: rescuedSelfOriginReq } : event;
    let potNote = '';
    if (remote && (remote.indexOf('youtube') !== -1 || remote.indexOf('googlevideo') !== -1 || remote.indexOf('youtu.be') !== -1)) {
      try {
        const pot = await self.TCYtPot.prepare(proxied, remote);
        if (pot) {
          potNote = pot.note;
          if (pot.request) proxied = { request: pot.request };
        }
      } catch (e) {}
    }
    if (!_siteUaLoaded) await loadSiteUaModes();
    const ytDiag = self.TCYtDiag.begin(proxied.request, remote, potNote);
    let res = await self.TCAdblock.wrap(
      proxied,
      async () => {
        if (proxied.request.method === 'GET' && (dest === 'document' || dest === 'iframe')) {
          const prefetched = await self.TCSwCache.takePrefetchNav(remote);
          if (prefetched) return prefetched;
        }
        const cached = await self.TCSwCache.matchAsset(proxied.request, remote, {
          waitUntil: (p) => event.waitUntil(p),
          revalidate: async ({ etag, lastMod }) => {
            if (etag || lastMod) {
              const condSt = await conditionalAssetCheck(remote, etag, lastMod);
              if (condSt === 304) return { notModified: true };
              if (condSt === 404 || condSt === 410) return { gone: true };
            }
            if (proxied.request.method === 'GET' && (dest === 'image' || dest === 'font')) {
              const fastBg = await fastFetchMediaAsset(proxied.request, remote, dest);
              if (fastBg) return { response: fastBg };
            }
            const freshRes = await xr.fetch(proxied);
            if (freshRes && (freshRes.status === 404 || freshRes.status === 410)) return { gone: true };
            return { response: freshRes };
          },
        });
        if (cached) return cached;
        if (self.__tcCookieInvalidate && proxied.request.method !== 'GET') {
          self.__tcCookieInvalidate();
        }
        return self.TCSwCache.coalesceAsset(proxied.request, remote, async () => {

          if (proxied.request.method === 'GET' && (dest === 'image' || dest === 'font')) {
            try {
              const fast = await fastFetchMediaAsset(proxied.request, remote, dest);
              if (fast) {
                return self.TCSwCache.storeAsset(proxied.request, remote, fast, (p) => event.waitUntil(p));
              }
            } catch (e) {}
          }
          return self.TCSwCache.storeAsset(proxied.request, remote, await xr.fetch(proxied), (p) => event.waitUntil(p));
        });
      },
      { prefix: __uv$config.prefix, decodeUrl: __uv$config.decodeUrl }
    );
    if (ytDiag) { try { res = ytDiag(res) || res; } catch (e) {} }
    const finalRes = sanitizeFinalResponse(res, dest);
    // destination が document なのは、Libreda の枠(iframe)ではなく新しいタブで直接開いた場合
    if (event.request.mode === 'navigate' && dest === 'document' &&
        /^https?:\/\//i.test(remote) && tcIsHistoryPage(finalRes)) {
      event.waitUntil(tcQueueHistory(remote.split('#')[0], finalRes.clone()));
    }
    return finalRes;
  }

  const rescued = tryRescueUnrewrittenRequest(event);
  if (rescued) {
    const fakeEvent = { request: rescued };
    const dest = event.request.destination;
    const res = await self.TCAdblock.wrap(
      fakeEvent,
      () => xr.fetch(fakeEvent),
      { prefix: __uv$config.prefix, decodeUrl: __uv$config.decodeUrl }
    );
    return sanitizeFinalResponse(res, dest);
  }

  const runtime = await self.TCSwCache.runtime(event.request);
  if (runtime) return runtime;

  return await fetch(event.request);
}

self.addEventListener('fetch', (event) => {
  event.respondWith(handleRequest(event));
});

self.addEventListener('push', (event) => {
  event.waitUntil((async () => {
    let title = 'Libreda';
    let body = '';
    let icon = '/icons/icon-192.png';
    let data = {};
    try {
      if (event.data) {
        const text = event.data.text();
        try {
          const json = JSON.parse(text);
          title = json.title || title;
          body = json.body || json.message || '';
          if (json.icon) icon = json.icon;
          data = json.data || json;
        } catch (e) {
          body = text;
        }
      }
    } catch (e) {}
    try {
      await self.registration.showNotification(title, { body, icon, badge: '/icons/icon-192.png', data });
    } catch (e) {}
  })());
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const targetUrl = (event.notification && event.notification.data && event.notification.data.__libredaUrl) || '';
  event.waitUntil((async () => {
    try {
      const list = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
      const goClient = list.find((c) => c.url && (c.url.indexOf('/pages/browser.html') !== -1 || c.url.indexOf('/worksheets/go.html') !== -1)) || list[0];
      if (goClient) {
        if (targetUrl) {
          try { goClient.postMessage({ type: 'tc-notification-click', url: targetUrl }); } catch (e) {}
        }
        if (typeof goClient.focus === 'function') await goClient.focus();
        return;
      }
      if (typeof self.clients.openWindow === 'function') {
        await self.clients.openWindow('/pages/browser.html');
      }
    } catch (e) {}
  })());
});
