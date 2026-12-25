import { createBareServer } from "@nebula-services/bare-server-node";
import ipaddr from "ipaddr.js";
import express from "express";
import compression from "compression";
import { createServer, Agent as HttpAgent, request as httpRequest } from "node:http";
import { Agent as HttpsAgent, request as httpsRequest } from "node:https";
import { Agent as UndiciAgent, request as undiciRequest } from "undici";
import { WebSocketServer } from "ws";
import { createGunzip, createInflate, createBrotliDecompress } from "node:zlib";
import { lookup as dnsLookup } from "node:dns";
import { isIP } from "node:net";
import { uvPath } from "@titaniumnetwork-dev/ultraviolet";
import dotenv from "dotenv";
import { fileURLToPath } from "url";
import { writeFile, mkdir, readFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { createHash } from "node:crypto";
import { join, resolve, dirname } from "node:path";
import { pipeline, Readable } from "node:stream";
import { attachAuthRoutes, getSessionUser, clientIp } from "./auth.js";
import { mintYoutubePoToken } from "./yt-pot.js";

const publicPath = fileURLToPath(new URL("../public/", import.meta.url));
const veloCustomPath = fileURLToPath(new URL("../public/velo/", import.meta.url));
const baremuxPath = fileURLToPath(new URL("../node_modules/@mercuryworkshop/bare-mux/dist/", import.meta.url));
const dataPath = fileURLToPath(new URL("../user-data/", import.meta.url));
const readmePath = fileURLToPath(new URL("../readme.md", import.meta.url));

const MAX_UPSTREAM_HEADER_SIZE = 1024 * 1024;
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
function cachedDnsLookup(hostname, options, callback) {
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

const upstreamHttpAgent = new UpgradeHttpAgent({
  keepAlive: true,
  keepAliveMsecs: 30000,
  maxSockets: 512,
  maxFreeSockets: 128,
  scheduling: "lifo",
  lookup: safeCachedDnsLookup,
});
const upstreamHttpsAgent = new UpgradeHttpsAgent({
  keepAlive: true,
  keepAliveMsecs: 30000,
  maxSockets: 512,
  maxFreeSockets: 128,
  maxCachedSessions: 1024,
  scheduling: "lifo",
  lookup: safeCachedDnsLookup,
});
const bare = createBareServer("/bare/", {
  httpAgent: upstreamHttpAgent,
  httpsAgent: upstreamHttpsAgent,
  filterRemote: (url) => {
    if (isBlockedLiteral(url.hostname)) throw new RangeError("Forbidden IP");
  },
});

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
const app = express();
dotenv.config();

app.use((req, res, next) => {
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("X-Frame-Options", "SAMEORIGIN");
  res.setHeader("Referrer-Policy", "no-referrer-when-downgrade");
  res.setHeader("X-XSS-Protection", "0");
  res.setHeader("Permissions-Policy", "geolocation=(self), microphone=(self), camera=(self), fullscreen=*");

  next();
});

app.use(compression());

app.use(express.json({ limit: "1mb" }));

attachAuthRoutes(app);

app.get("/favicon.ico", (req, res) => res.redirect(301, "/icons/icon.svg"));
app.get("/worksheets/go.html", (req, res) => res.redirect(301, "/pages/browser.html"));
app.get("/worksheets/news.html", (req, res) => res.redirect(301, "/pages/news.html"));
app.get("/worksheets/settings.html", (req, res) => res.redirect(301, "/pages/settings.html"));
app.get("/worksheets/libreda-icon.svg", (req, res) => res.redirect(301, "/icons/icon.svg"));

app.get(["/api/user-data/:filename", "/worksheets/data/:filename"], async (req, res, next) => {
  const filename = req.params.filename;

  if (
    typeof filename !== "string" ||
    filename.length > 128 ||
    filename.includes("\0") ||
    filename.startsWith(".") ||
    filename.includes("..") ||
    !/^[a-zA-Z0-9._-]+\.json$/.test(filename)
  ) {
    return res.status(400).json({ error: "Invalid filename" });
  }

  if (filename === "account.json") {
    return res.status(404).json({ error: "Not Found" });
  }
  const username = getSessionUser(req);
  if (!username) {
    return res.status(401).json({ error: "ログインが必要です" });
  }

  if (filename !== `${username}.json`) {
    return res.status(403).json({ error: "Forbidden" });
  }
  try {
    const filePath = resolve(join(dataPath, filename));
    const baseResolved = resolve(dataPath);
    if (
      filePath !== baseResolved &&
      !filePath.startsWith(baseResolved + (process.platform === "win32" ? "\\" : "/"))
    ) {
      return res.status(403).json({ error: "Forbidden" });
    }
    if (!existsSync(filePath)) return res.status(404).json({ error: "Not Found" });
    const raw = await readFile(filePath, "utf8");
    res.setHeader("Content-Type", "application/json; charset=utf-8");
    res.setHeader("Cache-Control", "no-store");
    res.send(raw);
  } catch (e) {
    console.error("data read error:", e);
    res.status(500).json({ error: "Internal Server Error" });
  }
});

app.use("/worksheets/data", (req, res, next) => {
  if (req.method === "PUT") return next();
  res.status(404).json({ error: "Not Found" });
});

let _readmeCache = { mtimeMs: 0, content: "" };
app.get("/api/news", async (req, res) => {
  try {
    const { statSync } = await import("node:fs");
    let mtimeMs = 0;
    try {
      mtimeMs = statSync(readmePath).mtimeMs;
    } catch {
      return res.status(404).json({ error: "readme.md not found" });
    }
    if (_readmeCache.mtimeMs !== mtimeMs || !_readmeCache.content) {
      const raw = await readFile(readmePath, "utf8");
      _readmeCache = { mtimeMs, content: raw };
    }
    res.setHeader("Content-Type", "text/markdown; charset=utf-8");
    res.setHeader("Cache-Control", "public, max-age=60");
    res.send(_readmeCache.content);
  } catch (e) {
    console.error("news read error:", e);
    res.status(500).json({ error: "Internal Server Error" });
  }
});

let _versionCache = { mtimeMs: 0, version: null };
function _parseLatestVersion(markdown) {
  if (typeof markdown !== "string") return null;

  const histIdx = markdown.search(/^#{1,2}\s+更新履歴\s*$/m);
  const scope = histIdx >= 0 ? markdown.slice(histIdx) : markdown;

  const m = scope.match(/^#{2,3}\s+(v[0-9][0-9A-Za-z.\-]*)\s*$/m);
  return m ? m[1] : null;
}
app.get("/api/version", async (req, res) => {
  try {
    const { statSync } = await import("node:fs");
    let mtimeMs = 0;
    try {
      mtimeMs = statSync(readmePath).mtimeMs;
    } catch {
      return res.status(404).json({ error: "readme.md not found" });
    }
    if (_versionCache.mtimeMs !== mtimeMs || !_versionCache.version) {
      const raw = await readFile(readmePath, "utf8");
      _versionCache = { mtimeMs, version: _parseLatestVersion(raw) };
    }
    res.setHeader("Content-Type", "application/json; charset=utf-8");
    res.setHeader("Cache-Control", "public, max-age=60");
    res.json({ version: _versionCache.version || null });
  } catch (e) {
    console.error("version read error:", e);
    res.status(500).json({ error: "Internal Server Error" });
  }
});

async function sendServiceWorker(res, mainFile, imports) {
  res.setHeader("Cache-Control", "no-cache");
  try {
    const main = await readFile(mainFile, "utf8");
    const hash = createHash("sha1").update(main);
    for (const src of imports) {
      hash.update(typeof src === "function" ? await src() : await readFile(src));
    }
    res.setHeader("Content-Type", "application/javascript; charset=utf-8");
    res.send(`${main}\nself.__tcSwBuild = "${hash.digest("hex").slice(0, 16)}";\n`);
  } catch (e) {
    console.error("service worker stamp error:", e);
    res.sendFile(mainFile);
  }
}

app.get("/velo/sw.js", (req, res) => {
  res.setHeader("Service-Worker-Allowed", "/velo-service/");

  sendServiceWorker(res, veloCustomPath + "sw.js", [
    getPatchedBundle,
    veloCustomPath + "velo.config.js",
    join(uvPath, "uv.client.js"),
    getPatchedHandler,
    veloCustomPath + "sw-cache.js",
    join(uvPath, "uv.sw.js"),
    join(publicPath, "js/adblock-rules.js"),
    join(publicPath, "js/adblock-sw.js"),
    veloCustomPath + "yt-diag.js",
    veloCustomPath + "yt-pot.js",
    veloCustomPath + "yt-fallback.js",
  ]);
});

app.get(["/velo/yt-pot", "/xr1/yt-pot"], createRateLimit(), async (req, res) => {
  res.setHeader("Cache-Control", "no-store");
  const videoId = String(req.query.v || "");
  if (!/^[A-Za-z0-9_-]{11}$/.test(videoId)) return res.status(400).json({ error: "bad video id" });
  try {
    res.json({ token: await mintYoutubePoToken(videoId) });
  } catch (e) {
    console.error("yt-pot error:", e?.message || e);
    res.status(503).json({ error: "token unavailable" });
  }
});

const PRECONNECT_HOST_RE = /^(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/i;
app.get("/api/preconnect", (req, res) => {
  const host = String(req.query.host || "").trim().toLowerCase();
  if (!PRECONNECT_HOST_RE.test(host) || host === "localhost" || host.endsWith(".local")) {
    return res.status(204).end();
  }
  cachedDnsLookup(host, { family: 0 }, () => {});
  res.setHeader("Cache-Control", "no-store");
  return res.status(204).end();
});

const FAVICON_CACHE_MAX = 256;
const FAVICON_HIT_TTL_MS = 24 * 60 * 60 * 1000;
const FAVICON_MISS_TTL_MS = 10 * 60 * 1000;
const FAVICON_MAX_BYTES = 512 * 1024;
const _faviconCache = new Map();

function _setFaviconCache(host, entry) {
  if (_faviconCache.size >= FAVICON_CACHE_MAX) {
    const oldest = _faviconCache.keys().next().value;
    if (oldest !== undefined) _faviconCache.delete(oldest);
  }
  _faviconCache.set(host, entry);
}

// 転送は自動で追わず、行き先を毎回検査する (SSRF 対策)
// IP 直指定は isBlockedLiteral、ホスト名は接続時の safeCachedDnsLookup で弾く
const FAVICON_MAX_REDIRECTS = 4;

function _getChecked(url, signal) {
  return new Promise((resolveRes, rejectRes) => {
    const isHttps = url.protocol === "https:";
    const req = (isHttps ? httpsRequest : httpRequest)(url, {
      agent: isHttps ? upstreamHttpsAgent : upstreamHttpAgent,
      headers: {
        "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
        "Accept": "image/avif,image/webp,image/png,image/svg+xml,image/x-icon,image/*;q=0.8,*/*;q=0.5",
      },
      signal,
    }, resolveRes);
    req.on("error", rejectRes);
    req.end();
  });
}

async function _fetchImageCandidate(url) {
  const signal = AbortSignal.timeout(5000);
  let cur = new URL(url);
  let r;
  for (let hop = 0; ; hop++) {
    if ((cur.protocol !== "http:" && cur.protocol !== "https:") || isBlockedLiteral(cur.hostname)) return null;
    r = await _getChecked(cur, signal);
    if (![301, 302, 303, 307, 308].includes(r.statusCode) || !r.headers.location) break;
    r.destroy();
    if (hop >= FAVICON_MAX_REDIRECTS) return null;
    cur = new URL(r.headers.location, cur);
  }
  if (r.statusCode < 200 || r.statusCode >= 300) { r.destroy(); return null; }
  const chunks = [];
  let size = 0;
  for await (const chunk of r) {
    size += chunk.length;
    if (size > FAVICON_MAX_BYTES) { r.destroy(); return null; }
    chunks.push(chunk);
  }
  if (size < 64) return null;
  const ct = String(r.headers["content-type"] || "").split(";")[0].trim().toLowerCase();
  const buf = Buffer.concat(chunks, size);
  if (ct.startsWith("image/")) {
    return { contentType: ct, body: buf };
  }
  if (buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47) {
    return { contentType: "image/png", body: buf };
  }
  if (buf[0] === 0x00 && buf[1] === 0x00 && buf[2] === 0x01 && buf[3] === 0x00) {
    return { contentType: "image/x-icon", body: buf };
  }
  return null;
}

app.get("/api/favicon", async (req, res) => {
  let host = String(req.query.host || "").trim().toLowerCase();
  if (!host && req.query.url) {
    try { host = new URL(String(req.query.url)).hostname.toLowerCase(); } catch {}
  }
  if (!PRECONNECT_HOST_RE.test(host) || host === "localhost" || host.endsWith(".local")) {
    return res.status(400).end();
  }
  try {
    await resolvePublicHost(host);
  } catch {
    return res.status(403).end();
  }

  const now = Date.now();
  const cached = _faviconCache.get(host);
  if (cached && cached.exp > now) {
    if (!cached.body) return res.status(404).end();
    res.setHeader("Content-Type", cached.contentType);
    res.setHeader("Cache-Control", "public, max-age=86400");
    return res.send(cached.body);
  }

  let img = null;
  try {
    img = await _fetchImageCandidate(`https://www.google.com/s2/favicons?domain=${encodeURIComponent(host)}&sz=64`);
  } catch {}
  if (!img) {
    try {
      img = await _fetchImageCandidate(`https://${host}/favicon.ico`);
    } catch {}
  }

  if (!img) {
    _setFaviconCache(host, { body: null, contentType: "", exp: now + FAVICON_MISS_TTL_MS });
    return res.status(404).end();
  }
  _setFaviconCache(host, { body: img.body, contentType: img.contentType, exp: now + FAVICON_HIT_TTL_MS });
  res.setHeader("Content-Type", img.contentType);
  res.setHeader("Cache-Control", "public, max-age=86400");
  return res.send(img.body);
});

const TRANSLATE_LANG_RE = /^[a-z]{2,3}(-[A-Za-z]{2,4})?$/;

// 2026年9月ごろから Google は client=gtx を 429 で拒否することがある。
// どれも非公式の口なので、上から順に試して、通った口を次回の最初に使う。
const TRANSLATE_UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";
const TRANSLATE_ENDPOINTS = [
  { name: "googleapis/t", url: "https://translate.googleapis.com/translate_a/t?client=dict-chrome-ex", run: translateViaBatch },
  { name: "clients5/t", url: "https://clients5.google.com/translate_a/t?client=dict-chrome-ex", run: translateViaBatch },
  { name: "googleapis/single", url: "https://translate.googleapis.com/translate_a/single?client=at&dt=t", run: translateViaSingle },
];
let _translateEndpoint = 0;

const TRANSLATE_ENTITIES = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: "\u00a0" };
function escapeTranslateInput(s) {
  return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}
function unescapeTranslateOutput(s) {
  return s.replace(/&(#x[0-9a-f]+|#\d+|amp|lt|gt|quot|apos|nbsp);/gi, (all, e) => {
    if (e[0] !== "#") return TRANSLATE_ENTITIES[e.toLowerCase()];
    const n = /^#x/i.test(e) ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
    return n > 0 && n <= 0x10ffff ? String.fromCodePoint(n) : all;
  });
}

async function postTranslate(url, texts, target, source) {
  const r = await fetch(`${url}&sl=${encodeURIComponent(source)}&tl=${encodeURIComponent(target)}`, {
    method: "POST",
    headers: {
      "Content-Type": "application/x-www-form-urlencoded; charset=utf-8",
      "User-Agent": TRANSLATE_UA,
    },
    body: new URLSearchParams(texts.map((t) => ["q", t])).toString(),
    signal: AbortSignal.timeout(8000),
  });
  if (!r.ok) throw new Error(`status ${r.status}`);
  return r.json();
}

// q を複数並べて送れる口。訳文は送った順の配列で返るので、区切り文字が要らない。
async function translateViaBatch(url, texts, target, source) {
  let data = await postTranslate(url, texts.map(escapeTranslateInput), target, source);
  // 1件だけのとき ["訳文","en"] と平らに返る場合にも対応する
  if (source === "auto" && texts.length === 1 && data?.length === 2 && typeof data[0] === "string") data = [data];
  if (!Array.isArray(data) || data.length !== texts.length) throw new Error("unexpected response");
  const items = data.map((item) => (Array.isArray(item) ? item : [item, ""]));
  if (items.some(([t]) => typeof t !== "string")) throw new Error("unexpected response");
  return {
    translations: items.map(([t]) => unescapeTranslateOutput(t)),
    langs: items.map(([, lang]) => (typeof lang === "string" ? lang : "")),
  };
}

// 予備の口。1本の文字列しか送れないので改行で区切る(項目内の改行は空白にする)。
async function translateViaSingle(url, texts, target, source) {
  const joined = texts.map((t) => t.replace(/\s*[\r\n]+\s*/g, " ")).join("\n");
  const data = await postTranslate(url, [joined], target, source);
  const text = Array.isArray(data?.[0]) ? data[0].map((seg) => (Array.isArray(seg) ? String(seg[0] || "") : "")).join("") : "";
  const parts = text.split("\n");
  if (!text || parts.length !== texts.length) throw new Error("line count mismatch");
  const lang = typeof data?.[2] === "string" ? data[2] : "";
  return { translations: parts.map((p) => p.trim()), langs: texts.map(() => lang) };
}

async function translateTexts(texts, target, source) {
  // 空白だけの項目は送らない。前後の空白は訳文に付け直す
  const parts = texts.map((t) => {
    const core = t.trim();
    const start = core ? t.indexOf(core) : t.length;
    return { lead: t.slice(0, start), core, trail: t.slice(start + core.length) };
  });
  const send = parts.filter((p) => p.core).map((p) => p.core);
  if (!send.length) return { translations: texts, detected: "" };

  const errors = [];
  for (let n = 0; n < TRANSLATE_ENDPOINTS.length; n++) {
    const i = (_translateEndpoint + n) % TRANSLATE_ENDPOINTS.length;
    const ep = TRANSLATE_ENDPOINTS[i];
    try {
      const out = await ep.run(ep.url, send, target, source);
      _translateEndpoint = i;
      let k = 0;
      const translations = parts.map((p) => (p.core ? p.lead + out.translations[k++] + p.trail : p.lead));
      // 検出言語は、いちばん多くの文字を占めたものにする
      const score = new Map();
      out.langs.forEach((lang, j) => { if (lang) score.set(lang, (score.get(lang) || 0) + send[j].length); });
      const top = [...score].sort((a, b) => b[1] - a[1])[0];
      return { translations, detected: top ? top[0] : (source === "auto" ? "" : source) };
    } catch (e) {
      errors.push(`${ep.name}: ${e?.message || e}`);
    }
  }
  throw new Error(errors.join(" / "));
}

app.post("/api/translate", async (req, res) => {
  try {
    const rawTexts = Array.isArray(req.body?.texts) ? req.body.texts : null;
    const target = String(req.body?.target || "").trim();
    const source = String(req.body?.source || "auto").trim();
    if (!rawTexts || !rawTexts.length || rawTexts.length > 60) {
      return res.status(400).json({ error: "invalid texts" });
    }
    if (!TRANSLATE_LANG_RE.test(target)) {
      return res.status(400).json({ error: "invalid target language" });
    }
    if (source !== "auto" && !TRANSLATE_LANG_RE.test(source)) {
      return res.status(400).json({ error: "invalid source language" });
    }
    const texts = rawTexts.map((t) => String(t ?? "").slice(0, 1500));
    const totalLen = texts.reduce((sum, s) => sum + s.length, 0);
    if (totalLen > 12000) {
      return res.status(400).json({ error: "payload too large" });
    }

    const { translations, detected } = await translateTexts(texts, target, source);

    res.setHeader("Cache-Control", "no-store");
    return res.json({ translations, detected, target });
  } catch (e) {
    console.error("translate error:", e?.message || e);
    return res.status(502).json({ error: "translation failed" });
  }
});

const appStaticOpts = {
  etag: true,
  setHeaders(res, filePath) {
    if (/\.(html?|json)$/i.test(filePath) || /sw\.js$/i.test(filePath)) {
      res.setHeader("Cache-Control", "no-cache");
    } else {
      res.setHeader("Cache-Control", "public, max-age=300, stale-while-revalidate=3600");
    }
  },
};
const vendorStaticOpts = {
  etag: true,
  maxAge: "1d",
};
app.use(express.static(publicPath, appStaticOpts));

let patchedBundleCache = null;
async function getPatchedBundle() {
  if (patchedBundleCache) return patchedBundleCache;
  const src = await readFile(join(uvPath, "uv.bundle.js"), "utf8");
  const needle = 'a.type==="MethodDefinition"||a.type==="ClassDeclaration"';
  const repl =
    'a.type==="MethodDefinition"||a.type==="PropertyDefinition"&&a.key===r&&!a.computed' +
    '||a.type==="LabeledStatement"||a.type==="BreakStatement"||a.type==="ContinueStatement"' +
    '||a.type==="CatchClause"&&a.param===r||a.type==="ClassExpression"&&a.id===r' +
    '||a.type==="ImportDefaultSpecifier"||a.type==="ImportNamespaceSpecifier"||a.type==="ArrayPattern"' +
    '||a.type==="ClassDeclaration"';
  if (!src.includes(needle)) {
    console.warn("[xr1] Velo V1 bundle patch target not found (base package updated?). Serving unpatched bundle.");
    patchedBundleCache = src;
  } else {
    patchedBundleCache = src.split(needle).join(repl);
  }
  return patchedBundleCache;
}
app.get(["/velo/velo.bundle.js", "/velo/uv.bundle.js"], async (req, res) => {
  try {
    const body = await getPatchedBundle();
    res.setHeader("Content-Type", "application/javascript; charset=utf-8");
    res.setHeader("Cache-Control", "no-cache");
    res.send(body);
  } catch (e) {
    console.error("bundle patch error:", e);
    res.sendFile(join(uvPath, "uv.bundle.js"));
  }
});

let patchedHandlerCache = null;
async function getPatchedHandler() {
  if (patchedHandlerCache) return patchedHandlerCache;
  let src = await readFile(join(uvPath, "uv.handler.js"), "utf8");
  const pNeedle = 'get(){let t=this.parent;if(this===o)try{return"__uv"in t?t:this}catch{return this}return t}';
  const pRepl = 'get(){let t=this.parent;if(this===o)try{if("__uv"in t){try{t[e.methods.setSource](e)}catch{}return t}return this}catch{return this}return t}';
  const tNeedle = 'if("__uv"in t)return t;{let r=this;for(;r.parent!==t;)r=r.parent;return"__uv"in r?r:this}';
  const tRepl = 'if("__uv"in t){try{t[e.methods.setSource](e)}catch{}return t}{let r=this;for(;r.parent!==t;)r=r.parent;if("__uv"in r){try{r[e.methods.setSource](e)}catch{}return r}return this}';
  const oNeedle = 'typeof r=="object"&&r.__data&&r.__origin&&t.respondWith(r.__origin)';
  const oRepl = 'r&&typeof r=="object"&&"__origin"in r&&r.__origin&&t.respondWith(r.__origin)';
  const cNeedle = 'e.call$=function(t,r,l=[]){return t[r].apply(t,l)}';
  const cRepl = 'e.call$=function(t,r,l=[]){if(r==="postMessage"&&t&&typeof t[e.methods.setSource]==="function"){try{t[e.methods.setSource](e)}catch{}}return t[r].apply(t,l)}';
  const initNeedle = 'set(t){this.eval=t}})}})();';
  const initRepl =
    'set(t){this.eval=t}}),(()=>{try{' +
    'try{let rid="";try{const tp=o.top||o;const seq=tp.__xr1WinSeq=(tp.__xr1WinSeq||0)+1;rid="xr1_"+seq+"_"+Math.random().toString(36).slice(2,8);' +
    'const reg=tp.__xr1WinReg||(tp.__xr1WinReg=Object.create(null));' +
    'try{for(const k in reg){if(k!==rid&&reg[k]===o)delete reg[k]}}catch{}' +
    'reg[rid]=o;o.__xr1WinId=rid;e.__xr1WinId=rid;e.__xr1Win=o;' +
    'try{if(reg&&Object.keys(reg).length>512){const fk=Object.keys(reg)[0];delete reg[fk]}}catch{}' +
    '}catch{}' +
    'try{if(o.MessageEvent&&o.MessageEvent.prototype){a.overrideDescriptor(o.MessageEvent.prototype,"source",{get:(t,r)=>{try{const d=a.message.messageData.get.call(r);if(d&&typeof d=="object"&&typeof d.__source=="string"){let rg=null;try{rg=o.top.__xr1WinReg}catch{}const rw=(rg&&rg[d.__source])||null;if(rw)return rw}}catch{}return t.call(r)}})}}catch{}' +
    '}catch{}' +
    '}catch{}})()}})();';
  const pmNeedle = 'a.message.on("postMessage",t=>{let r=t.data.origin,l=e.call;t.that&&(l=t.that.__uv$source.call),t.data.origin="*",t.data.message={__data:t.data.message,__origin:(t.that||t.target).__uv$source.location.origin,__to:r},t.respondWith(h?l(t.target,[t.data.message,t.data.transfer],t.that):l(t.target,[t.data.message,t.data.origin,t.data.transfer],t.that))})';
  const pmFn = function (t) {
    let r = t.data.origin;
    let s = (t.that || t.target).__uv$source;
    let fallbackOrig = "";
    try {
      const nt = o.top || o;
      let tabRoot = o;
      try {
        for (let k = 0; k < 16; k++) {
          const p = tabRoot.parent;
          if (!p || p === tabRoot || p === nt) break;
          tabRoot = p;
        }
      } catch {}
      const sameTab = (w) => {
        try {
          let r = w;
          const t = w.top || w;
          for (let k = 0; k < 16; k++) {
            const p = r.parent;
            if (!p || p === r || p === t) break;
            r = p;
          }
          return r === tabRoot;
        } catch { return false; }
      };
      const all = [];
      const add = (w) => {
        if (!w || all.indexOf(w) >= 0) return;
        try {
          if (!w.__uv || !w.__uv.location) return;
        } catch { return; }
        if (!sameTab(w)) return;
        const uvh = String(w.__uv.location.href || "").split("#")[0];
        const scripts = [];
        try {
          const ss = w.document.querySelectorAll("script[src]");
          for (let i = 0; i < ss.length; i++) {
            try { scripts.push(String(ss[i].src || "").split("#")[0]); } catch {}
          }
        } catch {}
        all.push({ w: w, uv: w.__uv, href: uvh, scripts: scripts });
      };
      add(o);
      try { if (s && s.__xr1Win) add(s.__xr1Win); } catch {}
      try {
        const rg = nt.__xr1WinReg || {};
        for (const k in rg) { try { add(rg[k]); } catch {} }
      } catch {}
      const pfx = e.prefix || (A && A.prefix) || "/velo-service/";
      const po = self.location.origin;
      const norm = (u) => {
        let x = String(u || "").split("#")[0];
        try {
          if (x.indexOf(po + pfx) === 0) {
            const seg = x.slice((po + pfx).length).split(/[?#]/)[0];
            const dec = e.decodeUrl ? e.decodeUrl(seg) : A.decodeUrl(seg);
            if (dec) x = String(dec).split("#")[0];
          }
        } catch {}
        return x;
      };
      const stackUrls = [];
      const st = String(new Error().stack || "");
      const lines = st.split("\n");
      for (let i = 0; i < lines.length && stackUrls.length < 12; i++) {
        const m = /(https?:\/\/[^\s()]+?):\d+:\d+\)?$/.exec(lines[i].trim());
        if (m && stackUrls.indexOf(m[1]) < 0) stackUrls.push(m[1]);
      }
      let pick = null;
      for (let i = 0; i < stackUrls.length && !pick; i++) {
        const su = norm(stackUrls[i]);
        if (!/^https?:\/\//i.test(su)) continue;
        if (su.indexOf(po + "/velo/") === 0) continue;
        const sp = su.replace(/\?.*$/, "");
        const cs = [];
        for (let j = 0; j < all.length; j++) {
          const fh = all[j].href;
          if (!fh || fh === "about:blank") continue;
          if (fh === su || fh.replace(/\?.*$/, "") === sp) cs.push(all[j]);
        }
        if (!cs.length) {
          for (let j = 0; j < all.length; j++) {
            const sc = all[j].scripts;
            if (sc && (sc.indexOf(su) >= 0 || sc.indexOf(sp) >= 0)) { cs.push(all[j]); break; }
          }
        }
        if (cs.length === 1) pick = cs[0];
        else if (cs.length > 1) pick = cs.find((f) => f.uv === s) || cs.find((f) => f.w === o) || cs[0];
      }
      if (!pick && stackUrls.length) {
        for (let i = 0; i < stackUrls.length && !pick; i++) {
          let oo = "";
          try { oo = new URL(norm(stackUrls[i])).origin; } catch {}
          if (!oo || oo === e.location.origin || oo === self.location.origin) continue;
          const cs = [];
          for (let j = 0; j < all.length; j++) {
            try {
              if (all[j].uv && all[j].uv.location && all[j].uv.location.origin === oo) cs.push(all[j]);
            } catch {}
          }
          if (cs.length === 1) pick = cs[0];
          else if (cs.length > 1) pick = cs.find((f) => f.uv === s) || null;
        }
      }
      if (pick) {
        s = pick.uv;
        try { fallbackOrig = pick.uv.location.origin || ""; } catch {}
      }
    } catch {}
    const l = (s && s.call) || e.call;
    const orig = fallbackOrig || (s && s.location && s.location.origin) || e.location.origin;
    let sw = null;
    try { if (s && s.__xr1Win) sw = s.__xr1Win; } catch {}
    if (!sw && s) {
      try {
        const rg = (o.top || o).__xr1WinReg;
        if (rg && s.__xr1WinId) sw = rg[s.__xr1WinId];
      } catch {}
    }
    if (!sw && s === e) sw = o;
    if (!sw) sw = o;
    let sid = "";
    try {
      if (sw && sw.__xr1WinId) sid = sw.__xr1WinId;
      else if (s && s.__xr1WinId) sid = s.__xr1WinId;
      else if (e && e.__xr1WinId) sid = e.__xr1WinId;
    } catch {}
    if (r && typeof r === "object") {
      t.data.transfer = r.transfer || t.data.transfer;
      r = r.targetOrigin || "*";
    }
    t.data.origin = "*";
    t.data.message = { __data: t.data.message, __origin: orig, __source: sid, __to: r };
    t.respondWith(h ? l(t.target, [t.data.message, t.data.transfer], t.that) : l(t.target, [t.data.message, t.data.origin, t.data.transfer], t.that));
  };
  const pmRepl = 'a.message.on("postMessage",' + pmFn.toString() + ')';
  const wkNeedle = 'a.workers.on("worker",t=>{t.data.url=e.rewriteUrl(t.data.url)})';
  const wkRepl = 'a.workers.on("worker",t=>{const raw=String(t.data.url||"");const opts=t.data.options;const isMod=!!(opts&&typeof opts==="object"&&opts.type==="module");if(raw.startsWith("blob:")){const mapped=(e.blobUrls&&e.blobUrls.get(raw))||raw.replace(/^blob:https?:\\/\\/[^/]+/,"blob:"+location.origin);const w=Reflect.construct(t.target,opts?[mapped,opts]:[mapped]);try{w.__xr1IsBlobWorker=!0;if(isMod)w.__xr1IsModuleWorker=!0}catch{}return t.respondWith(w)}t.data.url=e.rewriteUrl(t.data.url);if(isMod){const w=Reflect.construct(t.target,[t.data.url,opts]);try{w.__xr1IsModuleWorker=!0}catch{}return t.respondWith(w)}})';
  const wpmNeedle = 'a.workers.on("postMessage",t=>{let r=t.data.origin;t.data.origin="*",t.data.message={__data:t.data.message,__origin:e.meta.url.origin,__to:r}})';
  const wpmRepl = 'a.workers.on("postMessage",t=>{if(t.that&&(t.that.__xr1IsBlobWorker||t.that.__xr1IsModuleWorker))return;let r=t.data.origin;t.data.origin="*",t.data.message={__data:t.data.message,__origin:e.meta.url.origin,__to:r}})';
  if (src.includes(wkNeedle)) src = src.split(wkNeedle).join(wkRepl);
  else console.warn("[xr1] Velo V1 handler worker patch target not found");
  if (src.includes(wpmNeedle)) src = src.split(wpmNeedle).join(wpmRepl);
  else console.warn("[xr1] Velo V1 handler worker postMessage patch target not found");
  if (src.includes(initNeedle)) src = src.split(initNeedle).join(initRepl);
  else console.warn("[xr1] Velo V1 handler init patch target not found");
  if (src.includes(pNeedle)) src = src.split(pNeedle).join(pRepl);
  else console.warn("[xr1] Velo V1 handler parent patch target not found");
  if (src.includes(tNeedle)) src = src.split(tNeedle).join(tRepl);
  else console.warn("[xr1] Velo V1 handler top patch target not found");
  if (src.includes(oNeedle)) src = src.split(oNeedle).join(oRepl);
  else console.warn("[xr1] Velo V1 handler origin patch target not found");
  if (src.includes(cNeedle)) src = src.split(cNeedle).join(cRepl);
  else console.warn("[xr1] Velo V1 handler call$ patch target not found");
  if (src.includes(pmNeedle)) src = src.split(pmNeedle).join(pmRepl);
  else console.warn("[xr1] Velo V1 handler postMessage patch target not found");
  patchedHandlerCache = src;
  return patchedHandlerCache;
}
app.get(["/velo/velo.handler.js", "/velo/uv.handler.js"], async (req, res) => {
  try {
    const body = await getPatchedHandler();
    res.setHeader("Content-Type", "application/javascript; charset=utf-8");
    res.setHeader("Cache-Control", "no-cache");
    res.send(body);
  } catch (e) {
    console.error("handler patch error:", e);
    res.sendFile(join(uvPath, "uv.handler.js"));
  }
});
for (const kind of ["client", "sw"]) {
  app.get(`/velo/velo.${kind}.js`, (req, res) => {
    res.sendFile(join(uvPath, `uv.${kind}.js`));
  });
  app.get(`/velo/uv.${kind}.js.map`, (req, res) => {
    res.sendFile(join(uvPath, `uv.${kind}.js.map`));
  });
}
app.get("/velo/uv.handler.js.map", (req, res) => {
  res.sendFile(join(uvPath, "uv.handler.js.map"));
});
app.use("/velo/", express.static(veloCustomPath, appStaticOpts));
app.use("/velo/", express.static(uvPath, vendorStaticOpts));
app.use("/baremux/", express.static(baremuxPath, vendorStaticOpts));

function isPrivateOrLoopbackIp(ip) {
  const s = String(ip || "").replace(/^\[|\]$/g, "");
  return !ipaddr.isValid(s) || ipaddr.process(s).range() !== "unicast";
}
function isBlockedLiteral(host) {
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

function resolvePublicHost(hostname) {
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

app.use(["/velo-service/", "/xr1-service/"], async (req, res, next) => {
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

function prepareBareRequest(req) {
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

const RL_WINDOW_MS = 60_000;
const RL_MAX = 60;
function createRateLimit() {
  const bucket = new Map();

  setInterval(() => {
    const now = Date.now();
    for (const [k, v] of bucket) if (v.resetAt < now) bucket.delete(k);
  }, 5 * 60_000).unref?.();
  return function rateLimit(req, res, next) {
    const ip = clientIp(req);
    const now = Date.now();
    const cur = bucket.get(ip);
    if (!cur || cur.resetAt < now) {
      bucket.set(ip, { count: 1, resetAt: now + RL_WINDOW_MS });
      return next();
    }
    cur.count += 1;
    if (cur.count > RL_MAX) {
      res.setHeader("Retry-After", Math.ceil((cur.resetAt - now) / 1000));
      return res.status(429).json({ error: "Too Many Requests" });
    }
    next();
  };
}

app.put(["/api/user-data/:filename", "/worksheets/data/:filename"], createRateLimit(), async (req, res) => {
  try {
    const filename = req.params.filename;

    if (
      typeof filename !== "string" ||
      filename.length > 128 ||
      filename.includes("\0") ||
      filename.startsWith(".") ||
      filename.includes("..") ||
      !/^[a-zA-Z0-9._-]+\.json$/.test(filename)
    ) {
      return res.status(400).json({ error: "Invalid filename" });
    }

    const sessionUser = getSessionUser(req);
    if (!sessionUser) {
      return res.status(401).json({ error: "ログインが必要です" });
    }
    if (filename !== `${sessionUser}.json`) {
      return res.status(403).json({ error: "Forbidden" });
    }

    const filePath = resolve(join(dataPath, filename));

    const baseResolved = resolve(dataPath);
    if (
      filePath !== baseResolved &&
      !filePath.startsWith(baseResolved + (process.platform === "win32" ? "\\" : "/"))
    ) {
      return res.status(403).json({ error: "Forbidden" });
    }

    if (req.body === null || (typeof req.body !== "object")) {
      return res.status(400).json({ error: "Body must be a JSON object or array" });
    }

    const body = req.body;
    if (body && !Array.isArray(body)) {
      for (const k of ["passwordHash", "salt", "hash", "password", "admin"]) {
        if (k in body) delete body[k];
      }
    }

    const serialized = JSON.stringify(body, null, 2);
    if (serialized.length > 1024 * 1024) {
      return res.status(413).json({ error: "Payload too large" });
    }

    await mkdir(dataPath, { recursive: true });
    await writeFile(filePath, serialized, "utf8");
    res.json({ ok: true });
  } catch (e) {

    console.error("data write error:", e);
    res.status(500).json({ error: "Internal Server Error" });
  }
});

app.use((err, req, res, next) => {
  if (res.headersSent) return next(err);
  if (err && (err.type === "entity.parse.failed" || err.type === "entity.too.large")) {
    return res.status(err.status || 400).json({ error: "Invalid request body" });
  }
  console.error("unhandled error:", err && err.stack ? err.stack : err);
  res.status(500).json({ error: "Internal Server Error" });
});

const server = createServer({ maxHeaderSize: MAX_UPSTREAM_HEADER_SIZE });
server.on("connection", (socket) => {
  try { socket.setNoDelay(true); } catch {}
});

const BARE_RAM_MAX_BYTES = 64 * 1024 * 1024;
const BARE_RAM_MAX_ITEM = 3 * 1024 * 1024;
const BARE_RAM_MAX_TTL_MS = 3600 * 1000;
const _bareRamCache = new Map();
let _bareRamBytes = 0;

function _bareRamGet(key) {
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

function _bareRamSet(key, entry) {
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

function _extractBareCacheKey(req) {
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
      for (const k of Object.keys(parsed || {})) {
        const lk = k.toLowerCase();
        if (lk === "cookie" || lk === "authorization" || lk === "range" || lk === "if-none-match" || lk === "if-modified-since") {
          return null;
        }
      }
    } catch {
      return null;
    }
  }
  return `${urlPath}|${proto}//${host}:${port}${path}`;
}

function _collectResHeaders(res, extraHeaders) {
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

function _bareCacheTtlMs(hMap) {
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

app.get("/api/prewarm", (req, res) => {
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

function _isH2SafeBareV3Request(req) {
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

async function _handleBareV3Http2(req, res, cacheKey) {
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

const xrMuxWss = new WebSocketServer({ noServer: true, maxPayload: 16 * 1024 * 1024 });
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
      && !reqHdrs["cookie"] && !reqHdrs["authorization"] && !reqHdrs["range"]
      && !reqHdrs["if-none-match"] && !reqHdrs["if-modified-since"];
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

server.on("request", (req, res) => {
  if (bare.shouldRoute(req)) {
    delete req.headers.cookie;
    prepareBareRequest(req);
    const cacheKey = _extractBareCacheKey(req);
    if (cacheKey) {
      const hit = _bareRamGet(cacheKey);
      if (hit) {
        res.writeHead(hit.statusCode, {
          ...hit.headers,
          "Cache-Control": "no-store, no-cache, must-revalidate",
          "Pragma": "no-cache",
          "Vary": "*",
          "x-libreda-ram-cache": "hit",
        });
        res.end(hit.body);
        return;
      }
    }
    if (_isH2SafeBareV3Request(req)) {
      _handleBareV3Http2(req, res, cacheKey).catch(() => {
        if (!res.headersSent && !res.destroyed) {
          bare.routeRequest(req, res);
        } else if (!res.writableEnded && !res.destroyed) {
          try { res.end(); } catch {}
        }
      });
      return;
    }

    const _origWriteHead = res.writeHead;
    const _origWrite = res.write;
    const _origEnd = res.end;
    let _capture = false;
    let _ttlMs = 0;
    let _savedStatus = 200;
    let _savedHeaders = null;
    let _chunks = [];
    let _totalBytes = 0;

    res.writeHead = function (statusCode, ...rest) {
      try {
        res.setHeader("Cache-Control", "no-store, no-cache, must-revalidate");
        res.setHeader("Pragma", "no-cache");
        res.setHeader("Vary", "*");
      } catch {}
      if (cacheKey && statusCode === 200) {
        const extraHdrs = typeof rest[0] === "string" ? rest[1] : rest[0];
        const merged = _collectResHeaders(res, extraHdrs);
        const ttl = _bareCacheTtlMs(merged);
        if (ttl > 0) {
          _capture = true;
          _ttlMs = ttl;
          _savedStatus = statusCode;
          _savedHeaders = merged;
        }
      }
      return _origWriteHead.apply(this, [statusCode, ...rest]);
    };

    if (cacheKey) {
      res.write = function (chunk, encoding, cb) {
        if (_capture && chunk != null) {
          const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk, typeof encoding === "string" ? encoding : undefined);
          _totalBytes += buf.length;
          if (_totalBytes > BARE_RAM_MAX_ITEM) {
            _capture = false;
            _chunks = [];
          } else {
            _chunks.push(buf);
          }
        }
        return _origWrite.apply(this, arguments);
      };
      res.end = function (chunk, encoding, cb) {
        if (_capture && chunk != null && typeof chunk !== "function") {
          const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk, typeof encoding === "string" ? encoding : undefined);
          _totalBytes += buf.length;
          if (_totalBytes > BARE_RAM_MAX_ITEM) {
            _capture = false;
            _chunks = [];
          } else {
            _chunks.push(buf);
          }
        }
        if (_capture && _savedHeaders && _totalBytes > 0) {
          const body = Buffer.concat(_chunks, _totalBytes);
          _bareRamSet(cacheKey, {
            statusCode: _savedStatus,
            headers: _savedHeaders,
            body,
            size: body.length,
            exp: Date.now() + _ttlMs,
          });
        }
        _chunks = [];
        return _origEnd.apply(this, arguments);
      };
    }
    bare.routeRequest(req, res);
  } else {
    app(req, res);
  }
});

server.on("upgrade", (req, socket, head) => {
  let pathname = "";
  try {
    pathname = new URL(req.url, `http://${req.headers.host || "localhost"}`).pathname;
  } catch {

    try { socket.destroy(); } catch {}
    return;
  }
  if (pathname === "/velo-mux" || pathname === "/xr1-mux") {
    xrMuxWss.handleUpgrade(req, socket, head, (ws) => {
      xrMuxWss.emit("connection", ws, req);
    });
    return;
  }
  if (bare.shouldRoute(req)) {
    delete req.headers.cookie;
    prepareBareRequest(req);
    bare.routeUpgrade(req, socket, head);
  } else {
    socket.destroy();
  }
});

const port = process.env.PORT || 3300;
server.on("listening", () => {
  console.log(`UP http://localhost:${port}`);
});

server.listen({
  port,
  host: "0.0.0.0",
});
