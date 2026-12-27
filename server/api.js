import { fileURLToPath } from "url";
import { getSessionUser, clientIp } from "./auth.js";
import { resolve, join } from "node:path";
import { existsSync } from "node:fs";
import { readFile, mkdir, writeFile } from "node:fs/promises";
import { request as httpsRequest } from "node:https";
import { request as httpRequest } from "node:http";
import express from "express";
import { cachedDnsLookup, upstreamHttpsAgent, upstreamHttpAgent, isBlockedLiteral, resolvePublicHost } from "./proxy.js";

export const userDataReadRouter = express.Router();

export const infoRouter = express.Router();

export const faviconRouter = express.Router();

export const translateRouter = express.Router();

export const userDataWriteRouter = express.Router();


export const publicPath = fileURLToPath(new URL("../public/", import.meta.url));
export const veloCustomPath = fileURLToPath(new URL("../public/velo/", import.meta.url));
export const baremuxPath = fileURLToPath(new URL("../node_modules/@mercuryworkshop/bare-mux/dist/", import.meta.url));
const dataPath = fileURLToPath(new URL("../user-data/", import.meta.url));
const readmePath = fileURLToPath(new URL("../readme.md", import.meta.url));

userDataReadRouter.get(["/api/user-data/:filename", "/worksheets/data/:filename"], async (req, res, next) => {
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

userDataReadRouter.use("/worksheets/data", (req, res, next) => {
  if (req.method === "PUT") return next();
  res.status(404).json({ error: "Not Found" });
});

let _readmeCache = { mtimeMs: 0, content: "" };
infoRouter.get("/api/news", async (req, res) => {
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
infoRouter.get("/api/version", async (req, res) => {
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

const PRECONNECT_HOST_RE = /^(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/i;
infoRouter.get("/api/preconnect", (req, res) => {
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
        "Accept": "image/webp,image/png,image/x-icon,image/*;q=0.8,*/*;q=0.5",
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
  // Content-Type は信用せず中身で判定する。SVG はスクリプトを含めるので返さない
  const buf = Buffer.concat(chunks, size);
  const type = _sniffRasterType(buf);
  return type ? { contentType: type, body: buf } : null;
}

function _sniffRasterType(buf) {
  const hex = buf.subarray(0, 12).toString("hex");
  if (hex.startsWith("89504e47")) return "image/png";
  if (hex.startsWith("00000100")) return "image/x-icon";
  if (hex.startsWith("47494638")) return "image/gif";
  if (hex.startsWith("ffd8ff")) return "image/jpeg";
  if (hex.startsWith("52494646") && hex.slice(16) === "57454250") return "image/webp";
  return null;
}

faviconRouter.get("/api/favicon", async (req, res) => {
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

translateRouter.post("/api/translate", async (req, res) => {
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

const RL_WINDOW_MS = 60_000;
const RL_MAX = 60;
export function createRateLimit() {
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

userDataWriteRouter.put(["/api/user-data/:filename", "/worksheets/data/:filename"], createRateLimit(), async (req, res) => {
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
