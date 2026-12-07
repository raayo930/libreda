/*global UVServiceWorker,__uv$config*/
// Libreda V1: XR V1（UV V3ベース）用 Service Worker（広域互換・広告ブロック対応版）
importScripts('/xr1/xr.bundle.js');
importScripts('/xr1/xr.config.js');
importScripts(__uv$config.sw || '/xr1/xr.sw.js');
importScripts('/js/adblock-rules.js');
importScripts('/js/adblock-sw.js');
importScripts('/xr1/yt-diag.js');
importScripts('/xr1/yt-pot.js');
importScripts('/xr1/yt-fallback.js');
importScripts('/xr1/sw-cache.js');

const xr = new UVServiceWorker();

// ── Direct In-SW Bare v3 トランスポート（SharedWorker MessagePort IPC 完全排除） ──
// UV v3 既定の bareClient.fetch() は毎回 Bare-Mux SharedWorker へ MessagePort 経由で
// リクエストとレスポンスストリームをチャンク転送するため、X のような大量リクエストページで
// SharedWorker がボトルネックになる。Service Worker 内から直接 /bare/v3/ へ fetch し、
// ゼロコピーで ReadableStream を返すことで全 HTTP 通信（HTML/JS/CSS/API/画像/動画）を
// 互換性 100% 維持のまま高速化する（blob: URL や例外時は元の bareClient へフォールバック）。
(function attachDirectSwBareClient() {
  if (!xr || !xr.bareClient || typeof xr.bareClient.fetch !== 'function') return;
  const origBareFetch = xr.bareClient.fetch.bind(xr.bareClient);
  const HOP_BY_HOP = new Set([
    'connection', 'keep-alive', 'transfer-encoding', 'content-length',
    'upgrade', 'proxy-authenticate', 'proxy-authorization', 'te', 'trailer',
  ]);
  const NULL_BODY_STATUS = new Set([101, 204, 205, 304]);

  // ── XR V1 バイナリ多重化 WebSocket クライアント（/xr1-mux）──
  // 1 本の常時接続 WS 上で GET/HEAD を並列多重化し、ブラウザの 6 並列制限を突破する。
  // WS 未接続・切断・エラー時は即座に /bare/v3/（HTTP/2 上流）へ無停止フォールバック。
  const MUX_TYPE_REQ = 1;
  const MUX_TYPE_HDR = 2;
  const MUX_TYPE_DATA = 3;
  const MUX_TYPE_END = 4;
  const MUX_TYPE_ERR = 5;
  const MUX_TYPE_CANCEL = 6;
  const _te = new TextEncoder();
  const _td = new TextDecoder();
  let _muxWs = null;
  let _muxNextId = 1;
  let _muxBackoffUntil = 0;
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
      const ws = new WebSocket(wsProto + '//' + self.location.host + '/xr1-mux');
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
            }
            const out = new Response(body, { status, statusText: meta.statusText || '', headers: respHeaders });
            Object.defineProperty(out, 'rawHeaders', { value: rawHeaders, configurable: true });
            Object.defineProperty(out, 'finalURL', { value: st.url, configurable: true });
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

  function _muxFetch(urlHref, method, headersObj) {
    const ws = _ensureMuxSocket();
    if (!ws || ws.readyState !== WebSocket.OPEN) return null;
    const id = (_muxNextId = (_muxNextId + 1) & 0x7fffffff) || 1;
    const metaBytes = _te.encode(JSON.stringify({ url: urlHref, method, headers: headersObj }));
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

      // GET / HEAD（Range 動画シークを除く）は 1 本の常時接続 WS（/xr1-mux）で並列多重化。
      // WS 未確立時はバックグラウンドで接続しつつ即座に /bare/v3/（HTTP/2 上流）へフォールバック。
      if ((method === 'GET' || method === 'HEAD') && !h['range']) {
        const muxPromise = _muxFetch(u.href, method, h);
        if (muxPromise) {
          try {
            return await muxPromise;
          } catch (muxErr) {
            // mux 切断・エラー時はそのまま /bare/v3/（HTTP/2）へ無停止フォールバック
          }
        }
      }

      const bareHeaders = splitBareHeaders({
        'x-bare-url': u.href,
        'x-bare-pass-status': '206, 304',
      }, JSON.stringify(h));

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
      const status = Number(bareRes.headers.get('x-bare-status') || bareRes.status || 200);
      const statusText = bareRes.headers.get('x-bare-status-text') || '';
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
      Object.defineProperty(out, 'finalURL', { value: u.href, configurable: true });
      return out;
    } catch (e) {
      return origBareFetch(remote, init);
    }
  };
  // SW 起動直後から /xr1-mux を先回り接続し、初回ナビゲーションから多重化経路に乗せる
  self.__xr1EnsureMux = _ensureMuxSocket;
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
  }
});

// ── サイト別 User-Agent 切替（PC版 / スマホ版） ──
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
  // リンクホバー/タッチ/pointerdown時のプロキシ先HTML先読み（Instant Click）
  if ((d.type === 'libreda-prefetch' || d.type === 'xr1-prefetch-nav') && typeof d.url === 'string' && d.url.indexOf(self.location.origin + __uv$config.prefix) === 0) {
    try {
      const remote = __uv$config.decodeUrl(d.url.slice((self.location.origin + __uv$config.prefix).length).split('#')[0]);
      if (!remote || !/^https?:\/\//i.test(remote)) return;
      // 認証・Cloudflare チャレンジ・ログアウト系は先読みしない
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
  'cross-origin-opener-policy',
  'cross-origin-resource-policy',
  'x-frame-options',
  'x-content-type-options',
  'strict-transport-security',
  'permissions-policy',
  'feature-policy',
  'clear-site-data',
  'integrity-policy',
  'integrity-policy-report-only',
  'origin-isolation',
  'nel',
  'report-to',
  'reporting-endpoints',
];

// ── High-Entropy Client Hints（Scramjet 方式: ターゲットオリジン単位で Accept-CH を記憶・送信） ──
// Cloudflare Managed Challenge 等は Accept-CH で Sec-CH-UA-Arch / Bitness / Full-Version-List 等を要求する。
// プロキシではブラウザがプロキシオリジン宛にしか高エントロピーヒントを送らないため、SW 側で
// navigator.userAgentData.getHighEntropyValues() から実ブラウザの値を取得し、要求したオリジンへ送る。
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

// ── YouTube BotGuard（attestation）対策 ──
// YouTube は BotGuard チャレンジを実行して得た integrity token から再生用の PO トークンを作る。
// チャレンジ発行（Create）とトークン発行（GenerateIT）は、リクエストの Origin / Referer と、チャレンジを実際に
// 実行したページのオリジンとの一致を検証する。プロキシ配下ではヘッダーが youtube.com、実行オリジンがプロキシに
// なるため検証に落ち、`GenerateIT` がフォールバックトークンしか返さない。正規の PO トークンが無いと動画サーバーは
// 先頭 60 秒分しか配信せず、エラーも出ないまま 59〜60 秒で再生が止まる。対策として:
//  1. Create / GenerateIT から Origin / Referer を外す（オリジンに束縛されないチャレンジになる）
//  2. HTML に `window.ytAtN({'R': '<att/get 応答 JSON>'})` で埋め込まれた発行済みチャレンジ
//     （bgChallenge。youtube.com に束縛済み）を除去
//  3. 埋め込みチャレンジ前提の共有インスタンス（html5_use_shared_owl_instance）を無効化し、
//     プレーヤー自身に 1. の Create を呼ばせる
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

// ── 1) リクエスト送信前フック（request） ──
xr.on('request', (event) => {
  try {
    const ctx = event.data;
    if (!ctx || !ctx.headers || !ctx.url) return;
    const targetUrl = ctx.url instanceof URL ? ctx.url : new URL(String(ctx.url));
    const h = ctx.headers;

    // 不正な Referer / Origin（about:blank, null, プロキシ自身のオリジン）を除去してターゲット基準に補正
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
    const isAppTopFrameNav = (reqDest === 'document') || isGoogleTopAuthNav ||
      (reqDest === 'iframe' && (!origRef || origRef.indexOf(self.location.origin + __uv$config.prefix) !== 0));

    // POST 等の状態変更リクエストや API 通信で Origin / Referer が欠けていると
    // CSRF 保護（Call of War ログイン・登録、G123 認証 API 等）で 400 / 403 エラーになるため補完する。
    // ただし初回トップレベル GET ナビゲーションには不自然な自己 Referer を付けない（Google / Cloudflare 対策）。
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

    // Sec-Fetch-* / Priority / High-Entropy Client Hints 補完（Chrome 挙動準拠・Scramjet 方式）
    const isTrustworthy = _xrIsTrustworthyUrl(targetUrl);
    if (!isTrustworthy) {
      // 平文 HTTP（loopback 除く）には Sec-Fetch-* と Sec-CH-UA* を送らない（実 Chrome と一致）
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
              const refParts = refUrl.hostname.split('.').slice(-2).join('.');
              const tgtParts = targetUrl.hostname.split('.').slice(-2).join('.');
              h['sec-fetch-site'] = (refParts && refParts === tgtParts) ? 'same-site' : 'cross-site';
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
      // RFC 9218 Priority ヘッダー（Chrome 準拠）
      if (!h.priority) {
        const effDest = isAppTopFrameNav ? 'document' : (reqDest || 'empty');
        if (XR_PRIORITY_BY_DEST[effDest]) h.priority = XR_PRIORITY_BY_DEST[effDest];
      }
      // High-Entropy Client Hints: 同一オリジンまたはトップナビ時のみ、Accept-CH で要求されたヒントを付与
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

    // YouTube BotGuard: Create / GenerateIT には Origin / Referer を付けない（理由は上の「YouTube BotGuard 対策」参照）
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

// ── 2) レスポンス改変前フック（beforemod） ──
// - UV 標準の `uv.sw.js` は `Promise.resolve(t.cookie.setCookies(...))` を await せずに応答を返すため、
//   ログイン/登録 POST 直後のリダイレクトや次リクエスト・WebSocket で IndexedDB にまだ Cookie が書かれておらず、
//   セッションが剥がれる致命的な競合がある。ここで Set-Cookie を先に IndexedDB へ書き込み・通知まで完了させておけば
//   確定後に応答が返る。
// - DuckDuckGo 等が HTML を HTTP 202 Accepted で返す場合の 200 正規化
// - ES Module（`<script type="module">` / 動的 `import()`）の Strict MIME チェック失敗を防止
xr.on('beforemod', async (event) => {
  try {
    const resCtx = event.data;
    if (!resCtx || !resCtx.headers) return;
    const req = resCtx.request && resCtx.request.request;
    const dest = (req && req.destination) || '';
    const targetUrl = resCtx.url instanceof URL ? resCtx.url : new URL(String(resCtx.url));
    const ct = String(resCtx.getHeader('content-type') || '');

    // Set-Cookie の同期コミットを保証するために事前保存を保持（後段 response でも await できるよう Promise を記録）
    if (resCtx.headers['set-cookie'] && resCtx.ultraviolet && resCtx.ultraviolet.cookie) {
      const uv = resCtx.ultraviolet;
      const rawSetCookie = resCtx.headers['set-cookie'];
      try { self.TCSwCache.markNoStore(targetUrl.href); } catch (_) {}
      delete resCtx.headers['set-cookie'];
      // UV はページへ注入する document.cookie の初期値を「リクエスト前に読んだ Cookie」から作るため、
      // HTML 応答自身の Set-Cookie がそのページの document.cookie に入らない。注入用の直列化にも反映する。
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

    // YouTube: ページ埋め込みの BotGuard チャレンジを除去（理由は上の「YouTube BotGuard 対策」参照）
    if (/text\/html/i.test(ct) && (dest === 'document' || dest === 'iframe' || dest === 'frame') &&
        YT_ATT_HOST_RE.test(targetUrl.hostname) && resCtx.raw && typeof resCtx.raw.text === 'function') {
      const raw = resCtx.raw;
      const origText = raw.text.bind(raw);
      raw.text = async () => {
        let html = patchYtBotGuardHtml(await origText());
        // 再生トークンの証明が拒否される環境では、MSE を使わない再生に切り替える（理由は yt-fallback.js 参照）
        try {
          if (self.TCYtFallback.isMobileHost(targetUrl.hostname) && await self.TCYtFallback.active()) {
            html = self.TCYtFallback.patchHtml(html);
          }
        } catch (e) {}
        return html;
      };
    }

    // ファイルダウンロード（Content-Disposition: attachment）は HTML/JS/CSS 書き換えを行うと
    // 保存ファイルの中身が破損するため、書き換えを完全にスキップしてそのまま返す。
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

// ── 3) 最終レスポンスフック（response） ──
// - UV 標準の `content-disposition: inline; filename="..."` 自動付与バグ（ファイル保存ダイアログ誤爆）を除去
// - 圧縮関連ヘッダー・セキュリティ制限ヘッダーの完全除去（206 Partial Content のみ非圧縮時の content-length を維持）
// - SharedWorker（destination === 'sharedworker'）にも UV スクリプト注入と書き換えを適用
// - CORS 許可ヘッダーを付与し、プロキシ内からの fetch / フォント / WebGL アセット取得を全面許可
xr.on('response', (event) => {
  try {
    const resCtx = event.data;
    if (!resCtx || !resCtx.headers) return;
    const req = resCtx.request && resCtx.request.request;
    const dest = (req && req.destination) || '';
    const isDoc = dest === 'document' || dest === 'iframe' || dest === 'frame';

    const ctResp = String(resCtx.getHeader('content-type') || '').toLowerCase();
    const isRewrittenText = /^(text\/|application\/(javascript|x-javascript|ecmascript|xhtml))/.test(ctResp);
    delete resCtx.headers['content-encoding'];
    if (resCtx.status !== 206 && isRewrittenText) {
      delete resCtx.headers['content-length'];
    }
    delete resCtx.headers['transfer-encoding'];

    for (const h of STRIP_SEC_RESPONSE_HEADERS) {
      delete resCtx.headers[h];
    }

    // Accept-CH / Critical-CH から UA ヒントをターゲットオリジン単位で記録し、
    // ブラウザへは UA ヒントを除外して返す（プロキシオリジンへの誤適用・二重リスタート防止）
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
    }

    resCtx.headers['access-control-allow-origin'] = '*';
    resCtx.headers['access-control-allow-credentials'] = 'true';
    resCtx.headers['access-control-allow-methods'] = 'GET, POST, PUT, DELETE, PATCH, OPTIONS, HEAD';
    resCtx.headers['access-control-allow-headers'] = '*';
    resCtx.headers['access-control-expose-headers'] = '*';

    // ES Module Worker（narrow.one 等）は `importScripts(...)` が構文/実行エラーになるため、
    // UV が先頭に注入した `importScripts(...)` を取り除いて ES Module として正常起動させる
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

// リクエストを出したページ（プロキシ先）のホスト名。分からなければ空文字。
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

// 書き換え漏れした相対パスが `/xr1-service/` 無しで同一オリジンへ飛んできた際、
// referrer が `/xr1-service/` 配下なら元サイトの URL に復元してプロキシへ救済ルーティングする
const APP_OWN_PREFIXES = [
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

// ── 画像・フォント向け ダイレクト Bare 高速経路（X / 画像多数サイト向け） ──
// 通常の xr.fetch() は毎回 IndexedDB Cookie 読込 + Bare-Mux SharedWorker への MessagePort IPC +
// ReadableStream チャンク転送を経由するため、X のように数十枚の画像を並列読込するページで
// SharedWorker がボトルネックになる。
// GET の image / font は Service Worker から /bare/v3/ へ直接 fetch してゼロコピーストリーミングし、
// 401/403（認証が必要な非公開画像等）や例外時のみ通常の xr.fetch() へ自動フォールバックする。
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

  for (let hop = 0; hop < 4; hop++) {
    const upHeaders = {
      host: curUrl.host,
      accept: acceptVal,
      'accept-encoding': 'gzip, deflate, br',
      'user-agent': (self.navigator && self.navigator.userAgent) || UA_DESKTOP,
    };
    if (refStr) {
      try {
        // 公開 CDN 画像には Referer を最小限（オリジンのみ）にしてキャッシュヒット率を維持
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

    const bareRes = await fetch('/bare/v3/', {
      method: 'GET',
      headers: {
        'x-bare-url': curUrl.href,
        'x-bare-headers': JSON.stringify(upHeaders),
      },
    });
    const status = Number(bareRes.headers.get('x-bare-status') || bareRes.status || 200);
    let rawHdrs = {};
    try {
      rawHdrs = JSON.parse(bareRes.headers.get('x-bare-headers') || '{}');
    } catch (e) {}

    // リダイレクト追従（最大3回）
    if ((status === 301 || status === 302 || status === 303 || status === 307 || status === 308)) {
      const locKey = Object.keys(rawHdrs).find((k) => k.toLowerCase() === 'location');
      const locVal = locKey ? (Array.isArray(rawHdrs[locKey]) ? rawHdrs[locKey][0] : rawHdrs[locKey]) : '';
      if (locVal) {
        try {
          curUrl = new URL(String(locVal), curUrl.href);
          continue;
        } catch (e) {
          return null;
        }
      }
      return null;
    }

    // 認証必須（401/403）やエラー時は通常 UV（Cookie 付き）へフォールバック
    if (status === 401 || status === 403 || status >= 500) return null;

    const outHeaders = new Headers();
    for (const [k, v] of Object.entries(rawHdrs)) {
      const lk = k.toLowerCase();
      if (
        lk === 'content-encoding' || lk === 'transfer-encoding' || lk === 'set-cookie' ||
        lk === 'content-security-policy' || lk === 'cross-origin-resource-policy' ||
        lk === 'x-frame-options' || lk === 'strict-transport-security'
      ) continue;
      if (Array.isArray(v)) {
        for (const item of v) outHeaders.append(k, String(item));
      } else if (v != null) {
        outHeaders.set(k, String(v));
      }
    }
    outHeaders.set('access-control-allow-origin', '*');
    outHeaders.set('access-control-allow-credentials', 'true');
    const nullBody = status === 204 || status === 304;
    return new Response(nullBody ? null : bareRes.body, {
      status,
      statusText: bareRes.headers.get('x-bare-status-text') || '',
      headers: outHeaders,
    });
  }
  return null;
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
    // YouTube が読み込む Web Animations ポリフィルはプロキシ内で
    // 「Cannot read properties of null (reading 'cancel')」を連発して描画を止める。
    // モダンブラウザは標準対応なので、ポリフィルだけ空スクリプトに差し替える。
    let remote = '';
    let rescuedSelfOriginReq = null;
    try {
      const pref = self.location.origin + __uv$config.prefix;
      const rawSeg = event.request.url.slice(pref.length);
      remote = __uv$config.decodeUrl(rawSeg);
      // 1) /xr1-service/static/img/coin.svg のように未エンコードの相対パスが混入した場合（narrow.one 等）を
      //    リファラ元のデコード済み URL 基準で自動解決して救済（500 エラー防止）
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
      // 2) Discord 等のインラインスクリプトが /cdn-cgi/... をプロキシ自身のオリジン基準でエンコードして
      // 404 になるケース（例: http://127.0.0.1:3000/cdn-cgi/challenge-platform/...）をリファラ元オリジンへ救済
      if (!rescuedSelfOriginReq && remote && remote.indexOf(self.location.origin + '/') === 0) {
        const selfPath = remote.slice(self.location.origin.length);
        if (!/^\/(xr1\/|xr1-service\/|worksheets\/|pages\/(?:browser|news|settings)\.html|icons\/|bare\/|api\/)/.test(selfPath)) {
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
      // YouTube: MSE を使わない再生が失敗したというページからの知らせ（理由は yt-fallback.js 参照）
      if (self.TCYtFallback.isFailSignal(remote)) {
        const code = (/[?&]code=(\d+)/.exec(remote) || [])[1] || '?';
        await self.TCYtFallback.fail('video error ' + code);
        return new Response(null, { status: 204 });
      }
      // ニコニコ動画: Google IMA SDK（動画広告）はプロキシ配下では広告を再生できず、完了・失敗の通知も返さない。
      // そのためプレロール広告の終了を待つプレーヤーが、本編を再生しないまま止まる。
      // SDK 本体を空スクリプトにして「広告なし」として本編へ進ませる（広告ブロックの ON/OFF に依存させない）。
      // `google.ima` 未定義を想定していないサイトを壊さないよう、動作確認済みのニコニコ動画のページに限定する。
      if (IMA_SDK_RE.test(remote) && NICO_HOST_RE.test(await requestPageHost(event))) {
        return new Response('/* Libreda V1: IMA SDK disabled (video ads cannot play through the proxy) */', {
          status: 200,
          headers: { 'content-type': 'text/javascript; charset=utf-8', 'cache-control': 'no-store' },
        });
      }
    } catch (e) {}
    const dest = event.request.destination;
    // YouTube: 動画データの要求に入っている再生トークンを、サーバー発行のものへ載せ替える（非 YouTube は即時スキップ）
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
        const cached = await self.TCSwCache.matchAsset(proxied.request, remote);
        if (cached) return cached;
        if (self.__tcCookieInvalidate && proxied.request.method !== 'GET') {
          self.__tcCookieInvalidate();
        }
        return self.TCSwCache.coalesceAsset(proxied.request, remote, async () => {
          // 画像・フォントは Bare-Mux SharedWorker IPC を飛ばすダイレクト高速経路を優先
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
    return sanitizeFinalResponse(res, dest);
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

// ── ブラウザゲーム等のプッシュ・OS 通知ハンドラ（iPadOS PWA 含む） ──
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
