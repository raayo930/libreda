import { randomBytes, scrypt as _scrypt, timingSafeEqual } from "node:crypto";
import { readFile, writeFile, mkdir, unlink } from "node:fs/promises";
import { existsSync } from "node:fs";
import { join, resolve } from "node:path";
import { promisify } from "node:util";

const scrypt = promisify(_scrypt);

const AUTH_DIR = resolve(join(process.cwd(), "auth-data"));
const AUTH_FILE = join(AUTH_DIR, "auth.json");

const SCRYPT_KEYLEN = 64;
const SESSION_TTL_MS = 7 * 24 * 60 * 60 * 1000;
const USERNAME_RE = /^[a-zA-Z0-9_-]{1,32}$/;

let _users = null;
const _sessions = new Map();

async function _load() {
  if (_users) return _users;
  await mkdir(AUTH_DIR, { recursive: true });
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
    await mkdir(AUTH_DIR, { recursive: true });
    await writeFile(AUTH_FILE, JSON.stringify(_users, null, 2), "utf8");
  }).catch((e) => console.error("auth persist error:", e));
  return _saveQueue;
}

const SESSIONS_FILE = join(AUTH_DIR, "sessions.json");
let _sessionsLoadPromise = null;

function _loadSessions() {

  if (!_sessionsLoadPromise) {
    _sessionsLoadPromise = (async () => {
      try {
        if (!existsSync(SESSIONS_FILE)) return;
        const parsed = JSON.parse(await readFile(SESSIONS_FILE, "utf8"));
        if (!parsed || typeof parsed !== "object") return;
        const now = Date.now();
        for (const [token, s] of Object.entries(parsed)) {
          if (
            s && typeof s === "object" &&
            typeof s.username === "string" &&
            Number.isFinite(s.expiresAt) && s.expiresAt > now
          ) {
            _sessions.set(token, { username: s.username, expiresAt: s.expiresAt });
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
    await mkdir(AUTH_DIR, { recursive: true });
    const out = {};
    const now = Date.now();
    for (const [t, s] of _sessions) if (s.expiresAt > now) out[t] = s;
    await writeFile(SESSIONS_FILE, JSON.stringify(out), "utf8");
  }).catch((e) => console.error("session persist error:", e));
  return _sessionsSaveQueue;
}

_loadSessions();

async function _hashPassword(password) {
  const salt = randomBytes(16).toString("hex");
  const derived = await scrypt(password, salt, SCRYPT_KEYLEN);
  return { salt, hash: derived.toString("hex") };
}

async function _verifyPassword(password, salt, expectedHashHex) {
  const derived = await scrypt(password, salt, SCRYPT_KEYLEN);
  const expected = Buffer.from(expectedHashHex, "hex");
  if (expected.length !== derived.length) return false;

  return timingSafeEqual(derived, expected);
}

function _newToken() {
  return randomBytes(32).toString("hex");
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

function _publicUser(u) {

  return {
    username: u.username,
    icon: u.icon || null,
    bg: u.bg || null,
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
    if (k) out[k] = decodeURIComponent(v);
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

setInterval(() => {
  const now = Date.now();
  let changed = false;
  for (const [t, s] of _sessions) {
    if (s.expiresAt < now) {
      _sessions.delete(t);
      changed = true;
    }
  }
  if (changed) _persistSessions();
}, 10 * 60 * 1000).unref?.();

export function getSessionUser(req) {
  const cookies = parseCookies(req);
  const token = cookies.tc_session;
  if (!token) return null;
  const s = _sessions.get(token);
  if (!s) return null;
  if (s.expiresAt < Date.now()) {
    _sessions.delete(token);
    return null;
  }
  return s.username;
}

export function attachAuthRoutes(app) {

  app.post("/api/auth/register", async (req, res) => {
    try {
      const { username, password, icon } = req.body || {};
      if (typeof username !== "string" || !USERNAME_RE.test(username)) {
        return res.status(400).json({ error: "ユーザー名は英数字・_・- の1〜32文字です" });
      }
      if (typeof password !== "string" || password.length < 6) {
        return res.status(400).json({ error: "パスワードは6文字以上にしてください" });
      }
      if (icon != null && (typeof icon !== "string" || icon.length > 2_000_000)) {
        return res.status(400).json({ error: "アイコン画像が不正です" });
      }
      const users = await _load();

      if (_findUserKey(users, username)) {
        return res.status(409).json({ error: "そのユーザー名はすでに使われています" });
      }
      const { salt, hash } = await _hashPassword(password);
      users[username] = {
        username,
        salt,
        hash,
        icon: icon || null,
        bg: null,
        createdAt: Date.now(),
        admin: false,
      };
      await _persist();

      const token = _newToken();
      _sessions.set(token, { username, expiresAt: Date.now() + SESSION_TTL_MS });
      _persistSessions();
      _setSessionCookie(res, token);
      res.json({ ok: true, user: _publicUser(users[username]) });
    } catch (e) {
      console.error("register error:", e);
      res.status(500).json({ error: "Internal Server Error" });
    }
  });

  app.post("/api/auth/login", async (req, res) => {
    try {
      const { username, password } = req.body || {};
      if (typeof username !== "string" || typeof password !== "string") {
        return res.status(400).json({ error: "ユーザー名とパスワードは必須です" });
      }
      const users = await _load();

      const userKey = _findUserKey(users, username);
      const u = userKey ? users[userKey] : null;

      const ok =
        u && (await _verifyPassword(password, u.salt, u.hash));
      if (!ok) {

        if (!u) await _hashPassword(password);
        return res.status(401).json({ error: "ユーザー名またはパスワードが違います" });
      }
      const token = _newToken();

      _sessions.set(token, { username: u.username, expiresAt: Date.now() + SESSION_TTL_MS });
      _persistSessions();
      _setSessionCookie(res, token);
      res.json({ ok: true, user: _publicUser(u) });
    } catch (e) {
      console.error("login error:", e);
      res.status(500).json({ error: "Internal Server Error" });
    }
  });

  app.post("/api/auth/logout", (req, res) => {
    const cookies = parseCookies(req);
    if (cookies.tc_session) {
      _sessions.delete(cookies.tc_session);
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

  app.post("/api/auth/update", async (req, res) => {
    try {
      const username = getSessionUser(req);
      if (!username) return res.status(401).json({ error: "ログインが必要です" });
      const users = await _load();
      const u = users[username];
      if (!u) return res.status(401).json({ error: "ログインが必要です" });

      const { password, icon, bg } = req.body || {};
      if (password !== undefined) {
        if (typeof password !== "string" || password.length < 6) {
          return res.status(400).json({ error: "パスワードは6文字以上にしてください" });
        }
        const { salt, hash } = await _hashPassword(password);
        u.salt = salt;
        u.hash = hash;
      }
      if (icon !== undefined) {
        if (icon != null && (typeof icon !== "string" || icon.length > 2_000_000)) {
          return res.status(400).json({ error: "アイコン画像が不正です" });
        }
        u.icon = icon || null;
      }
      if (bg !== undefined) {
        if (bg != null && typeof bg !== "string") {
          return res.status(400).json({ error: "背景が不正です" });
        }
        u.bg = bg || null;
      }
      await _persist();
      res.json({ ok: true, user: _publicUser(u) });
    } catch (e) {
      console.error("update error:", e);
      res.status(500).json({ error: "Internal Server Error" });
    }
  });

  app.post("/api/auth/delete", async (req, res) => {
    try {
      const username = getSessionUser(req);
      if (!username) return res.status(401).json({ error: "ログインが必要です" });
      const { password } = req.body || {};
      const users = await _load();
      const u = users[username];
      if (!u) return res.status(401).json({ error: "ログインが必要です" });
      if (typeof password !== "string" || !(await _verifyPassword(password, u.salt, u.hash))) {
        return res.status(401).json({ error: "パスワードが違います" });
      }
      delete users[username];
      await _persist();

      const cookies = parseCookies(req);
      if (cookies.tc_session) {
        _sessions.delete(cookies.tc_session);
        _persistSessions();
      }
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
