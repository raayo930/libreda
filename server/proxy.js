import { Agent as HttpAgent, request as httpRequest } from "node:http";
import { Agent as HttpsAgent, request as httpsRequest } from "node:https";
import { lookup as dnsLookup } from "node:dns";
import { createBareServer } from "@nebula-services/bare-server-node";
import { Agent as UndiciAgent, request as undiciRequest } from "undici";
import ipaddr from "ipaddr.js";
import { isIP } from "node:net";
import { pipeline, Readable } from "node:stream";
import { WebSocketServer } from "ws";
import { createGunzip, createBrotliDecompress, createInflate } from "node:zlib";
import express from "express";

export const veloServiceRouter = express.Router();

export const prewarmRouter = express.Router();


export const MAX_UPSTREAM_HEADER_SIZE = 1024 * 1024;
function prepareUpstreamRequest(req) {
  try { if (req.getHeader("upgrade")) req.setHeader("connection", "Upgrade"); } catch {}
  try { req.maxHeaderSize = MAX_UPSTREAM_HEADER_SIZE; } catch {}
}
class UpgradeHttpAgent extends HttpAgent {
  addRequest(req, opts) {
    prepareUpstreamRequest(req);
    return super.addRequest(req, opts);
  }
  createConnection(opts, cb) {
    const sock = super.createConnection(opts, cb);
    try { if (sock && typeof sock.setNoDelay === "function") sock.setNoDelay(true); } catch {}
    return sock;
  }
}
class UpgradeHttpsAgent extends HttpsAgent {
  addRequest(req, opts) {
    prepareUpstreamRequest(req);
    return super.addRequest(req, opts);
  }
  createConnection(opts, cb) {
    const sock = super.createConnection(opts, cb);
    try { if (sock && typeof sock.setNoDelay === "function") sock.setNoDelay(true); } catch {}
    return sock;
  }
}

const DNS_CACHE_TTL_MS = 120_000;
const DNS_CACHE_MAX = 1000;
const _dnsCache = new Map();
export function cachedDnsLookup(hostname, options, callback) {
  if (typeof options === "function") {
    callback = options;
    options = {};
  }
  const opts = typeof options === "number" ? { family: options } : (options || {});
  const family = opts.family || 0;
  const wantAll = !!opts.all;
  const key = `${hostname}|${family}|${wantAll ? 1 : 0}`;
  const hit = _dnsCache.get(key);
  const now = Date.now();
  if (hit && hit.exp > now) {
    if (wantAll) return process.nextTick(callback, null, hit.value.map((r) => ({ ...r })));
    return process.nextTick(callback, null, hit.value.address, hit.value.family);
  }
  dnsLookup(hostname, opts, (err, address, fam) => {
    if (!err) {
      if (_dnsCache.size >= DNS_CACHE_MAX) {
        const firstKey = _dnsCache.keys().next().value;
        if (firstKey !== undefined) _dnsCache.delete(firstKey);
      }
      _dnsCache.set(key, {
        exp: Date.now() + DNS_CACHE_TTL_MS,
        value: wantAll ? address.map((r) => ({ ...r })) : { address, family: fam },
      });
    }
    if (wantAll) return callback(err, address);
    return callback(err, address, fam);
  });
}

export const upstreamHttpAgent = new UpgradeHttpAgent({
  keepAlive: true,
  keepAliveMsecs: 30000,
  maxSockets: 512,
  maxFreeSockets: 128,
  scheduling: "lifo",
  lookup: safeCachedDnsLookup,
});
export const upstreamHttpsAgent = new UpgradeHttpsAgent({
  keepAlive: true,
  keepAliveMsecs: 30000,
  maxSockets: 512,
  maxFreeSockets: 128,
  maxCachedSessions: 1024,
  scheduling: "lifo",
  lookup: safeCachedDnsLookup,
});
export const bare = createBareServer("/bare/", {
  httpAgent: upstreamHttpAgent,
  httpsAgent: upstreamHttpsAgent,
  filterRemote: (url) => {
    if (isBlockedLiteral(url.hostname)) throw new RangeError("Forbidden IP");
  },
});

// bare-server-node はエラー応答の JSON に stack (サーバー内のパス) を入れるので取り除く。
// 中継先の応答 (x-bare-status 付き) には手を付けない
const _routeBareRequest = bare.routeRequest.bind(bare);
bare.routeRequest = (req, res) => {
  const writeHead = res.writeHead.bind(res);
  res.writeHead = (status, ...rest) => {
    const headers = rest[rest.length - 1];
    if (status >= 400 && !headers?.["x-bare-status"]) {
      const end = res.end.bind(res);
      const chunks = [];
      if (headers) delete headers["content-length"];
      res.write = (chunk) => { chunks.push(Buffer.from(chunk)); return true; };
      res.end = (chunk) => {
        if (chunk && typeof chunk !== "function") chunks.push(Buffer.from(chunk));
        let body = Buffer.concat(chunks).toString();
        try {
          const json = JSON.parse(body);
          delete json.stack;
          body = JSON.stringify(json);
        } catch {}
        return end(body);
      };
    }
    return writeHead(status, ...rest);
  };
  return _routeBareRequest(req, res);
};

function safeCachedDnsLookup(hostname, options, callback) {
  if (typeof options === "function") {
    callback = options;
    options = {};
  }
  cachedDnsLookup(hostname, options, (err, address, fam) => {
    if (err) return callback(err);
    if (Array.isArray(address)) {
      const safe = address.filter((r) => r && r.address && !isPrivateOrLoopbackIp(r.address));
      if (!safe.length) return callback(new Error("blocked ip"));
      return callback(null, safe);
    }
    if (!address || isPrivateOrLoopbackIp(address)) {
      return callback(new Error("blocked ip"));
    }
    return callback(null, address, fam);
  });
}
const h2UpstreamAgent = new UndiciAgent({
  allowH2: true,
  keepAliveTimeout: 30_000,
  keepAliveMaxTimeout: 120_000,
  connections: 128,
  pipelining: 1,
  maxHeaderSize: MAX_UPSTREAM_HEADER_SIZE,
  // 一時停止したストリームは1本あたり最大256KBを溜める。Node の接続あたり上限(10MB)を超えると
  // 同じ接続の全ストリームが止まるので、32本を超えたら別の接続に分ける
  h2Options: { maxConcurrentStreams: 32 },
  connect: {
    lookup: safeCachedDnsLookup,
    keepAlive: true,
    timeout: 15_000,
  },
});

function isPrivateOrLoopbackIp(ip) {
  const s = String(ip || "").replace(/^\[|\]$/g, "");
  return !ipaddr.isValid(s) || ipaddr.process(s).range() !== "unicast";
}
export function isBlockedLiteral(host) {
  const h = String(host || "").replace(/^\[|\]$/g, "");
  return isIP(h) !== 0 && isPrivateOrLoopbackIp(h);
}

function decodeXr1ServiceUrl(rawSubPath) {
  if (!rawSubPath) return "";
  let t = String(rawSubPath);
  const hashIdx = t.indexOf("#");
  if (hashIdx >= 0) t = t.slice(0, hashIdx);
  const qIdx = t.indexOf("?");
  const extraQuery = qIdx >= 0 ? t.slice(qIdx) : "";
  if (qIdx >= 0) t = t.slice(0, qIdx);
  t = t.replace(/^\/+/, "");
  const slashIdx = t.indexOf("/");
  const extraPath = slashIdx >= 0 ? t.slice(slashIdx) : "";
  if (slashIdx >= 0) t = t.slice(0, slashIdx);
  try { t = decodeURIComponent(t); } catch {}
  t = t.replace(/-/g, "+").replace(/_/g, "/").replace(/[^A-Za-z0-9+/=]/g, "").replace(/=+$/, "");
  if (!t) return "";
  while (t.length % 4 !== 0) t += "=";
  let decoded = "";
  try {
    decoded = decodeURIComponent(Buffer.from(t, "base64").toString("utf8"));
  } catch {
    try { decoded = Buffer.from(t, "base64").toString("utf8"); } catch { return ""; }
  }
  if (!/^https?:\/\//i.test(decoded)) return "";
  if (extraPath || extraQuery) {
    try {
      const u = new URL(decoded);
      if (extraPath && (u.pathname === "/" || !u.pathname)) u.pathname = extraPath;
      if (extraQuery) u.search = u.search ? `${u.search}&${extraQuery.slice(1)}` : extraQuery;
      return u.href;
    } catch {}
  }
  return decoded;
}

export function resolvePublicHost(hostname) {
  return new Promise((resolveHost, rejectHost) => {
    const h = String(hostname || "").toLowerCase().replace(/^\[|\]$/g, "");
    if (!h || h === "localhost" || h.endsWith(".localhost")) {
      return rejectHost(new Error("blocked host"));
    }
    if (isIP(h)) {
      return isPrivateOrLoopbackIp(h) ? rejectHost(new Error("blocked ip")) : resolveHost(h);
    }
    cachedDnsLookup(h, {}, (err, addr) => {
      if (err || !addr) return rejectHost(err || new Error("dns failed"));
      if (isPrivateOrLoopbackIp(addr)) return rejectHost(new Error("blocked ip"));
      resolveHost(addr);
    });
  });
}

veloServiceRouter.use(["/velo-service/", "/xr1-service/"], async (req, res, next) => {
  res.setHeader("Content-Security-Policy", "sandbox");
  if (req.method !== "GET" && req.method !== "HEAD") return next();
  const targetStr = decodeXr1ServiceUrl(req.url);
  if (!targetStr) return res.status(400).send("Invalid proxy URL");

  let currentUrl;
  try { currentUrl = new URL(targetStr); } catch { return res.status(400).send("Invalid proxy URL"); }

  const MAX_REDIRECTS = 6;
  let aborted = false;
  let activeUpReq = null;
  req.on("close", () => {
    aborted = true;
    try { if (activeUpReq) activeUpReq.destroy(); } catch {}
  });

  const forwardStream = async (urlObj, hop) => {
    if (aborted) return;
    if (urlObj.protocol !== "http:" && urlObj.protocol !== "https:") {
      if (!res.headersSent) res.status(400).send("Unsupported protocol");
      return;
    }
    try {
      await resolvePublicHost(urlObj.hostname);
    } catch {
      if (!res.headersSent) res.status(403).send("Blocked destination");
      return;
    }

    const isHttps = urlObj.protocol === "https:";
    const reqFn = isHttps ? httpsRequest : httpRequest;
    const upHeaders = {
      "User-Agent": req.headers["user-agent"] || "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
      "Accept": req.headers["accept"] || "*/*",
      "Accept-Language": req.headers["accept-language"] || "ja,en-US;q=0.9,en;q=0.8",
      "Referer": urlObj.origin + "/",
    };
    if (req.headers["range"]) upHeaders["Range"] = req.headers["range"];
    if (req.headers["if-none-match"]) upHeaders["If-None-Match"] = req.headers["if-none-match"];
    if (req.headers["if-modified-since"]) upHeaders["If-Modified-Since"] = req.headers["if-modified-since"];

    const upReq = reqFn({
      protocol: urlObj.protocol,
      hostname: urlObj.hostname,
      port: urlObj.port || (isHttps ? 443 : 80),
      path: urlObj.pathname + urlObj.search,
      method: req.method,
      headers: upHeaders,
      agent: isHttps ? upstreamHttpsAgent : upstreamHttpAgent,
      timeout: 30000,
    }, (upRes) => {
      if (aborted) { upRes.resume(); return; }
      const st = upRes.statusCode || 200;
      if ([301, 302, 303, 307, 308].includes(st) && upRes.headers.location && hop < MAX_REDIRECTS) {
        upRes.resume();
        try {
          const nextUrl = new URL(upRes.headers.location, urlObj);
          forwardStream(nextUrl, hop + 1);
        } catch {
          if (!res.headersSent) res.status(502).send("Invalid redirect");
        }
        return;
      }

      const passHeaders = [
        "content-type",
        "content-length",
        "content-range",
        "accept-ranges",
        "content-disposition",
        "content-encoding",
        "etag",
        "last-modified",
      ];
      res.status(st);
      for (const h of passHeaders) {
        if (upRes.headers[h] !== undefined) res.setHeader(h, upRes.headers[h]);
      }
      res.setHeader("Cache-Control", "no-store");
      pipeline(upRes, res, () => {});
    });
    activeUpReq = upReq;
    upReq.on("timeout", () => {
      upReq.destroy(new Error("upstream timeout"));
    });
    upReq.on("error", () => {
      if (!res.headersSent && !aborted) res.status(502).send("Download upstream error");
    });
    upReq.end();
  };

  forwardStream(currentUrl, 0);
});

export function prepareBareRequest(req) {
  req.headers["accept-encoding"] = "gzip, deflate";
  try {
    let rawXh = req.headers["x-bare-headers"];
    const splitKeys = [];
    if (typeof rawXh !== "string") {
      const parts = [];
      for (const k of Object.keys(req.headers)) {
        const m = /^x-bare-headers-(\d+)$/i.exec(k);
        if (m) {
          splitKeys.push(k);
          const v = String(req.headers[k] || "");
          parts[+m[1]] = v.startsWith(";") ? v.slice(1) : v;
        }
      }
      if (parts.length) rawXh = parts.join("");
    }
    if (typeof rawXh !== "string" || !rawXh) return;
    const json = JSON.parse(rawXh);
    if (!json || typeof json !== "object" || Array.isArray(json)) return;

    for (const k of Object.keys(json)) {
      if (k.toLowerCase() === "accept-encoding") delete json[k];
    }
    json["accept-encoding"] = "gzip, deflate";

    if (!Object.keys(json).some((k) => k.toLowerCase() === "host")) {
      const xUrl = req.headers["x-bare-url"];
      const host = req.headers["x-bare-host"];
      if (typeof xUrl === "string" && xUrl) {
        try { json.host = new URL(xUrl).host; } catch {}
      } else if (typeof host === "string" && host) {
        const proto = String(req.headers["x-bare-protocol"] || "");
        const port = String(req.headers["x-bare-port"] || "");
        const def = (proto === "https:" || proto === "wss:") ? "443" : "80";
        json.host = port && port !== def ? `${host}:${port}` : host;
      }
    }

    const updated = JSON.stringify(json);
    for (const k of splitKeys) delete req.headers[k];
    delete req.headers["x-bare-headers"];
    if (updated.length <= 3072) {
      req.headers["x-bare-headers"] = updated;
    } else {
      for (let i = 0, n = 0; i < updated.length; i += 3072) {
        req.headers[`x-bare-headers-${n++}`] = ";" + updated.slice(i, i + 3072);
      }
    }
  } catch {

  }
}

const BARE_RAM_MAX_BYTES = 64 * 1024 * 1024;
export const BARE_RAM_MAX_ITEM = 3 * 1024 * 1024;
const BARE_RAM_MAX_TTL_MS = 3600 * 1000;
const _bareRamCache = new Map();
let _bareRamBytes = 0;

export function _bareRamGet(key) {
  const hit = _bareRamCache.get(key);
  if (!hit) return null;
  if (hit.exp <= Date.now()) {
    _bareRamCache.delete(key);
    _bareRamBytes -= hit.size;
    return null;
  }
  _bareRamCache.delete(key);
  _bareRamCache.set(key, hit);
  return hit;
}

export function _bareRamSet(key, entry) {
  if (entry.size > BARE_RAM_MAX_ITEM) return;
  const old = _bareRamCache.get(key);
  if (old) {
    _bareRamCache.delete(key);
    _bareRamBytes -= old.size;
  }
  while (_bareRamBytes + entry.size > BARE_RAM_MAX_BYTES && _bareRamCache.size > 0) {
    const oldestKey = _bareRamCache.keys().next().value;
    const oldest = _bareRamCache.get(oldestKey);
    _bareRamCache.delete(oldestKey);
    if (oldest) _bareRamBytes -= oldest.size;
  }
  _bareRamCache.set(key, entry);
  _bareRamBytes += entry.size;
}

// 独自ヘッダー (X-API-Key など) で応答が変わる恐れがあるので、
// ここにあるヘッダーだけの要求を共有キャッシュの対象にする
const CACHE_SAFE_REQ_HEADER_RE = /^(accept|accept-encoding|accept-language|cache-control|connection|dnt|host|origin|pragma|priority|purpose|referer|upgrade-insecure-requests|user-agent|sec-[a-z0-9-]+)$/i;
function _onlyCacheSafeHeaders(names) {
  return names.every((n) => CACHE_SAFE_REQ_HEADER_RE.test(n));
}

export function _extractBareCacheKey(req) {
  if (req.method !== "GET") return null;
  const urlPath = String(req.url || "").split("?")[0];
  let proto = "";
  let host = "";
  let port = "";
  let path = "";
  if (urlPath === "/bare/v3/" || urlPath === "/bare/v3") {
    const rawUrl = req.headers["x-bare-url"];
    if (!rawUrl) return null;
    try {
      const u = new URL(String(rawUrl));
      proto = u.protocol;
      host = u.hostname;
      port = u.port || (proto === "https:" ? "443" : "80");
      path = u.pathname + u.search;
    } catch {
      return null;
    }
  } else if (urlPath === "/bare/v2/" || urlPath === "/bare/v2") {
    proto = req.headers["x-bare-protocol"];
    host = req.headers["x-bare-host"];
    port = req.headers["x-bare-port"] || (proto === "https:" ? "443" : "80");
    path = req.headers["x-bare-path"];
  } else {
    return null;
  }
  if (!proto || !host || !path) return null;

  if (/accounts\.google\.com|challenges\.cloudflare\.com/i.test(String(host)) || String(path).startsWith("/cdn-cgi/")) {
    return null;
  }
  const forwarded = String(req.headers["x-bare-forward-headers"] || "").split(",").map((v) => v.trim()).filter(Boolean);
  if (!_onlyCacheSafeHeaders(forwarded)) return null;
  let hdrStr = req.headers["x-bare-headers"];
  if (!hdrStr) {
    const parts = [];
    for (const [k, v] of Object.entries(req.headers)) {
      const m = /^x-bare-headers-(\d+)$/i.exec(k);
      if (m) parts[+m[1]] = String(v).startsWith(";") ? String(v).slice(1) : String(v);
    }
    hdrStr = parts.join("");
  }
  if (hdrStr) {
    try {
      const parsed = JSON.parse(hdrStr);
      if (!_onlyCacheSafeHeaders(Object.keys(parsed || {}))) return null;
    } catch {
      return null;
    }
  }
  return `${urlPath}|${proto}//${host}:${port}${path}`;
}

export function _collectResHeaders(res, extraHeaders) {
  const out = {};
  if (res.getHeaderNames) {
    for (const name of res.getHeaderNames()) {
      const val = res.getHeader(name);
      if (val !== undefined) out[name.toLowerCase()] = val;
    }
  }
  if (extraHeaders && typeof extraHeaders === "object") {
    if (Array.isArray(extraHeaders)) {
      for (let i = 0; i + 1 < extraHeaders.length; i += 2) {
        out[String(extraHeaders[i]).toLowerCase()] = extraHeaders[i + 1];
      }
    } else {
      for (const [k, v] of Object.entries(extraHeaders)) {
        if (v !== undefined) out[k.toLowerCase()] = v;
      }
    }
  }
  return out;
}

function _parseUpstreamHeadersFromMap(hMap) {
  let raw = hMap["x-bare-headers"];
  if (!raw) {
    const parts = [];
    for (const [k, v] of Object.entries(hMap)) {
      const m = /^x-bare-headers-(\d+)$/i.exec(k);
      if (m) {
        const s = String(v || "");
        parts[+m[1]] = s.startsWith(";") ? s.slice(1) : s;
      }
    }
    raw = parts.join("");
  }
  if (!raw) return null;
  try {
    const obj = JSON.parse(String(raw));
    const lower = {};
    for (const [k, v] of Object.entries(obj || {})) lower[k.toLowerCase()] = v;
    return lower;
  } catch {
    return null;
  }
}

export function _bareCacheTtlMs(hMap) {
  if (String(hMap["x-bare-status"] || "") !== "200") return 0;
  const up = _parseUpstreamHeadersFromMap(hMap);
  if (!up) return 0;
  if (up["set-cookie"]) return 0;
  if (/attachment/i.test(String(up["content-disposition"] || ""))) return 0;
  const ct = String(up["content-type"] || "").toLowerCase();
  if (
    !ct ||
    ct.includes("text/html") ||
    ct.includes("application/xhtml") ||
    ct.startsWith("video/") ||
    ct.startsWith("audio/") ||
    ct.includes("mpegurl") ||
    ct.includes("dash+xml") ||
    ct.includes("octet-stream") ||
    ct.includes("event-stream")
  ) return 0;
  const vary = String(up["vary"] || "").toLowerCase();
  if (/\*|cookie|authorization/.test(vary)) return 0;
  const cc = String(up["cache-control"] || "").toLowerCase();
  if (/(^|,)\s*(no-store|no-cache|private)\b/.test(cc)) return 0;
  const m = /(?:^|,)\s*(?:s-maxage|max-age)\s*=\s*(\d+)/.exec(cc);
  let maxAge = m ? parseInt(m[1], 10) : 0;
  if (!maxAge && up["expires"]) {
    const expTs = Date.parse(String(up["expires"]));
    if (!Number.isNaN(expTs)) maxAge = Math.floor((expTs - Date.now()) / 1000);
  }
  if (maxAge < 30) return 0;
  return Math.min(maxAge * 1000, BARE_RAM_MAX_TTL_MS);
}

const _prewarmInFlight = new Set();
const _originWarmAt = new Map();
const PREWARM_MAX_PER_HTML = 16;

function _prewarmSingleAsset(assetUrl) {
  let u;
  try { u = new URL(assetUrl); } catch { return; }
  if (u.protocol !== "https:" && u.protocol !== "http:") return;
  if (isBlockedLiteral(u.hostname)) return;
  if (/accounts\.google\.com|challenges\.cloudflare\.com/i.test(u.hostname) || u.pathname.startsWith("/cdn-cgi/")) return;

  const port = u.port || (u.protocol === "https:" ? "443" : "80");
  const cacheKey = `/bare/v3/|${u.protocol}//${u.hostname}:${port}${u.pathname}${u.search}`;
  if (_bareRamGet(cacheKey) || _prewarmInFlight.has(cacheKey)) return;
  if (_prewarmInFlight.size >= 48) return;
  _prewarmInFlight.add(cacheKey);

  const ac = new AbortController();
  const timer = setTimeout(() => { try { ac.abort(); } catch {} }, 6000);
  undiciRequest(u.href, {
    method: "GET",
    headers: {
      "user-agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
      "accept": "*/*",
      // br は付けない。mux 側は br を素通しできず、展開して無圧縮で送ることになる
      "accept-encoding": "gzip, deflate",
    },
    dispatcher: h2UpstreamAgent,
    maxRedirections: 0,
    headersTimeout: 5000,
    bodyTimeout: 6000,
    signal: ac.signal,
  }).then(async (upRes) => {
    try {
      const st = upRes.statusCode || 0;
      if (st !== 200) { try { await upRes.body.dump(); } catch {} return; }
      const upHeaders = {};
      for (const [k, v] of Object.entries(upRes.headers || {})) {
        if (v !== undefined) upHeaders[k.toLowerCase()] = v;
      }
      const outHeaders = { "x-bare-status": "200", "x-bare-status-text": "" };
      if (upHeaders["content-encoding"]) {
        outHeaders["content-encoding"] = Array.isArray(upHeaders["content-encoding"])
          ? upHeaders["content-encoding"].join(", ")
          : String(upHeaders["content-encoding"]);
      }
      _splitBareRespHeadersObj(outHeaders, JSON.stringify(upHeaders));
      const ttlMs = _bareCacheTtlMs(outHeaders);
      if (ttlMs <= 0) { try { await upRes.body.dump(); } catch {} return; }

      const chunks = [];
      let total = 0;
      for await (const chunk of upRes.body) {
        const b = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
        total += b.length;
        if (total > BARE_RAM_MAX_ITEM) return;
        chunks.push(b);
      }
      if (total > 0) {
        const body = Buffer.concat(chunks, total);
        _bareRamSet(cacheKey, {
          statusCode: 200,
          headers: outHeaders,
          body,
          size: body.length,
          exp: Date.now() + ttlMs,
        });
      }
    } catch {}
  }).catch(() => {}).finally(() => {
    clearTimeout(timer);
    _prewarmInFlight.delete(cacheKey);
  });
}

function _prewarmHtmlSubresources(htmlText, baseUrl, linkHeader) {
  if (!baseUrl) return;
  const found = new Set();
  if (linkHeader) {
    const lh = Array.isArray(linkHeader) ? linkHeader.join(",") : String(linkHeader);
    const lre = /<([^>]+)>\s*;[^,]*\brel\s*=\s*"?(?:preload|modulepreload|stylesheet)"?/gi;
    let m;
    while ((m = lre.exec(lh)) && found.size < PREWARM_MAX_PER_HTML) {
      try { found.add(new URL(m[1].trim(), baseUrl).href); } catch {}
    }
  }
  if (htmlText) {

    const linkTagRe = /<link\b[^>]*>/gi;
    let tm;
    while ((tm = linkTagRe.exec(htmlText)) && found.size < PREWARM_MAX_PER_HTML) {
      const tag = tm[0];
      if (!/\brel\s*=\s*["']?(?:stylesheet|preload|modulepreload)\b/i.test(tag)) continue;
      const hm = /\bhref\s*=\s*(?:"([^"]+)"|'([^']+)'|([^\s>]+))/i.exec(tag);
      const rawHref = hm && (hm[1] || hm[2] || hm[3]);
      if (rawHref && !/^(?:data:|blob:|javascript:|#)/i.test(rawHref)) {
        try { found.add(new URL(rawHref.replace(/&amp;/g, "&"), baseUrl).href); } catch {}
      }
    }

    const scriptTagRe = /<script\b[^>]*\bsrc\s*=\s*(?:"([^"]+)"|'([^']+)'|([^\s>]+))/gi;
    let sm;
    while ((sm = scriptTagRe.exec(htmlText)) && found.size < PREWARM_MAX_PER_HTML) {
      const rawSrc = sm[1] || sm[2] || sm[3];
      if (rawSrc && !/^(?:data:|blob:|javascript:)/i.test(rawSrc)) {
        try { found.add(new URL(rawSrc.replace(/&amp;/g, "&"), baseUrl).href); } catch {}
      }
    }
  }
  for (const url of found) _prewarmSingleAsset(url);
}

function _prewarmOriginConnection(rawUrl) {
  let u;
  try { u = new URL(String(rawUrl || "")); } catch { return; }
  if (u.protocol !== "https:" && u.protocol !== "http:") return;
  if (isBlockedLiteral(u.hostname)) return;
  const now = Date.now();
  const prev = _originWarmAt.get(u.origin) || 0;
  if (now - prev < 20_000) return;
  _originWarmAt.set(u.origin, now);
  if (_originWarmAt.size > 200) {
    const first = _originWarmAt.keys().next().value;
    if (first) _originWarmAt.delete(first);
  }
  const ac = new AbortController();
  const timer = setTimeout(() => { try { ac.abort(); } catch {} }, 3500);
  undiciRequest(u.origin + "/", {
    method: "HEAD",
    headers: { "user-agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36" },
    dispatcher: h2UpstreamAgent,
    maxRedirections: 0,
    headersTimeout: 3000,
    bodyTimeout: 3000,
    signal: ac.signal,
  }).then(async (r) => { try { await r.body.dump(); } catch {} }).catch(() => {}).finally(() => clearTimeout(timer));
}

prewarmRouter.get("/api/prewarm", (req, res) => {
  const target = String(req.query.url || "");
  if (/^https?:\/\//i.test(target)) {
    _prewarmOriginConnection(target);
  }
  res.status(204).end();
});

const H2_FORBIDDEN_REQ_HEADERS = new Set([
  "host", "connection", "keep-alive", "transfer-encoding",
  "upgrade", "proxy-connection", "te", "http2-settings",
]);
const BARE_PASS_STATUS_DEFAULT = new Set([206, 304]);
const NULL_BODY_STATUS_CODES = new Set([101, 204, 205, 304]);

function _readReqBareHeaders(reqHeaders) {
  let raw = reqHeaders["x-bare-headers"];
  if (!raw) {
    const parts = [];
    for (const [k, v] of Object.entries(reqHeaders)) {
      const m = /^x-bare-headers-(\d+)$/i.exec(k);
      if (m) {
        const s = String(v || "");
        parts[+m[1]] = s.startsWith(";") ? s.slice(1) : s;
      }
    }
    raw = parts.join("");
  }
  if (!raw) return {};
  try {
    const parsed = JSON.parse(String(raw));
    return parsed && typeof parsed === "object" ? parsed : {};
  } catch {
    return {};
  }
}

function _sanitizeUpstreamReqHeaders(rawHeaders) {
  const out = {};
  for (const [k, v] of Object.entries(rawHeaders || {})) {
    const lk = String(k).toLowerCase();
    if (!lk || lk.startsWith(":") || H2_FORBIDDEN_REQ_HEADERS.has(lk) || v == null) continue;
    out[lk] = Array.isArray(v) ? v.map(String) : String(v);
  }
  return out;
}

function _splitBareRespHeadersObj(outHeaders, jsonStr) {
  const MAX_CHUNK = 3072;
  if (jsonStr.length <= MAX_CHUNK) {
    outHeaders["x-bare-headers"] = jsonStr;
    return;
  }
  let idx = 0;
  for (let pos = 0; pos < jsonStr.length; pos += MAX_CHUNK) {
    outHeaders["x-bare-headers-" + idx] = ";" + jsonStr.slice(pos, pos + MAX_CHUNK);
    idx++;
  }
}

export function _isH2SafeBareV3Request(req) {
  if (req.headers.upgrade) return false;
  const urlPath = String(req.url || "").split("?")[0];
  if (urlPath !== "/bare/v3/" && urlPath !== "/bare/v3") return false;
  const target = req.headers["x-bare-url"];
  if (!target || !/^https?:\/\//i.test(String(target))) return false;

  return req.method === "GET" || req.method === "HEAD";
}

const MAX_SUB_REDIRECTS = 4;

async function _upstreamFetchWithRedirects(initialUrl, method, baseReqHdrs, bodySlice, signal, followRedirects) {
  let curUrl = initialUrl instanceof URL ? initialUrl : new URL(String(initialUrl));
  let curHdrs = { ...baseReqHdrs };
  const canFollow = !!followRedirects && (method === "GET" || method === "HEAD");
  const maxHops = canFollow ? MAX_SUB_REDIRECTS : 0;

  for (let hop = 0; ; hop++) {
    if (curUrl.protocol !== "http:" && curUrl.protocol !== "https:") {
      throw new Error("unsupported protocol");
    }
    if (isBlockedLiteral(curUrl.hostname)) {
      throw new Error("blocked ip");
    }
    const upRes = await undiciRequest(curUrl.href, {
      method,
      headers: curHdrs,
      body: (method !== "GET" && method !== "HEAD" && bodySlice && bodySlice.length) ? bodySlice : undefined,
      dispatcher: h2UpstreamAgent,
      maxRedirections: 0,
      headersTimeout: 25_000,
      bodyTimeout: 60_000,
      signal,
    });
    const st = upRes.statusCode || 200;
    if (
      hop < maxHops &&
      (st === 301 || st === 302 || st === 303 || st === 307 || st === 308) &&
      !upRes.headers["set-cookie"]
    ) {
      const rawLoc = upRes.headers["location"];
      const locStr = Array.isArray(rawLoc) ? rawLoc[0] : rawLoc;
      if (locStr) {
        let nextUrl = null;
        try { nextUrl = new URL(String(locStr), curUrl.href); } catch { nextUrl = null; }
        if (
          nextUrl &&
          (nextUrl.protocol === "http:" || nextUrl.protocol === "https:") &&
          !(isBlockedLiteral(nextUrl.hostname)) &&
          !/accounts\.google\.com|challenges\.cloudflare\.com/i.test(nextUrl.hostname) &&
          !nextUrl.pathname.startsWith("/cdn-cgi/")
        ) {
          try { await upRes.body.dump(); } catch {}
          if (nextUrl.origin !== curUrl.origin) {
            curHdrs = { ...curHdrs };
            delete curHdrs["cookie"];
            delete curHdrs["authorization"];
            delete curHdrs["origin"];
          }
          curUrl = nextUrl;
          continue;
        }
      }
    }
    return { upRes, finalUrl: curUrl.href };
  }
}

export async function _handleBareV3Http2(req, res, cacheKey) {
  const targetUrl = String(req.headers["x-bare-url"]);
  const u = new URL(targetUrl);
  if (isBlockedLiteral(u.hostname)) {
    throw new Error("blocked ip");
  }
  const followRedirects = req.headers["x-velo-follow-redirects"] === "1";
  const reqHdrs = _sanitizeUpstreamReqHeaders(_readReqBareHeaders(req.headers));
  const ac = new AbortController();
  const onClose = () => { try { ac.abort(); } catch {} };
  req.once("aborted", onClose);
  res.once("close", () => { if (!res.writableEnded) onClose(); });

  const { upRes, finalUrl } = await _upstreamFetchWithRedirects(
    u,
    req.method,
    reqHdrs,
    undefined,
    ac.signal,
    followRedirects
  );

  const upStatus = upRes.statusCode || 200;
  const upHeaders = {};
  for (const [k, v] of Object.entries(upRes.headers || {})) {
    if (v === undefined) continue;
    upHeaders[k.toLowerCase()] = v;
  }

  const passStatusRaw = String(req.headers["x-bare-pass-status"] || "");
  const passSet = new Set(BARE_PASS_STATUS_DEFAULT);
  if (passStatusRaw) {
    for (const tok of passStatusRaw.split(",")) {
      const n = parseInt(tok.trim(), 10);
      if (n >= 100 && n < 600) passSet.add(n);
    }
  }
  const outerStatus = passSet.has(upStatus) ? upStatus : 200;

  const outHeaders = {
    "x-bare-status": String(upStatus),
    "x-bare-status-text": "",
    "x-velo-final-url": finalUrl,
    "x-libreda-upstream": "h2",
    "Cache-Control": "no-store, no-cache, must-revalidate",
    "Pragma": "no-cache",
    "Vary": "*",
  };
  if (upHeaders["content-encoding"]) {
    outHeaders["content-encoding"] = Array.isArray(upHeaders["content-encoding"])
      ? upHeaders["content-encoding"].join(", ")
      : String(upHeaders["content-encoding"]);
  }
  _splitBareRespHeadersObj(outHeaders, JSON.stringify(upHeaders));

  const ttlMs = (cacheKey && outerStatus === 200) ? _bareCacheTtlMs(outHeaders) : 0;
  res.writeHead(outerStatus, outHeaders);

  if (req.method === "HEAD" || NULL_BODY_STATUS_CODES.has(upStatus)) {
    try { await upRes.body.dump(); } catch {}
    res.end();
    return;
  }

  let capture = ttlMs > 0;
  let chunks = [];
  let totalBytes = 0;

  const isHtmlResp = upStatus === 200 && /text\/html/i.test(String(upHeaders["content-type"] || ""));
  if (isHtmlResp && upHeaders["link"]) {
    _prewarmHtmlSubresources("", u.href, upHeaders["link"]);
  }
  const isPlainHtml = isHtmlResp && !upHeaders["content-encoding"];
  let htmlPeekBufs = isPlainHtml ? [] : null;
  let htmlPeekBytes = 0;
  let htmlPrewarmed = false;

  try {
    for await (const chunk of upRes.body) {
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      if (isPlainHtml && !htmlPrewarmed) {
        htmlPeekBufs.push(buf);
        htmlPeekBytes += buf.length;
        if (htmlPeekBytes >= 32768) {
          htmlPrewarmed = true;
          _prewarmHtmlSubresources(Buffer.concat(htmlPeekBufs, htmlPeekBytes).toString("utf8", 0, 65536), u.href, null);
          htmlPeekBufs = null;
        }
      }
      if (capture) {
        totalBytes += buf.length;
        if (totalBytes > BARE_RAM_MAX_ITEM) {
          capture = false;
          chunks = [];
        } else {
          chunks.push(buf);
        }
      }
      if (!res.destroyed && !res.writableEnded) {
        if (!res.write(buf)) {
          await new Promise((resolveDrain) => res.once("drain", resolveDrain));
        }
      } else {
        break;
      }
    }
    if (capture && totalBytes > 0) {
      const body = Buffer.concat(chunks, totalBytes);
      _bareRamSet(cacheKey, {
        statusCode: outerStatus,
        headers: outHeaders,
        body,
        size: body.length,
        exp: Date.now() + ttlMs,
      });
    }
  } finally {
    if (isPlainHtml && !htmlPrewarmed && htmlPeekBufs && htmlPeekBytes > 0) {
      _prewarmHtmlSubresources(Buffer.concat(htmlPeekBufs, htmlPeekBytes).toString("utf8", 0, 65536), u.href, null);
    }
    chunks = [];
    if (!res.writableEnded && !res.destroyed) res.end();
  }
}

const MUX_TYPE_REQ = 1;
const MUX_TYPE_HDR = 2;
const MUX_TYPE_DATA = 3;
const MUX_TYPE_END = 4;
const MUX_TYPE_ERR = 5;
const MUX_TYPE_CANCEL = 6;

// 流量制御(いずれも /velo-mux の1接続あたり)
const MUX_MAX_STREAMS = 64; // 超えた分は ERR を返す(クライアントは /bare/v3/ に切り替える)
const MUX_HIGH_WATER = 1024 * 1024; // 送信待ちがこれを超えたら上流を読まない
const MUX_STALL_TIMEOUT_MS = 60_000; // この間まったく送信が進まなければ切断し、上流接続を解放する
const MUX_CACHE_CHUNK = 64 * 1024;

async function _muxWaitWritable(ws, signal) {
  let last = ws.bufferedAmount;
  let progressAt = Date.now();
  let delay = 5;
  for (;;) {
    if (signal.aborted || ws.readyState !== 1) throw new Error("mux stream closed");
    const pending = ws.bufferedAmount;
    if (pending <= MUX_HIGH_WATER) return;
    if (pending < last) {
      progressAt = Date.now();
    } else if (Date.now() - progressAt > MUX_STALL_TIMEOUT_MS) {
      ws.terminate();
      throw new Error("mux client stalled");
    }
    last = pending;
    await new Promise((r) => setTimeout(r, delay));
    delay = Math.min(delay * 2, 100);
  }
}

function* _muxSlices(buf) {
  for (let i = 0; i < buf.length; i += MUX_CACHE_CHUNK) yield buf.subarray(i, i + MUX_CACHE_CHUNK);
}

function _muxSendFrame(ws, type, streamId, payloadBuf, metaBuf) {
  if (ws.readyState !== 1) return;
  if (metaBuf) {
    const frame = Buffer.allocUnsafe(9 + metaBuf.length);
    frame[0] = type;
    frame.writeUInt32BE(streamId, 1);
    frame.writeUInt32BE(metaBuf.length, 5);
    metaBuf.copy(frame, 9);
    ws.send(frame);
    return;
  }
  const len = payloadBuf ? payloadBuf.length : 0;
  const frame = Buffer.allocUnsafe(5 + len);
  frame[0] = type;
  frame.writeUInt32BE(streamId, 1);
  if (len > 0) payloadBuf.copy(frame, 5);
  ws.send(frame);
}

export const xrMuxWss = new WebSocketServer({ noServer: true, maxPayload: 16 * 1024 * 1024 });
xrMuxWss.on("connection", (ws) => {
  const activeStreams = new Map();
  ws.on("close", () => {
    for (const ac of activeStreams.values()) { try { ac.abort(); } catch {} }
    activeStreams.clear();
  });
  ws.on("error", () => {});

  const serve = async (buf, streamId, ac) => {
    const metaLen = buf.readUInt32BE(5);
    if (9 + metaLen > buf.length) return;

    let meta;
    try {
      meta = JSON.parse(buf.subarray(9, 9 + metaLen).toString("utf8"));
    } catch {
      _muxSendFrame(ws, MUX_TYPE_ERR, streamId, Buffer.from("invalid meta"));
      return;
    }

    const targetUrl = String(meta.url || "");
    const method = String(meta.method || "GET").toUpperCase();
    if (!/^https?:\/\//i.test(targetUrl)) {
      _muxSendFrame(ws, MUX_TYPE_ERR, streamId, Buffer.from("invalid url"));
      return;
    }
    let u;
    try { u = new URL(targetUrl); } catch {
      _muxSendFrame(ws, MUX_TYPE_ERR, streamId, Buffer.from("bad url"));
      return;
    }
    if (isBlockedLiteral(u.hostname)) {
      _muxSendFrame(ws, MUX_TYPE_ERR, streamId, Buffer.from("blocked ip"));
      return;
    }

    const reqHdrs = _sanitizeUpstreamReqHeaders(meta.headers);
    const clientEncSet = new Set(
      Array.isArray(meta.acceptMuxEnc) ? meta.acceptMuxEnc.map((s) => String(s).toLowerCase()) : []
    );
    const followRedirects = !!meta.followRedirects;
    if (clientEncSet.has("gzip")) {
      reqHdrs["accept-encoding"] = clientEncSet.has("deflate") ? "gzip, deflate" : "gzip";
    }

    const canCache = method === "GET"
      && !/accounts\.google\.com|challenges\.cloudflare\.com/i.test(u.hostname)
      && !u.pathname.startsWith("/cdn-cgi/")
      && _onlyCacheSafeHeaders(Object.keys(reqHdrs));
    const cacheKey = canCache
      ? `/bare/v3/|${u.protocol}//${u.hostname}:${u.port || (u.protocol === "https:" ? "443" : "80")}${u.pathname}${u.search}`
      : null;

    if (cacheKey) {
      const hit = _bareRamGet(cacheKey);
      if (hit) {
        const parsedUp = { ...(_parseUpstreamHeadersFromMap(hit.headers) || {}) };
        const bodyBuf = hit.body;
        const enc = String(hit.headers["content-encoding"] || parsedUp["content-encoding"] || "").toLowerCase().trim();
        let muxEncoding = "";
        let body = _muxSlices(bodyBuf || Buffer.alloc(0));
        if (bodyBuf && bodyBuf.length > 0 && (enc === "gzip" || enc === "deflate") && clientEncSet.has(enc)) {
          muxEncoding = enc;
          delete parsedUp["content-encoding"];
          delete parsedUp["content-length"];
        } else if (bodyBuf && bodyBuf.length > 0 && (enc === "gzip" || enc === "deflate" || enc === "br")) {
          const dec = enc === "gzip" ? createGunzip() : enc === "br" ? createBrotliDecompress() : createInflate();
          body = pipeline(Readable.from([bodyBuf]), dec, () => {});
          delete parsedUp["content-encoding"];
          delete parsedUp["content-length"];
        }
        const hdrMeta = Buffer.from(JSON.stringify({
          status: Number(hit.headers["x-bare-status"] || 200),
          statusText: "",
          headers: parsedUp,
          muxEncoding,
          finalUrl: hit.headers["x-velo-final-url"] || u.href,
        }));
        await _muxWaitWritable(ws, ac.signal);
        _muxSendFrame(ws, MUX_TYPE_HDR, streamId, null, hdrMeta);
        for await (const chunk of body) {
          await _muxWaitWritable(ws, ac.signal);
          _muxSendFrame(ws, MUX_TYPE_DATA, streamId, chunk);
        }
        _muxSendFrame(ws, MUX_TYPE_END, streamId, null);
        return;
      }
    }

    const bodySlice = buf.length > 9 + metaLen ? buf.subarray(9 + metaLen) : undefined;
    const { upRes, finalUrl } = await _upstreamFetchWithRedirects(
      u,
      method,
      reqHdrs,
      bodySlice,
      ac.signal,
      followRedirects
    );
    // 送信待ちで読み出しが遅れる間に上流が切れても、未処理の error にしない(読み出し時に例外になる)
    upRes.body.on("error", () => {});
    const upStatus = upRes.statusCode || 200;
    const upHeaders = {};
    for (const [k, v] of Object.entries(upRes.headers || {})) {
      if (v !== undefined) upHeaders[k.toLowerCase()] = v;
    }

    const rawEnc = String(Array.isArray(upHeaders["content-encoding"]) ? upHeaders["content-encoding"][0] : (upHeaders["content-encoding"] || "")).toLowerCase().trim();
    const passthroughEnc = (rawEnc === "gzip" || rawEnc === "deflate") && clientEncSet.has(rawEnc);
    const serverDecompress = !passthroughEnc && (rawEnc === "gzip" || rawEnc === "deflate" || rawEnc === "br");
    const clientHeaders = { ...upHeaders };
    if (passthroughEnc || serverDecompress) {
      delete clientHeaders["content-encoding"];
      delete clientHeaders["content-length"];
    }

    const hdrMeta = Buffer.from(JSON.stringify({
      status: upStatus,
      statusText: "",
      headers: clientHeaders,
      muxEncoding: passthroughEnc ? rawEnc : "",
      finalUrl,
    }));
    await _muxWaitWritable(ws, ac.signal);
    _muxSendFrame(ws, MUX_TYPE_HDR, streamId, null, hdrMeta);

    if (method === "HEAD" || NULL_BODY_STATUS_CODES.has(upStatus)) {
      try { await upRes.body.dump(); } catch {}
      _muxSendFrame(ws, MUX_TYPE_END, streamId, null);
      return;
    }

    const fakeOuter = { "x-bare-status": String(upStatus), "x-velo-final-url": finalUrl };
    if (passthroughEnc) fakeOuter["content-encoding"] = rawEnc;
    _splitBareRespHeadersObj(fakeOuter, JSON.stringify(passthroughEnc ? upHeaders : clientHeaders));
    const ttlMs = (cacheKey && upStatus === 200) ? _bareCacheTtlMs(fakeOuter) : 0;
    let capture = ttlMs > 0;
    let chunks = [];
    let totalBytes = 0;

    const streamSrc = serverDecompress
      ? pipeline(upRes.body, rawEnc === "gzip" ? createGunzip() : rawEnc === "br" ? createBrotliDecompress() : createInflate(), () => {})
      : upRes.body;

    const isMuxHtml = upStatus === 200 && /text\/html/i.test(String(upHeaders["content-type"] || ""));
    if (isMuxHtml && upHeaders["link"]) {
      _prewarmHtmlSubresources("", finalUrl, upHeaders["link"]);
    }
    let muxHtmlBufs = (isMuxHtml && !passthroughEnc) ? [] : null;
    let muxHtmlBytes = 0;
    let muxHtmlPrewarmed = false;
    let htmlPeekDec = null;
    if (isMuxHtml && passthroughEnc) {
      try {
        const peekBufs = [];
        let peekBytes = 0;
        htmlPeekDec = rawEnc === "gzip" ? createGunzip() : createInflate();
        htmlPeekDec.on("data", (dc) => {
          if (muxHtmlPrewarmed) return;
          peekBufs.push(dc);
          peekBytes += dc.length;
          if (peekBytes >= 32768) {
            muxHtmlPrewarmed = true;
            _prewarmHtmlSubresources(Buffer.concat(peekBufs, peekBytes).toString("utf8", 0, 65536), finalUrl, null);
            try { htmlPeekDec.destroy(); } catch {}
            htmlPeekDec = null;
          }
        });
        htmlPeekDec.on("end", () => {
          if (!muxHtmlPrewarmed && peekBytes > 0) {
            muxHtmlPrewarmed = true;
            _prewarmHtmlSubresources(Buffer.concat(peekBufs, peekBytes).toString("utf8", 0, 65536), finalUrl, null);
          }
        });
        htmlPeekDec.on("error", () => { htmlPeekDec = null; });
      } catch { htmlPeekDec = null; }
    }

    for await (const chunk of streamSrc) {
      await _muxWaitWritable(ws, ac.signal); // 切断・キャンセル時は例外になり、欠けた本文はキャッシュしない
      const cbuf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      if (htmlPeekDec && !muxHtmlPrewarmed) {
        try { htmlPeekDec.write(cbuf); } catch { htmlPeekDec = null; }
      } else if (muxHtmlBufs && !muxHtmlPrewarmed) {
        muxHtmlBufs.push(cbuf);
        muxHtmlBytes += cbuf.length;
        if (muxHtmlBytes >= 32768) {
          muxHtmlPrewarmed = true;
          _prewarmHtmlSubresources(Buffer.concat(muxHtmlBufs, muxHtmlBytes).toString("utf8", 0, 65536), finalUrl, null);
          muxHtmlBufs = null;
        }
      }
      if (capture) {
        totalBytes += cbuf.length;
        if (totalBytes > BARE_RAM_MAX_ITEM) {
          capture = false;
          chunks = [];
        } else {
          chunks.push(cbuf);
        }
      }
      _muxSendFrame(ws, MUX_TYPE_DATA, streamId, cbuf);
    }
    if (htmlPeekDec) {
      try { htmlPeekDec.end(); } catch {}
      htmlPeekDec = null;
    }
    if (muxHtmlBufs && !muxHtmlPrewarmed && muxHtmlBytes > 0) {
      _prewarmHtmlSubresources(Buffer.concat(muxHtmlBufs, muxHtmlBytes).toString("utf8", 0, 65536), finalUrl, null);
    }
    if (capture && totalBytes > 0) {
      const fullBody = Buffer.concat(chunks, totalBytes);
      _bareRamSet(cacheKey, {
        statusCode: 200,
        headers: fakeOuter,
        body: fullBody,
        size: fullBody.length,
        exp: Date.now() + ttlMs,
      });
    }
    _muxSendFrame(ws, MUX_TYPE_END, streamId, null);
  };

  ws.on("message", async (raw, isBinary) => {
    if (!isBinary) return;
    const buf = Buffer.isBuffer(raw) ? raw : Buffer.from(raw);
    if (buf.length < 5) return;
    const type = buf[0];
    const streamId = buf.readUInt32BE(1);

    if (type === MUX_TYPE_CANCEL) {
      const ac = activeStreams.get(streamId);
      if (ac) {
        activeStreams.delete(streamId);
        try { ac.abort(); } catch {}
      }
      return;
    }
    if (type !== MUX_TYPE_REQ || buf.length < 9) return;
    if (activeStreams.has(streamId)) return; // 使用中の ID の再利用は、上限のすり抜けになるので無視
    if (activeStreams.size >= MUX_MAX_STREAMS) {
      _muxSendFrame(ws, MUX_TYPE_ERR, streamId, Buffer.from("too many streams"));
      return;
    }
    const ac = new AbortController();
    activeStreams.set(streamId, ac);
    try {
      await serve(buf, streamId, ac);
    } catch (err) {
      if (!ac.signal.aborted) {
        _muxSendFrame(ws, MUX_TYPE_ERR, streamId, Buffer.from(String((err && err.message) || "upstream error").slice(0, 200)));
      }
    } finally {
      if (activeStreams.get(streamId) === ac) activeStreams.delete(streamId);
    }
  });
});
