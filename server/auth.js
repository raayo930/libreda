import { createHash, randomBytes, scrypt as _scrypt, timingSafeEqual } from "node:crypto";
import { readFile, writeFile, rename, mkdir, unlink } from "node:fs/promises";
import { existsSync } from "node:fs";
import { join, resolve } from "node:path";

const AUTH_DIR = resolve(join(process.cwd(), "auth-data"));
const AUTH_FILE = join(AUTH_DIR, "auth.json");
const SESSIONS_FILE = join(AUTH_DIR, "sessions.json");

const SCRYPT_KEYLEN = 64;
const SCRYPT_OPTS = { N: 16384, r: 8, p: 1 };
const SESSION_TTL_MS = 7 * 24 * 60 * 60 * 1000;
const USERNAME_RE = /^[a-zA-Z0-9_-]{1,32}$/;
const MIN_PASSWORD_LEN = 8;
const MAX_PASSWORD_LEN = 128;
const MAX_ICON_LEN = 512 * 1024;
const MAX_BG_LEN = 1024 * 1024;
const SAFE_DATA_IMAGE_RE = /^data:image\/(?:png|jpeg|jpg|webp|gif);base64,[A-Za-z0-9+/=]+$/i;
const SAFE_LOCAL_BG_RE = /^\/backgrounds\/[a-zA-Z0-9._-]+\.(?:png|jpe?g|webp|gif)$/i;

const LOGIN_FAIL_LIMIT = 5;
const LOGIN_LOCK_MS = 5 * 60 * 1000;
const _loginFails = new Map();
// __proto__ は保存できず、account は account.json が読めなくなるので登録させない
const RESERVED_USERNAME_RE = /^(__proto__|account)$/i;
const _pendingNames = new Set();

let _users = null;
const _sessions = new Map();

function scryptAsync(password, salt) {
  return new Promise((res, rej) => {
    _scrypt(password, salt, SCRYPT_KEYLEN, SCRYPT_OPTS, (err, key) => {
      if (err) rej(err);
      else res(key);
    });
  });
}

function _hashToken(rawToken) {
  return createHash("sha256").update(String(rawToken)).digest("hex");
}

async function _atomicWriteJson(filePath, data, pretty = false) {
  await mkdir(AUTH_DIR, { recursive: true, mode: 0o700 });
  const tmp = `${filePath}.${process.pid}.${Date.now()}.tmp`;
  const payload = pretty ? JSON.stringify(data, null, 2) : JSON.stringify(data);
  await writeFile(tmp, payload, { encoding: "utf8", mode: 0o600 });
  await rename(tmp, filePath);
}

let _loadPromise = null;
// 同時に呼ばれても読み込みは1回だけにする
function _load() {
  return (_loadPromise ??= _readUsers().catch((e) => {
    _loadPromise = null;
    throw e;
  }));
}

async function _readUsers() {
  await mkdir(AUTH_DIR, { recursive: true, mode: 0o700 });
  if (existsSync(AUTH_FILE)) {
    try {
      const raw = await readFile(AUTH_FILE, "utf8");
      const parsed = JSON.parse(raw);
      _users = parsed && typeof parsed === "object" ? parsed : {};
    } catch {
      _users = {};
    }
  } else {
    _users = {};
  }
  return _users;
}

let _saveQueue = Promise.resolve();
function _persist() {
  _saveQueue = _saveQueue.then(async () => {
    await _atomicWriteJson(AUTH_FILE, _users, true);
  }).catch((e) => console.error("auth persist error:", e));
  return _saveQueue;
}

let _sessionsLoadPromise = null;
function _loadSessions() {
  if (!_sessionsLoadPromise) {
    _sessionsLoadPromise = (async () => {
      try {
        if (!existsSync(SESSIONS_FILE)) return;
        const parsed = JSON.parse(await readFile(SESSIONS_FILE, "utf8"));
        if (!parsed || typeof parsed !== "object") return;
        const now = Date.now();
        for (const [tokenHash, s] of Object.entries(parsed)) {
          if (
            typeof tokenHash === "string" &&
            /^[a-f0-9]{64}$/i.test(tokenHash) &&
            s && typeof s === "object" &&
            typeof s.username === "string" &&
            Number.isFinite(s.expiresAt) && s.expiresAt > now
          ) {
            _sessions.set(tokenHash, { username: s.username, expiresAt: s.expiresAt });
          }
        }
      } catch (e) {
        console.error("session load error:", e);
      }
    })();
  }
  return _sessionsLoadPromise;
}

let _sessionsSaveQueue = Promise.resolve();
function _persistSessions() {
  _sessionsSaveQueue = _sessionsSaveQueue.then(async () => {
    const out = {};
    const now = Date.now();
    for (const [h, s] of _sessions) if (s.expiresAt > now) out[h] = s;
    await _atomicWriteJson(SESSIONS_FILE, out, false);
  }).catch((e) => console.error("session persist error:", e));
  return _sessionsSaveQueue;
}

_loadSessions();

async function _hashPassword(password) {
  const salt = randomBytes(16).toString("hex");
  const derived = await scryptAsync(password, salt);
  return { salt, hash: derived.toString("hex") };
}

async function _verifyPassword(password, salt, expectedHashHex) {
  const derived = await scryptAsync(password, salt);
  const expected = Buffer.from(expectedHashHex, "hex");
  if (expected.length !== derived.length) return false;
  return timingSafeEqual(derived, expected);
}

function _newToken() {
  return randomBytes(32).toString("hex");
}

function _revokeUserSessions(username, keepTokenHash = null) {
  let changed = false;
  for (const [h, s] of _sessions) {
    if (s.username === username && h !== keepTokenHash) {
      _sessions.delete(h);
      changed = true;
    }
  }
  if (changed) _persistSessions();
}

function _findUserKey(users, username) {
  if (typeof username !== "string") return null;
  if (Object.prototype.hasOwnProperty.call(users, username)) return username;
  const lower = username.toLowerCase();
  for (const key of Object.keys(users)) {
    if (key.toLowerCase() === lower) return key;
  }
  return null;
}

function _isValidIcon(val) {
  if (val === null || val === "") return true;
  if (typeof val !== "string" || val.length > MAX_ICON_LEN) return false;
  return SAFE_DATA_IMAGE_RE.test(val);
}

function _isValidBg(val) {
  if (val === null || val === "") return true;
  if (typeof val !== "string" || val.length > MAX_BG_LEN) return false;
  if (/[\r\n"'()<>\\]/.test(val)) return false;
  if (SAFE_LOCAL_BG_RE.test(val)) return true;
  if (SAFE_DATA_IMAGE_RE.test(val)) return true;
  if (/^https:\/\//i.test(val)) {
    try {
      const u = new URL(val);
      return u.protocol === "https:" && !!u.hostname;
    } catch {
      return false;
    }
  }
  return false;
}

function _publicUser(u) {
  return {
    username: u.username,
    icon: _isValidIcon(u.icon) ? (u.icon || null) : null,
    bg: _isValidBg(u.bg) ? (u.bg || null) : null,
    createdAt: u.createdAt,
    admin: !!u.admin,
  };
}

function parseCookies(req) {
  const header = req.headers.cookie || "";
  const out = {};
  for (const part of header.split(";")) {
    const idx = part.indexOf("=");
    if (idx === -1) continue;
    const k = part.slice(0, idx).trim();
    const v = part.slice(idx + 1).trim();
    if (!k) continue;
    try { out[k] = decodeURIComponent(v); } catch { out[k] = v; }
  }
  return out;
}

const COOKIE_SECURE =
  process.env.COOKIE_SECURE === "1" || process.env.NODE_ENV === "production";

function _setSessionCookie(res, token) {
  const attrs = [
    `tc_session=${token}`,
    "Path=/",
    "HttpOnly",
    "SameSite=Lax",
    `Max-Age=${Math.floor(SESSION_TTL_MS / 1000)}`,
  ];
  if (COOKIE_SECURE) attrs.push("Secure");
  res.setHeader("Set-Cookie", attrs.join("; "));
}

function _clearSessionCookie(res) {
  const attrs = ["tc_session=", "Path=/", "HttpOnly", "SameSite=Lax", "Max-Age=0"];
  if (COOKIE_SECURE) attrs.push("Secure");
  res.setHeader("Set-Cookie", attrs.join("; "));
}

// X-Forwarded-For は右端 (自分側のプロキシが追記した値) から数える
export function clientIp(req) {
  const hops = Number(process.env.TRUST_PROXY_HOPS || 0);
  if (hops > 0) {
    const chain = String(req.headers["x-forwarded-for"] || "").split(",").map((v) => v.trim()).filter(Boolean);
    if (chain.length >= hops) return chain[chain.length - hops];
  }
  return req.socket?.remoteAddress || "unknown";
}

function _createAuthRateLimit(windowMs, maxHits) {
  const bucket = new Map();
  setInterval(() => {
    const now = Date.now();
    for (const [k, v] of bucket) if (v.resetAt <= now) bucket.delete(k);
  }, 5 * 60 * 1000).unref?.();
  return function authRateLimit(req, res, next) {
    const ip = clientIp(req);
    const now = Date.now();
    const cur = bucket.get(ip);
    if (!cur || cur.resetAt <= now) {
      bucket.set(ip, { count: 1, resetAt: now + windowMs });
      return next();
    }
    cur.count += 1;
    if (cur.count > maxHits) {
      res.setHeader("Retry-After", Math.ceil((cur.resetAt - now) / 1000));
      return res.status(429).json({ error: "リクエストが多すぎます。しばらく待ってから再試行してください" });
    }
    next();
  };
}

function _requireSameOrigin(req, res, next) {
  res.setHeader("Cache-Control", "no-store");
  if (req.method === "GET" || req.method === "HEAD") return next();
  const host = String(req.headers.host || "").toLowerCase();
  if (!host) return next();
  const origin = req.headers.origin;
  const referer = req.headers.referer;
  if (origin) {
    try {
      if (new URL(origin).host.toLowerCase() !== host) {
        return res.status(403).json({ error: "Forbidden" });
      }
    } catch {
      return res.status(403).json({ error: "Forbidden" });
    }
  } else if (referer) {
    try {
      if (new URL(referer).host.toLowerCase() !== host) {
        return res.status(403).json({ error: "Forbidden" });
      }
    } catch {
      return res.status(403).json({ error: "Forbidden" });
    }
  }
  next();
}

function _checkLoginLock(key) {
  const rec = _loginFails.get(key);
  if (!rec) return 0;
  const now = Date.now();
  if (rec.lockedUntil && rec.lockedUntil > now) {
    return Math.ceil((rec.lockedUntil - now) / 1000);
  }
  if (rec.lockedUntil && rec.lockedUntil <= now) {
    _loginFails.delete(key);
  }
  return 0;
}

function _recordLoginFail(key) {
  const now = Date.now();
  const rec = _loginFails.get(key) || { count: 0, lockedUntil: 0, lastAt: now };
  if (now - rec.lastAt > 15 * 60 * 1000) rec.count = 0;
  rec.count += 1;
  rec.lastAt = now;
  if (rec.count >= LOGIN_FAIL_LIMIT) {
    rec.lockedUntil = now + LOGIN_LOCK_MS;
    rec.count = 0;
  }
  _loginFails.set(key, rec);
}

setInterval(() => {
  const now = Date.now();
  let changed = false;
  for (const [h, s] of _sessions) {
    if (s.expiresAt < now) {
      _sessions.delete(h);
      changed = true;
    }
  }
  for (const [k, rec] of _loginFails) {
    if ((!rec.lockedUntil || rec.lockedUntil < now) && now - rec.lastAt > 30 * 60 * 1000) {
      _loginFails.delete(k);
    }
  }
  if (changed) _persistSessions();
}, 10 * 60 * 1000).unref?.();

export function getSessionUser(req) {
  const cookies = parseCookies(req);
  const rawToken = cookies.tc_session;
  if (!rawToken || rawToken.length < 32) return null;
  const tokenHash = _hashToken(rawToken);
  const s = _sessions.get(tokenHash);
  if (!s) return null;
  if (s.expiresAt < Date.now()) {
    _sessions.delete(tokenHash);
    return null;
  }
  return s.username;
}

export function attachAuthRoutes(app) {
  app.use("/api/auth", _requireSameOrigin);

  const registerLimit = _createAuthRateLimit(15 * 60 * 1000, 10);
  const loginLimit = _createAuthRateLimit(60 * 1000, 15);
  const updateLimit = _createAuthRateLimit(60 * 1000, 20);
  const deleteLimit = _createAuthRateLimit(15 * 60 * 1000, 10);

  app.post("/api/auth/register", registerLimit, async (req, res) => {
    try {
      await _loadSessions();
      const { username, password, icon } = req.body || {};
      if (typeof username !== "string" || !USERNAME_RE.test(username)) {
        return res.status(400).json({ error: "ユーザー名は英数字・_・- の1〜32文字です" });
      }
      if (RESERVED_USERNAME_RE.test(username)) {
        return res.status(400).json({ error: "そのユーザー名は使えません" });
      }
      if (typeof password !== "string" || password.length < MIN_PASSWORD_LEN || password.length > MAX_PASSWORD_LEN) {
        return res.status(400).json({ error: `パスワードは${MIN_PASSWORD_LEN}〜${MAX_PASSWORD_LEN}文字にしてください` });
      }
      if (icon != null && !_isValidIcon(icon)) {
        return res.status(400).json({ error: "アイコン画像が不正です（PNG/JPEG/WebP/GIF・512KB以下）" });
      }
      const users = await _load();
      const lowerName = username.toLowerCase();
      if (_findUserKey(users, username) || _pendingNames.has(lowerName)) {
        return res.status(409).json({ error: "そのユーザー名はすでに使われています" });
      }
      // ハッシュ計算を待つ間に、同じ名前の登録が割り込まないようにする
      _pendingNames.add(lowerName);
      const { salt, hash } = await _hashPassword(password).catch((e) => {
        _pendingNames.delete(lowerName);
        throw e;
      });
      users[username] = {
        username,
        salt,
        hash,
        icon: icon || null,
        bg: null,
        createdAt: Date.now(),
        admin: false,
      };
      _pendingNames.delete(lowerName);
      await _persist();

      const oldCookie = parseCookies(req).tc_session;
      if (oldCookie) _sessions.delete(_hashToken(oldCookie));
      const token = _newToken();
      _sessions.set(_hashToken(token), { username, expiresAt: Date.now() + SESSION_TTL_MS });
      _persistSessions();
      _setSessionCookie(res, token);
      res.json({ ok: true, user: _publicUser(users[username]) });
    } catch (e) {
      console.error("register error:", e);
      res.status(500).json({ error: "Internal Server Error" });
    }
  });

  app.post("/api/auth/login", loginLimit, async (req, res) => {
    try {
      await _loadSessions();
      const { username, password } = req.body || {};
      if (typeof username !== "string" || typeof password !== "string" || !username.trim() || !password) {
        return res.status(400).json({ error: "ユーザー名とパスワードは必須です" });
      }
      if (username.length > 64 || password.length > MAX_PASSWORD_LEN) {
        return res.status(401).json({ error: "ユーザー名またはパスワードが違います" });
      }

      const lockKey = `${clientIp(req)}|${username.trim().toLowerCase()}`;
      const waitSec = _checkLoginLock(lockKey);
      if (waitSec > 0) {
        res.setHeader("Retry-After", waitSec);
        return res.status(429).json({ error: `ログイン試行回数が上限に達しました。${waitSec}秒後に再試行してください` });
      }

      const users = await _load();
      const userKey = _findUserKey(users, username.trim());
      const u = userKey ? users[userKey] : null;
      const ok = u && (await _verifyPassword(password, u.salt, u.hash));
      if (!ok) {
        if (!u) await _hashPassword(password);
        _recordLoginFail(lockKey);
        return res.status(401).json({ error: "ユーザー名またはパスワードが違います" });
      }

      _loginFails.delete(lockKey);
      const oldCookie = parseCookies(req).tc_session;
      if (oldCookie) _sessions.delete(_hashToken(oldCookie));
      const token = _newToken();
      _sessions.set(_hashToken(token), { username: u.username, expiresAt: Date.now() + SESSION_TTL_MS });
      _persistSessions();
      _setSessionCookie(res, token);
      res.json({ ok: true, user: _publicUser(u) });
    } catch (e) {
      console.error("login error:", e);
      res.status(500).json({ error: "Internal Server Error" });
    }
  });

  app.post("/api/auth/logout", async (req, res) => {
    await _loadSessions();
    const rawToken = parseCookies(req).tc_session;
    if (rawToken) {
      _sessions.delete(_hashToken(rawToken));
      _persistSessions();
    }
    _clearSessionCookie(res);
    res.json({ ok: true });
  });

  app.get("/api/auth/me", async (req, res) => {
    await _loadSessions();
    const username = getSessionUser(req);
    if (!username) return res.json({ user: null });
    const users = await _load();
    const u = users[username];
    if (!u) return res.json({ user: null });
    res.json({ user: _publicUser(u) });
  });

  app.post("/api/auth/update", updateLimit, async (req, res) => {
    try {
      await _loadSessions();
      const username = getSessionUser(req);
      if (!username) return res.status(401).json({ error: "ログインが必要です" });
      const users = await _load();
      const u = users[username];
      if (!u) return res.status(401).json({ error: "ログインが必要です" });

      const { currentPassword, password, icon, bg } = req.body || {};
      let passwordChanged = false;
      if (password !== undefined) {
        if (typeof currentPassword !== "string" || currentPassword.length > MAX_PASSWORD_LEN || !(await _verifyPassword(currentPassword, u.salt, u.hash))) {
          return res.status(401).json({ error: "現在のパスワードが正しくありません" });
        }
        if (typeof password !== "string" || password.length < MIN_PASSWORD_LEN || password.length > MAX_PASSWORD_LEN) {
          return res.status(400).json({ error: `新しいパスワードは${MIN_PASSWORD_LEN}〜${MAX_PASSWORD_LEN}文字にしてください` });
        }
        const { salt, hash } = await _hashPassword(password);
        u.salt = salt;
        u.hash = hash;
        passwordChanged = true;
      }
      if (icon !== undefined) {
        if (!_isValidIcon(icon)) {
          return res.status(400).json({ error: "アイコン画像が不正です（PNG/JPEG/WebP/GIF・512KB以下）" });
        }
        u.icon = icon || null;
      }
      if (bg !== undefined) {
        if (!_isValidBg(bg)) {
          return res.status(400).json({ error: "背景画像が不正です" });
        }
        u.bg = bg || null;
      }
      await _persist();

      if (passwordChanged) {
        const newToken = _newToken();
        const newHash = _hashToken(newToken);
        _revokeUserSessions(username);
        _sessions.set(newHash, { username, expiresAt: Date.now() + SESSION_TTL_MS });
        _persistSessions();
        _setSessionCookie(res, newToken);
      }

      res.json({ ok: true, user: _publicUser(u) });
    } catch (e) {
      console.error("update error:", e);
      res.status(500).json({ error: "Internal Server Error" });
    }
  });

  app.post("/api/auth/delete", deleteLimit, async (req, res) => {
    try {
      await _loadSessions();
      const username = getSessionUser(req);
      if (!username) return res.status(401).json({ error: "ログインが必要です" });
      const { password } = req.body || {};
      const users = await _load();
      const u = users[username];
      if (!u) return res.status(401).json({ error: "ログインが必要です" });
      if (typeof password !== "string" || password.length > MAX_PASSWORD_LEN || !(await _verifyPassword(password, u.salt, u.hash))) {
        return res.status(401).json({ error: "パスワードが違います" });
      }
      delete users[username];
      await _persist();

      _revokeUserSessions(username);
      _clearSessionCookie(res);

      try {
        const dataPath = resolve(
          join(process.cwd(), "user-data", `${username}.json`)
        );
        if (existsSync(dataPath)) await unlink(dataPath);
      } catch {}
      res.json({ ok: true });
    } catch (e) {
      console.error("delete error:", e);
      res.status(500).json({ error: "Internal Server Error" });
    }
  });
}
