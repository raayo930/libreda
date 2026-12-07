import { createBareServer } from "@nebula-services/bare-server-node";
import wisp from "wisp-server-node";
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
import { attachAuthRoutes, getSessionUser } from "./auth.js";
import { mintYoutubePoToken } from "./yt-pot.js";

const publicPath = fileURLToPath(new URL("../public/", import.meta.url));
const xr1CustomPath = fileURLToPath(new URL("../public/xr1/", import.meta.url));
const baremuxPath = fileURLToPath(new URL("../node_modules/@mercuryworkshop/bare-mux/dist/", import.meta.url));
const dataPath = fileURLToPath(new URL("../user-data/", import.meta.url));
const readmePath = fileURLToPath(new URL("../readme.md", import.meta.url));
// bare v2 は上流へ送るヘッダーから `connection` を除外する（forbiddenSendHeaders）ため、
// WebSocket のアップグレード要求が Node 既定の `Connection: keep-alive` で送られ、
// 上流が101を返さず「Remote did not upgrade the WebSocket」になる。
// → `Upgrade` ヘッダー付きの要求だけ `Connection: Upgrade` を付与するエージェントを使う。
// （XR V1 経由で Call of War 等のWebSocketゲームを動かすために必要）
// さらに、YouTube / Google 等は Set-Cookie や Link ヘッダーで Node 既定の 16KB を超える応答ヘッダーを返し、
// 「Parse Error: Header overflow」(bare server error 500) になる。→ 上流応答のヘッダー上限を引き上げる。
//   ClientRequest#maxHeaderSize はソケット割り当て前（addRequest 時点）に設定すれば有効。
const MAX_UPSTREAM_HEADER_SIZE = 1024 * 1024; // 1MB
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
// 上流向け DNS ルックアップキャッシュ（初回接続の DNS 解決待ちを短縮・120秒TTL・最大1000件）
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
  lookup: cachedDnsLookup,
});
const upstreamHttpsAgent = new UpgradeHttpsAgent({
  keepAlive: true,
  keepAliveMsecs: 30000,
  maxSockets: 512,
  maxFreeSockets: 128,
  maxCachedSessions: 1024,
  scheduling: "lifo",
  lookup: cachedDnsLookup,
});
const bare = createBareServer("/bare/", {
  httpAgent: upstreamHttpAgent,
  httpsAgent: upstreamHttpsAgent,
});
// XR V1 HTTP/2 上流エージェント（ALPN で h2 自動ネゴシエーション・非対応サーバーは自動で HTTP/1.1 フォールバック）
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
  connect: {
    lookup: safeCachedDnsLookup,
    keepAlive: true,
    timeout: 15_000,
  },
});
const app = express();
dotenv.config();

/* ── セキュリティヘッダー ────────────────────────────────── */
// Helmet を入れずとも最低限のヘッダーを付与し、MIME スニッフィング/クリックジャッキング/
// リファラ漏洩などの一般的な攻撃面を縮小する。
app.use((req, res, next) => {
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("X-Frame-Options", "SAMEORIGIN");
  res.setHeader("Referrer-Policy", "no-referrer-when-downgrade");
  res.setHeader("X-XSS-Protection", "0"); // 古い XSS Auditor は無効化が推奨
  res.setHeader("Permissions-Policy", "geolocation=(self), microphone=(self), camera=(self), fullscreen=*");
  // プロキシ機能の都合上、HSTS / CSP は強制しない（UV/Bare の動作を壊さないため）
  next();
});

// アプリ自身の配信物（UV 本体 380KB など、プロキシ先の各ページが読み込むスクリプト）を gzip 圧縮する。
// プロキシ通信（/bare/）は server.on("request") で app より前に振り分けるので対象外。
app.use(compression());

// JSON ペイロードを 1MB に制限し、リクエスト爆撃による DoS を抑止
app.use(express.json({ limit: "1mb" }));
// 認証 API（登録 / ログイン / ログアウト / me / update / delete）
attachAuthRoutes(app);

app.get("/favicon.ico", (req, res) => res.redirect(301, "/icons/icon.svg"));
app.get("/worksheets/go.html", (req, res) => res.redirect(301, "/pages/browser.html"));
app.get("/worksheets/news.html", (req, res) => res.redirect(301, "/pages/news.html"));
app.get("/worksheets/settings.html", (req, res) => res.redirect(301, "/pages/settings.html"));
app.get("/worksheets/libreda-icon.svg", (req, res) => res.redirect(301, "/icons/icon.svg"));

/* ── ユーザーデータファイルへの読み取り保護 ──────────────────
   static 配信より前に置き、/worksheets/data/ 配下の個人データファイルが
   無認証で誰でも GET できる問題（パスワードハッシュ等の漏洩）を塞ぐ。
   - account.json（旧・脆弱な平文ハッシュ一覧）は一切配信しない
   - <username>.json はログイン中の本人のみ GET 可能           */
app.get(["/api/user-data/:filename", "/worksheets/data/:filename"], async (req, res, next) => {
  const filename = req.params.filename;
  // NUL バイト・トラバーサル・先頭ドットを拒否し、許可文字と拡張子を厳格化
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
  // 旧アカウント一覧は機微情報を含むため完全非公開
  if (filename === "account.json") {
    return res.status(404).json({ error: "Not Found" });
  }
  const username = getSessionUser(req);
  if (!username) {
    return res.status(401).json({ error: "ログインが必要です" });
  }
  // 自分のデータファイルのみ許可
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

// data ディレクトリ全体の静的配信を無効化（一覧/直リンクでの漏洩防止）。
// 個別ファイルの GET は上の認可付きハンドラ経由でのみ。
// PUT（書き込み）は後段の認可付きハンドラに委ねるため、ここでは素通しする。
app.use("/worksheets/data", (req, res, next) => {
  if (req.method === "PUT") return next();
  res.status(404).json({ error: "Not Found" });
});

/* ── News API（readme.md の更新履歴を配信）─────────────────
   readme.md の内容をそのまま返す軽量エンドポイント。
   フロント側（news.html）で Markdown をパースして表示する。
   小さなキャッシュを持たせ、ファイル更新時刻が変わったら読み直す。 */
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

/* ── Version API（readme.md の更新履歴の先頭バージョンを配信）──
   「## 更新履歴」セクション内で最初に現れる `### vX.Y.Z` 見出しを
   現在のバージョンとして返す。readme.md を更新するだけでフロントの
   バージョンバッジが追従する。 */
let _versionCache = { mtimeMs: 0, version: null };
function _parseLatestVersion(markdown) {
  if (typeof markdown !== "string") return null;
  // 「# 更新履歴」(h1) または「## 更新履歴」(h2) 以降に絞り込む（無ければ全文を対象）
  const histIdx = markdown.search(/^#{1,2}\s+更新履歴\s*$/m);
  const scope = histIdx >= 0 ? markdown.slice(histIdx) : markdown;
  // 最初の `## v1.2` / `## v1.3.5` または `### v1.2` などの見出しを拾う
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

// WebKit(iPad/iPhone)は SW 本体のバイト列が同じだと、importScripts() 先だけが
// 変わっても SW を入れ替えない（修正を配信しても端末に届かない）。
// 取り込み先を含めたハッシュを本体末尾に付け、どれかが変われば本体も変わるようにする。
// imports: ファイルパス、または内容を返す関数。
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

// ⚠ express.static より前に置くこと。後ろだと static が先に /xr1/sw.js を返し、
// Service-Worker-Allowed が付かず /xr1-service/ スコープで登録できない。
app.get("/xr1/sw.js", (req, res) => {
  res.setHeader("Service-Worker-Allowed", "/xr1-service/");
  // 広告ブロック対応のカスタムSW（標準の dist/sw.js に広告ブロックを追加したもの）
  sendServiceWorker(res, xr1CustomPath + "sw.js", [
    getPatchedBundle,
    xr1CustomPath + "xr.config.js",
    join(uvPath, "uv.client.js"),
    getPatchedHandler,
    xr1CustomPath + "sw-cache.js",
    join(uvPath, "uv.sw.js"),
    join(publicPath, "js/adblock-rules.js"),
    join(publicPath, "js/adblock-sw.js"),
    xr1CustomPath + "yt-diag.js",
    xr1CustomPath + "yt-pot.js",
    xr1CustomPath + "yt-fallback.js",
  ]);
});
// YouTube の再生トークンをサーバー側で発行する（理由は yt-pot.js 参照）。XR V1 の SW が呼ぶ。
app.get("/xr1/yt-pot", createRateLimit(), async (req, res) => {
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
// 事前DNS解決（ニュータブのショートカットホバー時等に呼び、初回読み込みを短縮）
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

async function _fetchImageCandidate(url) {
  const r = await fetch(url, {
    redirect: "follow",
    headers: {
      "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
      "Accept": "image/avif,image/webp,image/png,image/svg+xml,image/x-icon,image/*;q=0.8,*/*;q=0.5",
    },
    signal: AbortSignal.timeout(5000),
  });
  if (!r.ok) return null;
  const ct = String(r.headers.get("content-type") || "").split(";")[0].trim().toLowerCase();
  const ab = await r.arrayBuffer();
  if (ab.byteLength < 64 || ab.byteLength > FAVICON_MAX_BYTES) return null;
  const buf = Buffer.from(ab);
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

// 多言語ページ翻訳エンドポイント（プロキシ内ページのテキストを一括翻訳）
const TRANSLATE_LANG_RE = /^[a-z]{2,3}(-[A-Za-z]{2,4})?$/;
async function translateViaGtx(q, target, source = "auto") {
  const url = `https://translate.googleapis.com/translate_a/single?client=gtx&sl=${encodeURIComponent(source)}&tl=${encodeURIComponent(target)}&dt=t`;
  const body = new URLSearchParams({ q }).toString();
  const r = await fetch(url, {
    method: "POST",
    headers: {
      "Content-Type": "application/x-www-form-urlencoded; charset=utf-8",
      "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
    },
    body,
    signal: AbortSignal.timeout(12000),
  });
  if (!r.ok) throw new Error(`translate status ${r.status}`);
  const data = await r.json();
  const text = Array.isArray(data?.[0]) ? data[0].map((seg) => (Array.isArray(seg) ? String(seg[0] || "") : "")).join("") : "";
  const detected = typeof data?.[2] === "string" ? data[2] : "";
  return { text, detected };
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

    const SEP = "\n§§§\n";
    let translations = null;
    let detected = "";

    if (texts.length === 1) {
      const single = await translateViaGtx(texts[0], target, source);
      translations = [single.text];
      detected = single.detected;
    } else {
      const batch = await translateViaGtx(texts.join(SEP), target, source);
      detected = batch.detected;
      const parts = batch.text.split(/\s*§§§\s*/);
      if (parts.length === texts.length) {
        translations = parts;
      } else {
        // セパレータ数がズレた場合は安全に個別翻訳へフォールバック（並列5件）
        translations = new Array(texts.length);
        for (let i = 0; i < texts.length; i += 5) {
          const slice = texts.slice(i, i + 5);
          const results = await Promise.all(
            slice.map((item) => translateViaGtx(item, target, source).then((r) => r.text).catch(() => item))
          );
          for (let j = 0; j < results.length; j++) translations[i + j] = results[j];
        }
      }
    }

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

// XR V1（UV V3ベースエンジン）を /xr1-service/ で配信。
// 【UV rewriter 不具合パッチ】
// UV の Identifier ハンドラは MethodDefinition のキーは除外するが、クラスフィールド宣言
// (PropertyDefinition) のキーを除外しないため、`class A { location; }` が
// `class A { __uv.$get(location); }` に書き換えられ SyntaxError になる
// (Call of War のログイン後ゲーム本体 model.*.js が読み込めず真っ白になる原因)。
// 同じ理由で、ラベル（`top: do { ... } while (...)`、`break top`、`continue top`）や、
// 宣言の位置にある識別子（`catch (top)`、`import top from`、`(class top {})`、`const [top] = x`）も
// `__uv.$get(top)` に書き換えられ SyntaxError になる（X のログイン画面が開けない原因）。
// node_modules は直接編集できないため、配信時にバンドルへパッチを当てる。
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
    console.warn("[xr1] UV bundle patch target not found (UV updated?). Serving unpatched bundle.");
    patchedBundleCache = src;
  } else {
    patchedBundleCache = src.split(needle).join(repl);
  }
  return patchedBundleCache;
}
app.get(["/xr1/xr.bundle.js", "/xr1/uv.bundle.js"], async (req, res) => {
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
// 【UV handler postMessage 不具合パッチ】
// Cloudflare Turnstile や OAuth 認証フレームが `window.parent.postMessage(...)` を呼ぶ際、
// 関数参照のキャッシュや eval/Function 経由だと `t.that.__uv$source` が更新されず受信側(__uv)のまま残り、
// `ev.source` と `ev.origin` の両方が受信側オリジンになって「Ignored message from wrong origin」で失敗する。
// parent / top ゲッターでプロキシ対象 Window を返す際に `__uv$source = e`（参照元＝送信側）を設定し、
// さらに MessageEvent.origin ゲッターで `r.__data` が falsy/null の場合にも `__origin` を返すよう修正する。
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
  const initRepl = 'set(t){this.eval=t}}),(()=>{try{if(o.parent&&o.parent!==o&&"__uv"in o.parent){const arr=o.parent.__xr1ChildUvs||(o.parent.__xr1ChildUvs=[]);if(arr.length>64)arr.splice(0,arr.length-32);arr.push(e)}}catch{}})()}})();';
  const pmNeedle = 'a.message.on("postMessage",t=>{let r=t.data.origin,l=e.call;t.that&&(l=t.that.__uv$source.call),t.data.origin="*",t.data.message={__data:t.data.message,__origin:(t.that||t.target).__uv$source.location.origin,__to:r},t.respondWith(h?l(t.target,[t.data.message,t.data.transfer],t.that):l(t.target,[t.data.message,t.data.origin,t.data.transfer],t.that))})';
  const pmRepl =
    'a.message.on("postMessage",t=>{' +
    'let r=t.data.origin,s=(t.that||t.target).__uv$source,fallbackOrig="";' +
    'if(!s||s===e){try{const st=String(new Error().stack||""),pfx=e.prefix||(A&&A.prefix)||"/xr1-service/",lines=st.split("\\n");' +
    'const matchOrigin=(co)=>{if(!co||co===e.location.origin||co===self.location.origin)return false;fallbackOrig=co;let fw=null;' +
    'try{const ch=o.__xr1ChildUvs;if(Array.isArray(ch)){for(let ci=ch.length-1;ci>=0;ci--){const u=ch[ci];try{if(u&&u.location&&u.location.origin===co){fw=u;break}}catch{}}}}catch{}' +
    'if(!fw){const findW=(w,d)=>{if(!w||d>5)return null;try{if(w!==o&&w.__uv&&w.__uv.location&&w.__uv.location.origin===co)return w.__uv}catch{}' +
    'try{for(let fi=0;fi<w.frames.length;fi++){const f=findW(w.frames[fi],d+1);if(f)return f}}catch{}return null};fw=findW(o,0)}' +
    'if(fw)s=fw;return true};' +
    'for(let li=1;li<lines.length;li++){const ln=lines[li];' +
    'const p=ln.indexOf(pfx);' +
    'if(p>=0){const seg=ln.slice(p+pfx.length).split(/[):\\s?#]/)[0];' +
    'try{const dec=(e.decodeUrl?e.decodeUrl(seg):A.decodeUrl(seg));if(dec&&/^https?:\\/\\//i.test(dec)&&matchOrigin(new URL(dec).origin))break}catch{}}' +
    'else{const hm=/https?:\\/\\/[^\\s):"\x27]+/i.exec(ln);if(hm){try{const uo=new URL(hm[0]);if(uo.origin!==self.location.origin&&matchOrigin(uo.origin))break}catch{}}}' +
    '}}catch{}}' +
    'const l=(s&&s.call)||e.call,orig=fallbackOrig||(s&&s.location&&s.location.origin)||e.location.origin;' +
    'if(r&&typeof r==="object"){t.data.transfer=r.transfer||t.data.transfer;r=r.targetOrigin||"*"}' +
    't.data.origin="*";t.data.message={__data:t.data.message,__origin:orig,__to:r};' +
    't.respondWith(h?l(t.target,[t.data.message,t.data.transfer],t.that):l(t.target,[t.data.message,t.data.origin,t.data.transfer],t.that))})';
  const wkNeedle = 'a.workers.on("worker",t=>{t.data.url=e.rewriteUrl(t.data.url)})';
  const wkRepl = 'a.workers.on("worker",t=>{const raw=String(t.data.url||"");const opts=t.data.options;const isMod=!!(opts&&typeof opts==="object"&&opts.type==="module");if(raw.startsWith("blob:")){const mapped=(e.blobUrls&&e.blobUrls.get(raw))||raw.replace(/^blob:https?:\\/\\/[^/]+/,"blob:"+location.origin);const w=Reflect.construct(t.target,opts?[mapped,opts]:[mapped]);try{w.__xr1IsBlobWorker=!0;if(isMod)w.__xr1IsModuleWorker=!0}catch{}return t.respondWith(w)}t.data.url=e.rewriteUrl(t.data.url);if(isMod){const w=Reflect.construct(t.target,[t.data.url,opts]);try{w.__xr1IsModuleWorker=!0}catch{}return t.respondWith(w)}})';
  const wpmNeedle = 'a.workers.on("postMessage",t=>{let r=t.data.origin;t.data.origin="*",t.data.message={__data:t.data.message,__origin:e.meta.url.origin,__to:r}})';
  const wpmRepl = 'a.workers.on("postMessage",t=>{if(t.that&&(t.that.__xr1IsBlobWorker||t.that.__xr1IsModuleWorker))return;let r=t.data.origin;t.data.origin="*",t.data.message={__data:t.data.message,__origin:e.meta.url.origin,__to:r}})';
  if (src.includes(wkNeedle)) src = src.split(wkNeedle).join(wkRepl);
  else console.warn("[xr1] UV handler worker patch target not found");
  if (src.includes(wpmNeedle)) src = src.split(wpmNeedle).join(wpmRepl);
  else console.warn("[xr1] UV handler worker postMessage patch target not found");
  if (src.includes(initNeedle)) src = src.split(initNeedle).join(initRepl);
  else console.warn("[xr1] UV handler init patch target not found");
  if (src.includes(pNeedle)) src = src.split(pNeedle).join(pRepl);
  else console.warn("[xr1] UV handler parent patch target not found");
  if (src.includes(tNeedle)) src = src.split(tNeedle).join(tRepl);
  else console.warn("[xr1] UV handler top patch target not found");
  if (src.includes(oNeedle)) src = src.split(oNeedle).join(oRepl);
  else console.warn("[xr1] UV handler origin patch target not found");
  if (src.includes(cNeedle)) src = src.split(cNeedle).join(cRepl);
  else console.warn("[xr1] UV handler call$ patch target not found");
  if (src.includes(pmNeedle)) src = src.split(pmNeedle).join(pmRepl);
  else console.warn("[xr1] UV handler postMessage patch target not found");
  patchedHandlerCache = src;
  return patchedHandlerCache;
}
app.get(["/xr1/xr.handler.js", "/xr1/uv.handler.js"], async (req, res) => {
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
  app.get(`/xr1/xr.${kind}.js`, (req, res) => {
    res.sendFile(join(uvPath, `uv.${kind}.js`));
  });
  app.get(`/xr1/uv.${kind}.js.map`, (req, res) => {
    res.sendFile(join(uvPath, `uv.${kind}.js.map`));
  });
}
app.get("/xr1/uv.handler.js.map", (req, res) => {
  res.sendFile(join(uvPath, "uv.handler.js.map"));
});
app.use("/xr1/", express.static(xr1CustomPath, appStaticOpts));
app.use("/xr1/", express.static(uvPath, vendorStaticOpts));
app.use("/baremux/", express.static(baremuxPath, vendorStaticOpts));

// ── サーバー側 /xr1-service/* ストリーミング・フォールバック（ダウンロード救済） ──
// Chrome の <a download> や iOS/iPadOS Safari のダウンロードマネージャは Service Worker を経由せず
// 直接 Express の /xr1-service/<base64> へ GET/HEAD を送る。従来は 404 で毎回失敗していたため、
// Base64 デコードして上流ファイルをそのままストリーミング中継する。
function isPrivateOrLoopbackIp(ip) {
  if (!ip) return true;
  const s = String(ip).toLowerCase();
  if (s === "::1" || s === "0:0:0:0:0:0:0:1" || s.startsWith("fc") || s.startsWith("fd") || s.startsWith("fe80:")) return true;
  const v4 = s.startsWith("::ffff:") ? s.slice(7) : s;
  const m = /^(\d+)\.(\d+)\.(\d+)\.(\d+)$/.exec(v4);
  if (!m) return false;
  const [a, b] = [Number(m[1]), Number(m[2])];
  if (a === 10 || a === 127 || a === 0) return true;
  if (a === 169 && b === 254) return true;
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 192 && b === 168) return true;
  return false;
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
    const h = String(hostname || "").toLowerCase();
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

app.use("/xr1-service/", async (req, res, next) => {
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
      upRes.pipe(res);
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

// bare v2 / v3 のHTTPリクエストで x-bare-headers（分割された x-bare-headers-0, -1 ... 含む）に
// host が無い場合はサーバー側で補完し、また accept-encoding を gzip, deflate に正規化する。
// bare-serverは上流へ setHost:false で送信するため、hostが無いとHostヘッダー無しの
// リクエストになり、Cloudflare配下のサイトが 400 Bad Request を返す。
// またブラウザが br / zstd を要求すると一部サイトで圧縮解凍不整合になるため、
// Node / ブラウザ双方で確実に扱える gzip, deflate に統一する。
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
    // 不正なJSONは bare-server 側のバリデーションに任せる
  }
}

/* ── 簡易レートリミッタ ── */
// 外部依存を増やさず、IP ごとのスライディングウィンドウで毎分の回数を制限する。
// 呼び出しごとに別のバケットを持つ（用途の違うエンドポイントが互いの枠を使い切らないように）。
const RL_WINDOW_MS = 60_000;
const RL_MAX = 60; // 1 分あたり 60 回まで
function createRateLimit() {
  const bucket = new Map(); // ip -> { count, resetAt }
  // バケットの肥大化防止
  setInterval(() => {
    const now = Date.now();
    for (const [k, v] of bucket) if (v.resetAt < now) bucket.delete(k);
  }, 5 * 60_000).unref?.();
  return function rateLimit(req, res, next) {
    const ip =
      (req.headers["x-forwarded-for"] || "").toString().split(",")[0].trim() ||
      req.socket.remoteAddress ||
      "unknown";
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

// ユーザーデータファイルの書き込みエンドポイント
app.put(["/api/user-data/:filename", "/worksheets/data/:filename"], createRateLimit(), async (req, res) => {
  try {
    const filename = req.params.filename;
    // ディレクトリトラバーサル対策
    // `%` を許可していると `%2e%2e` 等が二段デコードで悪用されうるため許可文字を厳格化。
    // 半角英数字 / アンダースコア / ハイフン / ドット のみ、拡張子は .json 固定。
    // NUL バイト・先頭ドット (隠しファイル)・`..`・過長名も明示的に拒否。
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

    // ── 認可: ログイン中の本人のデータファイルのみ書き込み可 ──
    // 旧実装では誰でも任意ユーザーのファイルを上書きでき、なりすまし・改ざんが可能だった。
    const sessionUser = getSessionUser(req);
    if (!sessionUser) {
      return res.status(401).json({ error: "ログインが必要です" });
    }
    if (filename !== `${sessionUser}.json`) {
      return res.status(403).json({ error: "Forbidden" });
    }

    const filePath = resolve(join(dataPath, filename));
    // dataPath の外へのアクセスを禁止（path.resolve 後に再確認）
    const baseResolved = resolve(dataPath);
    if (
      filePath !== baseResolved &&
      !filePath.startsWith(baseResolved + (process.platform === "win32" ? "\\" : "/"))
    ) {
      return res.status(403).json({ error: "Forbidden" });
    }

    // 受信ボディが JSON オブジェクト/配列でない場合は拒否
    if (req.body === null || (typeof req.body !== "object")) {
      return res.status(400).json({ error: "Body must be a JSON object or array" });
    }

    // 認証関連の機微フィールドはデータファイルに保存させない
    // （認証情報は auth-data/auth.json でサーバーが一元管理する）
    const body = req.body;
    if (body && !Array.isArray(body)) {
      for (const k of ["passwordHash", "salt", "hash", "password", "admin"]) {
        if (k in body) delete body[k];
      }
    }

    // シリアライズ後サイズで再チェック（1MB）
    const serialized = JSON.stringify(body, null, 2);
    if (serialized.length > 1024 * 1024) {
      return res.status(413).json({ error: "Payload too large" });
    }

    await mkdir(dataPath, { recursive: true });
    await writeFile(filePath, serialized, "utf8");
    res.json({ ok: true });
  } catch (e) {
    // エラーメッセージをそのままクライアントへ返さない（情報漏洩防止）
    console.error("data write error:", e);
    res.status(500).json({ error: "Internal Server Error" });
  }
});

/* ── 最終エラーハンドラ（必ず全ルートの後に登録する）──────────
   不正な JSON / 巨大ペイロード / 予期せぬ例外で Express 既定の
   スタックトレース付き HTML エラーページが返るのを防ぐ（情報漏洩防止）。
   4 引数シグネチャにすることで Express がエラーミドルウェアと認識する。 */
app.use((err, req, res, next) => {
  if (res.headersSent) return next(err);
  if (err && (err.type === "entity.parse.failed" || err.type === "entity.too.large")) {
    return res.status(err.status || 400).json({ error: "Invalid request body" });
  }
  console.error("unhandled error:", err && err.stack ? err.stack : err);
  res.status(500).json({ error: "Internal Server Error" });
});

// ブラウザ → 本サーバー方向も、Cookie が多いサイトで x-bare-headers が巨大になるため上限を拡大
const server = createServer({ maxHeaderSize: MAX_UPSTREAM_HEADER_SIZE });
server.on("connection", (socket) => {
  try { socket.setNoDelay(true); } catch {}
});

// ── サーバー側 共有静的アセット RAM キャッシュ（/bare/v2/・/bare/v3/ 高速化）──
// 認証・Cookie・HTML を一切含まない、上流が明示的にキャッシュ許可（max-age>=60 かつ非private）した
// JS / CSS / 画像 / フォント等の静的アセットのみを最大 64MB LRU で保持し、初回訪問や別タブでも <1ms で返す。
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
  // 認証・Cloudflare チャレンジ系はサーバーRAMキャッシュ対象外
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

// ── XR V1 サーバー側 HTML 先読みプリウォーム（コールド読み込み劇的高速化）──
// HTML をクライアントへストリーミング返却すると同時に、先頭 64KB から重要な CSS / JS / preload
// URL を抽出して HTTP/2 上流で先行取得し、サーバー RAM キャッシュへ事前格納する。
// ブラウザが HTML を書き換え・解析してサブリソースを要求する頃には既に RAM に載っているため、
// 初回サイト表示（特に GitHub / Wikipedia / X 等の多アセットサイト）の待ち時間を大幅に削減する。
const _prewarmInFlight = new Set();
const _originWarmAt = new Map();
const PREWARM_MAX_PER_HTML = 16;

function _prewarmSingleAsset(assetUrl) {
  let u;
  try { u = new URL(assetUrl); } catch { return; }
  if (u.protocol !== "https:" && u.protocol !== "http:") return;
  if (isIP(u.hostname) && isPrivateOrLoopbackIp(u.hostname)) return;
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
      "accept-encoding": "gzip, deflate, br",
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
    // <link rel="stylesheet|preload|modulepreload" href="...">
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
    // <script ... src="...">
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

// オリジンの DNS + TLS + HTTP/2 接続を事前確立（ナビゲーション前の事前ウォームアップ用）
function _prewarmOriginConnection(rawUrl) {
  let u;
  try { u = new URL(String(rawUrl || "")); } catch { return; }
  if (u.protocol !== "https:" && u.protocol !== "http:") return;
  if (isIP(u.hostname) && isPrivateOrLoopbackIp(u.hostname)) return;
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

// ── XR V1 HTTP/2 上流プロキシ（/bare/v3/）& バイナリ多重化 WebSocket（/xr1-mux）──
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
  // GET / HEAD は完全に安全に HTTP/2 上流化できる（失敗時は bare へフォールバック）
  return req.method === "GET" || req.method === "HEAD";
}

async function _handleBareV3Http2(req, res, cacheKey) {
  const targetUrl = String(req.headers["x-bare-url"]);
  const u = new URL(targetUrl);
  if (isIP(u.hostname) && isPrivateOrLoopbackIp(u.hostname)) {
    throw new Error("blocked ip");
  }
  const reqHdrs = _sanitizeUpstreamReqHeaders(_readReqBareHeaders(req.headers));
  const ac = new AbortController();
  const onClose = () => { try { ac.abort(); } catch {} };
  req.once("aborted", onClose);
  res.once("close", () => { if (!res.writableEnded) onClose(); });

  const upRes = await undiciRequest(u.href, {
    method: req.method,
    headers: reqHdrs,
    dispatcher: h2UpstreamAgent,
    maxRedirections: 0,
    headersTimeout: 25_000,
    bodyTimeout: 60_000,
    signal: ac.signal,
  });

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

  // HTML 応答なら Link ヘッダーを即座にプリウォーム（さらに先頭 64KB からも CSS/JS を先読み）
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

// ── XR V1 バイナリ多重化 WebSocket サーバー（/xr1-mux）──
// 1 本の常時接続 WS 上で複数 HTTP リクエストを並列ストリーミング（ブラウザの 6 並列上限を突破）
const MUX_TYPE_REQ = 1;
const MUX_TYPE_HDR = 2;
const MUX_TYPE_DATA = 3;
const MUX_TYPE_END = 4;
const MUX_TYPE_ERR = 5;
const MUX_TYPE_CANCEL = 6;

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
    if (isIP(u.hostname) && isPrivateOrLoopbackIp(u.hostname)) {
      _muxSendFrame(ws, MUX_TYPE_ERR, streamId, Buffer.from("blocked ip"));
      return;
    }

    const reqHdrs = _sanitizeUpstreamReqHeaders(meta.headers);
    // サーバー RAM キャッシュ照合（Cookie / Authorization / Range 無し GET のみ）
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
        let bodyBuf = hit.body;
        const enc = String(hit.headers["content-encoding"] || parsedUp["content-encoding"] || "").toLowerCase().trim();
        if (bodyBuf && bodyBuf.length > 0 && (enc === "gzip" || enc === "deflate" || enc === "br")) {
          // キャッシュ済み圧縮ボディは mux 応答用に解凍して送る（失敗時はフォールバック）
          try {
            const dec = enc === "gzip" ? createGunzip() : enc === "br" ? createBrotliDecompress() : createInflate();
            const outChunks = [];
            await new Promise((resDec, rejDec) => {
              dec.on("data", (c) => outChunks.push(c));
              dec.on("end", resDec);
              dec.on("error", rejDec);
              dec.end(bodyBuf);
            });
            bodyBuf = Buffer.concat(outChunks);
            delete parsedUp["content-encoding"];
            delete parsedUp["content-length"];
          } catch {}
        }
        const hdrMeta = Buffer.from(JSON.stringify({
          status: Number(hit.headers["x-bare-status"] || 200),
          statusText: "",
          headers: parsedUp,
        }));
        _muxSendFrame(ws, MUX_TYPE_HDR, streamId, null, hdrMeta);
        if (bodyBuf && bodyBuf.length > 0) {
          _muxSendFrame(ws, MUX_TYPE_DATA, streamId, bodyBuf);
        }
        _muxSendFrame(ws, MUX_TYPE_END, streamId, null);
        return;
      }
    }

    const bodySlice = buf.length > 9 + metaLen ? buf.subarray(9 + metaLen) : undefined;
    const ac = new AbortController();
    activeStreams.set(streamId, ac);
    try {
      const upRes = await undiciRequest(u.href, {
        method,
        headers: reqHdrs,
        body: (method !== "GET" && method !== "HEAD" && bodySlice && bodySlice.length) ? bodySlice : undefined,
        dispatcher: h2UpstreamAgent,
        maxRedirections: 0,
        headersTimeout: 25_000,
        bodyTimeout: 60_000,
        signal: ac.signal,
      });
      const upStatus = upRes.statusCode || 200;
      const upHeaders = {};
      for (const [k, v] of Object.entries(upRes.headers || {})) {
        if (v !== undefined) upHeaders[k.toLowerCase()] = v;
      }

      const rawEnc = String(Array.isArray(upHeaders["content-encoding"]) ? upHeaders["content-encoding"][0] : (upHeaders["content-encoding"] || "")).toLowerCase().trim();
      const canDecompress = rawEnc === "gzip" || rawEnc === "deflate" || rawEnc === "br";
      const clientHeaders = { ...upHeaders };
      if (canDecompress) {
        delete clientHeaders["content-encoding"];
        delete clientHeaders["content-length"];
      }

      const hdrMeta = Buffer.from(JSON.stringify({
        status: upStatus,
        statusText: "",
        headers: clientHeaders,
      }));
      _muxSendFrame(ws, MUX_TYPE_HDR, streamId, null, hdrMeta);

      if (method === "HEAD" || NULL_BODY_STATUS_CODES.has(upStatus)) {
        try { await upRes.body.dump(); } catch {}
        _muxSendFrame(ws, MUX_TYPE_END, streamId, null);
        return;
      }

      const fakeOuter = { "x-bare-status": String(upStatus) };
      _splitBareRespHeadersObj(fakeOuter, JSON.stringify(clientHeaders));
      const ttlMs = (cacheKey && upStatus === 200) ? _bareCacheTtlMs(fakeOuter) : 0;
      let capture = ttlMs > 0;
      let chunks = [];
      let totalBytes = 0;

      const streamSrc = canDecompress
        ? upRes.body.pipe(rawEnc === "gzip" ? createGunzip() : rawEnc === "br" ? createBrotliDecompress() : createInflate())
        : upRes.body;

      // /xr1-mux 経由の HTML は既に解凍済みなので、先頭 64KB から CSS/JS を即座に HTTP/2 先読みして RAM へ格納！
      const isMuxHtml = upStatus === 200 && /text\/html/i.test(String(upHeaders["content-type"] || ""));
      if (isMuxHtml && upHeaders["link"]) {
        _prewarmHtmlSubresources("", u.href, upHeaders["link"]);
      }
      let muxHtmlBufs = isMuxHtml ? [] : null;
      let muxHtmlBytes = 0;
      let muxHtmlPrewarmed = false;

      for await (const chunk of streamSrc) {
        if (ws.readyState !== 1) break;
        const cbuf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
        if (isMuxHtml && !muxHtmlPrewarmed) {
          muxHtmlBufs.push(cbuf);
          muxHtmlBytes += cbuf.length;
          if (muxHtmlBytes >= 32768) {
            muxHtmlPrewarmed = true;
            _prewarmHtmlSubresources(Buffer.concat(muxHtmlBufs, muxHtmlBytes).toString("utf8", 0, 65536), u.href, null);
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
      if (isMuxHtml && !muxHtmlPrewarmed && muxHtmlBufs && muxHtmlBytes > 0) {
        _prewarmHtmlSubresources(Buffer.concat(muxHtmlBufs, muxHtmlBytes).toString("utf8", 0, 65536), u.href, null);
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
    } catch (err) {
      if (ws.readyState === 1) {
        _muxSendFrame(ws, MUX_TYPE_ERR, streamId, Buffer.from(String((err && err.message) || "upstream error").slice(0, 200)));
      }
    } finally {
      activeStreams.delete(streamId);
    }
  });
});

server.on("request", (req, res) => {
  if (bare.shouldRoute(req)) {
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
    // 【重要】bare は全リクエストが同一URL(/bare/v2/)で、宛先は x-bare-* ヘッダーだけで区別される。
    // 応答に Cache-Control / Vary が無いとブラウザのHTTPキャッシュがURLだけで照合し、
    // 別サイトの応答を全リクエストに使い回してしまうため必ずキャッシュ禁止にする。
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
    // URL 解析に失敗した upgrade はどのハンドラも処理できないため即座に破棄
    try { socket.destroy(); } catch {}
    return;
  }
  if (pathname === "/xr1-mux") {
    xrMuxWss.handleUpgrade(req, socket, head, (ws) => {
      xrMuxWss.emit("connection", ws, req);
    });
    return;
  }
  if (bare.shouldRoute(req)) {
    prepareBareRequest(req);
    bare.routeUpgrade(req, socket, head);
  } else {
    wisp.routeRequest(req, socket, head);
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
