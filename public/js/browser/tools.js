
let _tcFindMarks = [];
let _tcFindIdx = -1;

function _tcFindDoc() {
  const f = document.getElementById('frame-' + activeTabId);
  try { return f && f.contentDocument && f.contentDocument.body ? f.contentDocument : null; } catch { return null; }
}

function _tcFindClearMarks(doc) {
  const d = doc || _tcFindDoc();
  _tcFindMarks = [];
  _tcFindIdx = -1;
  if (!d) return;
  try {
    const marks = d.querySelectorAll('mark.tc-find-hl');
    marks.forEach(m => {
      const parent = m.parentNode;
      if (!parent) return;
      parent.replaceChild(d.createTextNode(m.textContent || ''), m);
      parent.normalize();
    });
  } catch {}
}

function _tcFindUpdateCount() {
  const el = document.getElementById('find-count');
  if (!el) return;
  el.textContent = _tcFindMarks.length ? `${_tcFindIdx + 1}/${_tcFindMarks.length}` : '0/0';
}

function _tcFindFocusMark(idx) {
  if (!_tcFindMarks.length) { _tcFindUpdateCount(); return; }
  _tcFindMarks.forEach(m => m.classList.remove('tc-find-active'));
  _tcFindIdx = ((idx % _tcFindMarks.length) + _tcFindMarks.length) % _tcFindMarks.length;
  const target = _tcFindMarks[_tcFindIdx];
  if (target) {
    target.classList.add('tc-find-active');
    try { target.scrollIntoView({ block: 'center', behavior: 'smooth' }); } catch {}
  }
  _tcFindUpdateCount();
}

function tcFindOpen() {
  const bar = document.getElementById('find-bar');
  const input = document.getElementById('find-input');
  if (!bar || !input) return;
  bar.classList.add('open');
  input.focus();
  input.select();
  if (input.value) tcFindRun(input.value);
}

function tcFindClose() {
  const bar = document.getElementById('find-bar');
  if (bar) bar.classList.remove('open');
  _tcFindClearMarks();
  _tcFindUpdateCount();
}

function tcFindRun(query) {
  const doc = _tcFindDoc();
  _tcFindClearMarks(doc);
  const q = String(query || '');
  if (!doc || !q) { _tcFindUpdateCount(); return; }
  try {
    if (!doc.getElementById('tc-find-style')) {
      const st = doc.createElement('style');
      st.id = 'tc-find-style';
      st.textContent = 'mark.tc-find-hl{background:#fdd663;color:#111;border-radius:2px;padding:0 1px;}mark.tc-find-hl.tc-find-active{background:#f28b22;color:#fff;box-shadow:0 0 0 2px rgba(242,139,34,.45);}';
      (doc.head || doc.documentElement).appendChild(st);
    }
    const skipTags = new Set(['SCRIPT', 'STYLE', 'NOSCRIPT', 'TEXTAREA', 'INPUT', 'SELECT', 'SVG', 'MARK']);
    const walker = doc.createTreeWalker(doc.body, NodeFilter.SHOW_TEXT);
    const qLower = q.toLowerCase();
    const nodes = [];
    let n;
    while ((n = walker.nextNode())) {
      const p = n.parentElement;
      if (!p || skipTags.has(p.tagName)) continue;
      if (n.nodeValue && n.nodeValue.toLowerCase().includes(qLower)) nodes.push(n);
    }
    const MAX_MATCHES = 400;
    for (const textNode of nodes) {
      if (_tcFindMarks.length >= MAX_MATCHES) break;
      const val = textNode.nodeValue;
      const lower = val.toLowerCase();
      let pos = 0;
      const frag = doc.createDocumentFragment();
      while (pos < val.length && _tcFindMarks.length < MAX_MATCHES) {
        const hit = lower.indexOf(qLower, pos);
        if (hit === -1) break;
        if (hit > pos) frag.appendChild(doc.createTextNode(val.slice(pos, hit)));
        const mark = doc.createElement('mark');
        mark.className = 'tc-find-hl';
        mark.textContent = val.slice(hit, hit + q.length);
        frag.appendChild(mark);
        _tcFindMarks.push(mark);
        pos = hit + q.length;
      }
      if (pos < val.length) frag.appendChild(doc.createTextNode(val.slice(pos)));
      if (textNode.parentNode) textNode.parentNode.replaceChild(frag, textNode);
    }
    if (_tcFindMarks.length) _tcFindFocusMark(0);
    else _tcFindUpdateCount();
  } catch {}
}

function tcFindStep(delta) {
  if (!_tcFindMarks.length) return;
  _tcFindFocusMark(_tcFindIdx + delta);
}

function tcFindKey(e) {
  if (e.key === 'Enter') {
    e.preventDefault();
    tcFindStep(e.shiftKey ? -1 : 1);
  } else if (e.key === 'Escape') {
    e.preventDefault();
    tcFindClose();
  }
}

window.tcFindOpen = tcFindOpen;
window.tcFindClose = tcFindClose;
window.tcFindRun = tcFindRun;
window.tcFindStep = tcFindStep;
window.tcFindKey = tcFindKey;

document.addEventListener('keydown', (e) => {
  const mod = e.ctrlKey || e.metaKey;
  if (mod && !e.shiftKey && !e.altKey && e.key.toLowerCase() === 'f') {
    e.preventDefault();
    tcFindOpen();
  } else if (e.key === 'Escape') {
    const fb = document.getElementById('find-bar');
    if (fb && fb.classList.contains('open')) tcFindClose();
    closeChromeGroupEditor();
    closeTabCtxMenu();
    closeTabGroupPanel();
  }
});

document.addEventListener('pointerenter', (e) => {
  const card = e.target && e.target.closest && e.target.closest('.nt-shortcut');
  if (!card) return;
  const oc = card.getAttribute('onclick') || '';
  const m = /https?:\/\/[^'")\s]+/i.exec(oc);
  if (m) preconnectUrl(m[0]);
}, true);

const TAB_SLEEP_KEY = 'libreda_tab_sleep_min';
let tabSleepMinutes = (() => {
  try {
    const raw = localStorage.getItem(TAB_SLEEP_KEY);
    if (raw === null) return 15;
    const n = parseInt(raw, 10);
    return [0, 5, 15, 30].includes(n) ? n : 15;
  } catch { return 15; }
})();

function updateTabSleepUi() {
  const seg = document.getElementById('tab-sleep-seg');
  if (seg) {
    seg.querySelectorAll('button[data-min]').forEach(btn => {
      btn.classList.toggle('on', parseInt(btn.dataset.min, 10) === tabSleepMinutes);
    });
  }
  const badge = document.getElementById('ext-sleep-count');
  if (badge) {
    const cnt = tabs.filter(t => t.sleeping).length;
    badge.textContent = cnt > 0 ? `${cnt}件休止中` : '休止なし';
  }
}

function setTabSleepMinutes(min) {
  tabSleepMinutes = [0, 5, 15, 30].includes(min) ? min : 15;
  try { localStorage.setItem(TAB_SLEEP_KEY, String(tabSleepMinutes)); } catch {}
  updateTabSleepUi();
  if (typeof showToast === 'function') {
    showToast(tabSleepMinutes === 0 ? 'タブ自動スリープをOFFにしました' : `非アクティブタブを ${tabSleepMinutes}分後に自動スリープします`);
  }
}

function sleepTab(tab) {
  if (!tab || tab.id === activeTabId || tab.id === splitTabId || tab.isNew || tab.sleeping || tab.lazy || tab.audible) return false;
  document.querySelectorAll(`.tab-content[data-id="${tab.id}"]`).forEach(content => {
    const iframe = content.querySelector('iframe');
    if (iframe) {
      try { iframe.src = 'about:blank'; } catch {}
    }
    content.remove();
  });
  tab.sleeping = true;
  tab.loading = false;
  return true;
}

function sleepInactiveTabsNow() {
  let count = 0;
  tabs.forEach(t => {
    if (sleepTab(t)) count++;
  });
  renderTabs();
  updateTabSleepUi();
  if (typeof showToast === 'function') {
    showToast(count > 0 ? `${count}件のタブをスリープしてメモリを解放しました` : 'スリープ可能な非アクティブタブはありません');
  }
  return count;
}

function checkAutoSleepTabs() {
  if (!tabSleepMinutes || tabSleepMinutes <= 0) return;
  const threshold = tabSleepMinutes * 60 * 1000;
  const now = Date.now();
  let changed = false;
  tabs.forEach(t => {
    if (t.id === activeTabId || t.isNew || t.sleeping || t.lazy || t.audible) return;
    const last = t.lastActiveAt || now;
    if (now - last >= threshold) {
      if (sleepTab(t)) changed = true;
    }
  });
  if (changed) {
    renderTabs();
    updateTabSleepUi();
  }
}
setInterval(checkAutoSleepTabs, 30000);
window.setTabSleepMinutes = setTabSleepMinutes;
window.sleepInactiveTabsNow = sleepInactiveTabsNow;
window.sleepTab = sleepTab;
window.updateTabSleepUi = updateTabSleepUi;

const TRANSLATE_LANG_KEY = 'libreda_translate_lang';
const SUPPORTED_TRANSLATE_LANGS = ['ja', 'en', 'zh-CN', 'zh-TW', 'ko', 'es', 'fr', 'de', 'pt', 'ru', 'it', 'ar', 'hi', 'th', 'vi', 'id'];

function detectDefaultTranslateLang() {
  try {
    const saved = localStorage.getItem(TRANSLATE_LANG_KEY);
    if (saved && SUPPORTED_TRANSLATE_LANGS.includes(saved)) return saved;
  } catch {}
  const nav = String(navigator.language || 'ja');
  if (/^zh-(tw|hk|mo)/i.test(nav)) return 'zh-TW';
  if (/^zh/i.test(nav)) return 'zh-CN';
  const base = nav.split('-')[0].toLowerCase();
  if (SUPPORTED_TRANSLATE_LANGS.includes(base)) return base;
  return 'ja';
}

let translateTargetLang = detectDefaultTranslateLang();
let _translateInFlight = false;

function positionPanelNearBtn(panel, btn, fallbackWidth) {
  if (!panel || !btn) return;
  const r = btn.getBoundingClientRect();
  const w = panel.offsetWidth || fallbackWidth || 296;
  let left = r.left + r.width / 2 - w / 2;
  left = Math.max(8, Math.min(left, window.innerWidth - w - 8));
  panel.style.left = left + 'px';
  const h = panel.offsetHeight || 220;
  if (r.bottom + 4 + h + 8 <= window.innerHeight) {
    panel.style.top = (r.bottom + 4) + 'px';
    panel.style.bottom = 'auto';
  } else {
    panel.style.top = 'auto';
    panel.style.bottom = (window.innerHeight - r.top + 4) + 'px';
  }
}

function getActiveProxiedIframe() {
  if (!activeTabId) return null;
  const tab = tabs.find(t => t.id === activeTabId);
  if (!tab || tab.isNew || tab.sleeping) return null;
  return document.getElementById('frame-' + activeTabId);
}

function updateTranslateButtonState() {
  const btn = document.getElementById('translate-btn');
  const restoreBtn = document.getElementById('tr-restore-btn');
  const statusEl = document.getElementById('translate-status');
  const iframe = getActiveProxiedIframe();
  const translatedLang = iframe && iframe.__libredaTranslatedLang;
  if (btn) btn.classList.toggle('is-translated', !!translatedLang);
  if (restoreBtn) restoreBtn.disabled = !translatedLang || _translateInFlight;
  if (statusEl && !_translateInFlight) {
    statusEl.textContent = translatedLang ? `翻訳済み（${translatedLang}）` : '原文を表示中';
  }
}

function toggleTranslatePanel() {
  const panel = document.getElementById('translate-panel');
  if (!panel) return;
  const willOpen = !panel.classList.contains('open');
  closeAllPanels();
  if (willOpen) {
    const sel = document.getElementById('translate-target-lang');
    if (sel) sel.value = translateTargetLang;
    updateTranslateButtonState();
    panel.classList.add('open');
    positionPanelNearBtn(panel, document.getElementById('translate-btn') || document.getElementById('more-options-btn'), 296);
    _syncMobileScrim();
  }
}

function onTranslateLangChange(lang) {
  if (SUPPORTED_TRANSLATE_LANGS.includes(lang)) {
    translateTargetLang = lang;
    try { localStorage.setItem(TRANSLATE_LANG_KEY, lang); } catch {}
  }
}

const TRANSLATE_SKIP_TAGS = new Set(['SCRIPT', 'STYLE', 'NOSCRIPT', 'TEXTAREA', 'INPUT', 'CODE', 'PRE', 'SVG', 'MATH', 'OPTION']);
const TRANSLATE_MAX_NODES = 3000;

function isTranslatableTextNode(node) {
  // Shadow DOM 直下の文字には parentElement が無いので、ホスト要素を親として扱う
  const parent = node.parentElement || node.parentNode?.host;
  if (!parent || TRANSLATE_SKIP_TAGS.has(parent.tagName)) return false;
  // html / body に付いたページ全体の翻訳拒否は、翻訳ボタンを押した以上は無視する
  const noTr = parent.closest('[translate="no"], .notranslate');
  if (noTr && noTr !== noTr.ownerDocument.documentElement && noTr !== noTr.ownerDocument.body) return false;
  const trimmed = (node.nodeValue || '').trim();
  if (trimmed.length < 2) return false;
  return !/^[\d\s.,:;!?/\\|@#$%^&*()_+\-=[\]{}<>~`"'・…]+$/.test(trimmed);
}

// 0: 画面内 / 1: 画面外 / 2: 非表示
function translateNodeRank(node) {
  const el = node.parentElement || node.parentNode.host;
  const r = el.getBoundingClientRect();
  if (!r.width && !r.height) return 2;
  const h = el.ownerDocument.defaultView?.innerHeight || 0;
  return r.bottom > 0 && r.top < h ? 0 : 1;
}

function collectTranslatableNodes(doc) {
  const found = [];
  // Shadow DOM とページ内の枠は TreeWalker が素通りするので、たどり直す
  const walk = (root) => {
    if (!root) return;
    if (root.shadowRoot) walk(root.shadowRoot);
    const walker = (root.ownerDocument || root).createTreeWalker(root, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT);
    let n;
    while ((n = walker.nextNode())) {
      if (n.nodeType === Node.TEXT_NODE) {
        if (isTranslatableTextNode(n)) found.push(n);
        continue;
      }
      if (n.shadowRoot) walk(n.shadowRoot);
      if (n.tagName === 'IFRAME' || n.tagName === 'FRAME') {
        try { walk(n.contentDocument?.body); } catch {}
      }
    }
  };
  walk(doc?.body);
  // 見えている文字から先に翻訳する(隠れたメニューで上限を使い切らないように)
  return found
    .map(node => [translateNodeRank(node), node])
    .sort((x, y) => x[0] - y[0])
    .slice(0, TRANSLATE_MAX_NODES)
    .map(x => x[1]);
}

async function translateCurrentPage() {
  if (_translateInFlight) return;
  const iframe = getActiveProxiedIframe();
  const statusEl = document.getElementById('translate-status');
  const runBtn = document.getElementById('tr-run-btn');
  const restoreBtn = document.getElementById('tr-restore-btn');
  if (!iframe) {
    if (statusEl) statusEl.textContent = '翻訳できるページが開かれていません';
    return;
  }
  let doc;
  try { doc = iframe.contentDocument; } catch { doc = null; }
  if (!doc || !doc.body) {
    if (statusEl) statusEl.textContent = 'ページ読み込み完了後に実行してください';
    return;
  }

  if (iframe.__libredaOrigText instanceof Map && iframe.__libredaOrigText.size > 0) {
    for (const [node, orig] of iframe.__libredaOrigText.entries()) {
      try { if (node && node.parentNode) node.nodeValue = orig; } catch {}
    }
    iframe.__libredaOrigText.clear();
  }

  const nodes = collectTranslatableNodes(doc);
  if (!nodes.length) {
    if (statusEl) statusEl.textContent = '翻訳対象のテキストが見つかりませんでした';
    return;
  }

  _translateInFlight = true;
  if (runBtn) runBtn.disabled = true;
  if (restoreBtn) restoreBtn.disabled = true;

  const origMap = new Map();
  iframe.__libredaOrigText = origMap;
  const target = translateTargetLang;

  const batches = [];
  let cur = [];
  let curLen = 0;
  for (const node of nodes) {
    const raw = node.nodeValue || '';
    const trimmed = raw.trim();
    if (cur.length >= 60 || (cur.length > 0 && curLen + trimmed.length > 5000)) {
      batches.push(cur);
      cur = [];
      curLen = 0;
    }
    cur.push({ node, raw, trimmed });
    curLen += trimmed.length;
  }
  if (cur.length) batches.push(cur);

  let doneCount = 0;
  let failed = false;
  try {
    for (const batch of batches) {
      if (statusEl) statusEl.textContent = `翻訳中… ${doneCount}/${nodes.length}`;
      const res = await fetch('/api/translate', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ texts: batch.map(b => b.trimmed), target }),
      });
      if (!res.ok) throw new Error('HTTP ' + res.status);
      const data = await res.json();
      const translated = Array.isArray(data.translations) ? data.translations : [];
      for (let i = 0; i < batch.length; i++) {
        const item = batch[i];
        const tr = translated[i];
        if (typeof tr === 'string' && tr.length) {
          origMap.set(item.node, item.raw);
          const lead = (/^\s*/.exec(item.raw) || [''])[0];
          const trail = (/\s*$/.exec(item.raw) || [''])[0];
          try { item.node.nodeValue = lead + tr + trail; } catch {}
        }
      }
      doneCount += batch.length;
    }
    iframe.__libredaTranslatedLang = target;
  } catch (e) {
    failed = true;
    console.warn('translate failed:', e);
    // 途中まで訳せた分は「原文に戻す」で戻せるようにする
    iframe.__libredaTranslatedLang = origMap.size ? target : null;
  } finally {
    _translateInFlight = false;
    if (runBtn) runBtn.disabled = false;
    updateTranslateButtonState();
    // updateTranslateButtonState が表示を書き換えるので、結果はその後に出す
    if (statusEl) statusEl.textContent = failed
      ? `翻訳に失敗しました（${doneCount}/${nodes.length}箇所で停止）`
      : `翻訳完了（${doneCount}箇所 → ${target}）`;
  }
}

function restoreCurrentPageTranslation() {
  const iframe = getActiveProxiedIframe();
  if (!iframe) return;
  if (iframe.__libredaOrigText instanceof Map) {
    for (const [node, orig] of iframe.__libredaOrigText.entries()) {
      try { if (node && node.parentNode) node.nodeValue = orig; } catch {}
    }
    iframe.__libredaOrigText.clear();
  }
  iframe.__libredaTranslatedLang = null;
  updateTranslateButtonState();
}

window.toggleTranslatePanel = toggleTranslatePanel;
window.onTranslateLangChange = onTranslateLangChange;
window.translateCurrentPage = translateCurrentPage;
window.restoreCurrentPageTranslation = restoreCurrentPageTranslation;
window.updateTranslateButtonState = updateTranslateButtonState;

function resolveFrameRealUrl(iframe, tab) {
  if (iframe) {
    try {
      const win = iframe.contentWindow;
      const uvLoc = win && (win.__uv$location || (win.__uv && win.__uv.location));
      if (uvLoc && uvLoc.href && /^https?:\/\//i.test(uvLoc.href)) return uvLoc.href;
    } catch {}
    try {
      const cur = iframe.contentWindow && iframe.contentWindow.location && iframe.contentWindow.location.href;
      if (cur && cur !== 'about:blank') {
        const dec = decodeProxyUrl(cur);
        if (/^https?:\/\//i.test(dec)) return dec;
      }
    } catch {}
  }
  if (tab && tab.displayUrl && /^https?:\/\//i.test(tab.displayUrl)) return tab.displayUrl;
  if (tab && tab.url) {
    const dec = decodeProxyUrl(tab.url);
    if (/^https?:\/\//i.test(dec)) return dec;
  }
  if (iframe && iframe.src) {
    const dec = decodeProxyUrl(iframe.src);
    if (/^https?:\/\//i.test(dec)) return dec;
  }
  return '';
}

(function initSiteNotificationBridge() {
  function focusTabByUrl(url) {
    if (!url || !Array.isArray(tabs)) return;
    let targetHost = '';
    try { targetHost = new URL(url).hostname; } catch (e) {}
    const match = tabs.find(t => !t.isNew && t.url && (t.url === url || (targetHost && t.url.indexOf(targetHost) !== -1)));
    if (match && typeof switchTab === 'function') {
      if (match.groupId && typeof activeGroupId !== 'undefined' && match.groupId !== activeGroupId && typeof switchGroup === 'function') {
        switchGroup(match.groupId);
      }
      switchTab(match.id);
    }
  }

  window.addEventListener('message', (ev) => {
    if (ev.origin !== location.origin || !ev.data || typeof ev.data !== 'object') return;
    if (ev.data.type === 'tc-site-notification') {
      const title = String(ev.data.title || '').trim();
      const body = String(ev.data.body || '').trim();
      if (!ev.data.osShown && (title || body) && typeof showToast === 'function') {
        const msg = body ? `${title}: ${body}` : title;
        showToast(msg.slice(0, 90));
      }
    }
  });

  if (navigator.serviceWorker && typeof navigator.serviceWorker.addEventListener === 'function') {
    navigator.serviceWorker.addEventListener('message', (ev) => {
      if (!ev.data || typeof ev.data !== 'object') return;
      if (ev.data.type === 'tc-notification-click' && ev.data.url) {
        focusTabByUrl(ev.data.url);
      }
    });
  }
})();

(function initXr1Prewarm() {
  const _warmedOrigins = new Map();
  let _xr1SwReg = null;
  async function postToXr1Sw(msg) {
    try {
      if (!navigator.serviceWorker) return;
      if (!_xr1SwReg || !_xr1SwReg.active) {
        _xr1SwReg = await navigator.serviceWorker.getRegistration('/velo-service/');
      }
      const sw = (_xr1SwReg && (_xr1SwReg.active || _xr1SwReg.waiting || _xr1SwReg.installing)) || navigator.serviceWorker.controller;
      if (sw && typeof sw.postMessage === 'function') sw.postMessage(msg);
    } catch {}
  }
  function warmMux() {
    postToXr1Sw({ type: 'xr1-warm-mux' });
  }
  function prewarmOrigin(rawUrl) {
    let u;
    try { u = new URL(rawUrl); } catch { return; }
    if (u.protocol !== 'https:' && u.protocol !== 'http:') return;
    const now = Date.now();
    if (now - (_warmedOrigins.get(u.origin) || 0) < 20000) return;
    _warmedOrigins.set(u.origin, now);
    warmMux();
    try { fetch('/api/prewarm?url=' + encodeURIComponent(u.origin + '/'), { keepalive: true }).catch(() => {}); } catch {}
  }
  async function prefetchProxyPage(rawUrl) {
    if (!/^https?:\/\//i.test(rawUrl)) return;
    prewarmOrigin(rawUrl);
    try {
      if (typeof buildProxyUrl !== 'function') return;
      const pUrl = await buildProxyUrl(rawUrl);
      if (pUrl && pUrl.indexOf('/velo-service/') !== -1) {
        await postToXr1Sw({ type: 'velo-prefetch-nav', url: location.origin + pUrl });
      }
    } catch {}
  }
  function extractUrlFromEl(el) {
    if (!el) return '';
    if (el.dataset && el.dataset.url && /^https?:\/\//i.test(el.dataset.url)) return el.dataset.url;
    const oc = el.getAttribute && el.getAttribute('onclick');
    if (oc) {
      const m = /https?:\/\/[^'"\s)]+/i.exec(oc);
      if (m) return m[0];
    }
    return '';
  }

  setTimeout(warmMux, 200);

  let _addrTimer = null;
  document.addEventListener('input', (ev) => {
    if (!ev.target || ev.target.id !== 'address-input') return;
    clearTimeout(_addrTimer);
    const val = String(ev.target.value || '').trim();
    if (!val || /\s/.test(val)) return;
    _addrTimer = setTimeout(() => {
      if (/^https?:\/\/[a-z0-9.-]+\.[a-z]{2,}/i.test(val)) {
        prewarmOrigin(val);
      } else if (/^[a-z0-9.-]+\.[a-z]{2,}(?:\/.*)?$/i.test(val)) {
        prewarmOrigin('https://' + val);
      }
    }, 180);
  }, { passive: true });

  document.addEventListener('pointerenter', (ev) => {
    const t = ev.target && ev.target.closest ? ev.target.closest('.nt-shortcut,.bm-item,.hist-item') : null;
    if (!t) return;
    const u = extractUrlFromEl(t);
    if (u) prewarmOrigin(u);
  }, { passive: true, capture: true });

  document.addEventListener('pointerdown', (ev) => {
    if (ev.button !== 0) return;
    const t = ev.target && ev.target.closest ? ev.target.closest('.nt-shortcut,.bm-item,.hist-item') : null;
    if (!t) return;
    const u = extractUrlFromEl(t);
    if (u) prefetchProxyPage(u);
  }, { passive: true, capture: true });
})();

// ---- 画面分割 (左: 選択中のタブ / 右: splitTabId) ----
let splitTabId = null;
let _splitMainId = null;

function toggleSplitView() {
  if (splitTabId != null) splitTabId = null;
  else {
    const other = getGroupTabs(activeGroupId).find(t => t.id !== activeTabId);
    splitTabId = other ? other.id : createTab(null, false);
  }
  applySplit();
}

function applySplit() {
  if (splitTabId != null) {
    // 右側のタブが選ばれたら左右を入れ替える
    if (activeTabId === splitTabId) splitTabId = _splitMainId;
    if (splitTabId === activeTabId || !getGroupTabs(activeGroupId).some(t => t.id === splitTabId)) splitTabId = null;
  }
  _splitMainId = activeTabId;
  const tab = tabs.find(t => t.id === splitTabId);
  if (tab) ensureTabLoaded(tab);
  const area = document.getElementById('content-area');
  area.classList.toggle('split', !!tab);
  area.querySelectorAll(':scope > .tab-content').forEach(c =>
    c.classList.toggle('split-right', !!tab && Number(c.dataset.id) === splitTabId));
  renderSplitBar(tab);
}

function renderSplitBar(tab) {
  let bar = document.getElementById('split-bar');
  if (!tab) { if (bar) bar.remove(); return; }
  if (!bar) {
    bar = document.createElement('div');
    bar.id = 'split-bar';
    bar.innerHTML = '<select aria-label="右側のタブ"></select><button type="button" title="左右を入れ替え">⇄</button><button type="button" title="分割を閉じる">✕</button>';
    const sel = bar.querySelector('select');
    const [swap, close] = bar.querySelectorAll('button');
    sel.onchange = () => { splitTabId = Number(sel.value); applySplit(); };
    swap.onclick = () => setActiveTab(splitTabId);
    close.onclick = toggleSplitView;
    document.getElementById('content-area').appendChild(bar);
  }
  const options = getGroupTabs(activeGroupId).filter(t => t.id !== activeTabId)
    .map(t => new Option(t.title || 'New Tab', t.id, false, t.id === splitTabId));
  bar.querySelector('select').replaceChildren(...options);
}

document.addEventListener('DOMContentLoaded', () => {
  // 切り替えバー自身の更新には反応しない (無限ループ防止)
  new MutationObserver(records => {
    if (records.some(r => !r.target.closest('#split-bar'))) applySplit();
  }).observe(document.getElementById('content-area'),
    { subtree: true, childList: true, attributes: true, attributeFilter: ['class'] });
});
