
function renderTabContent(tab) {
  const area = document.getElementById('content-area');
  const div = document.createElement('div');
  div.className = 'tab-content' + (tab.id === activeTabId ? ' active' : '');
  div.dataset.id = tab.id;

  if (tab.isNew || !tab.url) {
    div.innerHTML = buildNewTabHTML(tab.id);
    area.appendChild(div);

    setTimeout(() => initNewTabEngine(tab.id), 0);
  } else {
    const wrapper = document.createElement('div');
    wrapper.className = 'browser-frame-wrap';
    const iframe = document.createElement('iframe');
    iframe.className = 'browser-frame';
    iframe.src = tab.url;
    iframe.id = 'frame-' + tab.id;

    iframe.setAttribute('allow',
      'accelerometer; autoplay; camera; clipboard-read; clipboard-write; encrypted-media; ' +
      'fullscreen; gamepad; gyroscope; microphone; midi; picture-in-picture; ' +
      'pointer-lock; publickey-credentials-get; screen-wake-lock');
    iframe.setAttribute('referrerpolicy', 'same-origin');
    iframe.onload = () => {
      scheduleAdblock(iframe);
      onFrameLoad(tab.id, iframe);
      attachFrameTracker(tab.id, iframe);
      applyTabMuteToFrame(tab);
      attachLinkPrefetcher(iframe);
      if (tab.id === activeTabId && typeof updateTranslateButtonState === 'function') updateTranslateButtonState();

      if (window.DevTools) {
        DevTools.watchFrame(tab.id, iframe);
        if (tab.id === activeTabId) setTimeout(() => DevTools.refresh(), 100);
      }
    };
    wrapper.appendChild(iframe);
    applyZoomToFrame(iframe, tab);

    if (window.DevTools) DevTools.watchFrame(tab.id, iframe);
    div.appendChild(wrapper);
    area.appendChild(div);
  }
}

let _tcProgTimer = null;
let _tcProgSafety = null;
let _tcProgFade = null;
function tcProgressStart() {
  const bar = document.getElementById('tc-progress-bar');
  const reloadBtn = document.getElementById('reload-btn');
  if (reloadBtn) reloadBtn.classList.add('loading');
  if (!bar) return;
  clearTimeout(_tcProgTimer);
  clearTimeout(_tcProgSafety);
  clearTimeout(_tcProgFade);
  bar.style.transition = 'none';
  bar.style.width = '0%';
  bar.style.opacity = '1';
  void bar.offsetWidth;
  bar.style.transition = 'width 0.35s cubic-bezier(0.2, 0, 0, 1), opacity 0.25s ease';
  bar.style.width = '28%';
  _tcProgTimer = setTimeout(() => {
    bar.style.transition = 'width 1.4s cubic-bezier(0.1, 0.7, 0.3, 1), opacity 0.25s ease';
    bar.style.width = '82%';
  }, 240);
  _tcProgSafety = setTimeout(tcProgressDone, 18000);
}
function tcProgressDone() {
  const bar = document.getElementById('tc-progress-bar');
  const reloadBtn = document.getElementById('reload-btn');
  if (reloadBtn) reloadBtn.classList.remove('loading');
  if (!bar) return;
  clearTimeout(_tcProgTimer);
  clearTimeout(_tcProgSafety);
  clearTimeout(_tcProgFade);
  bar.style.transition = 'width 0.18s cubic-bezier(0.2, 0, 0, 1), opacity 0.25s ease';
  bar.style.width = '100%';
  _tcProgFade = setTimeout(() => {
    bar.style.opacity = '0';
    _tcProgFade = setTimeout(() => { bar.style.width = '0%'; }, 260);
  }, 150);
}

function onFrameLoad(tabId, iframe) {
  if (tabId === activeTabId) tcProgressDone();

  try {
    const win = iframe.contentWindow;
    if (win && !win.__tcKeyBridge) {
      win.__tcKeyBridge = true;
      win.addEventListener('keydown', (e) => {
        const mod = e.ctrlKey || e.metaKey;
        if (mod && !e.shiftKey && !e.altKey && e.key && e.key.toLowerCase() === 'f') {
          e.preventDefault();
          tcFindOpen();
        } else if (e.key === 'Escape') {
          const fb = document.getElementById('find-bar');
          if (fb && fb.classList.contains('open')) tcFindClose();
          closeChromeGroupEditor();
          closeTabCtxMenu();
          closeTabGroupPanel();
        }
      }, true);
    }
  } catch {}
  try {

    let src = iframe.src;
    try {
      const cur = iframe.contentWindow.location.href;
      if (cur && cur !== 'about:blank') src = cur;
    } catch {}
    const decoded = decodeProxyUrl(src);
    const tab = tabs.find(t => t.id === tabId);
    if (tab) {
      tab.url = src;
      tab.displayUrl = decoded;
      tab.isNew = false;
      tab.loading = false;

      try {
        const title = iframe.contentDocument?.title;
        if (title) { tab.title = title; }
        else { tab.title = decoded || 'Page'; }
      } catch { tab.title = decoded || 'Page'; }

      try {
        const u = new URL(decoded);
        tab.favicon = 'https://www.google.com/s2/favicons?domain=' + u.hostname + '&sz=32';
        const nextHost = _normSiteHost(u.hostname);
        if (tab.adblockHost && tab.adblockHost !== nextHost) {
          tab.adblockNetCount = 0;
          tab.adblockDomCount = 0;
        }
        tab.adblockHost = nextHost;
      } catch {}
      applyZoomToFrame(iframe, tab);
      saveTabsToStorage();
      renderTabs();
      if (tabId === activeTabId) {
        document.getElementById('address-input').value = decoded || src;
        updateNavButtons();
        renderBookmarkBtn();
        updateZoomUi();
        if (document.getElementById('site-panel')?.classList.contains('open')) renderSitePanel();
      }

      addLog(`ページ読み込み完了: ${(decoded || src).slice(0, 60)}`, 'ok');
      setLogStatus('idle', 'Ready');

      addHistoryEntry({ title: tab.title, url: decoded || src, favicon: tab.favicon || '' });
    }
  } catch(e) {}
}

function decodeProxyUrl(src) {
  if (!src) return '';
  try {
    const pfx = src.indexOf('/velo-service/') >= 0 ? '/velo-service/' : (src.indexOf('/xr1-service/') >= 0 ? '/xr1-service/' : '');
    const idx = pfx ? src.indexOf(pfx) : -1;
    if (idx >= 0) {
      let rest = src.slice(idx + pfx.length).split('#')[0];
      const q = rest.indexOf('?'); if (q >= 0) rest = rest.slice(0, q);
      const slash = rest.indexOf('/'); if (slash >= 0) rest = rest.slice(0, slash);
      if (window.XR1 && window.XR1.codec && window.XR1.codec.base64) {
        try { return window.XR1.codec.base64.decode(rest); } catch (e) {}
      }
      try {
        let b64 = decodeURIComponent(rest).replace(/-/g, '+').replace(/_/g, '/');
        while (b64.length % 4) b64 += '=';
        const bin = atob(b64);
        const bytes = Uint8Array.from(bin, c => c.charCodeAt(0));
        const decoded = new TextDecoder('utf-8').decode(bytes);
        if (/^https?:\/\//i.test(decoded)) return decoded;
      } catch (e) {}
    }
  } catch {}
  return src;
}

function attachFrameTracker(tabId, iframe) {
  if (!iframe) return;

  if (iframe._tcTracker) {
    try { clearInterval(iframe._tcTracker.interval); } catch {}
    try { iframe._tcTracker.observer && iframe._tcTracker.observer.disconnect(); } catch {}
  }
  let lastLoc = '';
  const tracker = { interval: null, observer: null };
  iframe._tcTracker = tracker;

  function sync() {
    let loc = '';
    try { loc = iframe.contentWindow.location.href; } catch {}
    if (!loc || loc === 'about:blank' || loc === lastLoc) return;
    lastLoc = loc;
    syncFrameLocation(tabId, iframe, loc);
  }

  try {
    tracker.observer = new MutationObserver(() => {
      const s = iframe.src;
      if (s && s !== 'about:blank') sync();
    });
    tracker.observer.observe(iframe, { attributes: true, attributeFilter: ['src'] });
  } catch {}

  let _pollTick = 0;
  tracker.interval = setInterval(() => {
    if (!document.body.contains(iframe)) {
      try { clearInterval(tracker.interval); } catch {}
      try { tracker.observer && tracker.observer.disconnect(); } catch {}
      return;
    }
    if (document.hidden) return;
    _pollTick++;
    if (tabId !== activeTabId && (_pollTick % 3) !== 0) return;
    sync();
  }, 1000);
}

function syncFrameLocation(tabId, iframe, loc) {
  try {
    const decoded = decodeProxyUrl(loc);
    const tab = tabs.find(t => t.id === tabId);
    if (!tab) return;

    if (tab.url === loc && tab.displayUrl === decoded) return;
    tab.url = loc;
    tab.displayUrl = decoded;
    tab.isNew = false;
    try {
      const title = iframe.contentDocument?.title;
      if (title) tab.title = title;
      else if (decoded) tab.title = decoded;
    } catch { if (decoded) tab.title = decoded; }
    try {
      const u = new URL(decoded);
      tab.favicon = 'https://www.google.com/s2/favicons?domain=' + u.hostname + '&sz=32';
      const nextHost = _normSiteHost(u.hostname);
      if (tab.adblockHost && tab.adblockHost !== nextHost) {
        tab.adblockNetCount = 0;
        tab.adblockDomCount = 0;
      }
      tab.adblockHost = nextHost;
    } catch {}
    applyZoomToFrame(iframe, tab);
    saveTabsToStorage();
    renderTabs();
    if (tabId === activeTabId) {
      document.getElementById('address-input').value = decoded || loc;
      updateNavButtons();
      renderBookmarkBtn();
      updateZoomUi();
      if (document.getElementById('site-panel')?.classList.contains('open')) renderSitePanel();
    }
    addHistoryEntry({ title: tab.title, url: decoded || loc, favicon: tab.favicon || '' });
  } catch(e) {}
}

function buildNewTabHTML(tabId) {
  const brandName = 'Libreda';
  const brandIcon = '<img src="/icons/icon.svg" alt="Libreda" width="54" height="54" style="display:block;width:100%;height:100%;">';
  return `
  <div class="newtab-page" id="nt-${tabId}">
    <div class="nt-logo">
      <div class="nt-logo-icon">
        ${brandIcon}
      </div>
      <span class="nt-logo-text">${brandName}</span>
    </div>

    <div class="nt-search-wrapper" id="nt-sw-${tabId}">
      <div class="nt-search-input-row">
        <button class="nt-engine-btn" id="nt-eb-${tabId}" onclick="ntToggleEngine(${tabId}, event)">
          <span id="nt-ei-${tabId}"></span>
        </button>
        <form onsubmit="ntSearch(event, ${tabId})" style="width:100%">
          <input type="text" class="nt-search-input" id="nt-si-${tabId}" placeholder="Search or type URL" autocomplete="off">
        </form>
        <button class="nt-search-submit" onclick="ntSearch(event, ${tabId})">
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="11" cy="11" r="8"/><line x1="21" y1="21" x2="16.65" y2="16.65"/></svg>
        </button>
        <div class="nt-engine-menu" id="nt-em-${tabId}">
          <div class="nt-engine-option" id="nt-eo-google-${tabId}" onclick="ntSetEngine('google', ${tabId})">
            ${ENGINE_ICONS.google} Google <div class="nt-engine-dot"></div>
          </div>
          <div class="nt-engine-option" id="nt-eo-bing-${tabId}" onclick="ntSetEngine('bing', ${tabId})">
            ${ENGINE_ICONS.bing} Bing <div class="nt-engine-dot"></div>
          </div>
          <div class="nt-engine-option" id="nt-eo-duckduckgo-${tabId}" onclick="ntSetEngine('duckduckgo', ${tabId})">
            ${ENGINE_ICONS.duckduckgo} DuckDuckGo <div class="nt-engine-dot"></div>
          </div>
          <div class="nt-engine-option" id="nt-eo-yahoo-${tabId}" onclick="ntSetEngine('yahoo', ${tabId})">
            ${ENGINE_ICONS.yahoo} Yahoo! Japan <div class="nt-engine-dot"></div>
          </div>
          <div class="nt-engine-option" id="nt-eo-brave-${tabId}" onclick="ntSetEngine('brave', ${tabId})">
            ${ENGINE_ICONS.brave} Brave <div class="nt-engine-dot"></div>
          </div>
        </div>
      </div>
    </div>

    <div class="nt-shortcuts" data-nt-tab="${tabId}">
      ${buildNtShortcutsHtml(tabId)}
    </div>
  </div>`;
}

const _NT_SC_EDIT_SVG = '<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 20h9"/><path d="M16.5 3.5a2.121 2.121 0 1 1 3 3L7 19l-4 1 1-4L16.5 3.5z"/></svg>';
const _NT_SC_ADD_SVG = '<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><line x1="12" y1="5" x2="12" y2="19"/><line x1="5" y1="12" x2="19" y2="12"/></svg>';

function buildNtShortcutsHtml(tabId) {
  if (!window.LIBREDA_SHORTCUTS) return '';
  const list = LIBREDA_SHORTCUTS.load();
  let html = list.map(sc => {
    const safeUrl = escHtml(sc.url);
    const jsUrl = sc.url.replace(/\\/g, '\\\\').replace(/'/g, "\\'");
    const jsId = String(sc.id).replace(/\\/g, '\\\\').replace(/'/g, "\\'");
    return `<div class="nt-shortcut-wrap">
      <a class="nt-shortcut" href="#" onmouseenter="preconnectUrl('${jsUrl}')" onclick="ntGoTo('${jsUrl}', ${tabId}, event)">
        <div class="nt-shortcut-icon">${LIBREDA_SHORTCUTS.iconHtml(sc)}</div>
        <span class="nt-shortcut-label">${escHtml(sc.name)}</span>
      </a>
      <button type="button" class="nt-shortcut-edit-btn" onclick="openNtShortcutModal('${jsId}', event)" title="ショートカットを編集" aria-label="ショートカットを編集">${_NT_SC_EDIT_SVG}</button>
    </div>`;
  }).join('');
  if (list.length < LIBREDA_SHORTCUTS.MAX_SHORTCUTS) {
    html += `<div class="nt-shortcut-wrap">
      <a class="nt-shortcut" href="#" onclick="openNtShortcutModal(null, event)">
        <div class="nt-shortcut-icon nt-shortcut-icon--new">${_NT_SC_ADD_SVG}</div>
        <span class="nt-shortcut-label">追加</span>
      </a>
    </div>`;
  }
  return html;
}

function refreshAllNtShortcuts() {
  document.querySelectorAll('.nt-shortcuts[data-nt-tab]').forEach(el => {
    const tid = Number(el.dataset.ntTab);
    if (!Number.isNaN(tid)) el.innerHTML = buildNtShortcutsHtml(tid);
  });
}

let _ntEditingScId = null;
function openNtShortcutModal(id, ev) {
  if (ev) { ev.preventDefault(); ev.stopPropagation(); }
  const modal = document.getElementById('nt-shortcut-modal');
  if (!modal || !window.LIBREDA_SHORTCUTS) return;
  const list = LIBREDA_SHORTCUTS.load();
  const target = id ? list.find(s => s.id === id) : null;
  _ntEditingScId = target ? target.id : null;
  document.getElementById('nt-sc-title').textContent = target ? 'ショートカットを編集' : 'ショートカットを追加';
  document.getElementById('nt-sc-name').value = target ? target.name : '';
  document.getElementById('nt-sc-url').value = target ? target.url : '';
  document.getElementById('nt-sc-err').textContent = '';
  document.getElementById('nt-sc-del').style.display = target ? '' : 'none';
  document.getElementById('nt-sc-reset-row').style.display = LIBREDA_SHORTCUTS.isCustomized() ? 'flex' : 'none';
  modal.classList.add('open');
  setTimeout(() => document.getElementById('nt-sc-name')?.focus(), 30);
}

function closeNtShortcutModal(ev) {
  if (ev && ev.target !== ev.currentTarget) return;
  document.getElementById('nt-shortcut-modal')?.classList.remove('open');
}

function saveNtShortcutModal(ev) {
  if (ev) ev.preventDefault();
  if (!window.LIBREDA_SHORTCUTS) return;
  const nameEl = document.getElementById('nt-sc-name');
  const urlEl = document.getElementById('nt-sc-url');
  const errEl = document.getElementById('nt-sc-err');
  const url = LIBREDA_SHORTCUTS.normalizeUrl(urlEl.value);
  if (!url) {
    errEl.textContent = '有効なURLを入力してください（例: https://example.com）';
    urlEl.focus();
    return;
  }
  let name = nameEl.value.trim();
  if (!name) {
    try { name = new URL(url).hostname.replace(/^www\./, ''); } catch { name = url; }
  }
  const list = LIBREDA_SHORTCUTS.load();
  const favicon = LIBREDA_SHORTCUTS.faviconUrl(url);
  if (_ntEditingScId) {
    const idx = list.findIndex(s => s.id === _ntEditingScId);
    if (idx >= 0) list[idx] = { id: _ntEditingScId, name: name.slice(0, 24), url, favicon };
  } else {
    list.push({ id: 'sc-' + Date.now(), name: name.slice(0, 24), url, favicon });
  }
  LIBREDA_SHORTCUTS.save(list);
  refreshAllNtShortcuts();
  closeNtShortcutModal();
}

function deleteNtShortcutModal() {
  if (!_ntEditingScId || !window.LIBREDA_SHORTCUTS) return;
  const list = LIBREDA_SHORTCUTS.load().filter(s => s.id !== _ntEditingScId);
  LIBREDA_SHORTCUTS.save(list);
  refreshAllNtShortcuts();
  closeNtShortcutModal();
}

function resetNtShortcutsModal() {
  if (!window.LIBREDA_SHORTCUTS) return;
  LIBREDA_SHORTCUTS.reset();
  refreshAllNtShortcuts();
  closeNtShortcutModal();
}

window.addEventListener('storage', (ev) => {
  if (ev.key === 'libreda_shortcuts') refreshAllNtShortcuts();
});

function initNewTabEngine(tabId) {
  ntApplyEngine(currentEngine, tabId, false);
}

function ntApplyEngine(e, tabId, save = true) {
  currentEngine = e;
  if (save) {
    localStorage.setItem('searchengine', e);
    if (typeof TC_ACCOUNT !== 'undefined') TC_ACCOUNT.saveEngine(e);
  }
  const icon = document.getElementById('nt-ei-' + tabId);
  const inp  = document.getElementById('nt-si-' + tabId);
  if (icon) icon.innerHTML = ENGINE_ICONS[e] || ENGINE_ICONS.google;
  const ENGINE_LABELS = { duckduckgo: 'DuckDuckGo', google: 'Google', bing: 'Bing' };
  if (inp)  inp.placeholder = `Search ${ENGINE_LABELS[e] || (e.charAt(0).toUpperCase()+e.slice(1))} or type URL`;
  document.querySelectorAll(`[id^="nt-eo-"]`).forEach(el => {
    if (el.id.endsWith('-' + tabId)) el.classList.remove('selected');
  });
  const opt = document.getElementById(`nt-eo-${e}-${tabId}`);
  if (opt) opt.classList.add('selected');
}

function ntToggleEngine(tabId, e) {
  e.stopPropagation();
  document.getElementById('nt-em-' + tabId)?.classList.toggle('open');
}

function ntSetEngine(e, tabId) {
  ntApplyEngine(e, tabId);
  document.getElementById('nt-em-' + tabId)?.classList.remove('open');
}

function ntSearch(e, tabId) {
  e.preventDefault();
  const q = document.getElementById('nt-si-' + tabId)?.value.trim();
  if (!q) return;
  navigateTab(tabId, q);
}

function ntGoTo(url, tabId, e) {
  e.preventDefault();
  navigateTab(tabId, url);
}

function navigateTab(tabId, query) {
  let url = '';
  try {
    const u = new URL(query);
    if (u.protocol !== 'http:' && u.protocol !== 'https:') u.protocol = 'https:';
    url = u.toString();
  } catch {
    url = /^[a-z]+\.[a-z]{2,}$/i.test(query) ? 'https://' + query : ENGINES[currentEngine](query);
  }

  ensureProxyReady()
    .then(async () => {
      const proxyUrl = await buildProxyUrl(url);
      const tab = tabs.find(t => t.id === tabId);
      if (!tab) return;
      const content = document.querySelector(`.tab-content[data-id="${tabId}"]`);
      if (!content) return;

      content.innerHTML = '';
      const wrapper = document.createElement('div');
      wrapper.className = 'browser-frame-wrap';
      const iframe = document.createElement('iframe');
      iframe.className = 'browser-frame';
      iframe.src = proxyUrl;
      iframe.id = 'frame-' + tabId;

      iframe.setAttribute('allow',
        'accelerometer; autoplay; clipboard-read; clipboard-write; encrypted-media; ' +
        'fullscreen; gyroscope; picture-in-picture; ' +
        'publickey-credentials-get; screen-wake-lock');
      iframe.setAttribute('referrerpolicy', 'same-origin');
      iframe.onload = () => {
        scheduleAdblock(iframe);
        onFrameLoad(tabId, iframe);
        attachFrameTracker(tabId, iframe);
        applyTabMuteToFrame(tab);
        attachLinkPrefetcher(iframe);
        if (tabId === activeTabId && typeof updateTranslateButtonState === 'function') updateTranslateButtonState();
        if (window.DevTools) {
          DevTools.watchFrame(tabId, iframe);
          if (tabId === activeTabId) setTimeout(() => DevTools.refresh(), 100);
        }
      };
      wrapper.appendChild(iframe);
      content.appendChild(wrapper);
      if (window.DevTools) DevTools.watchFrame(tabId, iframe);
      tab.url = proxyUrl;
      tab.displayUrl = url;
      tab.isNew = false;
      tab.loading = true;
      tab.title = 'Loading...';
      tab.adblockNetCount = 0;
      tab.adblockDomCount = 0;
      try { tab.adblockHost = _normSiteHost(new URL(url).hostname); } catch { tab.adblockHost = ''; }
      applyZoomToFrame(iframe, tab);
      if (tabId === activeTabId) updateZoomUi();
      document.getElementById('address-input').value = url;
      saveTabsToStorage();
      renderTabs();
      addLog(`ナビゲート: ${url.slice(0, 60)}`, 'info');
      setLogStatus('active', 'Loading...');
      if (tabId === activeTabId) tcProgressStart();
    }).catch(err => console.error(err));
}

const _proxyReady = {};
function ensureProxyReady() {
  const prefix = enginePrefix();
  if (_proxyReady[prefix]) return _proxyReady[prefix];
  const p = (async () => {
    if (prefix === '/velo-service/') {
      try {
        const { BareMuxConnection } = await import('/baremux/index.mjs');
        const conn = new BareMuxConnection('/velo/mux-worker.js?v=17');
        await conn.setTransport('/velo/bare-transport.mjs?v=17', []);
      } catch (e) { console.warn('[go] bare-mux init failed', e); }
    }
    const reg = await navigator.serviceWorker.register(engineSWUrl(), { scope: prefix });
    const hadActive = !!reg.active;
    await _waitForSWActive(reg);
    if (hadActive) await _updateSW(reg);
    if (reg.active && !navigator.serviceWorker.controller) {
      await new Promise(r => setTimeout(r, 120));
    }
    try { syncAdblockToSW(); } catch (e) {}
    try { syncSiteUaToSW(); } catch (e) {}
    return reg;
  })();
  _proxyReady[prefix] = p;
  p.catch(() => { delete _proxyReady[prefix]; });
  return p;
}

async function _updateSW(reg) {
  try {
    await Promise.race([reg.update(), new Promise(r => setTimeout(r, 4000))]);
    const worker = reg.installing || reg.waiting;
    if (!worker) return;
    await new Promise(resolve => {
      const check = () => {
        if (worker.state === 'activated' || worker.state === 'redundant') resolve();
      };
      worker.addEventListener('statechange', check);
      check();
      setTimeout(resolve, 5000);
    });
  } catch (e) {}
}

function _waitForSWActive(reg) {
  return new Promise(resolve => {
    if (!reg) return resolve();
    if (reg.active) return resolve();
    const worker = reg.installing || reg.waiting;
    if (!worker) return resolve();
    if (worker.state === 'activated') return resolve();
    worker.addEventListener('statechange', () => {
      if (worker.state === 'activated') resolve();
    });

    setTimeout(resolve, 3000);
  });
}

function onAddressKey(e) {
  if (e.key === 'Enter' && !e.isComposing) {
    e.preventDefault();
    e.stopPropagation();
    const q = e.target.value.trim();
    if (!q || !activeTabId) return;
    navigateTab(activeTabId, q);
  }
}

function goBack() {
  const iframe = document.getElementById('frame-' + activeTabId);
  if (iframe) try { iframe.contentWindow.history.back(); } catch {}
}
function goForward() {
  const iframe = document.getElementById('frame-' + activeTabId);
  if (iframe) try { iframe.contentWindow.history.forward(); } catch {}
}
function reloadTab() {
  const iframe = document.getElementById('frame-' + activeTabId);
  if (iframe) {
    const tab = tabs.find(t => t.id === activeTabId);
    if (tab) {
      tab.loading = true;
      tab.adblockNetCount = 0;
      tab.adblockDomCount = 0;
      renderTabs();
      if (document.getElementById('site-panel')?.classList.contains('open')) _renderSiteAdblockCount();
    }
    tcProgressStart();
    try { iframe.contentWindow.location.reload(); } catch { iframe.src = iframe.src; }
  }
}

function isEmbedded() {
  try { return window.parent && window.parent !== window; } catch { return true; }
}
function requestCloseBrowser() {

  if (isEmbedded()) {
    try { window.parent.postMessage({ type: 'tc-browser-close' }, location.origin); return true; } catch {}
  }
  return false;
}
function goHome() {
  if (requestCloseBrowser()) return;
  location.href = '../index.html';
}
function updateNavButtons() {
  const tab = tabs.find(t => t.id === activeTabId);
  const backBtn = document.getElementById('back-btn');
  const forwardBtn = document.getElementById('forward-btn');
  if (backBtn) backBtn.disabled = !tab || tab.isNew;
  if (forwardBtn) forwardBtn.disabled = !tab || tab.isNew;
}

function getBookmarks() {
  if (typeof TC_ACCOUNT !== 'undefined' && TC_ACCOUNT.currentUser()) {

    return window._bmCache || [];
  }
  try { return JSON.parse(localStorage.getItem('tc_bookmarks') || '[]'); } catch { return []; }
}
async function _syncBookmarks() {
  if (typeof TC_ACCOUNT !== 'undefined') {
    window._bmCache = await TC_ACCOUNT.getBookmarks();
    window._bmLoaded = true;
  }
}

async function _ensureBookmarksLoaded() {
  if (typeof TC_ACCOUNT === 'undefined') return;
  if (window._bmLoaded) return;
  if (TC_ACCOUNT.currentUser()) {
    try { await _syncBookmarks(); } catch {}
  }
  window._bmLoaded = true;
}
function saveBookmarks(bms) {
  if (typeof TC_ACCOUNT !== 'undefined') {
    window._bmCache = bms;
    TC_ACCOUNT.saveBookmarks(bms);
  } else {
    localStorage.setItem('tc_bookmarks', JSON.stringify(bms));
  }
}

async function addBookmark() {
  const tab = tabs.find(t => t.id === activeTabId);
  if (!tab || tab.isNew) return;
  await _ensureBookmarksLoaded();
  const bms = getBookmarks();
  const url = tab.displayUrl || tab.url || '';
  if (!url) return;
  if (bms.find(b => b.url === url)) {
    renderBookmarkBtn();
    return;
  }
  bms.push({ title: tab.title || url, url, favicon: tab.favicon || '' });
  saveBookmarks(bms);
  renderBookmarkBtn();

  if (document.getElementById('bookmark-panel')?.classList.contains('open')) {
    renderBookmarkList();
  }
}

async function removeBookmark(url) {
  await _ensureBookmarksLoaded();
  const bms = getBookmarks().filter(b => b.url !== url);
  saveBookmarks(bms);
  renderBookmarkList();
  renderBookmarkBtn();
}

function renderBookmarkBtn() {
  const tab = tabs.find(t => t.id === activeTabId);
  if (!tab || tab.isNew) return;
  const bms = getBookmarks();
  const url = tab.displayUrl || tab.url || '';
  const btn = document.getElementById('add-bookmark-btn');
  if (!btn) return;
  const isBookmarked = bms.some(b => b.url === url);
  btn.style.color = isBookmarked ? '#f0c040' : '';
}

async function toggleBookmarkPanel() {
  const panel = document.getElementById('bookmark-panel');
  if (!panel) return;
  const willOpen = !panel.classList.contains('open');
  closeAllPanels();
  if (willOpen) {
    panel.classList.add('open');
    _syncMobileScrim();
    renderBookmarkList();

    if (typeof TC_ACCOUNT !== 'undefined' && !window._bmLoaded && TC_ACCOUNT.currentUser()) {
      await _ensureBookmarksLoaded();
      renderBookmarkList();
    }
  }
}

function _initBookmarkListEvents(list) {
  if (!list || list._tcDelegated) return;
  list._tcDelegated = true;
  list.addEventListener('click', ev => {
    const del = ev.target.closest('.bm-item-del');
    if (del) {
      ev.stopPropagation();
      removeBookmark(del.dataset.url);
      return;
    }
    const item = ev.target.closest('.bm-item');
    if (item && item.dataset.url) openBookmark(item.dataset.url);
  });
}

function renderBookmarkList() {
  const bms = getBookmarks();
  const list = document.getElementById('bookmark-list');
  if (!list) return;
  _initBookmarkListEvents(list);
  const countEl = document.getElementById('bookmark-count');
  if (countEl) countEl.textContent = bms.length;
  if (bms.length === 0) {
    list.innerHTML = '<div class="bm-empty">ブックマークがありません</div>';
    return;
  }
  list.innerHTML = bms.map(b => {
    const { host } = _histUrlParts(b.url);
    const title = b.title || host || b.url;
    return `
    <div class="bm-item" data-url="${escHtml(b.url)}">
      <span class="bm-favicon">
        <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M19 21l-7-5-7 5V5a2 2 0 0 1 2-2h10a2 2 0 0 1 2 2z"/></svg>
        ${b.favicon ? `<img src="${escHtml(b.favicon)}" alt="" loading="lazy" decoding="async" onerror="this.remove()">` : ''}
      </span>
      <div class="bm-item-info">
        <div class="bm-item-title">${escHtml(title)}</div>
        <div class="bm-item-host">${escHtml(host)}</div>
      </div>
      <button class="bm-item-del" data-url="${escHtml(b.url)}" title="このブックマークを削除" aria-label="このブックマークを削除"><svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg></button>
    </div>`;
  }).join('');
}

function openBookmark(url) {
  closeAllPanels();
  if (activeTabId) {
    navigateTab(activeTabId, url);
  } else {
    const id = createTab(null, true);
    setTimeout(() => navigateTab(id, url), 50);
  }
}

const HISTORY_MAX = 500;

function getHistory() {
  if (typeof TC_ACCOUNT !== 'undefined') return window._histCache || [];
  try { return JSON.parse(localStorage.getItem('tc_history') || '[]'); } catch { return []; }
}
async function _syncHistory() {
  if (typeof TC_ACCOUNT !== 'undefined') {
    window._histCache = await TC_ACCOUNT.getHistory();

    if (!TC_ACCOUNT.currentUser()) return;
    try {
      const local = JSON.parse(localStorage.getItem('tc_history') || '[]');
      if (local.length > 0) {
        const merged = [...local, ...(window._histCache || [])];
        const seen = new Set();
        window._histCache = merged
          .filter(h => { const k = h.time + '|' + h.url; if (seen.has(k)) return false; seen.add(k); return true; })
          .sort((a, b) => b.time - a.time)
          .slice(0, HISTORY_MAX);
        localStorage.removeItem('tc_history');
        TC_ACCOUNT.saveHistory(window._histCache);
      }
    } catch {}
  }
}
function saveHistory(hist) {
  if (typeof TC_ACCOUNT !== 'undefined') {
    window._histCache = hist;
    TC_ACCOUNT.saveHistory(hist);
  } else {
    localStorage.setItem('tc_history', JSON.stringify(hist));
  }
}

function addHistoryEntry({ title, url, favicon }) {
  if (!url) return;
  let hist = getHistory();

  const last = hist[0];
  if (last && last.url === url && (Date.now() - last.time) < 5000) {

    if (title && title !== url && last.title !== title) {
      last.title = title;
      if (favicon && !last.favicon) last.favicon = favicon;
      saveHistory(hist);
    }
    return;
  }
  hist.unshift({ title: title || url, url, favicon: favicon || '', time: Date.now() });
  if (hist.length > HISTORY_MAX) hist = hist.slice(0, HISTORY_MAX);
  saveHistory(hist);
}

// 新しいタブで開いたページ（Service Worker が控えた分）を履歴に取り込む
const EXT_HISTORY_CACHE = 'tc-hist-queue';
let _extHistoryJob = Promise.resolve();
function drainExternalHistory() {
  _extHistoryJob = _extHistoryJob.then(_drainExternalHistory).catch(() => {});
  return _extHistoryJob;
}
async function _drainExternalHistory() {
  if (!window.caches) return;
  const cache = await caches.open(EXT_HISTORY_CACHE);
  const keys = await cache.keys();
  if (!keys.length) return;

  // 保存済みの履歴を読み込んでから追加する（読み込み前に保存すると上書きで消える）
  await _syncHistory();
  if (typeof TC_ACCOUNT !== 'undefined' && !Array.isArray(window._histCache)) return;

  const added = [];
  for (const key of keys) {
    const res = await cache.match(key);
    if (!res || !(await cache.delete(key))) continue; // 別の画面が取り込み済み
    try { added.push(await res.json()); } catch {}
  }
  if (!added.length) return;

  const hist = added.concat(getHistory())
    .filter(h => h && h.url)
    .sort((a, b) => b.time - a.time)
    .filter((h, i, list) => !(i > 0 && list[i - 1].url === h.url && list[i - 1].time - h.time < 5000));
  saveHistory(hist.slice(0, HISTORY_MAX));
  if (document.getElementById('history-panel')?.classList.contains('open')) renderHistoryList();
}
document.addEventListener('visibilitychange', () => {
  if (!document.hidden) drainExternalHistory();
});

function clearHistory() {
  if (!confirm('すべての履歴を削除しますか？')) return;
  if (window.caches) caches.delete(EXT_HISTORY_CACHE).catch(() => {});
  window._histCache = [];
  if (typeof TC_ACCOUNT !== 'undefined') {
    TC_ACCOUNT.saveHistory([]);
  } else {
    localStorage.removeItem('tc_history');
  }
  renderHistoryList();
}

function toggleHistoryPanel() {
  const panel = document.getElementById('history-panel');
  if (!panel) return;
  const willOpen = !panel.classList.contains('open');
  closeAllPanels();
  if (willOpen) {
    const hs = document.getElementById('history-search');
    if (hs) hs.value = '';
    panel.classList.add('open');
    _syncMobileScrim();
    renderHistoryList();
  }
}

const HIST_CHUNK = 60;
let _histRender = { items: [], idx: 0, lastLabel: '', counts: {} };
let _histSearchTimer = null;
const _histDayLabelCache = new Map();

function scheduleHistoryRender() {
  clearTimeout(_histSearchTimer);
  _histSearchTimer = setTimeout(() => renderHistoryList(), 120);
}

function _histDayLabel(ts) {
  const d = new Date(ts);
  const key = d.getFullYear() * 10000 + d.getMonth() * 100 + d.getDate();
  const now = new Date();
  const todayKey = now.getFullYear() * 10000 + now.getMonth() * 100 + now.getDate();
  if (key === todayKey) return '今日';
  const y = new Date(now - 86400000);
  if (key === y.getFullYear() * 10000 + y.getMonth() * 100 + y.getDate()) return '昨日';
  let label = _histDayLabelCache.get(key);
  if (!label) {
    label = d.toLocaleDateString('ja-JP', { year: 'numeric', month: 'long', day: 'numeric' });
    _histDayLabelCache.set(key, label);
  }
  return label;
}

const _HIST_GLOBE_SVG = '<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="12" cy="12" r="10"/><line x1="2" y1="12" x2="22" y2="12"/><path d="M12 2a15.3 15.3 0 0 1 4 10 15.3 15.3 0 0 1-4 10 15.3 15.3 0 0 1-4-10 15.3 15.3 0 0 1 4-10z"/></svg>';
const _HIST_DEL_SVG = '<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg>';

function _histItemHtml(h) {
  const { host, path } = _histUrlParts(h.url);
  const title = h.title || host || h.url || '';
  return '<div class="hist-item" data-url="' + escHtml(h.url) + '" title="' + escHtml(title) + '&#10;' + escHtml(h.url) + '">' +
    '<span class="hist-favicon">' + _HIST_GLOBE_SVG +
    (h.favicon ? '<img src="' + escHtml(h.favicon) + '" alt="" loading="lazy" decoding="async" onerror="this.remove()">' : '') +
    '</span><div class="hist-item-info"><div class="hist-item-title">' + escHtml(title) + '</div>' +
    '<div class="hist-item-meta"><span class="hist-item-host">' + escHtml(host) + '</span>' +
    '<span class="hist-item-path">' + escHtml(path) + '</span></div></div>' +
    '<span class="hist-item-time">' + formatTime(h.time) + '</span>' +
    '<button class="hist-item-del" data-time="' + h.time + '" title="この履歴を削除" aria-label="この履歴を削除">' + _HIST_DEL_SVG + '</button></div>';
}

function _appendHistoryChunk(list, count) {
  const st = _histRender;
  const end = Math.min(st.items.length, st.idx + count);
  let html = '';
  for (let i = st.idx; i < end; i++) {
    const h = st.items[i];
    const label = h._label;
    if (label !== st.lastLabel) {
      st.lastLabel = label;
      html += '<div class="hist-group-label">' + escHtml(label) + '<span class="n">' + st.counts[label] + '</span></div>';
    }
    html += _histItemHtml(h);
  }
  st.idx = end;
  if (html) list.insertAdjacentHTML('beforeend', html);
}

function _maybeLoadMoreHistory(list) {
  if (_histRender.idx >= _histRender.items.length) return;
  if (list.scrollTop + list.clientHeight >= list.scrollHeight - 400) {
    _appendHistoryChunk(list, HIST_CHUNK);
  }
}

function renderHistoryList(keepCount) {
  const hist = getHistory();
  const query = (document.getElementById('history-search')?.value || '').trim().toLowerCase();
  const list = document.getElementById('history-list');
  if (!list) return;
  _initHistoryListEvents(list);
  const prevScroll = keepCount ? list.scrollTop : 0;

  const clearBtn = document.getElementById('history-search-clear');
  if (clearBtn) clearBtn.style.display = query ? 'flex' : 'none';

  const filtered = query
    ? hist.filter(h => (h.title || '').toLowerCase().includes(query) || (h.url || '').toLowerCase().includes(query))
    : hist;

  const countEl = document.getElementById('history-count');
  if (countEl) {
    countEl.textContent = filtered.length;
    countEl.title = query ? `検索結果 ${filtered.length}件（全${hist.length}件）` : `全${hist.length}件`;
  }

  if (filtered.length === 0) {
    _histRender = { items: [], idx: 0, lastLabel: '', counts: {} };
    list.innerHTML = '<div class="hist-empty">' +
      (query ? '一致する履歴がありません' : '履歴がありません') + '</div>';
    return;
  }

  const counts = {};
  const items = filtered.map(h => {
    const label = _histDayLabel(h.time);
    counts[label] = (counts[label] || 0) + 1;
    return Object.assign({ _label: label }, h);
  });
  const want = keepCount ? Math.max(HIST_CHUNK, _histRender.idx) : HIST_CHUNK;
  _histRender = { items, idx: 0, lastLabel: '', counts };
  list.innerHTML = '';
  _appendHistoryChunk(list, want);
  if (prevScroll) list.scrollTop = prevScroll;
}

function _histUrlParts(url) {
  try {
    const u = new URL(url);
    const host = u.hostname.replace(/^www\./, '');
    const path = (u.pathname === '/' ? '' : u.pathname) + (u.search || '') + (u.hash || '');
    return { host, path };
  } catch {
    return { host: String(url || ''), path: '' };
  }
}

function _initHistoryListEvents(list) {
  if (!list || list._tcDelegated) return;
  list._tcDelegated = true;
  let _ticking = false;
  list.addEventListener('scroll', () => {
    if (_ticking) return;
    _ticking = true;
    requestAnimationFrame(() => { _ticking = false; _maybeLoadMoreHistory(list); });
  }, { passive: true });
  list.addEventListener('click', ev => {
    const del = ev.target.closest('.hist-item-del');
    if (del) {
      ev.stopPropagation();
      removeHistoryItem(del.dataset.time);
      return;
    }
    const item = ev.target.closest('.hist-item');
    if (item && item.dataset.url) openHistoryItem(item.dataset.url);
  });
}

function clearHistorySearch() {
  const input = document.getElementById('history-search');
  if (input) { input.value = ''; input.focus(); }
  renderHistoryList();
}

function openHistoryItem(url) {
  closeAllPanels();
  if (activeTabId) navigateTab(activeTabId, url);
  else { const id = createTab(null, true); setTimeout(() => navigateTab(id, url), 50); }
}

function removeHistoryItem(time) {
  const hist = getHistory().filter(h => String(h.time) !== String(time));
  saveHistory(hist);
  renderHistoryList(true);
}

function isSameDay(a, b) {
  return a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate();
}
function formatTime(ts) {
  const d = new Date(ts);
  const h = d.getHours();
  const m = d.getMinutes();
  return (h < 10 ? '0' : '') + h + ':' + (m < 10 ? '0' : '') + m;
}

let _lastCookieSave = 0;
let _saveTabsTimer = null;
function _flushTabsToStorage() {
  clearTimeout(_saveTabsTimer);
  _saveTabsTimer = null;
  const data = tabs.map(t => ({ id: t.id, title: t.title, url: t.url, displayUrl: t.displayUrl, favicon: t.favicon, isNew: t.isNew, groupId: t.groupId || 'default', chromeGroupId: t.chromeGroupId || null }));
  try {
    localStorage.setItem('tc_tabs', JSON.stringify(data));
    localStorage.setItem('tc_tabCounter', tabCounter);
    if (activeTabId != null) localStorage.setItem('tc_activeTab', activeTabId);
    if (typeof TC_ACCOUNT !== 'undefined') {
      TC_ACCOUNT.saveTabs(data, tabCounter, activeTabId);

      if (TC_ACCOUNT.currentUser() && Date.now() - _lastCookieSave > 5000) {
        _lastCookieSave = Date.now();
        TC_ACCOUNT.saveCookies();
      }
    }
  } catch {}
}
function saveTabsToStorage(immediate) {
  if (immediate) { _flushTabsToStorage(); return; }
  clearTimeout(_saveTabsTimer);
  _saveTabsTimer = setTimeout(_flushTabsToStorage, 250);
}
window.addEventListener('pagehide', () => { if (_saveTabsTimer) _flushTabsToStorage(); });

let _restoredActiveId = null;
async function loadTabsFromStorage() {
  try {
    let saved = [], counter = 0, activeId = null;
    if (typeof TC_ACCOUNT !== 'undefined') {
      const d = await TC_ACCOUNT.getTabs();
      saved = d.tabs || []; counter = d.counter || 0; activeId = d.activeId;

      await _syncBookmarks();
      await _syncHistory();
    } else {
      saved = JSON.parse(localStorage.getItem('tc_tabs') || '[]');
      counter = parseInt(localStorage.getItem('tc_tabCounter') || '0');
      const a = localStorage.getItem('tc_activeTab'); activeId = a == null ? null : parseInt(a);
    }
    if (!Array.isArray(saved)) saved = [];
    tabCounter = counter;
    _restoredActiveId = activeId;
    for (const t of saved) {
      if (!t || typeof t.id !== 'number') continue;
      tabCounter = Math.max(tabCounter, t.id);
      if (!t.isNew) {

        let display = t.displayUrl;
        if (!display || !/^https?:\/\//i.test(display)) display = decodeProxyUrl(t.url);
        if (/^https?:\/\/[!-~]+$/i.test(display || '')) {
          t.displayUrl = display;
          try { t.url = await buildProxyUrl(display); } catch {}
        } else {

          t.url = null; t.isNew = true; t.displayUrl = '';
        }
      }
      t.groupId = (t.groupId && tabGroups.some(g => g.id === t.groupId)) ? t.groupId : 'default';
      t.chromeGroupId = (t.chromeGroupId && chromeGroups.some(g => g.id === t.chromeGroupId)) ? t.chromeGroupId : null;
      t.muted = false;
      t.audible = false;
      t.lazy = true;
      tabs.push(t);
    }
    renderTabs();
  } catch {}
}

function enginePrefix() {
  return '/velo-service/';
}
function engineSWUrl() {
  return '/velo/sw.js';
}
let _xr1Promise = null;
function _xr1() {
  if (window.XR1) return Promise.resolve(window.XR1);
  if (!_xr1Promise) {
    _xr1Promise = new Promise(resolve => {
      const s = document.createElement('script');
      s.src = '/velo/velo.bundle.js';
      s.onload = () => {
        const uv = window.Ultraviolet || (s.contentWindow && s.contentWindow.Ultraviolet) || null;
        if (uv && uv.codec && uv.codec.base64) {
          window.XR1 = uv;
        }
        try { delete window.Ultraviolet; } catch (e) {}
        resolve(window.XR1 || null);
      };
      s.onerror = () => resolve(null);
      document.head.appendChild(s);
    });
  }
  return _xr1Promise;
}
function _xr1Ready() {
  return _xr1();
}
function encodeForEngine(url) {
  try {
    if (window.XR1 && window.XR1.codec && window.XR1.codec.base64) {
      return window.XR1.codec.base64.encode(url);
    }
  } catch (e) {}
  return encodeURIComponent(btoa(unescape(encodeURIComponent(url))));
}
async function buildProxyUrl(url) {
  let xr1 = null;
  try { xr1 = await _xr1(); } catch (e) { xr1 = null; }
  const bIr = xr1 && xr1.codec && xr1.codec.base64;
  if (bIr && typeof bIr.encode === 'function' && typeof bIr.decode === 'function') {
    const enc = bIr.encode(url);
    if (typeof enc === 'string' && enc && bIr.decode(enc) === url) {
      return '/velo-service/' + enc;
    }
  }
  return '/velo-service/' + encodeForEngine(url);
}

function _syncMobileScrim() {
  const scrim = document.getElementById('mobile-panel-scrim');
  if (!scrim) return;
  const anyOpen = [
    '#bookmark-panel',
    '#history-panel',
    '#more-options-panel',
    '#ext-panel',
    '#cookie-panel',
    '#site-panel',
    '#translate-panel',
  ].some(sel => document.querySelector(sel)?.classList.contains('open')) ||
    (document.getElementById('go-account-menu')?.style.display === 'block');
  scrim.classList.toggle('open', anyOpen);
}

function closeAllPanels() {
  ['#bookmark-panel', '#history-panel', '#more-options-panel', '#ext-panel', '#cookie-panel', '#site-panel', '#translate-panel'].forEach(sel => {
    document.querySelector(sel)?.classList.remove('open');
  });
  _stopSitePanelPoll();
  closeChromeGroupEditor();
  closeTabCtxMenu();
  const acct = document.getElementById('go-account-menu');
  if (acct) acct.style.display = 'none';
  _syncMobileScrim();
}

function openSinglePanel(kind) {
  closeAllPanels();
  if (kind === 'bookmark') {
    toggleBookmarkPanel();
  } else if (kind === 'history') {
    toggleHistoryPanel();
  } else if (kind === 'cookie') {
    toggleCookiePanel();
  } else if (kind === 'account') {
    toggleGoAccountMenu();
  } else if (kind === 'translate') {
    toggleTranslatePanel();
  }
}
window.closeAllPanels = closeAllPanels;
window.openSinglePanel = openSinglePanel;

function toggleExtPanel() {
  const panel = document.getElementById('ext-panel');
  if (!panel) return;
  const willOpen = !panel.classList.contains('open');
  closeAllPanels();
  if (willOpen) {
    panel.classList.add('open');
    positionPanelNearBtn(panel, document.getElementById('ext-btn'), 260);
    _syncMobileScrim();
  }
}
window.addEventListener('resize', () => {
  const panel = document.getElementById('ext-panel');
  if (panel && panel.classList.contains('open')) positionPanelNearBtn(panel, document.getElementById('ext-btn'), 260);
});
window.toggleExtPanel = toggleExtPanel;

function toggleMoreOptions() {
  const panel = document.getElementById('more-options-panel');
  if (!panel) return;
  const willOpen = !panel.classList.contains('open');
  closeAllPanels();
  if (willOpen) {
    panel.classList.add('open');
    if (typeof updateTabSleepUi === 'function') updateTabSleepUi();
    _syncMobileScrim();
  }
}
function escHtml(s) {
  return String(s).replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;');
}

function _escHtml(text) {
  const d = document.createElement('div');
  d.textContent = String(text);
  return d.innerHTML;
}

function hideUI() {
  document.body.classList.add('ui-hidden');
  document.getElementById('show-ui-btn').classList.add('visible');
}
function showUI() {
  document.body.classList.remove('ui-hidden');
  document.getElementById('show-ui-btn').classList.remove('visible');
}

function toggleFullscreen() {
  if (!document.fullscreenElement) {
    document.documentElement.requestFullscreen().catch(() => {});
  } else {
    document.exitFullscreen().catch(() => {});
  }
}
