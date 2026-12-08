const TC_COOKIES = (() => {
  const POLICY_KEY = 'tc_cookie_policy';
  const SESSION_FLAG = 'tc_ck_session';
  const DB_NAME = '__op';

  const SLD = new Set(['co', 'ne', 'or', 'ac', 'go', 'ed', 'gr', 'ad', 'com', 'org', 'net', 'gov', 'edu']);
  function baseDomain(host) {
    host = String(host || '').toLowerCase().replace(/^\./, '').replace(/:\d+$/, '');
    if (!host || /^[\d.]+$/.test(host) || host.indexOf(':') >= 0) return host;
    const p = host.split('.');
    if (p.length <= 2) return host;
    const tld = p[p.length - 1], sld = p[p.length - 2];
    const n = (tld.length === 2 && SLD.has(sld)) ? 3 : 2;
    return p.slice(-n).join('.');
  }

  function _normalize(p) {
    const out = { default: 'save', sites: {} };
    if (p && typeof p === 'object') {
      if (p.default === 'session') out.default = 'session';
      if (p.sites && typeof p.sites === 'object') {
        for (const k of Object.keys(p.sites)) {
          const v = p.sites[k];
          if (v === 'save' || v === 'session') out.sites[baseDomain(k)] = v;
        }
      }
    }
    return out;
  }
  function getPolicy() {
    try { return _normalize(JSON.parse(localStorage.getItem(POLICY_KEY) || 'null')); }
    catch { return _normalize(null); }
  }
  function _store(p, sync) {
    p = _normalize(p);
    try { localStorage.setItem(POLICY_KEY, JSON.stringify(p)); } catch {}
    if (sync && typeof window !== 'undefined' && window.TC_ACCOUNT && window.TC_ACCOUNT.saveCookiePolicy) {
      try { window.TC_ACCOUNT.saveCookiePolicy(p); } catch {}
    }
    return p;
  }
  function setDefault(mode) {
    const p = getPolicy(); p.default = mode === 'session' ? 'session' : 'save'; return _store(p, true);
  }

  function setSitePolicy(host, mode) {
    const p = getPolicy(); const b = baseDomain(host);
    if (!b) return p;
    if (mode === 'save' || mode === 'session') p.sites[b] = mode; else delete p.sites[b];
    return _store(p, true);
  }
  function policyFor(host) {
    const p = getPolicy(); const b = baseDomain(host);
    return p.sites[b] || p.default;
  }
  function applyRemotePolicy(p) { if (p) _store(p, false); }
  function shouldPersist(cookie) { return policyFor(cookie && cookie.domain) === 'save'; }

  function _open() {
    return new Promise((resolve, reject) => {
      const req = indexedDB.open(DB_NAME, 1);
      req.onupgradeneeded = e => {
        const store = e.target.result.createObjectStore('cookies', { keyPath: 'id' });
        store.createIndex('path', 'path');
      };
      req.onsuccess = e => resolve(e.target.result);
      req.onerror = () => reject(req.error);
    });
  }
  async function readAll() {
    try {
      const db = await _open();
      return await new Promise((resolve, reject) => {
        const req = db.transaction('cookies', 'readonly').objectStore('cookies').getAll();
        req.onsuccess = () => { db.close(); resolve(req.result || []); };
        req.onerror = () => { db.close(); reject(req.error); };
      });
    } catch { return []; }
  }
  function _toDate(v) {
    if (v === undefined || v === null) return null;
    if (v instanceof Date) return isNaN(v.getTime()) ? null : v;
    const d = new Date(v); return isNaN(d.getTime()) ? null : d;
  }
  function _expired(c, now) {
    const set = _toDate(c.set);
    if (set && c.maxAge && set.getTime() + c.maxAge * 1000 < now) return true;
    const exp = _toDate(c.expires);
    if (exp && exp.getTime() < now) return true;
    return false;
  }

  async function mergeIn(cookies) {
    if (!cookies || !cookies.length) return 0;
    const now = Date.now();
    try {
      const db = await _open();
      return await new Promise((resolve, reject) => {
        const tx = db.transaction('cookies', 'readwrite');
        const store = tx.objectStore('cookies');
        const getAll = store.getAll();
        let n = 0;
        getAll.onsuccess = () => {
          const have = new Map((getAll.result || []).map(c => [c.id, c]));
          for (const c of cookies) {
            if (!c || !c.id || _expired(c, now)) continue;
            const item = { ...c };
            const set = _toDate(item.set), exp = _toDate(item.expires);
            if (set) item.set = set; else delete item.set;
            if (exp) item.expires = exp; else delete item.expires;
            const cur = have.get(item.id);
            const curSet = cur && _toDate(cur.set);
            if (cur && curSet && set && curSet.getTime() >= set.getTime()) continue;
            store.put(item); n++;
          }
        };
        tx.oncomplete = () => { db.close(); resolve(n); };
        tx.onerror = () => { db.close(); reject(tx.error); };
      });
    } catch (e) { console.warn('[TC_COOKIES] mergeIn failed:', e); return 0; }
  }
  async function deleteWhere(pred) {
    try {
      const db = await _open();
      return await new Promise((resolve, reject) => {
        const tx = db.transaction('cookies', 'readwrite');
        const store = tx.objectStore('cookies');
        const getAll = store.getAll();
        let n = 0;
        getAll.onsuccess = () => {
          for (const c of (getAll.result || [])) if (pred(c)) { store.delete(c.id); n++; }
        };
        tx.oncomplete = () => { db.close(); resolve(n); };
        tx.onerror = () => { db.close(); reject(tx.error); };
      });
    } catch { return 0; }
  }
  const deleteSite = (host) => { const b = baseDomain(host); return deleteWhere(c => baseDomain(c.domain) === b); };
  const deleteAll = () => deleteWhere(() => true);

  async function readPersistable() {
    const now = Date.now();
    return (await readAll()).filter(c => !_expired(c, now) && shouldPersist(c));
  }

  async function listSites() {
    const map = new Map();
    for (const c of await readAll()) {
      const b = baseDomain(c.domain);
      if (!b) continue;
      map.set(b, (map.get(b) || 0) + 1);
    }
    return map;
  }

  async function purgeSessionCookiesOnce() {
    try { if (sessionStorage.getItem(SESSION_FLAG)) return 0; sessionStorage.setItem(SESSION_FLAG, '1'); } catch {}
    return deleteWhere(c => !shouldPersist(c));
  }

  return { baseDomain, getPolicy, setDefault, setSitePolicy, policyFor, applyRemotePolicy,
    shouldPersist, readAll, mergeIn, deleteSite, deleteAll, readPersistable, listSites,
    purgeSessionCookiesOnce };
})();
window.TC_COOKIES = TC_COOKIES;

const TC_ACCOUNT = (() => {

  const TC_DEV_USERS = [];

  let _current = null;

  let _docCache = null;
  let _docCacheUser = null;
  let _docLoadPromise = null;

  let _bc = null;
  try {
    if (typeof BroadcastChannel !== 'undefined') _bc = new BroadcastChannel('tc_account_sync');
  } catch { _bc = null; }

  function _dataPath(username) {
    return `/api/user-data/${encodeURIComponent(username)}.json`;
  }

  function _resetDocCache(username = null) {
    _docCache = null;
    _docCacheUser = username;
    _docLoadPromise = null;
  }

  function _broadcastChange(username) {
    try { _bc && _bc.postMessage({ type: 'data-changed', username, ts: Date.now() }); } catch {}

    try { localStorage.setItem('tc_sync_ping', JSON.stringify({ username, ts: Date.now() })); } catch {}
  }

  function _fetch(url, opts = {}) {
    return fetch(url, { credentials: 'same-origin', ...opts });
  }

  async function _api(path, { method = 'GET', body } = {}) {
    const res = await _fetch(path, {
      method,
      headers: body ? { 'Content-Type': 'application/json' } : undefined,
      body: body ? JSON.stringify(body) : undefined,
      cache: 'no-store',
    });
    let data = null;
    try { data = await res.json(); } catch {}
    if (!res.ok) {
      const msg = (data && data.error) ? data.error : `エラー (${res.status})`;
      throw new Error(msg);
    }
    return data;
  }

  function _defaultData(username) {
    return { username, history: [], bookmarks: [], tabs: [], tabCounter: 0, searchEngine: 'duckduckgo', bg: null };
  }

  async function _writeDataImmediate(username, data) {
    let serverOk = false;

    data.updatedAt = Date.now();

    const idbPromise = _writeIDB(username, data);
    try {
      const body = JSON.stringify(data);

      const res = await _fetch(_dataPath(username), {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body,
        keepalive: body.length < 60000,
      });
      if (res.ok) serverOk = true;
    } catch {}
    await idbPromise;
    return serverOk;
  }

  async function _writeIDB(username, data) {
    try {
      await new Promise((resolve, reject) => {
        const req = indexedDB.open('tc_userdata', 1);
        req.onupgradeneeded = e => {
          e.target.result.createObjectStore('files', { keyPath: 'username' });
        };
        req.onsuccess = e => {
          const db = e.target.result;
          const tx = db.transaction('files', 'readwrite');
          tx.objectStore('files').put({ username, data: JSON.stringify(data) });
          tx.oncomplete = () => { db.close(); resolve(); };
          tx.onerror = () => { db.close(); reject(tx.error); };
        };
        req.onerror = () => reject(req.error);
      });
    } catch {}
  }

  const _pendingWrites = new Map();
  function _writeData(username, data, { immediate = false } = {}) {
    if (immediate) {
      const p = _pendingWrites.get(username);
      if (p) { clearTimeout(p.timer); _pendingWrites.delete(username); }
      return _writeDataImmediate(username, data);
    }
    let entry = _pendingWrites.get(username);
    if (entry) {
      entry.data = data;
      clearTimeout(entry.timer);
    } else {
      entry = { data, timer: null, promise: null, resolve: null };
      entry.promise = new Promise(r => { entry.resolve = r; });
      _pendingWrites.set(username, entry);
    }
    entry.timer = setTimeout(async () => {
      const e = _pendingWrites.get(username);
      if (!e) return;
      _pendingWrites.delete(username);
      const ok = await _writeDataImmediate(username, e.data);
      e.resolve(ok);
    }, 500);
    return entry.promise;
  }

  async function _flushPendingWrites() {
    const entries = [..._pendingWrites.entries()];
    _pendingWrites.clear();
    for (const [username, e] of entries) {
      clearTimeout(e.timer);
      const ok = await _writeDataImmediate(username, e.data);
      e.resolve(ok);
    }
  }

  async function _readIDB(username) {
    return new Promise((resolve) => {
      const req = indexedDB.open('tc_userdata', 1);
      req.onupgradeneeded = e => {
        e.target.result.createObjectStore('files', { keyPath: 'username' });
      };
      req.onsuccess = e => {
        const db = e.target.result;
        const tx = db.transaction('files', 'readonly');
        const get = tx.objectStore('files').get(username);
        get.onsuccess = () => {
          db.close();
          if (get.result) {
            try { resolve(JSON.parse(get.result.data)); } catch { resolve(null); }
          } else { resolve(null); }
        };
        get.onerror = () => { db.close(); resolve(null); };
      };
      req.onerror = () => resolve(null);
    });
  }

  async function _fetchDataFromSource(username) {
    let server = null;
    try {
      const res = await _fetch(_dataPath(username), { cache: 'no-store' });
      if (res.ok) {
        const json = await res.json();
        if (json && json.username) server = json;
      }
    } catch {}
    const idb = await _readIDB(username);

    if (idb && idb.username === username && (!server || (idb.updatedAt || 0) > (server.updatedAt || 0))) {
      if (server) {

        idb.history = _mergeHistory(idb.history, server.history);
        idb.bookmarks = _mergeBy(idb.bookmarks, server.bookmarks, b => b.url);
      }
      _pendingResync = username;
      return idb;
    }
    if (server) return server;
    return _defaultData(username);
  }
  let _pendingResync = null;
  function _mergeBy(a, b, keyFn) {
    const seen = new Set(), out = [];
    for (const x of [...(a || []), ...(b || [])]) {
      const k = keyFn(x); if (seen.has(k)) continue; seen.add(k); out.push(x);
    }
    return out;
  }
  function _mergeHistory(a, b) {
    return _mergeBy(a, b, h => h.time + '|' + h.url).sort((x, y) => y.time - x.time).slice(0, 500);
  }

  async function _getData(username) {

    if (_docCacheUser !== username) _resetDocCache(username);
    if (_docCache) return _docCache;
    if (_docLoadPromise) return _docLoadPromise;
    _docLoadPromise = (async () => {
      const doc = await _fetchDataFromSource(username);

      if (_docCacheUser === username) _docCache = doc;
      _docLoadPromise = null;
      if (_pendingResync === username) {
        _pendingResync = null;
        try { _writeData(username, doc); } catch {}
      }
      return _docCache || doc;
    })();
    return _docLoadPromise;
  }

  async function _refreshData(username) {
    if (!username) return null;
    try { await _flushPendingWrites(); } catch {}
    const doc = await _fetchDataFromSource(username);
    if (_docCacheUser === username) _docCache = doc;
    return doc;
  }

  async function _mutate(username, mutator, opts = {}) {
    const d = await _getData(username);
    mutator(d);
    const p = _writeData(username, d, opts);
    _broadcastChange(username);
    return p;
  }

  function _cleanShortcuts(list) {
    if (list === null) return null;
    if (!Array.isArray(list)) return [];
    const out = [];
    for (let i = 0; i < list.length && out.length < 12; i++) {
      const s = list[i];
      if (!s || typeof s.url !== 'string') continue;
      let url = s.url.trim();
      if (!/^https?:\/\//i.test(url)) continue;
      try {
        const u = new URL(url);
        if (u.protocol !== 'http:' && u.protocol !== 'https:') continue;
        url = u.toString();
      } catch { continue; }
      let fav = '';
      if (typeof s.favicon === 'string') {
        const f = s.favicon.trim();
        if (f.startsWith('/api/favicon?') || /^https?:\/\//i.test(f)) fav = f.slice(0, 512);
      }
      out.push({
        id: String(s.id || ('sc-' + i + '-' + Date.now())).slice(0, 64),
        name: String(s.name || url).trim().slice(0, 24) || 'Shortcut',
        url,
        favicon: fav,
      });
    }
    return out;
  }

  function _cleanUserscripts(list) {
    if (!Array.isArray(list)) return [];
    const out = [];
    for (let i = 0; i < list.length && out.length < 100; i++) {
      const r = list[i];
      if (!r || typeof r !== 'object') continue;
      const type = r.type === 'js' ? 'js' : 'css';
      const code = typeof r.code === 'string' ? r.code.slice(0, 50000) : '';
      if (!code.trim()) continue;
      out.push({
        id: String(r.id || ('us_' + Date.now() + '_' + i)).slice(0, 64),
        name: String(r.name || (type === 'css' ? 'カスタムCSS' : 'カスタムJS')).trim().slice(0, 80),
        type,
        host: String(r.host || '*').trim().slice(0, 200) || '*',
        code,
        enabled: r.enabled !== false,
      });
    }
    return out;
  }

  function _cleanTabGroups(list) {
    if (!Array.isArray(list)) return [];
    const allowedColors = ['#8ab4f8', '#81c995', '#fdd663', '#f28b82', '#c58af9', '#9aa0a6'];
    const seen = new Set();
    const out = [];
    for (let i = 0; i < list.length && out.length < 40; i++) {
      const g = list[i];
      if (!g || !g.id || !g.name) continue;
      const id = String(g.id).slice(0, 64);
      if (seen.has(id)) continue;
      seen.add(id);
      out.push({
        id,
        name: String(g.name).trim().slice(0, 24) || 'スペース',
        color: allowedColors.includes(g.color) ? g.color : allowedColors[0],
        theme: (g.theme === 'dark' || g.theme === 'light' || g.theme === 'custom') ? g.theme : '',
      });
    }
    if (out.length > 0 && !out.some(g => g.id === 'default')) {
      out.unshift({ id: 'default', name: 'メイン', color: '#8ab4f8', theme: '' });
    }
    return out;
  }

  function _cleanChromeGroups(list) {
    if (!Array.isArray(list)) return [];
    const allowedColors = ['#8ab4f8', '#81c995', '#fdd663', '#f28b82', '#c58af9', '#78d9ec', '#ff8bcb', '#9aa0a6'];
    const seen = new Set();
    const out = [];
    for (let i = 0; i < list.length && out.length < 80; i++) {
      const g = list[i];
      if (!g || !g.id) continue;
      const id = String(g.id).slice(0, 64);
      if (seen.has(id)) continue;
      seen.add(id);
      out.push({
        id,
        title: String(g.title || '').slice(0, 24),
        color: allowedColors.includes(g.color) ? g.color : allowedColors[0],
        collapsed: !!g.collapsed,
      });
    }
    return out;
  }

  function _cleanSiteZoom(map) {
    const out = {};
    if (!map || typeof map !== 'object' || Array.isArray(map)) return out;
    const keys = Object.keys(map);
    let count = 0;
    for (let i = 0; i < keys.length && count < 500; i++) {
      const host = String(keys[i] || '').trim().toLowerCase().replace(/^www\./, '').slice(0, 128);
      if (!host) continue;
      const val = Math.round(Number(map[keys[i]]));
      if (!Number.isFinite(val)) continue;
      const clamped = Math.max(25, Math.min(300, val));
      if (clamped === 100) continue;
      out[host] = clamped;
      count++;
    }
    return out;
  }

  const GUEST = {
    getHistory:      () => { try { return JSON.parse(localStorage.getItem('tc_history') || '[]'); } catch { return []; } },
    saveHistory:     (v) => localStorage.setItem('tc_history', JSON.stringify(v)),
    getBookmarks:    () => { try { return JSON.parse(localStorage.getItem('tc_bookmarks') || '[]'); } catch { return []; } },
    saveBookmarks:   (v) => localStorage.setItem('tc_bookmarks', JSON.stringify(v)),
    getTabs:         () => { try { return JSON.parse(localStorage.getItem('tc_tabs') || '[]'); } catch { return []; } },
    saveTabs:        (v, ctr) => { localStorage.setItem('tc_tabs', JSON.stringify(v)); localStorage.setItem('tc_tabCounter', ctr); },
    getTabCounter:   () => parseInt(localStorage.getItem('tc_tabCounter') || '0'),
    getActiveTab:    () => { const v = localStorage.getItem('tc_activeTab'); return v == null ? null : parseInt(v); },
    saveActiveTab:   (v) => { if (v == null) localStorage.removeItem('tc_activeTab'); else localStorage.setItem('tc_activeTab', v); },
    getEngine:       () => localStorage.getItem('searchengine') || 'duckduckgo',
    saveEngine:      (v) => localStorage.setItem('searchengine', v),
    getBg:           () => localStorage.getItem('tc_bg') || null,
    saveBg:          (v) => v ? localStorage.setItem('tc_bg', v) : localStorage.removeItem('tc_bg'),
    getShortcuts:    () => { try { const r = localStorage.getItem('libreda_shortcuts'); return r == null ? null : JSON.parse(r); } catch { return null; } },
    saveShortcuts:   (v) => { if (v === null) localStorage.removeItem('libreda_shortcuts'); else localStorage.setItem('libreda_shortcuts', JSON.stringify(v)); },
    getUserscripts:  () => { try { const r = JSON.parse(localStorage.getItem('libreda_userscripts') || '[]'); return Array.isArray(r) ? r : []; } catch { return []; } },
    saveUserscripts: (v) => localStorage.setItem('libreda_userscripts', JSON.stringify(v)),
    getWorkspaces:   () => {
      let tabGroups = [], chromeGroups = [], activeGroupId = 'default';
      try { const r = JSON.parse(localStorage.getItem('libreda_tab_groups') || 'null'); if (Array.isArray(r)) tabGroups = r; } catch {}
      try { const c = JSON.parse(localStorage.getItem('libreda_chrome_groups') || 'null'); if (Array.isArray(c)) chromeGroups = c; } catch {}
      try { const a = localStorage.getItem('libreda_active_group'); if (a) activeGroupId = a; } catch {}
      return { tabGroups, activeGroupId, chromeGroups };
    },
    saveWorkspaces:  (ws) => {
      if (ws && Array.isArray(ws.tabGroups)) localStorage.setItem('libreda_tab_groups', JSON.stringify(ws.tabGroups));
      if (ws && typeof ws.activeGroupId === 'string') localStorage.setItem('libreda_active_group', ws.activeGroupId);
      if (ws && Array.isArray(ws.chromeGroups)) localStorage.setItem('libreda_chrome_groups', JSON.stringify(ws.chromeGroups));
    },
    getSiteZoom:     () => { try { const r = JSON.parse(localStorage.getItem('libreda_site_zoom') || '{}'); return (r && typeof r === 'object' && !Array.isArray(r)) ? r : {}; } catch { return {}; } },
    saveSiteZoom:    (v) => localStorage.setItem('libreda_site_zoom', JSON.stringify(v)),
  };

  const API = {
    currentUser: () => _current ? _current.username : null,
    currentAccount: () => _current,

    isDev: (name) => TC_DEV_USERS.indexOf(name) >= 0,

    async createAccount(username, password, iconDataUrl) {
      if (!username || !password) throw new Error('ユーザー名とパスワードは必須です');
      const data = await _api('/api/auth/register', {
        method: 'POST',
        body: { username, password, icon: iconDataUrl || null },
      });

      _current = data.user;
      localStorage.setItem('tc_active_user', _current.username);

      const initData = _defaultData(username);
      initData.icon = _current.icon || null;
      initData.createdAt = _current.createdAt;
      _resetDocCache(username);
      _docCache = initData;
      await _writeData(username, initData);
      return _current;
    },

    async login(username, password) {
      if (!username || !password) throw new Error('ユーザー名とパスワードは必須です');
      const data = await _api('/api/auth/login', {
        method: 'POST',
        body: { username, password },
      });
      _current = data.user;

      _resetDocCache(_current.username);

      try {
        const d = await _getData(_current.username);
        if (d.searchEngine) _current.engine = d.searchEngine;
      } catch {}
      localStorage.setItem('tc_active_user', _current.username);
      return _current;
    },

    async logout() {

      try { await _flushPendingWrites(); } catch {}
      try { await _api('/api/auth/logout', { method: 'POST' }); } catch {}
      _current = null;
      _resetDocCache(null);
      localStorage.removeItem('tc_active_user');
    },

    async restoreSession() {
      try {
        const data = await _api('/api/auth/me');
        if (data && data.user) {
          _current = data.user;
          _resetDocCache(_current.username);
          try {
            const d = await _getData(_current.username);
            if (d.searchEngine) _current.engine = d.searchEngine;
          } catch {}
          localStorage.setItem('tc_active_user', _current.username);
          return true;
        }
      } catch {}
      _current = null;
      _resetDocCache(null);
      localStorage.removeItem('tc_active_user');
      return false;
    },

    async updateAccount(fields) {
      if (!_current) return;
      const body = {};
      if ('icon' in fields) body.icon = fields.icon;
      if ('bg' in fields) body.bg = fields.bg;
      if ('currentPassword' in fields && fields.currentPassword) body.currentPassword = fields.currentPassword;
      if ('password' in fields && fields.password) body.password = fields.password;
      if (Object.keys(body).length === 0) return;
      try {
        const data = await _api('/api/auth/update', { method: 'POST', body });
        if (data && data.user) {
          const engine = _current.engine;
          _current = data.user;
          if (engine) _current.engine = engine;
        }
      } catch (e) {
        throw e;
      }
    },

    async deleteAccount(username, password) {

      await _api('/api/auth/delete', { method: 'POST', body: { password } });

      _pendingWrites.clear();
      if (_current && _current.username === username) {
        _current = null;
        _resetDocCache(null);
        localStorage.removeItem('tc_active_user');
      }
    },

    getAccountList() { return []; },

    async getHistory() {
      if (!_current) return GUEST.getHistory();
      const d = await _getData(_current.username);
      return d.history || [];
    },
    async saveHistory(v) {
      if (!_current) { GUEST.saveHistory(v); return; }
      await _mutate(_current.username, d => { d.history = v; });
    },
    async getBookmarks() {
      if (!_current) return GUEST.getBookmarks();
      const d = await _getData(_current.username);
      return d.bookmarks || [];
    },
    async saveBookmarks(v) {
      if (!_current) { GUEST.saveBookmarks(v); return; }
      await _mutate(_current.username, d => { d.bookmarks = v; });
    },
    async getTabs() {
      if (!_current) return { tabs: GUEST.getTabs(), counter: GUEST.getTabCounter(), activeId: GUEST.getActiveTab() };
      const d = await _getData(_current.username);
      return { tabs: d.tabs || [], counter: d.tabCounter || 0, activeId: d.activeTabId == null ? null : d.activeTabId };
    },
    async saveTabs(tabs, counter, activeId) {
      if (!_current) { GUEST.saveTabs(tabs, counter); GUEST.saveActiveTab(activeId); return; }
      await _mutate(_current.username, d => { d.tabs = tabs; d.tabCounter = counter; d.activeTabId = activeId == null ? null : activeId; });
    },
    getEngine() {
      if (!_current) return GUEST.getEngine();
      return _current.engine || 'duckduckgo';
    },
    async saveEngine(v) {
      if (!_current) { GUEST.saveEngine(v); return; }
      _current.engine = v;
      await _mutate(_current.username, d => { d.searchEngine = v; });
    },
    getBg() {
      if (!_current) return GUEST.getBg();
      return _current.bg || null;
    },
    async saveBg(v) {
      if (!_current) { GUEST.saveBg(v); return; }
      await API.updateAccount({ bg: v });
    },

    async saveCookies() {
      if (!_current) return;
      try {
        const cookies = await TC_COOKIES.readPersistable();
        await _mutate(_current.username, d => { d.uvCookies = cookies; d.cookiePolicy = TC_COOKIES.getPolicy(); });
      } catch (e) {
        console.warn('[TC_ACCOUNT] saveCookies failed:', e);
      }
    },

    async restoreCookies() {
      if (!_current) return;
      try {
        const d = await _getData(_current.username);
        if (d.cookiePolicy) TC_COOKIES.applyRemotePolicy(d.cookiePolicy);
        if (d.uvCookies && d.uvCookies.length > 0) {

          await TC_COOKIES.mergeIn(d.uvCookies.filter(c => TC_COOKIES.shouldPersist(c)));
        }
      } catch (e) {
        console.warn('[TC_ACCOUNT] restoreCookies failed:', e);
      }
    },

    async saveCookiePolicy(policy) {
      if (!_current) return;
      await _mutate(_current.username, d => { d.cookiePolicy = policy; });
    },

    async getShortcuts() {
      if (!_current) return GUEST.getShortcuts();
      const d = await _getData(_current.username);
      if (d.shortcuts === null) return null;
      return Array.isArray(d.shortcuts) ? d.shortcuts : undefined;
    },
    async saveShortcuts(list) {
      const clean = list === null ? null : _cleanShortcuts(list);
      if (!_current) { GUEST.saveShortcuts(clean); return; }
      await _mutate(_current.username, d => { d.shortcuts = clean; });
    },

    async getUserscripts() {
      if (!_current) return GUEST.getUserscripts();
      const d = await _getData(_current.username);
      return Array.isArray(d.userscripts) ? d.userscripts : undefined;
    },
    async saveUserscripts(list) {
      const clean = _cleanUserscripts(list);
      if (!_current) { GUEST.saveUserscripts(clean); return; }
      await _mutate(_current.username, d => { d.userscripts = clean; });
    },

    async getWorkspaces() {
      if (!_current) return GUEST.getWorkspaces();
      const d = await _getData(_current.username);
      return {
        tabGroups: Array.isArray(d.tabGroups) ? d.tabGroups : undefined,
        activeGroupId: typeof d.activeGroupId === 'string' ? d.activeGroupId : undefined,
        chromeGroups: Array.isArray(d.chromeGroups) ? d.chromeGroups : undefined,
      };
    },
    async saveWorkspaces(ws) {
      if (!ws || typeof ws !== 'object') return;
      const patch = {};
      if ('tabGroups' in ws && Array.isArray(ws.tabGroups)) patch.tabGroups = _cleanTabGroups(ws.tabGroups);
      if ('activeGroupId' in ws && typeof ws.activeGroupId === 'string') patch.activeGroupId = String(ws.activeGroupId).slice(0, 64);
      if ('chromeGroups' in ws && Array.isArray(ws.chromeGroups)) patch.chromeGroups = _cleanChromeGroups(ws.chromeGroups);
      if (!_current) { GUEST.saveWorkspaces(patch); return; }
      await _mutate(_current.username, d => {
        if ('tabGroups' in patch) d.tabGroups = patch.tabGroups;
        if ('activeGroupId' in patch) d.activeGroupId = patch.activeGroupId;
        if ('chromeGroups' in patch) d.chromeGroups = patch.chromeGroups;
      });
    },

    async getSiteZoom() {
      if (!_current) return GUEST.getSiteZoom();
      const d = await _getData(_current.username);
      return (d.siteZoom && typeof d.siteZoom === 'object' && !Array.isArray(d.siteZoom)) ? d.siteZoom : undefined;
    },
    async saveSiteZoom(map) {
      const clean = _cleanSiteZoom(map);
      if (!_current) { GUEST.saveSiteZoom(clean); return; }
      await _mutate(_current.username, d => { d.siteZoom = clean; });
    },

    async exportBackup() {
      const d = _current ? await _getData(_current.username) : null;
      const wsGuest = GUEST.getWorkspaces();
      const shortcuts = (d && (d.shortcuts === null || Array.isArray(d.shortcuts))) ? d.shortcuts : GUEST.getShortcuts();
      const userscripts = (d && Array.isArray(d.userscripts)) ? d.userscripts : GUEST.getUserscripts();
      const tabGroups = (d && Array.isArray(d.tabGroups) && d.tabGroups.length) ? d.tabGroups : wsGuest.tabGroups;
      const activeGroupId = (d && typeof d.activeGroupId === 'string') ? d.activeGroupId : wsGuest.activeGroupId;
      const chromeGroups = (d && Array.isArray(d.chromeGroups)) ? d.chromeGroups : wsGuest.chromeGroups;
      const siteZoom = (d && d.siteZoom && typeof d.siteZoom === 'object') ? d.siteZoom : GUEST.getSiteZoom();
      const bookmarks = (d && Array.isArray(d.bookmarks)) ? d.bookmarks : GUEST.getBookmarks();
      const history = (d && Array.isArray(d.history)) ? d.history : GUEST.getHistory();
      const tabs = (d && Array.isArray(d.tabs)) ? d.tabs : GUEST.getTabs();
      const tabCounter = (d && typeof d.tabCounter === 'number') ? d.tabCounter : GUEST.getTabCounter();
      const activeTabId = (d && d.activeTabId != null) ? d.activeTabId : GUEST.getActiveTab();
      const searchEngine = (d && d.searchEngine) || GUEST.getEngine();
      let adblockDisabledHosts = [];
      try { const a = JSON.parse(localStorage.getItem('tc_adblock_disabled_hosts') || '[]'); if (Array.isArray(a)) adblockDisabledHosts = a; } catch {}
      let siteUaModes = {};
      try { const u = JSON.parse(localStorage.getItem('tc_site_ua_modes') || '{}'); if (u && typeof u === 'object' && !Array.isArray(u)) siteUaModes = u; } catch {}
      let customTheme = null;
      try { const ct = JSON.parse(localStorage.getItem('tc_custom_theme_v1') || 'null'); if (ct && typeof ct === 'object') customTheme = ct; } catch {}

      return {
        format: 'libreda-backup',
        version: 1,
        exportedAt: new Date().toISOString(),
        account: _current ? _current.username : null,
        data: {
          bookmarks,
          history,
          tabs,
          tabCounter,
          activeTabId,
          tabGroups: _cleanTabGroups(tabGroups),
          activeGroupId,
          chromeGroups: _cleanChromeGroups(chromeGroups),
          shortcuts: shortcuts === null ? null : _cleanShortcuts(shortcuts),
          userscripts: _cleanUserscripts(userscripts),
          siteZoom: _cleanSiteZoom(siteZoom),
          searchEngine,
          cookiePolicy: TC_COOKIES.getPolicy(),
          adblockEnabled: localStorage.getItem('ext_adblock') !== 'false',
          adblockDisabledHosts,
          siteUaModes,
          theme: localStorage.getItem('go_theme') || 'dark',
          customTheme,
        },
      };
    },

    async importBackup(payload) {
      if (!payload || typeof payload !== 'object' || payload.format !== 'libreda-backup' || !payload.data || typeof payload.data !== 'object') {
        throw new Error('有効な Libreda バックアップファイルではありません');
      }
      const src = payload.data;
      const cleanBookmarks = Array.isArray(src.bookmarks)
        ? src.bookmarks.filter(b => b && typeof b.url === 'string' && /^https?:\/\//i.test(b.url)).slice(0, 1000).map(b => ({
            title: String(b.title || b.url).slice(0, 160),
            url: String(b.url).slice(0, 2048),
            favicon: typeof b.favicon === 'string' ? b.favicon.slice(0, 512) : '',
            time: Number(b.time) || Date.now(),
          }))
        : null;
      const cleanHistory = Array.isArray(src.history)
        ? src.history.filter(h => h && typeof h.url === 'string' && /^https?:\/\//i.test(h.url)).slice(0, 500).map(h => ({
            title: String(h.title || h.url).slice(0, 160),
            url: String(h.url).slice(0, 2048),
            favicon: typeof h.favicon === 'string' ? h.favicon.slice(0, 512) : '',
            time: Number(h.time) || Date.now(),
          }))
        : null;
      const cleanTabs = Array.isArray(src.tabs)
        ? src.tabs.filter(t => t && typeof t.id === 'number').slice(0, 100).map(t => ({
            id: t.id,
            title: String(t.title || 'New Tab').slice(0, 160),
            url: typeof t.url === 'string' ? t.url.slice(0, 4096) : null,
            displayUrl: typeof t.displayUrl === 'string' ? t.displayUrl.slice(0, 2048) : '',
            favicon: typeof t.favicon === 'string' ? t.favicon.slice(0, 512) : null,
            isNew: !!t.isNew,
            groupId: typeof t.groupId === 'string' ? t.groupId.slice(0, 64) : 'default',
            chromeGroupId: typeof t.chromeGroupId === 'string' ? t.chromeGroupId.slice(0, 64) : null,
          }))
        : null;
      const cleanTabGroups = Array.isArray(src.tabGroups) ? _cleanTabGroups(src.tabGroups) : null;
      const cleanChromeGroups = Array.isArray(src.chromeGroups) ? _cleanChromeGroups(src.chromeGroups) : null;
      const cleanActiveGroupId = typeof src.activeGroupId === 'string' ? src.activeGroupId.slice(0, 64) : null;
      const cleanShortcuts = ('shortcuts' in src) ? (src.shortcuts === null ? null : _cleanShortcuts(src.shortcuts)) : undefined;
      const cleanUserscripts = Array.isArray(src.userscripts) ? _cleanUserscripts(src.userscripts) : null;
      const cleanSiteZoom = (src.siteZoom && typeof src.siteZoom === 'object' && !Array.isArray(src.siteZoom)) ? _cleanSiteZoom(src.siteZoom) : null;
      const validEngines = ['duckduckgo', 'google', 'bing'];
      const cleanEngine = validEngines.includes(src.searchEngine) ? src.searchEngine : null;

      try {
        if (cleanBookmarks) GUEST.saveBookmarks(cleanBookmarks);
        if (cleanHistory) GUEST.saveHistory(cleanHistory);
        if (cleanTabs) {
          const ctr = Number.isFinite(Number(src.tabCounter)) ? Math.max(0, Math.floor(Number(src.tabCounter))) : cleanTabs.reduce((m, t) => Math.max(m, t.id), 0);
          GUEST.saveTabs(cleanTabs, ctr);
          if (src.activeTabId != null && Number.isFinite(Number(src.activeTabId))) GUEST.saveActiveTab(Number(src.activeTabId));
        }
        if (cleanTabGroups && cleanTabGroups.length) {
          GUEST.saveWorkspaces({
            tabGroups: cleanTabGroups,
            activeGroupId: (cleanActiveGroupId && cleanTabGroups.some(g => g.id === cleanActiveGroupId)) ? cleanActiveGroupId : cleanTabGroups[0].id,
            chromeGroups: cleanChromeGroups || [],
          });
        } else if (cleanChromeGroups) {
          GUEST.saveWorkspaces({ chromeGroups: cleanChromeGroups });
        }
        if (cleanShortcuts !== undefined) GUEST.saveShortcuts(cleanShortcuts);
        if (cleanUserscripts) GUEST.saveUserscripts(cleanUserscripts);
        if (cleanSiteZoom) GUEST.saveSiteZoom(cleanSiteZoom);
        if (cleanEngine) GUEST.saveEngine(cleanEngine);
        if (src.cookiePolicy && typeof src.cookiePolicy === 'object') TC_COOKIES.applyRemotePolicy(src.cookiePolicy);
        if (typeof src.adblockEnabled === 'boolean') localStorage.setItem('ext_adblock', src.adblockEnabled ? 'true' : 'false');
        if (Array.isArray(src.adblockDisabledHosts)) {
          const hosts = src.adblockDisabledHosts.map(h => String(h || '').trim().toLowerCase().replace(/^www\./, '')).filter(Boolean).slice(0, 500);
          localStorage.setItem('tc_adblock_disabled_hosts', JSON.stringify(hosts));
        }
        if (src.siteUaModes && typeof src.siteUaModes === 'object' && !Array.isArray(src.siteUaModes)) {
          const ua = {};
          for (const [k, v] of Object.entries(src.siteUaModes)) {
            const h = String(k || '').trim().toLowerCase().replace(/^www\./, '').slice(0, 128);
            if (h && (v === 'desktop' || v === 'mobile')) ua[h] = v;
          }
          localStorage.setItem('tc_site_ua_modes', JSON.stringify(ua));
        }
        if (['dark', 'light', 'system', 'custom'].includes(src.theme)) localStorage.setItem('go_theme', src.theme);
        if (src.customTheme && typeof src.customTheme === 'object' && window.TC_PREFS && typeof window.TC_PREFS.saveCustomTheme === 'function') {
          window.TC_PREFS.saveCustomTheme(src.customTheme);
        }
      } catch {}

      if (_current) {
        await _mutate(_current.username, d => {
          if (cleanBookmarks) d.bookmarks = cleanBookmarks;
          if (cleanHistory) d.history = cleanHistory;
          if (cleanTabs) {
            d.tabs = cleanTabs;
            d.tabCounter = Number.isFinite(Number(src.tabCounter)) ? Math.max(0, Math.floor(Number(src.tabCounter))) : cleanTabs.reduce((m, t) => Math.max(m, t.id), 0);
            d.activeTabId = (src.activeTabId != null && Number.isFinite(Number(src.activeTabId))) ? Number(src.activeTabId) : null;
          }
          if (cleanTabGroups && cleanTabGroups.length) {
            d.tabGroups = cleanTabGroups;
            d.activeGroupId = (cleanActiveGroupId && cleanTabGroups.some(g => g.id === cleanActiveGroupId)) ? cleanActiveGroupId : cleanTabGroups[0].id;
          }
          if (cleanChromeGroups) d.chromeGroups = cleanChromeGroups;
          if (cleanShortcuts !== undefined) d.shortcuts = cleanShortcuts;
          if (cleanUserscripts) d.userscripts = cleanUserscripts;
          if (cleanSiteZoom) d.siteZoom = cleanSiteZoom;
          if (cleanEngine) { d.searchEngine = cleanEngine; _current.engine = cleanEngine; }
          if (src.cookiePolicy && typeof src.cookiePolicy === 'object') d.cookiePolicy = TC_COOKIES.getPolicy();
        }, { immediate: true });
      }

      return {
        bookmarks: cleanBookmarks ? cleanBookmarks.length : 0,
        history: cleanHistory ? cleanHistory.length : 0,
        tabs: cleanTabs ? cleanTabs.length : 0,
        shortcuts: Array.isArray(cleanShortcuts) ? cleanShortcuts.length : 0,
        userscripts: cleanUserscripts ? cleanUserscripts.length : 0,
        workspaces: cleanTabGroups ? cleanTabGroups.length : 0,
        chromeGroups: cleanChromeGroups ? cleanChromeGroups.length : 0,
        siteZoom: cleanSiteZoom ? Object.keys(cleanSiteZoom).length : 0,
      };
    },

    async refresh() {
      if (!_current) return null;
      return _refreshData(_current.username);
    },

    onSyncChange(callback) {
      if (typeof callback !== 'function') return () => {};
      const handlers = [];
      if (_bc) {
        const h = (ev) => {
          const data = ev && ev.data;
          if (data && data.type === 'data-changed') callback(data.username);
        };
        _bc.addEventListener('message', h);
        handlers.push(() => _bc.removeEventListener('message', h));
      }
      if (typeof window !== 'undefined') {
        const sh = (ev) => {
          if (ev.key === 'tc_sync_ping' && ev.newValue) {
            try { callback(JSON.parse(ev.newValue).username); } catch { callback(null); }
          }
        };
        window.addEventListener('storage', sh);
        handlers.push(() => window.removeEventListener('storage', sh));
      }
      return () => { handlers.forEach(fn => fn()); };
    },

    async flush() {
      await _flushPendingWrites();
    },

    async appendHistoryEntry(entry) {
      if (!_current) {
        const cur = GUEST.getHistory();
        cur.unshift(entry);
        GUEST.saveHistory(cur.slice(0, 500));
        return;
      }
      await _mutate(_current.username, d => {
        d.history = d.history || [];
        const last = d.history[0];
        if (last && last.url === entry.url && (Date.now() - last.time) < 5000) return;
        d.history.unshift(entry);
        if (d.history.length > 500) d.history = d.history.slice(0, 500);
      });
    },
  };

  if (typeof window !== 'undefined') {
    const _finalSave = async () => {
      try {
        if (_current) {
          try {
            const cookies = await TC_COOKIES.readPersistable();
            const d = await _getData(_current.username);
            d.uvCookies = cookies;
            await _writeData(_current.username, d, { immediate: true });
          } catch {}
        }
        await _flushPendingWrites();
      } catch (e) {
        console.warn('[TC_ACCOUNT] finalSave error:', e);
      }
    };
    window.addEventListener('pagehide', _finalSave);
    window.addEventListener('beforeunload', () => {
      _flushPendingWrites();
    });

    document.addEventListener('visibilitychange', async () => {
      if (document.visibilityState !== 'visible' || !_current) return;
      try {
        await _refreshData(_current.username);
        window.dispatchEvent(new CustomEvent('tc:datasync', { detail: { username: _current.username } }));
      } catch {}
    });
    setInterval(async () => {
      if (!_current) return;
      try {
        const cookies = await TC_COOKIES.readPersistable();
        if (!cookies || cookies.length === 0) return;
        await _mutate(_current.username, d => { d.uvCookies = cookies; });
      } catch {}
    }, 30000);

    API.onSyncChange(async (username) => {
      if (!_current || (username && username !== _current.username)) return;
      try {
        await _refreshData(_current.username);
        window.dispatchEvent(new CustomEvent('tc:datasync', { detail: { username: _current.username } }));
      } catch {}
    });
  }

  return API;
})();

window.TC_ACCOUNT = TC_ACCOUNT;
