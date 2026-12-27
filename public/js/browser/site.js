
const SITE_ZOOM_KEY = 'libreda_site_zoom';
let _zoomLevel = 100;

function getSiteZoomMap() {
  try {
    const obj = JSON.parse(localStorage.getItem(SITE_ZOOM_KEY) || '{}');
    return (obj && typeof obj === 'object' && !Array.isArray(obj)) ? obj : {};
  } catch { return {}; }
}

function saveSiteZoomMap(map, skipSync) {
  const clean = {};
  if (map && typeof map === 'object' && !Array.isArray(map)) {
    for (const [k, v] of Object.entries(map)) {
      const h = _normSiteHost(k);
      const n = Math.round(Number(v));
      if (!h || !Number.isFinite(n)) continue;
      const clamped = Math.max(25, Math.min(300, n));
      if (clamped !== 100) clean[h] = clamped;
    }
  }
  try { localStorage.setItem(SITE_ZOOM_KEY, JSON.stringify(clean)); } catch {}
  if (!skipSync && typeof TC_ACCOUNT !== 'undefined' && TC_ACCOUNT.currentUser && TC_ACCOUNT.currentUser() && typeof TC_ACCOUNT.saveSiteZoom === 'function') {
    try { TC_ACCOUNT.saveSiteZoom(clean); } catch {}
  }
  return clean;
}

function _getTabSiteHost(tab) {
  if (!tab || tab.isNew) return '';
  const frame = document.getElementById('frame-' + tab.id);
  const raw = (typeof resolveFrameRealUrl === 'function') ? resolveFrameRealUrl(frame, tab) : (tab.displayUrl || decodeProxyUrl(tab.url || ''));
  try { return _normSiteHost(new URL(raw).hostname); } catch { return ''; }
}

function getZoomForHost(host) {
  const h = _normSiteHost(host);
  if (!h) return 100;
  const map = getSiteZoomMap();
  const v = Number(map[h]);
  return Number.isFinite(v) ? Math.max(25, Math.min(300, Math.round(v))) : 100;
}

function getTabZoom(tab) {
  if (!tab || tab.isNew) return 100;
  const host = _getTabSiteHost(tab);
  if (host) return getZoomForHost(host);
  return (typeof tab._tempZoom === 'number') ? tab._tempZoom : 100;
}

function applyZoomToFrame(frame, tab) {
  if (!frame) return;
  const t = tab || tabs.find(x => ('frame-' + x.id) === frame.id);
  const zoom = getTabZoom(t);
  frame.style.transformOrigin = '0 0';
  if (zoom === 100) {
    frame.style.transform = '';
    frame.style.width = '100%';
    frame.style.height = '100%';
  } else {
    const scale = zoom / 100;
    const pct = (100 / scale).toFixed(6) + '%';
    frame.style.transform = `scale(${scale})`;
    frame.style.width = pct;
    frame.style.height = pct;
  }
}

function updateZoomUi() {
  const activeTab = tabs.find(t => t.id === activeTabId);
  _zoomLevel = getTabZoom(activeTab);
  const disp = document.getElementById('zoom-level-display');
  if (disp) disp.textContent = _zoomLevel + '%';
  const siteDisp = document.getElementById('site-zoom-display');
  if (siteDisp) siteDisp.textContent = _zoomLevel + '%';
  const noSite = !activeTab || !!activeTab.isNew;
  const minusBtn = document.getElementById('site-zoom-minus');
  const plusBtn = document.getElementById('site-zoom-plus');
  if (minusBtn) minusBtn.disabled = noSite;
  if (plusBtn) plusBtn.disabled = noSite;
}

function applyZoom() {
  document.querySelectorAll('.browser-frame').forEach(f => {
    const tid = Number(String(f.id || '').replace(/^frame-/, ''));
    const tab = tabs.find(t => t.id === tid);
    applyZoomToFrame(f, tab);
  });
  updateZoomUi();
}

function adjustZoom(delta) {
  const activeTab = tabs.find(t => t.id === activeTabId);
  if (!activeTab || activeTab.isNew) return;
  const cur = getTabZoom(activeTab);
  const next = Math.max(25, Math.min(300, cur + delta));
  const host = _getTabSiteHost(activeTab);
  if (host) {
    const map = getSiteZoomMap();
    if (next === 100) delete map[host];
    else map[host] = next;
    saveSiteZoomMap(map, false);
  } else {
    activeTab._tempZoom = next;
  }
  applyZoom();
  addLog(`ズーム (${host || 'このタブ'}): ${next}%`, 'info');
}

function resetZoom() {
  const activeTab = tabs.find(t => t.id === activeTabId);
  if (!activeTab || activeTab.isNew) return;
  const host = _getTabSiteHost(activeTab);
  if (host) {
    const map = getSiteZoomMap();
    if (host in map) {
      delete map[host];
      saveSiteZoomMap(map, false);
    }
  }
  delete activeTab._tempZoom;
  applyZoom();
  addLog('ズームを100%にリセット', 'info');
}

async function _syncSiteZoom() {
  if (typeof TC_ACCOUNT === 'undefined' || !TC_ACCOUNT.currentUser || !TC_ACCOUNT.currentUser() || typeof TC_ACCOUNT.getSiteZoom !== 'function') return;
  try {
    const remote = await TC_ACCOUNT.getSiteZoom();
    if (remote && typeof remote === 'object' && !Array.isArray(remote)) {
      saveSiteZoomMap(remote, true);
      applyZoom();
    } else if (remote === undefined) {
      const local = getSiteZoomMap();
      if (Object.keys(local).length > 0) await TC_ACCOUNT.saveSiteZoom(local);
    }
  } catch {}
}

function toggleZoomPopup() {
  document.getElementById('zoom-popup')?.classList.toggle('open');
}

window.addEventListener('DOMContentLoaded', () => {
  document.addEventListener('click', e => {
    const zp = document.getElementById('zoom-popup');
    if (zp && !zp.contains(e.target)) zp.classList.remove('open');
  });
});

const GO_THEME_KEY = 'go_theme';

function _applyTheme(mode) {
  if (window.TC_PREFS && typeof window.TC_PREFS.applyTheme === 'function') {
    window.TC_PREFS.applyTheme(mode);
    return;
  }
  let resolved = mode;
  if (mode === 'system') {
    resolved = window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
  }
  document.documentElement.setAttribute('data-theme', resolved);
}

function setGoTheme(mode) {
  localStorage.setItem(GO_THEME_KEY, mode);
  _applyTheme(mode);
}

function getGoTheme() {
  return localStorage.getItem(GO_THEME_KEY) || 'dark';
}

try {
  window.matchMedia('(prefers-color-scheme: dark)').addEventListener('change', () => {
    if (getGoTheme() === 'system') _applyTheme('system');
  });
} catch {}

function applyGoCloak() {
  if (window.TC_PREFS && typeof window.TC_PREFS.applyCloak === 'function') {
    window.TC_PREFS.applyCloak();
  }
}

function renderGoAccountUI() {
  if (typeof TC_ACCOUNT === 'undefined') return;
  const user = TC_ACCOUNT.currentAccount();
  const btn    = document.getElementById('go-account-btn');
  const avatar = document.getElementById('go-account-avatar');
  const ddName = document.getElementById('go-dd-name');
  const ddRole = document.getElementById('go-dd-role');
  const loggedIn  = document.getElementById('go-dd-loggedin');
  const loggedOut = document.getElementById('go-dd-loggedout');
  if (!btn) return;

  if (user) {
    if (user.icon) {
      avatar.innerHTML = `<img src="${user.icon}" alt="" style="width:100%;height:100%;object-fit:cover;border-radius:50%">`;
      btn.style.background = 'transparent';
    } else {
      avatar.textContent = user.username.slice(0,2).toUpperCase();
      btn.style.background = 'linear-gradient(135deg,#5b8fff,#a55bff)';
    }
    ddName.textContent = user.username;
    ddRole.textContent = 'ログイン中';
    if (loggedIn)  loggedIn.style.display  = 'block';
    if (loggedOut) loggedOut.style.display = 'none';
  } else {
    avatar.innerHTML = `<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M20 21v-2a4 4 0 0 0-4-4H8a4 4 0 0 0-4 4v2"/><circle cx="12" cy="7" r="4"/></svg>`;
    btn.style.background = 'var(--surface2)';
    ddName.textContent = 'ゲスト';
    ddRole.textContent = 'ログインしていません';
    if (loggedIn)  loggedIn.style.display  = 'none';
    if (loggedOut) loggedOut.style.display = 'block';
  }
}

function toggleGoAccountMenu() {
  const menu = document.getElementById('go-account-menu');
  if (!menu) return;
  const willOpen = menu.style.display !== 'block';
  closeAllPanels();
  if (willOpen) {
    renderGoAccountUI();
    menu.style.display = 'block';
    _syncMobileScrim();
  }
}

function doGoLogout() {
  if (typeof TC_ACCOUNT !== 'undefined') TC_ACCOUNT.logout();
  document.getElementById('go-account-menu').style.display = 'none';
  renderGoAccountUI();
}

function goToHome() {
  if (requestCloseBrowser()) return;
  location.href = '../index.html';
}

document.addEventListener('click', e => {
  const menu = document.getElementById('go-account-menu');
  const btn  = document.getElementById('go-account-btn');
  if (menu && btn && !menu.contains(e.target) && !btn.contains(e.target)) {
    menu.style.display = 'none';
  }
});

const AD_CSS_SELECTOR = (window.TC_AD_RULES && window.TC_AD_RULES.cssSelector) || 'ins.adsbygoogle';
function adblockEnabled() { return true; }
// 削除した旧機能の設定が端末に残っていたら掃除する
try {
  localStorage.removeItem('ext_adblock');
  localStorage.removeItem('libreda_userscripts');
} catch {}

function _adIsAdUrl(u, cfg) {
  if (!u) return false;
  const R = window.TC_AD_RULES;
  if (!R) return false;
  let dec = null;
  try {
    const prefix = (cfg && cfg.prefix) || '/velo-service/';
    let v = String(u);
    const i = v.indexOf(prefix);
    if (cfg && cfg.decodeUrl && i >= 0) {
      let rest = v.slice(i + prefix.length).split('#')[0];
      dec = String(cfg.decodeUrl(rest) || '');
    }
  } catch (e) {}
  if (dec && R.urlBlocked(dec)) return true;

  const raw = String(u);
  if (/^https?:\/\//i.test(raw) && R.urlBlocked(raw)) return true;
  if (raw.indexOf('//') === 0 && R.urlBlocked('https:' + raw)) return true;
  return false;
}

function _updateTabDomAdCount(doc, st) {
  try {
    const win = doc && doc.defaultView;
    if (!win) return;
    let matchedTab = null;
    for (const t of tabs) {
      const f = document.getElementById('frame-' + t.id);
      if (f && f.contentWindow === win) { matchedTab = t; break; }
    }
    if (!matchedTab) return;
    let cssHits = 0;
    try {
      const cssNodes = doc.querySelectorAll(AD_CSS_SELECTOR);
      for (let i = 0; i < cssNodes.length; i++) {
        const n = cssNodes[i];
        if (n.id && String(n.id).indexOf('tc-adblock-') === 0) continue;
        if (!n.__tcAdHidden) cssHits++;
      }
    } catch {}
    const hiddenLen = (st && Array.isArray(st.__hidden)) ? st.__hidden.length : 0;
    matchedTab.adblockDomCount = hiddenLen + cssHits;
    if (matchedTab.id === activeTabId && document.getElementById('site-panel')?.classList.contains('open')) {
      _renderSiteAdblockCount();
    }
  } catch {}
}

function _adHide(el, st) {
  if (!el || el.__tcAdHidden) return;
  try {
    if (el === el.ownerDocument?.body || el === el.ownerDocument?.documentElement) return;
    if (el.id && String(el.id).indexOf('tc-adblock-') === 0) return;
  } catch {}
  (st.__hidden = st.__hidden || []).push({ el: el, prev: (el.style && el.style.display) || '' });
  el.__tcAdHidden = true;
  try { el.style.setProperty('display', 'none', 'important'); } catch (e) {}
}

function _adOverlayAncestor(el) {
  let best = null, n = el, i = 0;
  while (n && n.nodeType === 1 && i++ < 8) {
    // 再生欄を含む階層まで来たら、それより外側は隠さない
    if (window.TC_AD_RULES?.hasPlayer?.(n)) break;
    try {
      const win = n.ownerDocument && n.ownerDocument.defaultView;
      const cs = win && win.getComputedStyle(n);
      if (cs && (cs.position === 'fixed' || cs.position === 'absolute' || cs.position === 'sticky')) {
        const z = parseInt(cs.zIndex, 10) || 0;
        const r = n.getBoundingClientRect();
        const vw = (win && win.innerWidth) || 0;
        if (z >= 50 || (r.width >= vw * 0.45 && r.height >= 60)) best = n;
      }
    } catch {}
    n = n.parentNode;
  }
  return best;
}

function _adFixedOverlayAncestor(el) {
  let best = null, n = el, i = 0;
  while (n && n.nodeType === 1 && i++ < 8) {
    try {
      const win = n.ownerDocument && n.ownerDocument.defaultView;
      const cs = win && win.getComputedStyle(n);
      if (cs && cs.position === 'fixed') {
        const z = parseInt(cs.zIndex, 10) || 0;
        if (z >= 100) best = n;
      }
    } catch {}
    n = n.parentNode;
  }
  return best;
}

// 広告URLを持つ要素が見つかったとき、実際に隠す対象を決める（隠さない場合は null）
function _adUrlHitTarget(el) {
  const R = window.TC_AD_RULES;
  const box = _adFixedOverlayAncestor(el);
  if (el.tagName === 'VIDEO' || el.tagName === 'SOURCE') {
    // 本編と同じ<video>がプレロール広告を読み込むことがあるので、要素自体は隠さない。
    // 画面の一部に浮いている動画広告の枠だけ隠す。
    if (!box || R?.hasPlayerLib?.(box)) return null;
    const win = box.ownerDocument.defaultView;
    const r = box.getBoundingClientRect();
    return (r.width < win.innerWidth * 0.6 && r.height < win.innerHeight * 0.6) ? box : null;
  }
  return (box && !R?.hasPlayer?.(box)) ? box : el;
}

function _adScanText(doc, st) {
  const R = window.TC_AD_RULES;
  if (!R || typeof R.textIsAdNotice !== 'function') return;
  const root = doc.body || doc.documentElement;
  if (!root || !doc.createTreeWalker) return;
  let walker;
  try { walker = doc.createTreeWalker(root, 4, null, false); } catch { return; }
  let n, count = 0;
  while ((n = walker.nextNode()) && count++ < 4000) {
    const v = n.nodeValue;
    if (!v || v.length > 300 || !R.textIsAdNotice(v)) continue;
    const el = n.parentNode;
    if (!el || el.nodeType !== 1) continue;
    if (/^(SCRIPT|STYLE|NOSCRIPT|TEXTAREA|TITLE|META|LINK)$/i.test(el.tagName)) continue;
    if (R.hasPlayer?.(el)) continue;
    let target = _adOverlayAncestor(el);
    if (!target) {
      const s = String(el.className || '') + ' ' + String(el.id || '');
      if (/ad|pop|overlay|modal|notice|reward|video/i.test(s)) target = el;
    }
    if (target) _adHide(target, st);
  }
}

function _adScanDoc(doc, st) {
  const hidden = st.__hidden;

  const cfg = (doc.defaultView && doc.defaultView.__uv$config) ||
    (typeof __uv$config !== 'undefined' ? __uv$config : null);
  const R = window.TC_AD_RULES;
  const els = doc.querySelectorAll('iframe,img,embed,object,video,source,script,link,a');
  for (let i = 0; i < els.length; i++) {
    const el = els[i];
    if (el.__tcAdHidden) continue;
    if (el.id && String(el.id).indexOf('tc-adblock-') === 0) continue;
    let hit = false;
    const attrs = ['src', 'href', 'data-src', 'data-href', 'data-url'];
    for (let j = 0; j < attrs.length; j++) {
      const v = el.getAttribute(attrs[j]);
      if (v && _adIsAdUrl(v, cfg)) { hit = true; break; }
    }
    if (!hit && el.tagName === 'SCRIPT') {
      try {
        const body = el.textContent || '';
        const attrStr = Array.prototype.map.call(el.attributes || [], a => a.name + '="' + a.value + '"').join(' ');
        if (R && typeof R.scriptIsAd === 'function' && R.scriptIsAd(body, attrStr)) hit = true;
      } catch {}
    }
    if (!hit && el.tagName === 'IFRAME') {
      try {
        const sd = el.getAttribute('srcdoc') || '';
        if (sd && R && ((typeof R.scriptIsAd === 'function' && R.scriptIsAd(sd, '')) ||
            (typeof R.textIsAdNotice === 'function' && R.textIsAdNotice(sd)))) hit = true;
      } catch {}
    }
    if (!hit) continue;
    const target = _adUrlHitTarget(el);
    if (target) _adHide(target, st);
  }

  try {
    const slots = doc.querySelectorAll('[id^="prm_ad_"]');
    for (let i = 0; i < slots.length; i++) {
      const el = slots[i];
      const p = el.parentElement;
      if (p && p !== doc.body && !R?.hasPlayer?.(p) && !p.querySelector('img,a,article,h1,h2,h3,p')) _adHide(p, st);
    }
  } catch {}

  _adScanText(doc, st);
  _updateTabDomAdCount(doc, st);
}

function _adTeardown(frame) {
  try {
    const tid = Number(String((frame && frame.id) || '').replace(/^frame-/, ''));
    const tab = tabs.find(t => t.id === tid);
    if (tab) tab.adblockDomCount = 0;
    const doc = frame.contentDocument;
    if (!doc) return;
    const swSt = doc.getElementById('tc-adblock-sw');
    if (swSt) swSt.remove();
    try {
      doc.querySelectorAll('[data-tc-adhidden="1"]').forEach(el => {
        try { el.style.removeProperty('display'); } catch (e) {}
        try { el.removeAttribute('data-tc-adhidden'); } catch (e) {}
      });
    } catch {}
    const st = doc.getElementById('tc-adblock-style');
    if (!st) return;
    (st.__hidden || []).forEach(h => {
      try { h.el.style.display = h.prev; } catch (e) {}
      try { delete h.el.__tcAdHidden; } catch (e) {}
    });
    st.__hidden = [];
    if (st.__observer) { try { st.__observer.disconnect(); } catch (e) {} }
    st.__observer = null;
    st.remove();
  } catch (e) {}
}

const AD_SKIP_HOST_RE = /(^|\.)(youtube\.com|youtube-nocookie\.com|youtu\.be)$/i;
function _adSkipDoc(doc) {
  try {
    const host = new URL(decodeProxyUrl(doc.location.href)).hostname;
    if (AD_SKIP_HOST_RE.test(host)) return true;
    if (!isAdblockEnabledForHost(host)) return true;
    return false;
  } catch (e) { return false; }
}

function applyAdblock(frame) {
  if (!frame || !adblockEnabled()) return;
  try {
    const doc = frame.contentDocument;
    if (!doc || !doc.body) return;
    if (_adSkipDoc(doc)) { _adTeardown(frame); return; }
    let st = doc.getElementById('tc-adblock-style');
    if (!st) {
      st = doc.createElement('style');
      st.id = 'tc-adblock-style';
      st.__hidden = [];

      st.textContent = AD_CSS_SELECTOR +
        '{display:none!important;visibility:hidden!important;height:0!important;width:0!important;}';
      (doc.head || doc.documentElement).appendChild(st);

      try {
        const MO = (doc.defaultView && doc.defaultView.MutationObserver) ||
          (typeof window !== 'undefined' ? window.MutationObserver : null);
        if (MO) {
          let timer = 0;
          const obs = new MO(() => {
            if (timer) return;
            timer = setTimeout(() => {
              timer = 0;
              try { _adScanDoc(doc, st); } catch (e) {}
            }, 400);
          });
          obs.observe(doc.documentElement || doc, { childList: true, subtree: true, attributes: true, characterData: true });
          st.__observer = obs;
        }
      } catch (e) {}
    }

    _adScanDoc(doc, st);
  } catch (e) {  }
}

function syncAdblockToSW() {
  const msg = { type: 'tc-adblock', enabled: adblockEnabled(), disabledHosts: getAdblockDisabledHosts() };
  if (!navigator.serviceWorker) return;
  navigator.serviceWorker.getRegistrations().then(regs => {
    regs.forEach(r => {
      [r.active, r.waiting, r.installing].forEach(w => {
        if (w) { try { w.postMessage(msg); } catch (e) {} }
      });
    });
  }).catch(() => {});
}

if (navigator.serviceWorker) {
  navigator.serviceWorker.addEventListener('message', (e) => {
    const d = e.data;
    if (!d) return;
    if (d.type === 'tc-history-queued') {
      drainExternalHistory();
      return;
    }
    if (d.type === 'velo-adblock-hit') {
      const hitHost = _normSiteHost(d.pageHost || '');
      let updatedActive = false;
      for (const t of tabs) {
        if (t.isNew) continue;
        const th = t.adblockHost || _getTabSiteHost(t);
        if (hitHost ? (th === hitHost || th.endsWith('.' + hitHost) || hitHost.endsWith('.' + th)) : (t.id === activeTabId)) {
          t.adblockNetCount = (t.adblockNetCount || 0) + 1;
          if (t.id === activeTabId) updatedActive = true;
        }
      }
      if (updatedActive && document.getElementById('site-panel')?.classList.contains('open')) {
        _renderSiteAdblockCount();
      }
      return;
    }
    if (d.msg === 'tcYtDiag' && typeof addLog === 'function') addLog(`[YT診断 sw:${d.build || '?'}] ${d.text}`);

    if (d.msg === 'tcYtFallback') {
      document.querySelectorAll('iframe.browser-frame').forEach(f => {
        try {
          const host = new URL(decodeProxyUrl(f.contentWindow.location.href)).hostname;
          if (/(^|\.)(youtube\.com|youtube-nocookie\.com)$/i.test(host)) f.contentWindow.location.reload();
        } catch {}
      });
    }
  });
}
window.syncAdblockToSW = syncAdblockToSW;

syncAdblockToSW();

function scheduleAdblock(frame) {
  applyAdblock(frame);
  setTimeout(() => applyAdblock(frame), 1500);
  setTimeout(() => applyAdblock(frame), 4000);
}

function _activeSiteHost() {
  const tab = tabs.find(t => t.id === activeTabId);
  const u = tab && !tab.isNew ? (tab.displayUrl || decodeProxyUrl(tab.url)) : '';
  try { return new URL(u).hostname; } catch { return ''; }
}
async function renderCookiePanel() {
  const host = _activeSiteHost();
  const base = host ? TC_COOKIES.baseDomain(host) : '';
  const siteEl = document.getElementById('ck-site');
  const countEl = document.getElementById('ck-count');
  const noteEl = document.getElementById('ck-note');
  const seg = document.getElementById('ck-seg');
  if (!siteEl) return;
  siteEl.textContent = base || '（サイトが開かれていません）';
  seg.style.opacity = base ? '' : '.4';
  seg.style.pointerEvents = base ? '' : 'none';
  const pol = TC_COOKIES.getPolicy();
  const own = base ? pol.sites[base] : null;
  seg.querySelectorAll('button').forEach(b => {
    const m = b.dataset.mode;
    b.classList.toggle('on', m === 'default' ? !own : own === m);
  });
  const eff = base ? (own || pol.default) : pol.default;
  noteEl.textContent = own ? '' : '既定: ' + (pol.default === 'save' ? '保存する' : '保存しない') + '（設定ページで変更）';
  noteEl.title = eff;
  try {
    const map = await TC_COOKIES.listSites();
    countEl.textContent = base ? ('保存中のCookie: ' + (map.get(base) || 0) + '件') : '';
  } catch { countEl.textContent = ''; }
}
function toggleCookiePanel() {
  const panel = document.getElementById('cookie-panel');
  if (!panel) return;
  const willOpen = !panel.classList.contains('open');
  closeAllPanels();
  if (willOpen) {
    panel.classList.add('open');
    _syncMobileScrim();
    renderCookiePanel();
  }
}
async function setCookieModeForSite(mode) {
  const host = _activeSiteHost();
  if (!host) return;
  TC_COOKIES.setSitePolicy(host, mode);

  try { if (TC_ACCOUNT.currentUser()) await TC_ACCOUNT.saveCookies(); } catch {}
  renderCookiePanel();
}
async function deleteCookiesForSite() {
  const host = _activeSiteHost();
  if (!host) return;
  if (!confirm(TC_COOKIES.baseDomain(host) + ' のCookieを削除しますか？\n（このサイトのログインが解除される場合があります）')) return;
  await TC_COOKIES.deleteSite(host);
  try { if (TC_ACCOUNT.currentUser()) await TC_ACCOUNT.saveCookies(); } catch {}
  renderCookiePanel();
  if (typeof addLog === 'function') addLog('Cookieを削除しました: ' + TC_COOKIES.baseDomain(host), 'ok');
}
window.toggleCookiePanel = toggleCookiePanel;
window.setCookieModeForSite = setCookieModeForSite;
window.deleteCookiesForSite = deleteCookiesForSite;

var ADBLOCK_DISABLED_HOSTS_KEY = 'tc_adblock_disabled_hosts';
var SITE_UA_MODES_KEY = 'tc_site_ua_modes';

function _normSiteHost(h) {
  return String(h || '').toLowerCase().replace(/^www\./, '');
}
function getAdblockDisabledHosts() {
  try {
    const arr = JSON.parse(localStorage.getItem(ADBLOCK_DISABLED_HOSTS_KEY || 'tc_adblock_disabled_hosts') || '[]');
    return Array.isArray(arr) ? arr.map(_normSiteHost).filter(Boolean) : [];
  } catch { return []; }
}
function isAdblockEnabledForHost(host) {
  if (!adblockEnabled()) return false;
  const h = _normSiteHost(host);
  if (!h) return true;
  const list = getAdblockDisabledHosts();
  return !list.some(d => h === d || h.endsWith('.' + d));
}
function getSiteUaModes() {
  try {
    const obj = JSON.parse(localStorage.getItem(SITE_UA_MODES_KEY) || '{}');
    return (obj && typeof obj === 'object' && !Array.isArray(obj)) ? obj : {};
  } catch { return {}; }
}
function getSiteUaMode(host) {
  const h = _normSiteHost(host);
  if (!h) return 'auto';
  const modes = getSiteUaModes();
  return modes[h] || 'auto';
}
function syncSiteUaToSW() {
  const msg = { type: 'tc-site-ua', modes: getSiteUaModes() };
  if (!navigator.serviceWorker) return;
  navigator.serviceWorker.getRegistrations().then(regs => {
    regs.forEach(r => {
      [r.active, r.waiting, r.installing].forEach(w => {
        if (w) { try { w.postMessage(msg); } catch (e) {} }
      });
    });
  }).catch(() => {});
}
syncSiteUaToSW();

let _sitePanelPollTimer = null;

function _stopSitePanelPoll() {
  if (_sitePanelPollTimer) {
    clearInterval(_sitePanelPollTimer);
    _sitePanelPollTimer = null;
  }
}

async function queryVeloStatus() {
  if (!navigator.serviceWorker) return { swActive: false };
  try {
    const regs = await navigator.serviceWorker.getRegistrations();
    let worker = null;
    for (const r of regs) {
      if (r.scope && r.scope.includes('/velo-service/')) {
        worker = r.active || r.waiting || r.installing;
        break;
      }
    }
    if (!worker) worker = navigator.serviceWorker.controller;
    if (!worker) return { swActive: false };
    return await new Promise((resolve) => {
      const ch = new MessageChannel();
      const timer = setTimeout(() => resolve({ swActive: true, timeout: true }), 1200);
      ch.port1.onmessage = (ev) => {
        clearTimeout(timer);
        resolve((ev && ev.data) || { swActive: true });
      };
      try {
        worker.postMessage({ type: 'velo-get-status' }, [ch.port2]);
      } catch {
        clearTimeout(timer);
        resolve({ swActive: false });
      }
    });
  } catch {
    return { swActive: false };
  }
}

function _formatBytesShort(bytes) {
  const b = Number(bytes) || 0;
  if (b < 1024) return b + ' B';
  if (b < 1024 * 1024) return (b / 1024).toFixed(b < 10240 ? 1 : 0) + ' KB';
  return (b / (1024 * 1024)).toFixed(1) + ' MB';
}

function _renderSiteAdblockCount() {
  const countEl = document.getElementById('site-adblock-count');
  const subEl = document.getElementById('site-adblock-sub');
  if (!countEl || !subEl) return;
  const activeTab = tabs.find(t => t.id === activeTabId);
  const host = _activeSiteHost();
  if (!host || !activeTab || activeTab.isNew) {
    countEl.textContent = '-';
    subEl.textContent = 'サイト未表示';
    return;
  }
  if (!isAdblockEnabledForHost(host)) {
    countEl.textContent = 'OFF';
    subEl.textContent = 'このサイトで無効';
    return;
  }
  const net = activeTab.adblockNetCount || 0;
  const dom = activeTab.adblockDomCount || 0;
  const total = net + dom;
  countEl.textContent = total + '件';
  subEl.textContent = `通信 ${net} / 要素 ${dom}`;
}

async function _renderSiteVeloStatus() {
  const dot = document.getElementById('site-velo-dot');
  const label = document.getElementById('site-velo-label');
  const pill = document.getElementById('site-velo-transport');
  const cacheVal = document.getElementById('site-velo-cache');
  const cacheSub = document.getElementById('site-velo-cache-sub');
  if (!dot || !label || !pill) return;

  const st = await queryVeloStatus();
  dot.classList.remove('is-mux', 'is-bare', 'is-warn', 'is-off');
  if (!st || !st.swActive) {
    dot.classList.add('is-off');
    label.textContent = 'Velo V1 未起動';
    pill.textContent = '未接続';
    if (cacheVal) cacheVal.textContent = '-';
    if (cacheSub) cacheSub.textContent = 'SW 未登録';
    return;
  }
  const tr = st.transport || {};
  if (tr.muxState === 'open') {
    dot.classList.add('is-mux');
    label.textContent = 'Velo V1 接続中';
    pill.textContent = 'Mux WS';
  } else if (tr.muxState === 'connecting') {
    dot.classList.add('is-warn');
    label.textContent = 'Velo V1 接続準備中';
    pill.textContent = 'Mux 待機';
  } else if ((tr.bareRequests || 0) > 0 || tr.lastTransport === 'bare') {
    dot.classList.add('is-bare');
    label.textContent = 'Velo V1 接続中';
    pill.textContent = 'Bare HTTP';
  } else {
    dot.classList.add('is-bare');
    label.textContent = 'Velo V1 待機中';
    pill.textContent = 'SW 有効';
  }

  const c = st.cache;
  if (cacheVal && cacheSub) {
    if (c) {
      const totalCached = Math.max(c.diskItems || 0, c.ramItems || 0);
      cacheVal.textContent = `${totalCached}件 (${_formatBytesShort(c.ramBytes || 0)})`;
      cacheSub.textContent = `Hit ${c.hits || 0} · Mux ${tr.muxRequests || 0} / Bare ${tr.bareRequests || 0}`;
    } else {
      cacheVal.textContent = '有効';
      cacheSub.textContent = `Mux ${tr.muxRequests || 0} / Bare ${tr.bareRequests || 0}`;
    }
  }
}

function renderSitePanel() {
  const host = _activeSiteHost();
  const hostEl = document.getElementById('site-panel-host');
  const abRow = document.getElementById('site-adblock-row');
  const abSw = document.getElementById('site-adblock-switch');
  const seg = document.getElementById('site-ua-seg');
  const ckBtn = document.getElementById('site-clear-cookie-btn');
  if (hostEl) hostEl.textContent = host || '（サイト未表示）';
  const disabled = !host;
  if (abRow) abRow.disabled = disabled;
  if (ckBtn) ckBtn.disabled = disabled;
  if (abSw) abSw.classList.toggle('on', !disabled && isAdblockEnabledForHost(host));
  const curUa = disabled ? 'auto' : getSiteUaMode(host);
  if (seg) {
    seg.querySelectorAll('button[data-ua]').forEach(b => {
      b.disabled = disabled;
      b.classList.toggle('active', b.dataset.ua === curUa);
    });
  }
  updateZoomUi();
  _renderSiteAdblockCount();
  _renderSiteVeloStatus();
}

function toggleSitePanel() {
  const panel = document.getElementById('site-panel');
  if (!panel) return;
  const willOpen = !panel.classList.contains('open');
  closeAllPanels();
  if (willOpen) {
    panel.classList.add('open');
    _syncMobileScrim();
    renderSitePanel();
    _stopSitePanelPoll();
    _sitePanelPollTimer = setInterval(() => {
      if (!panel.classList.contains('open')) { _stopSitePanelPoll(); return; }
      _renderSiteAdblockCount();
      _renderSiteVeloStatus();
    }, 2000);
  }
}

function toggleSiteAdblock() {
  const host = _normSiteHost(_activeSiteHost());
  if (!host) return;
  let list = getAdblockDisabledHosts();
  if (list.includes(host)) {
    list = list.filter(h => h !== host);
  } else {
    list.push(host);
  }
  try { localStorage.setItem(ADBLOCK_DISABLED_HOSTS_KEY, JSON.stringify(list)); } catch {}
  syncAdblockToSW();
  renderSitePanel();
  reloadTab();
}

function setSiteUaMode(mode) {
  const host = _normSiteHost(_activeSiteHost());
  if (!host) return;
  const modes = getSiteUaModes();
  if (mode === 'desktop' || mode === 'mobile') {
    modes[host] = mode;
  } else {
    delete modes[host];
  }
  try { localStorage.setItem(SITE_UA_MODES_KEY, JSON.stringify(modes)); } catch {}
  syncSiteUaToSW();
  renderSitePanel();
  reloadTab();
}
window.toggleSitePanel = toggleSitePanel;
window.toggleSiteAdblock = toggleSiteAdblock;
window.setSiteUaMode = setSiteUaMode;
