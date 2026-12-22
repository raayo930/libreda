let tabs = [];
let activeTabId = null;
let tabCounter = 0;
let _dragTabId = null;

const TG_STORAGE_KEY = 'libreda_tab_groups';
const TG_ACTIVE_KEY = 'libreda_active_group';
const CG_STORAGE_KEY = 'libreda_chrome_groups';
const TG_COLORS = ['#8ab4f8', '#81c995', '#fdd663', '#f28b82', '#c58af9', '#9aa0a6'];
const CG_COLORS = ['#8ab4f8', '#81c995', '#fdd663', '#f28b82', '#c58af9', '#78d9ec', '#ff8bcb', '#9aa0a6'];
let tabGroups = [{ id: 'default', name: 'メイン', color: '#8ab4f8', theme: '' }];
let activeGroupId = 'default';
let _tgSelectedColor = TG_COLORS[0];
let _tgEditingId = null;
let _tgEditColor = TG_COLORS[0];
let chromeGroups = [];
let _cgEditingId = null;
const _enteringTabIds = new Set();
const _closingTabIds = new Set();
const _collapsingCgIds = new Set();
let _expandingCgId = null;
let _enteringCgId = null;

function _prefersReducedMotion() {
  try { return !!(window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches); } catch { return false; }
}

function loadChromeGroups() {
  try {
    const raw = JSON.parse(localStorage.getItem(CG_STORAGE_KEY) || 'null');
    if (Array.isArray(raw)) {
      chromeGroups = raw.filter(g => g && g.id).map(g => ({
        id: String(g.id),
        title: String(g.title || '').slice(0, 24),
        color: CG_COLORS.includes(g.color) ? g.color : CG_COLORS[0],
        collapsed: !!g.collapsed,
      }));
    }
  } catch {}
}

function saveChromeGroups(skipSync) {
  try {
    localStorage.setItem(CG_STORAGE_KEY, JSON.stringify(chromeGroups));
  } catch {}
  if (!skipSync && typeof TC_ACCOUNT !== 'undefined' && TC_ACCOUNT.currentUser && TC_ACCOUNT.currentUser() && typeof TC_ACCOUNT.saveWorkspaces === 'function') {
    try { TC_ACCOUNT.saveWorkspaces({ chromeGroups }); } catch {}
  }
}

function getChromeGroup(cgId) {
  return cgId ? chromeGroups.find(g => g.id === cgId) || null : null;
}

function pruneEmptyChromeGroups() {
  const used = new Set(tabs.map(t => t.chromeGroupId).filter(Boolean));
  const before = chromeGroups.length;
  chromeGroups = chromeGroups.filter(g => used.has(g.id));
  if (chromeGroups.length !== before) saveChromeGroups();
}

function applyWorkspaceTheme(ws) {
  const g = ws || tabGroups.find(x => x.id === activeGroupId);
  const mode = (g && g.theme) ? g.theme : (localStorage.getItem('go_theme') || 'dark');
  if (window.TC_PREFS && typeof window.TC_PREFS.applyTheme === 'function') {
    window.TC_PREFS.applyTheme(mode);
  }
}

function setActiveWorkspaceTheme(val) {
  const g = tabGroups.find(x => x.id === activeGroupId);
  if (!g) return;
  g.theme = (val === 'dark' || val === 'light' || val === 'custom') ? val : '';
  saveTabGroups();
  applyWorkspaceTheme(g);
}

function loadTabGroups() {
  loadChromeGroups();
  try {
    const raw = JSON.parse(localStorage.getItem(TG_STORAGE_KEY) || 'null');
    if (Array.isArray(raw) && raw.length > 0) {
      tabGroups = raw.filter(g => g && g.id && g.name).map(g => ({
        id: String(g.id),
        name: String(g.name).slice(0, 24),
        color: TG_COLORS.includes(g.color) ? g.color : TG_COLORS[0],
        theme: (g.theme === 'dark' || g.theme === 'light' || g.theme === 'custom') ? g.theme : '',
      }));
    }
  } catch {}
  if (!tabGroups.some(g => g.id === 'default')) {
    tabGroups.unshift({ id: 'default', name: 'メイン', color: '#8ab4f8', theme: '' });
  }
  try {
    const savedActive = localStorage.getItem(TG_ACTIVE_KEY);
    activeGroupId = (savedActive && tabGroups.some(g => g.id === savedActive)) ? savedActive : tabGroups[0].id;
  } catch {
    activeGroupId = tabGroups[0].id;
  }
  applyWorkspaceTheme();
}

function saveTabGroups(skipSync) {
  try {
    localStorage.setItem(TG_STORAGE_KEY, JSON.stringify(tabGroups));
    localStorage.setItem(TG_ACTIVE_KEY, activeGroupId);
  } catch {}
  if (!skipSync && typeof TC_ACCOUNT !== 'undefined' && TC_ACCOUNT.currentUser && TC_ACCOUNT.currentUser() && typeof TC_ACCOUNT.saveWorkspaces === 'function') {
    try { TC_ACCOUNT.saveWorkspaces({ tabGroups, activeGroupId }); } catch {}
  }
}

async function _syncWorkspaces() {
  if (typeof TC_ACCOUNT === 'undefined' || !TC_ACCOUNT.currentUser || !TC_ACCOUNT.currentUser() || typeof TC_ACCOUNT.getWorkspaces !== 'function') return;
  try {
    const remote = await TC_ACCOUNT.getWorkspaces();
    let applied = false;
    if (remote && Array.isArray(remote.tabGroups) && remote.tabGroups.length > 0) {
      tabGroups = remote.tabGroups.filter(g => g && g.id && g.name).map(g => ({
        id: String(g.id),
        name: String(g.name).slice(0, 24),
        color: TG_COLORS.includes(g.color) ? g.color : TG_COLORS[0],
        theme: (g.theme === 'dark' || g.theme === 'light' || g.theme === 'custom') ? g.theme : '',
      }));
      if (!tabGroups.some(g => g.id === 'default')) {
        tabGroups.unshift({ id: 'default', name: 'メイン', color: '#8ab4f8', theme: '' });
      }
      if (remote.activeGroupId && tabGroups.some(g => g.id === remote.activeGroupId)) {
        activeGroupId = remote.activeGroupId;
      } else if (!tabGroups.some(g => g.id === activeGroupId)) {
        activeGroupId = tabGroups[0].id;
      }
      saveTabGroups(true);
      applied = true;
    }
    if (remote && Array.isArray(remote.chromeGroups)) {
      chromeGroups = remote.chromeGroups.filter(g => g && g.id).map(g => ({
        id: String(g.id),
        title: String(g.title || '').slice(0, 24),
        color: CG_COLORS.includes(g.color) ? g.color : CG_COLORS[0],
        collapsed: !!g.collapsed,
      }));
      saveChromeGroups(true);
      applied = true;
    }
    if (!applied && (tabGroups.length > 1 || chromeGroups.length > 0 || (tabGroups[0] && tabGroups[0].theme))) {
      await TC_ACCOUNT.saveWorkspaces({ tabGroups, activeGroupId, chromeGroups });
    }
    if (applied) {
      applyWorkspaceTheme();
      updateTabGroupButton();
    }
  } catch {}
}

function getGroupTabs(gid) {
  const id = gid || activeGroupId;
  return tabs.filter(t => (t.groupId || 'default') === id);
}

function updateTabGroupButton() {
  const g = tabGroups.find(x => x.id === activeGroupId) || tabGroups[0];
  const dot = document.getElementById('tab-group-btn-dot');
  const nameEl = document.getElementById('tab-group-btn-name');
  const cntEl = document.getElementById('tab-group-btn-count');
  if (dot && g) dot.style.background = g.color;
  if (nameEl && g) nameEl.textContent = g.name;
  if (cntEl) cntEl.textContent = String(getGroupTabs(activeGroupId).length);
}

function renderTabGroupPanel() {
  const panel = document.getElementById('tab-group-panel');
  if (panel && !panel._tgStopBound) {
    panel._tgStopBound = true;
    panel.addEventListener('click', ev => ev.stopPropagation());
  }
  const list = document.getElementById('tg-list');
  if (list) {
    list.innerHTML = '';
    tabGroups.forEach(g => {
      if (_tgEditingId === g.id) {
        const box = document.createElement('div');
        box.className = 'tg-edit-row';
        box.addEventListener('click', ev => ev.stopPropagation());
        const inp = document.createElement('input');
        inp.type = 'text';
        inp.className = 'tg-input';
        inp.maxLength = 24;
        inp.value = g.name;
        inp.placeholder = 'ワークスペース名…';
        const colorsRow = document.createElement('div');
        colorsRow.className = 'tg-colors';
        TG_COLORS.forEach(c => {
          const b = document.createElement('button');
          b.type = 'button';
          b.className = 'tg-color-opt' + (c === _tgEditColor ? ' selected' : '');
          b.style.background = c;
          b.setAttribute('aria-label', c);
          b.addEventListener('click', ev => {
            ev.stopPropagation();
            _tgEditColor = c;
            colorsRow.querySelectorAll('.tg-color-opt').forEach(n => n.classList.toggle('selected', n === b));
          });
          colorsRow.appendChild(b);
        });
        const actions = document.createElement('div');
        actions.className = 'tg-edit-actions';
        const cancelBtn = document.createElement('button');
        cancelBtn.type = 'button';
        cancelBtn.className = 'tg-edit-btn';
        cancelBtn.textContent = 'キャンセル';
        cancelBtn.addEventListener('click', ev => {
          ev.stopPropagation();
          _tgEditingId = null;
          renderTabGroupPanel();
        });
        const saveBtn = document.createElement('button');
        saveBtn.type = 'button';
        saveBtn.className = 'tg-edit-btn primary';
        saveBtn.textContent = '保存';
        const commitEdit = () => {
          const next = inp.value.trim();
          if (next) g.name = next.slice(0, 24);
          g.color = _tgEditColor;
          _tgEditingId = null;
          saveTabGroups();
          updateTabGroupButton();
          renderTabGroupPanel();
        };
        saveBtn.addEventListener('click', ev => { ev.stopPropagation(); commitEdit(); });
        inp.addEventListener('keydown', ev => {
          if (ev.key === 'Enter') { ev.preventDefault(); commitEdit(); }
          else if (ev.key === 'Escape') { ev.preventDefault(); _tgEditingId = null; renderTabGroupPanel(); }
        });
        actions.appendChild(cancelBtn);
        actions.appendChild(saveBtn);
        box.appendChild(inp);
        box.appendChild(colorsRow);
        box.appendChild(actions);
        list.appendChild(box);
        setTimeout(() => { inp.focus(); inp.select(); }, 10);
        return;
      }

      const cnt = getGroupTabs(g.id).length;
      const isActive = g.id === activeGroupId;
      const row = document.createElement('div');
      row.className = 'tg-item' + (isActive ? ' active' : '');
      row.innerHTML = `
        <span class="tg-item-dot" style="background:${escHtml(g.color)}"></span>
        <span class="tg-item-name">${escHtml(g.name)}</span>
        ${isActive ? '<span class="tg-item-check" aria-hidden="true"><svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round"><polyline points="20 6 9 17 4 12"/></svg></span>' : ''}
        <span class="tg-item-count">${cnt}</span>
      `;
      row.addEventListener('click', ev => { ev.stopPropagation(); switchTabGroup(g.id); });
      const renameBtn = document.createElement('button');
      renameBtn.type = 'button';
      renameBtn.className = 'tg-item-act';
      renameBtn.title = '名前・色を変更';
      renameBtn.innerHTML = '<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 20h9"/><path d="M16.5 3.5a2.12 2.12 0 0 1 3 3L7 19l-4 1 1-4Z"/></svg>';
      renameBtn.addEventListener('click', ev => {
        ev.stopPropagation();
        _tgEditingId = g.id;
        _tgEditColor = g.color;
        renderTabGroupPanel();
      });
      row.appendChild(renameBtn);
      if (g.id !== 'default') {
        const delBtn = document.createElement('button');
        delBtn.type = 'button';
        delBtn.className = 'tg-item-act danger';
        delBtn.title = 'ワークスペースを削除';
        delBtn.innerHTML = '<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg>';
        delBtn.addEventListener('click', ev => { ev.stopPropagation(); deleteTabGroup(g.id); });
        row.appendChild(delBtn);
      }
      list.appendChild(row);
    });
  }
  const themeSel = document.getElementById('tg-theme-select');
  if (themeSel) {
    const curWs = tabGroups.find(x => x.id === activeGroupId);
    themeSel.value = (curWs && curWs.theme) ? curWs.theme : '';
  }
  const sel = document.getElementById('tg-move-select');
  const moveRow = document.getElementById('tg-move-row');
  if (sel && moveRow) {
    moveRow.style.display = tabGroups.length > 1 ? 'flex' : 'none';
    sel.innerHTML = tabGroups.map(g => `<option value="${escHtml(g.id)}"${g.id === activeGroupId ? ' selected' : ''}>${escHtml(g.name)}</option>`).join('');
  }
  const picker = document.getElementById('tg-color-picker');
  if (picker) {
    picker.innerHTML = '';
    TG_COLORS.forEach(c => {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'tg-color-opt' + (c === _tgSelectedColor ? ' selected' : '');
      b.style.background = c;
      b.setAttribute('aria-label', c);
      b.addEventListener('click', ev => {
        ev.stopPropagation();
        _tgSelectedColor = c;
        picker.querySelectorAll('.tg-color-opt').forEach(n => n.classList.toggle('selected', n === b));
      });
      picker.appendChild(b);
    });
  }
}

function toggleTabGroupPanel(ev) {
  if (ev) ev.stopPropagation();
  const panel = document.getElementById('tab-group-panel');
  if (!panel) return;
  const willOpen = !panel.classList.contains('open');
  if (willOpen) {
    if (typeof closeAllPanels === 'function') closeAllPanels();
    closeChromeGroupEditor();
    closeTabCtxMenu();
    _tgEditingId = null;
    renderTabGroupPanel();
    panel.classList.add('open');
  } else {
    _tgEditingId = null;
    panel.classList.remove('open');
  }
}

function closeTabGroupPanel() {
  _tgEditingId = null;
  const panel = document.getElementById('tab-group-panel');
  if (panel) panel.classList.remove('open');
}

function switchTabGroup(gid) {
  if (!tabGroups.some(g => g.id === gid)) return;
  activeGroupId = gid;
  saveTabGroups();
  applyWorkspaceTheme();
  closeTabGroupPanel();
  const gTabs = getGroupTabs(gid);
  if (gTabs.length === 0) {
    createTab(null, true);
  } else {
    renderTabs();
    const curInGroup = gTabs.find(t => t.id === activeTabId);
    setActiveTab((curInGroup || gTabs[gTabs.length - 1]).id);
  }
}

function createTabGroupFromInput() {
  const input = document.getElementById('tg-new-name');
  const raw = input ? input.value.trim() : '';
  const name = (raw || ('スペース ' + tabGroups.length)).slice(0, 24);
  const id = 'grp_' + Date.now().toString(36);
  tabGroups.push({ id, name, color: _tgSelectedColor, theme: '' });
  if (input) input.value = '';
  saveTabGroups();
  switchTabGroup(id);
}

function createChromeGroupForTab(tabId, anchorEl) {
  const tab = tabs.find(t => t.id === tabId);
  if (!tab) return null;
  const color = CG_COLORS[chromeGroups.length % CG_COLORS.length];
  const cg = { id: 'cg_' + Date.now().toString(36) + '_' + Math.floor(Math.random() * 999), title: '', color, collapsed: false };
  chromeGroups.push(cg);
  tab.chromeGroupId = cg.id;
  _enteringCgId = cg.id;
  saveChromeGroups();
  saveTabsToStorage();
  renderTabs();
  const chip = document.querySelector(`.cg-chip[data-cg-id="${cg.id}"]`);
  if (chip) chip.scrollIntoView({ inline: 'nearest', block: 'nearest' });
  openChromeGroupEditor(cg.id, chip || anchorEl);
  return cg;
}

function assignTabToChromeGroup(tabId, cgId) {
  const tab = tabs.find(t => t.id === tabId);
  if (!tab) return;
  tab.chromeGroupId = cgId || null;
  if (cgId) {
    const cg = getChromeGroup(cgId);
    if (cg) cg.collapsed = false;

    const fromIdx = tabs.indexOf(tab);
    let lastSame = -1;
    tabs.forEach((t, i) => { if (i !== fromIdx && t.chromeGroupId === cgId && (t.groupId || 'default') === (tab.groupId || 'default')) lastSame = i; });
    if (lastSame !== -1 && fromIdx !== -1) {
      tabs.splice(fromIdx, 1);
      const insertAt = fromIdx < lastSame ? lastSame : lastSame + 1;
      tabs.splice(insertAt, 0, tab);
    }
  }
  pruneEmptyChromeGroups();
  saveChromeGroups();
  saveTabsToStorage();
  renderTabs();
}

function toggleChromeGroupCollapse(cgId) {
  const cg = getChromeGroup(cgId);
  if (!cg || _collapsingCgIds.has(cgId)) return;

  if (!cg.collapsed) {
    const tabEls = Array.from(document.querySelectorAll(`.strip-tab[data-cg-id="${cgId}"]`));
    const chip = document.querySelector(`.cg-chip[data-cg-id="${cgId}"]`);
    const finishCollapse = () => {
      _collapsingCgIds.delete(cgId);
      cg.collapsed = true;
      saveChromeGroups();
      renderTabs();
      const activeTab = tabs.find(t => t.id === activeTabId);
      if (activeTab && activeTab.chromeGroupId === cgId) {
        const other = getGroupTabs(activeGroupId).find(t => {
          const g = getChromeGroup(t.chromeGroupId);
          return !g || !g.collapsed;
        });
        if (other) setActiveTab(other.id);
      }
    };
    if (tabEls.length > 0 && !_prefersReducedMotion()) {
      _collapsingCgIds.add(cgId);
      if (chip) chip.classList.add('is-collapsed');
      tabEls.forEach(el => {
        el.style.maxWidth = el.offsetWidth + 'px';
        void el.offsetWidth;
        el.classList.add('is-cg-collapsing');
      });
      setTimeout(finishCollapse, 195);
    } else {
      finishCollapse();
    }
    return;
  }

  cg.collapsed = false;
  _expandingCgId = cgId;
  saveChromeGroups();
  renderTabs();
}

function ungroupChromeGroup(cgId) {
  tabs.forEach(t => { if (t.chromeGroupId === cgId) t.chromeGroupId = null; });
  chromeGroups = chromeGroups.filter(g => g.id !== cgId);
  closeChromeGroupEditor();
  saveChromeGroups();
  saveTabsToStorage();
  renderTabs();
}

function closeChromeGroupTabs(cgId) {
  const targetIds = tabs.filter(t => t.chromeGroupId === cgId).map(t => t.id);
  closeChromeGroupEditor();
  if (!targetIds.length) return;
  const finish = () => {
    targetIds.forEach(id => closeTab(id, null, true));
    pruneEmptyChromeGroups();
    renderTabs();
  };
  const els = [
    ...document.querySelectorAll(`.cg-chip[data-cg-id="${cgId}"]`),
    ...document.querySelectorAll(`.strip-tab[data-cg-id="${cgId}"]`),
  ];
  if (els.length > 0 && !_prefersReducedMotion()) {
    targetIds.forEach(id => _closingTabIds.add(id));
    els.forEach(el => {
      el.style.maxWidth = el.offsetWidth + 'px';
      void el.offsetWidth;
      el.classList.add('is-closing');
    });
    setTimeout(() => {
      targetIds.forEach(id => _closingTabIds.delete(id));
      finish();
    }, 190);
  } else {
    finish();
  }
}

function openNewTabInChromeGroup(cgId) {
  const cg = getChromeGroup(cgId);
  if (!cg) return;
  cg.collapsed = false;
  saveChromeGroups();
  closeChromeGroupEditor();
  const createdId = createTab(null, true);
  if (createdId != null) {
    assignTabToChromeGroup(createdId, cgId);
    setActiveTab(createdId);
  }
}

function closeChromeGroupEditor() {
  _cgEditingId = null;
  const pop = document.getElementById('cg-editor-popover');
  if (pop) pop.classList.remove('open');
}

function closeTabCtxMenu() {
  const m = document.getElementById('tab-ctx-menu');
  if (m) m.classList.remove('open');
}

function openChromeGroupEditor(cgId, anchorEl) {
  const cg = getChromeGroup(cgId);
  const pop = document.getElementById('cg-editor-popover');
  if (!cg || !pop) return;
  closeTabCtxMenu();
  _cgEditingId = cgId;

  const titleInput = document.getElementById('cg-editor-title');
  if (titleInput) {
    titleInput.value = cg.title || '';
    titleInput.oninput = () => {
      cg.title = titleInput.value.slice(0, 24);
      saveChromeGroups();
      renderTabs();
    };
    titleInput.onkeydown = (ev) => {
      if (ev.key === 'Enter' || ev.key === 'Escape') {
        ev.preventDefault();
        closeChromeGroupEditor();
      }
    };
  }

  const colorsEl = document.getElementById('cg-editor-colors');
  if (colorsEl) {
    colorsEl.innerHTML = '';
    CG_COLORS.forEach(c => {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'cg-ed-color-dot' + (cg.color === c ? ' selected' : '');
      btn.style.background = c;
      btn.setAttribute('aria-label', c);
      btn.onclick = (ev) => {
        ev.stopPropagation();
        cg.color = c;
        saveChromeGroups();
        renderTabs();
        colorsEl.querySelectorAll('.cg-ed-color-dot').forEach(n => n.classList.toggle('selected', n === btn));
      };
      colorsEl.appendChild(btn);
    });
  }

  const btnNew = document.getElementById('cg-ed-new-tab');
  const btnUngrp = document.getElementById('cg-ed-ungroup');
  const btnClose = document.getElementById('cg-ed-close');
  if (btnNew) btnNew.onclick = () => openNewTabInChromeGroup(cgId);
  if (btnUngrp) btnUngrp.onclick = () => ungroupChromeGroup(cgId);
  if (btnClose) btnClose.onclick = () => closeChromeGroupTabs(cgId);

  const rect = anchorEl ? anchorEl.getBoundingClientRect() : { left: 16, bottom: 44 };
  const left = Math.max(8, Math.min(rect.left, window.innerWidth - 248));
  const top = Math.max(8, Math.min(rect.bottom + 6, window.innerHeight - 250));
  pop.style.left = left + 'px';
  pop.style.top = top + 'px';
  pop.classList.add('open');
  if (titleInput) setTimeout(() => titleInput.focus(), 10);
}

function attachLongPress(el, onTrigger, opts = {}) {
  let timer = null;
  let sx = 0;
  let sy = 0;
  const delay = opts.delay || 450;
  const cancel = () => {
    if (timer) {
      clearTimeout(timer);
      timer = null;
    }
  };
  el.addEventListener('pointerdown', ev => {
    if (ev.button === 2) return;
    if (opts.ignoreSelector && ev.target.closest(opts.ignoreSelector)) return;
    sx = ev.clientX;
    sy = ev.clientY;
    cancel();
    timer = setTimeout(() => {
      timer = null;
      el._lpAt = Date.now();
      onTrigger({ clientX: sx, clientY: sy, preventDefault() {}, stopPropagation() {} });
    }, delay);
  });
  el.addEventListener('pointermove', ev => {
    if (!timer) return;
    if (Math.hypot(ev.clientX - sx, ev.clientY - sy) > 8) cancel();
  });
  el.addEventListener('pointerup', cancel);
  el.addEventListener('pointercancel', cancel);
  el.addEventListener('dragstart', cancel);
  el.addEventListener('click', ev => {
    if (el._lpAt && Date.now() - el._lpAt < 450) {
      ev.preventDefault();
      ev.stopPropagation();
      el._lpAt = 0;
    }
  }, true);
}

function openTabContextMenu(tab, ev) {
  ev.preventDefault();
  ev.stopPropagation();
  closeChromeGroupEditor();
  closeTabGroupPanel();
  const menu = document.getElementById('tab-ctx-menu');
  if (!menu) return;
  menu.innerHTML = '';

  const addBtn = (label, onClick, opts = {}) => {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'tctx-item' + (opts.danger ? ' danger' : '');
    if (opts.dot) {
      b.innerHTML = `<span class="tctx-dot" style="background:${escHtml(opts.dot)}"></span><span>${escHtml(label)}</span>`;
    } else if (opts.icon) {
      b.innerHTML = `${opts.icon}<span>${escHtml(label)}</span>`;
    } else {
      b.textContent = label;
    }
    b.onclick = (e) => { e.stopPropagation(); closeTabCtxMenu(); onClick(); };
    menu.appendChild(b);
  };
  const addSep = () => {
    const s = document.createElement('div');
    s.className = 'tctx-sep';
    menu.appendChild(s);
  };

  const ICON_PLUS = '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"><line x1="12" y1="5" x2="12" y2="19"/><line x1="5" y1="12" x2="19" y2="12"/></svg>';
  const ICON_EDIT = '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 20h9"/><path d="M16.5 3.5a2.121 2.121 0 0 1 3 3L7 19l-4 1 1-4Z"/></svg>';
  const ICON_UNGRP = '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><rect x="3" y="3" width="18" height="18" rx="3"/><line x1="8" y1="12" x2="16" y2="12"/></svg>';
  const ICON_DUP = '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="9" y="9" width="13" height="13" rx="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/></svg>';
  const ICON_CLOSE = '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg>';

  addBtn('新しいグループを作成', () => createChromeGroupForTab(tab.id, null), { icon: ICON_PLUS });
  const wsCgIds = new Set(getGroupTabs(activeGroupId).map(t => t.chromeGroupId).filter(Boolean));
  const availCgs = chromeGroups.filter(g => wsCgIds.has(g.id) && g.id !== tab.chromeGroupId);
  if (availCgs.length > 0) {
    const lbl = document.createElement('div');
    lbl.className = 'tctx-label';
    lbl.textContent = '既存のグループに追加';
    menu.appendChild(lbl);
    availCgs.forEach(cg => {
      addBtn(cg.title || '無題のグループ', () => assignTabToChromeGroup(tab.id, cg.id), { dot: cg.color });
    });
  }
  if (tab.chromeGroupId) {
    addBtn('グループを編集', () => {
      const chip = document.querySelector(`.cg-chip[data-cg-id="${tab.chromeGroupId}"]`);
      openChromeGroupEditor(tab.chromeGroupId, chip);
    }, { icon: ICON_EDIT });
    addBtn('グループから外す', () => assignTabToChromeGroup(tab.id, null), { icon: ICON_UNGRP });
  }

  if (tabGroups.length > 1) {
    addSep();
    const lbl = document.createElement('div');
    lbl.className = 'tctx-label';
    lbl.textContent = 'ワークスペースへ移動';
    menu.appendChild(lbl);
    tabGroups.filter(w => w.id !== (tab.groupId || 'default')).forEach(w => {
      addBtn(w.name, () => {
        tab.groupId = w.id;
        tab.chromeGroupId = null;
        pruneEmptyChromeGroups();
        saveTabsToStorage();
        switchTabGroup(w.id);
      }, { dot: w.color });
    });
  }

  addSep();
  addBtn('タブを複製', () => {
    const dupId = createTab(tab.isNew ? null : (tab.url || tab.displayUrl), true);
    if (dupId != null && tab.chromeGroupId) assignTabToChromeGroup(dupId, tab.chromeGroupId);
  }, { icon: ICON_DUP });
  addBtn(tab.muted ? 'ミュートを解除' : 'タブをミュート', () => toggleTabMute(tab.id), { icon: tab.muted ? AUDIO_SVG_ON : AUDIO_SVG_MUTE });
  addBtn('タブを閉じる', () => closeTab(tab.id), { danger: true, icon: ICON_CLOSE });

  menu.classList.add('open');
  const mw = menu.offsetWidth || 215;
  const mh = menu.offsetHeight || 220;
  const x = Math.max(8, Math.min(ev.clientX, window.innerWidth - mw - 8));
  const y = Math.max(8, Math.min(ev.clientY, window.innerHeight - mh - 8));
  menu.style.left = x + 'px';
  menu.style.top = y + 'px';
}

document.addEventListener('click', (ev) => {
  const pop = document.getElementById('cg-editor-popover');
  if (pop && pop.classList.contains('open') && !pop.contains(ev.target) && !ev.target.closest('.cg-chip')) {
    closeChromeGroupEditor();
  }
  const menu = document.getElementById('tab-ctx-menu');
  if (menu && menu.classList.contains('open') && !menu.contains(ev.target)) {
    closeTabCtxMenu();
  }
});

function deleteTabGroup(gid) {
  if (gid === 'default') return;
  const idx = tabGroups.findIndex(x => x.id === gid);
  if (idx === -1) return;
  const removed = tabGroups[idx];
  const movedCount = tabs.filter(t => t.groupId === gid).length;
  tabs.forEach(t => { if (t.groupId === gid) t.groupId = 'default'; });
  tabGroups.splice(idx, 1);
  if (_tgEditingId === gid) _tgEditingId = null;
  const wasActive = activeGroupId === gid;
  if (wasActive) activeGroupId = 'default';
  saveTabGroups();
  saveTabsToStorage();
  if (wasActive) applyWorkspaceTheme();
  renderTabs();
  renderTabGroupPanel();
  const gTabs = getGroupTabs(activeGroupId);
  if (gTabs.length > 0 && !gTabs.some(t => t.id === activeTabId)) {
    setActiveTab(gTabs[gTabs.length - 1].id);
  }
  if (typeof showToast === 'function') {
    showToast(movedCount > 0 ? `「${removed.name}」を削除し、タブをメインへ移動しました` : `「${removed.name}」を削除しました`);
  }
}

function moveActiveTabToGroup(targetGid) {
  if (!tabGroups.some(g => g.id === targetGid)) return;
  const tab = tabs.find(t => t.id === activeTabId);
  if (!tab || (tab.groupId || 'default') === targetGid) return;
  tab.groupId = targetGid;
  saveTabsToStorage();
  switchTabGroup(targetGid);
}

const AUDIO_SVG_ON = '<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5"/><path d="M15.54 8.46a5 5 0 0 1 0 7.07"/><path d="M19.07 4.93a10 10 0 0 1 0 14.14"/></svg>';
const AUDIO_SVG_MUTE = '<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5"/><line x1="23" y1="9" x2="17" y2="15"/><line x1="17" y1="9" x2="23" y2="15"/></svg>';

function _collectMediaElements(doc, out) {
  if (!doc) return;
  try {

    const a = doc.getElementsByTagName('audio');
    for (let i = 0; i < a.length; i++) out.push(a[i]);
    const v = doc.getElementsByTagName('video');
    for (let i = 0; i < v.length; i++) out.push(v[i]);
    const f = doc.getElementsByTagName('iframe');
    for (let i = 0; i < f.length; i++) {
      try { const d = f[i].contentDocument; if (d) _collectMediaElements(d, out); } catch {}
    }
  } catch {}
}

function applyTabMuteToFrame(tab) {
  if (!tab) return;
  const frame = document.getElementById('frame-' + tab.id);
  if (!frame) return;
  const medias = [];
  try { _collectMediaElements(frame.contentDocument, medias); } catch {}
  medias.forEach(m => {
    try { m.muted = !!tab.muted; } catch {}
  });
}

function updateTabAudioBadge(tab) {
  const el = document.querySelector(`.strip-tab[data-id="${tab.id}"]`);
  if (!el) return;
  el.classList.toggle('is-audible', !!tab.audible);
  el.classList.toggle('is-muted', !!tab.muted);
  const btn = el.querySelector('.strip-tab-audio');
  if (btn) {
    btn.innerHTML = tab.muted ? AUDIO_SVG_MUTE : AUDIO_SVG_ON;
    btn.title = tab.muted ? 'ミュート解除' : 'このタブをミュート';
    btn.setAttribute('aria-label', btn.title);
  }
}

function toggleTabMute(id, ev) {
  if (ev) ev.stopPropagation();
  const tab = tabs.find(t => t.id === id);
  if (!tab) return;
  tab.muted = !tab.muted;
  applyTabMuteToFrame(tab);
  updateTabAudioBadge(tab);
}

function syncAllTabsAudio() {
  if (document.hidden) return;
  for (const tab of tabs) {
    if (tab.isNew) continue;
    const frame = document.getElementById('frame-' + tab.id);
    if (!frame) continue;
    const medias = [];
    try { _collectMediaElements(frame.contentDocument, medias); } catch {}
    let playing = false;
    for (const m of medias) {
      try {
        if (tab.muted && !m.muted) m.muted = true;
        if (!m.paused && !m.ended && m.readyState >= 2 && m.volume > 0) playing = true;
      } catch {}
    }
    if (Boolean(tab.audible) !== playing) {
      tab.audible = playing;
      updateTabAudioBadge(tab);
    }
  }
}
setInterval(syncAllTabsAudio, 1200);

const _prefetchedUrls = new Set();
function sendSwPrefetch(proxyHref) {
  if (!proxyHref || _prefetchedUrls.has(proxyHref)) return;
  _prefetchedUrls.add(proxyHref);
  setTimeout(() => _prefetchedUrls.delete(proxyHref), 12000);
  try {
    const raw = decodeProxyUrl(proxyHref);
    if (raw) preconnectUrl(raw);
  } catch {}
  try {
    if (navigator.serviceWorker && navigator.serviceWorker.getRegistration) {
      navigator.serviceWorker.getRegistration('/velo-service/').then(reg => {
        const sw = reg && (reg.active || reg.waiting);
        if (sw) sw.postMessage({ type: 'libreda-prefetch', url: proxyHref });
      }).catch(() => {});
    }
  } catch {}
}

function attachLinkPrefetcher(iframe) {
  try {
    const doc = iframe && iframe.contentDocument;
    if (!doc || doc._libredaPrefetchBound) return;
    doc._libredaPrefetchBound = true;
    let hoverTimer = null;
    const pickAnchor = (target) => {
      const a = target && target.closest ? target.closest('a[href]') : null;
      if (!a || a.hasAttribute('download') || a.target === '_blank') return null;
      const href = a.href || '';
      if (!href.startsWith(location.origin + '/velo-service/')) return null;
      if (href.split('#')[0] === (doc.location && doc.location.href ? doc.location.href.split('#')[0] : '')) return null;
      const raw = decodeProxyUrl(href);
      if (!raw || /\/(logout|signout|sign_out|delete|remove)\b/i.test(raw)) return null;
      return href;
    };
    doc.addEventListener('mouseover', (e) => {
      const href = pickAnchor(e.target);
      if (!href) return;
      clearTimeout(hoverTimer);
      hoverTimer = setTimeout(() => sendSwPrefetch(href), 65);
    }, { passive: true });
    doc.addEventListener('mouseout', () => { clearTimeout(hoverTimer); }, { passive: true });
    doc.addEventListener('touchstart', (e) => {
      const href = pickAnchor(e.target);
      if (href) sendSwPrefetch(href);
    }, { passive: true });
  } catch {}
}

const _preconnectedHosts = new Set();
function preconnectUrl(url) {
  try {
    const host = new URL(url).hostname;
    if (!host || _preconnectedHosts.has(host)) return;
    _preconnectedHosts.add(host);
    setTimeout(() => _preconnectedHosts.delete(host), 55000);
    fetch('/api/preconnect?host=' + encodeURIComponent(host), { keepalive: true }).catch(() => {});
  } catch {}
}

const ENGINES = {
  google:     q => 'https://google.com/search?q='+encodeURIComponent(q),
  bing:       q => 'https://bing.com/search?q='+encodeURIComponent(q),
  duckduckgo: q => 'https://duckduckgo.com/?q='+encodeURIComponent(q),
  yahoo:      q => 'https://search.yahoo.co.jp/search?p='+encodeURIComponent(q),
  brave:      q => 'https://search.brave.com/search?q='+encodeURIComponent(q),
};
const ENGINE_ICONS = {
  google: `<svg width="18" height="18" viewBox="0 0 48 48"><path fill="#4285F4" d="M44.5 20H24v8.5h11.8C34.2 33.3 29.6 36 24 36c-6.6 0-12-5.4-12-12s5.4-12 12-12c3 0 5.7 1.1 7.8 2.9l6-6C34.3 6.5 29.4 4.5 24 4.5 12.7 4.5 3.5 13.7 3.5 25S12.7 45.5 24 45.5c11 0 20-8 20-20.5 0-1.4-.1-2.7-.5-5z"/><path fill="#34A853" d="M6.3 15.7l7 5.1C15.1 17.2 19.2 14 24 14c3 0 5.7 1.1 7.8 2.9l6-6C34.3 6.5 29.4 4.5 24 4.5c-7.6 0-14.2 4.4-17.7 11.2z"/><path fill="#FBBC05" d="M24 45.5c5.3 0 10.1-1.8 13.8-4.8l-6.4-5.4C29.4 37.1 26.8 38 24 38c-5.5 0-10.2-3.6-11.9-8.6l-7 5.4C8.5 41.4 15.6 45.5 24 45.5z"/><path fill="#EA4335" d="M44.5 20H24v8.5h11.8c-.8 2.2-2.3 4.1-4.3 5.4l6.4 5.4C41.7 36.2 44.5 31 44.5 25c0-1.4-.1-2.7-.5-5z"/></svg>`,
  bing: `<svg width="18" height="18" viewBox="0 0 24 24" fill="#0078D4"><path d="M5 2l4 1.4v13.8l4.6-2.6L9 12.4 13 6l6 8-7.5 4.3L5 20V2z"/></svg>`,
  duckduckgo: `<svg width="18" height="18" viewBox="0 0 100 100"><circle cx="50" cy="50" r="50" fill="#DE5833"/><circle cx="50" cy="42" r="22" fill="white"/><circle cx="58" cy="36" r="5" fill="#333"/><circle cx="60" cy="35" r="2" fill="white"/><path d="M35 65 Q50 80 65 65" stroke="#333" stroke-width="3" fill="none" stroke-linecap="round"/></svg>`,
  yahoo: `<svg width="18" height="18" viewBox="0 0 48 48"><rect width="48" height="48" rx="8" fill="#720E9E"/><text x="7" y="36" font-family="Arial Black,sans-serif" font-weight="900" font-size="32" fill="white">Y!</text></svg>`,
  brave: `<svg width="18" height="18" viewBox="0 0 24 24"><path fill="#FB542B" d="M21.5 8.3l-.9-2.1-1.5 1-1.2-3.2L16.2 5 15 2 12 3.2 9 2 7.8 5 6.1 4 4.9 7.2l-1.5-1-.9 2.1.9.8-.4 1.5.9.3v1.6l1 .4.4 1.6 1.1.1.7 1.4 1.1-.2 1 1.2 1-.5 1 .5 1-1.2 1.1.2.7-1.4 1.1-.1.4-1.6 1-.4v-1.6l.9-.3-.4-1.5.9-.8zM12 17.5l-3-1.8-.7-2 .5-2 1.5-1.2H12h1.7l1.5 1.2.5 2-.7 2-3 1.8z"/></svg>`,
};
let currentEngine = localStorage.getItem('searchengine') || 'duckduckgo';

function _showLoading(label) {
  const overlay = document.getElementById('tc-loading-overlay');
  const lbl = document.getElementById('tc-loading-label');
  if (overlay) {
    overlay.style.display = 'flex';
    overlay.style.opacity = '1';
  }
  if (lbl && label) lbl.textContent = label;
}
function _hideLoading() {
  const overlay = document.getElementById('tc-loading-overlay');
  if (!overlay) return;
  overlay.style.opacity = '0';
  setTimeout(() => { overlay.style.display = 'none'; }, 300);
}

function _withTimeout(promise, ms = 8000, label = 'operation') {
  let timer = null;
  const timeoutPromise = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error(`${label} timeout`)), ms);
  });
  return Promise.race([Promise.resolve(promise), timeoutPromise]).finally(() => {
    if (timer) clearTimeout(timer);
  });
}

window.addEventListener('DOMContentLoaded', async () => {

  _applyTheme(getGoTheme());
  loadTabGroups();
  updateTabGroupButton();

  applyGoCloak();

  _showLoading('読み込み中...');

  try { if (navigator.storage && navigator.storage.persist) navigator.storage.persist(); } catch {}

  const purgePromise = (async () => {
    try { if (typeof TC_COOKIES !== 'undefined') await TC_COOKIES.purgeSessionCookiesOnce(); } catch {}
  })();
  const proxyPromise = _withTimeout(ensureProxyReady(), 8000, 'ensureProxyReady').catch((e) => {
    try { console.warn('[go] ensureProxyReady timeout/fail:', e && e.message); } catch {}
  });
  const xr1Promise = (async () => { try { await _xr1(); } catch {} })();

  try {

    if (typeof TC_ACCOUNT !== 'undefined') {
      _showLoading('アカウントを復元しています...');
      try {
        await _withTimeout(TC_ACCOUNT.restoreSession(), 8000, 'restoreSession');
      } catch (e) {
        try { console.warn('[go] restoreSession timeout/fail:', e && e.message); } catch {}
      }
      currentEngine = TC_ACCOUNT.getEngine();
      renderGoAccountUI();

      if (TC_ACCOUNT.currentUser()) {
        _showLoading('セッションを復元しています...');
        try {
          await _withTimeout(TC_ACCOUNT.restoreCookies(), 7000, 'restoreCookies');
        } catch (e) {
          try { console.warn('[go] restoreCookies timeout/fail:', e && e.message); } catch {}
        }
        try {
          await _withTimeout(Promise.all([
            _syncWorkspaces(),
            _syncUserscripts(),
            _syncSiteZoom(),
            (window.LIBREDA_SHORTCUTS && LIBREDA_SHORTCUTS.syncFromAccount) ? LIBREDA_SHORTCUTS.syncFromAccount() : Promise.resolve(),
          ]), 5000, 'syncExtendedData');
        } catch (e) {
          try { console.warn('[go] syncExtendedData timeout/fail:', e && e.message); } catch {}
        }
      }
    }

    const plainInitial = sessionStorage.getItem('xrInitialUrl');
    sessionStorage.removeItem('xrInitialUrl');
    const initialURL = sessionStorage.getItem('uvURL');
    sessionStorage.removeItem('uvURL');

    _showLoading('プロキシを準備しています...');
    await Promise.all([purgePromise, proxyPromise, xr1Promise]);

    try { localStorage.removeItem('tc_yt_edu_keys_v1'); } catch {}

    _showLoading('タブを復元しています...');
    try {
      await _withTimeout(loadTabsFromStorage(), 8000, 'loadTabsFromStorage');
    } catch (e) {
      try { console.warn('[go] loadTabsFromStorage timeout/fail:', e && e.message); } catch {}
    }

    if (plainInitial || initialURL) {
      const strictHttpUrl = (s) => typeof s === 'string' && /^https?:\/\/[!-~]+$/i.test(s);
      let decodedInitial = null;
      if (plainInitial && strictHttpUrl(plainInitial)) {
        decodedInitial = plainInitial;
      } else if (initialURL) {
        try {
          const bIr = window.XR1 && window.XR1.codec && window.XR1.codec.base64;
          if (bIr && typeof bIr.decode === 'function') {
            const dIr = bIr.decode(initialURL);
            if (strictHttpUrl(dIr) && bIr.encode(dIr) === initialURL) decodedInitial = dIr;
          }
        } catch (e) {}
      }
      let fullURL = null;
      if (decodedInitial) {
        try { fullURL = await buildProxyUrl(decodedInitial); } catch (e) { fullURL = null; }
      } else {
        try { console.warn('[go] 復元用URLの符号を判定できなかったため復元をスキップ:', String(initialURL).slice(0, 60)); } catch (e) {}
      }

      createTab(fullURL, true);
    } else if (tabs.length === 0) {
      createTab(null, false);
    } else {

      const lastActive = tabs.find(t => t.id === _restoredActiveId) || tabs[tabs.length - 1];
      setActiveTab(lastActive.id);
    }

    if (activeTabId === null && tabs.length > 0) {
      setActiveTab(tabs[tabs.length - 1].id);
    }

    renderBookmarkBtn();
    document.addEventListener('click', e => {

      let changed = false;
      [
        ['#bookmark-panel', 'bookmark'],
        ['#history-panel', 'history'],
        ['#more-options-panel', 'more'],
        ['#ext-panel', 'ext'],
        ['#cookie-panel', 'cookie'],
        ['#site-panel', 'site'],
        ['#translate-panel', 'translate'],
        ['#userscript-panel', 'userscript'],
      ].forEach(([selector, key]) => {
        const panel = document.querySelector(selector);
        if (!panel || !panel.classList.contains('open')) return;
        if (panel.contains(e.target)) return;
        if (e.target.closest(`[data-panel-toggle="${key}"]`)) return;
        panel.classList.remove('open');
        changed = true;
      });
      const acctMenu = document.getElementById('go-account-menu');
      if (acctMenu && acctMenu.style.display === 'block' && !acctMenu.contains(e.target)) {
        acctMenu.style.display = 'none';
        changed = true;
      }
      const tgPanel = document.getElementById('tab-group-panel');
      const tgBtn = document.getElementById('tab-group-btn');
      if (tgPanel && tgPanel.classList.contains('open') && !tgPanel.contains(e.target) && (!tgBtn || !tgBtn.contains(e.target))) {
        tgPanel.classList.remove('open');
      }
      if (changed) _syncMobileScrim();
    });
  } catch (e) {
    try { console.error('[go] initialization error:', e); } catch {}
    if (tabs.length === 0) createTab(null, false);
  } finally {
    _hideLoading();
  }

  window.addEventListener('beforeunload', () => {
    if (typeof TC_ACCOUNT !== 'undefined' && TC_ACCOUNT.currentUser()) {
      TC_ACCOUNT.saveCookies();
    }
  });

  window.addEventListener('tc:datasync', async () => {
    if (typeof TC_ACCOUNT === 'undefined' || !TC_ACCOUNT.currentUser()) return;
    try {
      await _syncBookmarks();
      await _syncHistory();
      await _syncWorkspaces();
      await _syncUserscripts();
      await _syncSiteZoom();
      if (window.LIBREDA_SHORTCUTS && typeof LIBREDA_SHORTCUTS.syncFromAccount === 'function') {
        await LIBREDA_SHORTCUTS.syncFromAccount();
        refreshAllNtShortcuts();
      }
      renderBookmarkBtn();
      renderTabs();
      if (document.getElementById('tab-group-panel')?.classList.contains('open')) {
        renderTabGroupPanel();
      }
      if (document.getElementById('history-panel')?.classList.contains('open')) {
        renderHistoryList();
      }
      if (document.getElementById('bookmark-panel')?.classList.contains('open')) {
        renderBookmarkList();
      }
    } catch (e) {
      try { console.warn('[go] datasync error:', e && e.message); } catch {}
    }
  });
});

function createTab(url, switchTo = true) {
  const id = ++tabCounter;
  const tab = { id, title: url ? 'Loading...' : 'New Tab', url: url || null, favicon: null, isNew: !url, groupId: activeGroupId, muted: false, audible: false, lastActiveAt: Date.now(), sleeping: false };
  tabs.push(tab);
  _enteringTabIds.add(id);
  saveTabsToStorage();
  renderTabs();
  renderTabContent(tab);
  if (switchTo || getGroupTabs(activeGroupId).length === 1) setActiveTab(id);
  return id;
}

function ensureTabLoaded(tab) {
  if (!tab || (!tab.lazy && !tab.sleeping)) return;
  const wasSleeping = !!tab.sleeping;
  tab.lazy = false;
  tab.sleeping = false;
  tab.lastActiveAt = Date.now();
  document.querySelectorAll(`.tab-content[data-id="${tab.id}"]`).forEach(el => el.remove());
  renderTabContent(tab);
  if (wasSleeping) {
    renderTabs();
    if (typeof updateTabSleepUi === 'function') updateTabSleepUi();
  }
}

function setActiveTab(id) {
  const prev = tabs.find(t => t.id === activeTabId);
  if (prev) prev.lastActiveAt = Date.now();
  activeTabId = id;
  const nextTab = tabs.find(t => t.id === id);
  if (nextTab) nextTab.lastActiveAt = Date.now();
  ensureTabLoaded(nextTab);

  document.querySelectorAll('.tab').forEach(t => {
    t.classList.toggle('active', parseInt(t.dataset.id) === id);
  });

  syncTabStripActive(id);

  document.querySelectorAll('.tab-content').forEach(c => {
    c.classList.toggle('active', parseInt(c.dataset.id) === id);
  });
  const tab = tabs.find(t => t.id === id);
  if (tab) {
    document.getElementById('address-input').value = tab.isNew ? '' : (tab.displayUrl || tab.url || '');
    updateNavButtons();
    renderBookmarkBtn();
    const activeFrame = document.getElementById('frame-' + id);
    if (activeFrame) applyZoomToFrame(activeFrame, tab);
    updateZoomUi();
    if (document.getElementById('site-panel')?.classList.contains('open')) renderSitePanel();

    if (window.DevTools) setTimeout(() => DevTools.onTabChange(), 100);
    if (typeof updateTranslateButtonState === 'function') updateTranslateButtonState();
    saveTabsToStorage();
  }
}

function closeTab(id, e, immediate = false) {
  e && e.stopPropagation();
  if (_closingTabIds.has(id) && !immediate) return;
  const idx = tabs.findIndex(t => t.id === id);
  if (idx === -1) return;

  const finalizeClose = () => {
    _closingTabIds.delete(id);
    const curIdx = tabs.findIndex(t => t.id === id);
    if (curIdx === -1) return;
    const wasActive = activeTabId === id;
    tabs.splice(curIdx, 1);

    document.querySelector(`.strip-tab[data-id="${id}"]`)?.remove();
    document.querySelector(`.tab[data-id="${id}"]`)?.remove();
    const contentEl = document.querySelector(`.tab-content[data-id="${id}"]`);
    if (contentEl) {
      const frame = contentEl.querySelector('iframe');
      if (frame) { try { frame.src = 'about:blank'; } catch {} }
      contentEl.remove();
    }
    saveTabsToStorage();

    const groupTabs = getGroupTabs(activeGroupId);
    if (groupTabs.length === 0) {
      renderTabs();
      createTab(null, true);
      return;
    }

    renderTabs();
    if (wasActive) {
      const next = groupTabs[Math.min(curIdx, groupTabs.length - 1)] || groupTabs[groupTabs.length - 1];
      setActiveTab(next.id);
    } else {
      syncTabStripActive(activeTabId);
    }
  };

  const el = document.querySelector(`.strip-tab[data-id="${id}"]`);
  if (!immediate && el && !_prefersReducedMotion()) {
    _closingTabIds.add(id);
    const wasActive = activeTabId === id;
    const groupTabs = getGroupTabs(activeGroupId).filter(t => t.id !== id && !_closingTabIds.has(t.id));
    if (wasActive && groupTabs.length > 0) {
      const next = groupTabs[Math.min(idx, groupTabs.length - 1)] || groupTabs[groupTabs.length - 1];
      setActiveTab(next.id);
    }
    el.style.maxWidth = el.offsetWidth + 'px';
    void el.offsetWidth;
    el.classList.add('is-closing');
    setTimeout(finalizeClose, 190);
    return;
  }

  finalizeClose();
}

function newTab() {
  createTab(null, true);
}

function syncTabStripActive(id) {
  const list = document.getElementById('tab-strip-list');
  if (!list) return;
  list.querySelectorAll('.strip-tab').forEach(el => {
    const on = parseInt(el.dataset.id) === id;
    el.classList.toggle('active', on);
    el.setAttribute('aria-selected', on ? 'true' : 'false');
  });

  const el = list.querySelector('.strip-tab.active');
  if (!el) return;
  const lr = list.getBoundingClientRect();
  const tr = el.getBoundingClientRect();
  if (tr.left < lr.left || tr.right > lr.right) {
    el.scrollIntoView({ inline: 'nearest', block: 'nearest' });
  }
}

function renderTabs() {
  pruneEmptyChromeGroups();
  const visibleTabs = getGroupTabs(activeGroupId);
  updateTabGroupButton();

  const badge = document.getElementById('tab-count-badge');
  if (badge) badge.textContent = visibleTabs.length;

  const stripList = document.getElementById('tab-strip-list');
  if (!stripList) return;
  stripList.innerHTML = '';

  const orderedTabs = [];
  const emittedCgs = new Set();
  visibleTabs.forEach(tab => {
    const cg = getChromeGroup(tab.chromeGroupId);
    if (!cg) {
      orderedTabs.push(tab);
      return;
    }
    if (emittedCgs.has(cg.id)) return;
    emittedCgs.add(cg.id);
    visibleTabs.forEach(t => { if (t.chromeGroupId === cg.id) orderedTabs.push(t); });
  });

  const renderedCgChips = new Set();
  const CG_CHEV_SVG = '<span class="cg-chip-chev" aria-hidden="true"><svg width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round"><polyline points="6 9 12 15 18 9"/></svg></span>';
  const expandCgId = _expandingCgId;
  const enterCgId = _enteringCgId;
  _expandingCgId = null;
  _enteringCgId = null;
  let expandStagger = 0;

  orderedTabs.forEach((tab, idx) => {
    const cg = getChromeGroup(tab.chromeGroupId);
    if (cg && !renderedCgChips.has(cg.id)) {
      renderedCgChips.add(cg.id);
      const grpCount = orderedTabs.filter(t => t.chromeGroupId === cg.id).length;
      const chip = document.createElement('button');
      chip.type = 'button';
      chip.className = 'cg-chip'
        + (!cg.title ? ' is-unnamed' : '')
        + (cg.collapsed ? ' is-collapsed' : '')
        + (enterCgId === cg.id ? ' is-entering' : '');
      chip.dataset.cgId = cg.id;
      chip.style.setProperty('--cg-color', cg.color);
      chip.title = (cg.title || 'グループ') + '（クリックで開閉 / 右クリック・長押しで編集）';
      if (cg.title) {
        chip.innerHTML = `${cg.collapsed ? '<span class="cg-chip-dot"></span>' : ''}<span class="cg-chip-title">${escHtml(cg.title)}</span><span class="cg-chip-count">${grpCount}</span>${CG_CHEV_SVG}`;
      } else {
        chip.innerHTML = `${cg.collapsed ? '<span class="cg-chip-dot"></span>' : ''}<span class="cg-chip-count">${grpCount}</span>${CG_CHEV_SVG}`;
      }
      chip.addEventListener('click', (ev) => {
        ev.stopPropagation();
        toggleChromeGroupCollapse(cg.id);
      });
      chip.addEventListener('contextmenu', (ev) => {
        ev.preventDefault();
        ev.stopPropagation();
        openChromeGroupEditor(cg.id, chip);
      });
      chip.addEventListener('dblclick', (ev) => {
        ev.preventDefault();
        ev.stopPropagation();
        openChromeGroupEditor(cg.id, chip);
      });
      attachLongPress(chip, () => openChromeGroupEditor(cg.id, chip));

      chip.addEventListener('dragover', (ev) => {
        if (_dragTabId == null) return;
        ev.preventDefault();
        chip.classList.add('drag-over');
      });
      chip.addEventListener('dragleave', () => chip.classList.remove('drag-over'));
      chip.addEventListener('drop', (ev) => {
        ev.preventDefault();
        chip.classList.remove('drag-over');
        if (_dragTabId != null) {
          const movedId = _dragTabId;
          _dragTabId = null;
          assignTabToChromeGroup(movedId, cg.id);
        }
      });
      stripList.appendChild(chip);
    }

    if (cg && cg.collapsed) return;

    const prevTab = orderedTabs[idx - 1];
    const nextTab = orderedTabs[idx + 1];
    const isCgFirst = !!(cg && (!prevTab || prevTab.chromeGroupId !== cg.id));
    const isCgLast = !!(cg && (!nextTab || nextTab.chromeGroupId !== cg.id));

    const isEntering = _enteringTabIds.has(tab.id);
    if (isEntering) _enteringTabIds.delete(tab.id);
    const isCgExpanding = !!(cg && expandCgId === cg.id);

    const el = document.createElement('div');
    el.className = 'strip-tab'
      + (tab.id === activeTabId ? ' active' : '')
      + (tab.loading ? ' is-loading' : '')
      + (tab.isNew ? ' is-new' : '')
      + (tab.audible ? ' is-audible' : '')
      + (tab.muted ? ' is-muted' : '')
      + (tab.sleeping ? ' is-sleeping' : '')
      + (cg ? ' in-cg' : '')
      + (isCgFirst ? ' cg-first' : '')
      + (isCgLast ? ' cg-last' : '')
      + (isEntering ? ' is-entering' : '')
      + (isCgExpanding ? ' is-cg-expanding' : '');
    if (cg) {
      el.style.setProperty('--cg-color', cg.color);
      el.dataset.cgId = cg.id;
    }
    if (isCgExpanding) {
      el.style.animationDelay = Math.min(expandStagger * 22, 90) + 'ms';
      expandStagger++;
      el.addEventListener('animationend', () => {
        el.classList.remove('is-cg-expanding');
        el.style.animationDelay = '';
      }, { once: true });
    }
    if (isEntering) {
      el.addEventListener('animationend', () => el.classList.remove('is-entering'), { once: true });
    }
    el.dataset.id = tab.id;
    el.draggable = true;
    el.title = (tab.title || 'New Tab') + (tab.sleeping ? '（スリープ中）' : '');
    el.setAttribute('role', 'tab');
    el.setAttribute('aria-selected', tab.id === activeTabId ? 'true' : 'false');
    const iconHtml = tab.sleeping
      ? `<span class="strip-tab-sleep-badge" title="メモリ節約のためスリープ中" aria-hidden="true"><svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79z"/></svg></span>`
      : (tab.loading
        ? `<span class="strip-tab-spinner" aria-hidden="true"></span>`
        : (tab.favicon
          ? `<img class="strip-tab-favicon" src="${escHtml(tab.favicon)}" onerror="this.style.display='none'">`
          : `<svg class="strip-tab-favicon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" style="width:14px;height:14px;flex-shrink:0"><circle cx="12" cy="12" r="10"/></svg>`));
    const audioIcon = tab.muted ? AUDIO_SVG_MUTE : AUDIO_SVG_ON;
    const audioTitle = tab.muted ? 'ミュート解除' : 'このタブをミュート';
    el.innerHTML = `
      ${iconHtml}
      <span class="strip-tab-title">${escHtml(tab.title || (tab.isNew ? 'New Tab' : 'Loading…'))}</span>
      <button class="strip-tab-audio" type="button" title="${audioTitle}" aria-label="${audioTitle}"
              onclick="event.stopPropagation();toggleTabMute(${tab.id},event)">
        ${audioIcon}
      </button>
      <button class="strip-tab-close" type="button" title="タブを閉じる" aria-label="タブを閉じる"
              onclick="event.stopPropagation();closeTab(${tab.id},event)">
        <svg width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg>
      </button>
    `;
    el.addEventListener('click', ev => {
      if (ev.target.closest('.strip-tab-close') || ev.target.closest('.strip-tab-audio')) return;
      setActiveTab(tab.id);
    });
    el.addEventListener('contextmenu', ev => openTabContextMenu(tab, ev));
    attachLongPress(el, ev => openTabContextMenu(tab, ev), { ignoreSelector: '.strip-tab-close,.strip-tab-audio' });

    el.addEventListener('dragstart', ev => {
      _dragTabId = tab.id;
      el.classList.add('dragging');
      try { ev.dataTransfer.effectAllowed = 'move'; ev.dataTransfer.setData('text/plain', String(tab.id)); } catch {}
    });
    el.addEventListener('dragover', ev => {
      if (_dragTabId == null || _dragTabId === tab.id) return;
      ev.preventDefault();
      try { ev.dataTransfer.dropEffect = 'move'; } catch {}
      el.classList.add('drag-over');
    });
    el.addEventListener('dragleave', () => { el.classList.remove('drag-over'); });
    el.addEventListener('drop', ev => {
      ev.preventDefault();
      el.classList.remove('drag-over');
      if (_dragTabId == null || _dragTabId === tab.id) return;
      const fromIdx = tabs.findIndex(t => t.id === _dragTabId);
      const toIdx = tabs.findIndex(t => t.id === tab.id);
      if (fromIdx === -1 || toIdx === -1 || fromIdx === toIdx) return;
      const [moved] = tabs.splice(fromIdx, 1);
      moved.chromeGroupId = tab.chromeGroupId || null;
      tabs.splice(toIdx, 0, moved);
      _dragTabId = null;
      pruneEmptyChromeGroups();
      saveTabsToStorage();
      renderTabs();
    });
    el.addEventListener('dragend', () => {
      _dragTabId = null;
      stripList.querySelectorAll('.strip-tab,.cg-chip').forEach(n => n.classList.remove('dragging', 'drag-over'));
    });

    el.addEventListener('auxclick', ev => {
      if (ev.button === 1) { ev.preventDefault(); closeTab(tab.id, ev); }
    });
    stripList.appendChild(el);
  });

  syncTabStripActive(activeTabId);
}

function renderTabsModal() {}
function selectTabFromModal(id) { setActiveTab(id); }
function openTabsModal() {}
function closeTabsModal() {}
function closeTabsModalOutside(e) {}

async function shareCurrentPage() {
  const tab = tabs.find(t => t.id === activeTabId);
  const url = (tab && tab.url) ? tab.url : '';
  const title = (tab && tab.title) ? tab.title : document.title;
  if (!url) {
    if (typeof log === 'function') log('共有できるURLがありません', 'warn');
    return;
  }

  if (navigator.share) {
    try {
      await navigator.share({ title, url });
      return;
    } catch (e) {

      if (e && e.name === 'AbortError') return;
    }
  }

  try {
    await navigator.clipboard.writeText(url);
    if (typeof log === 'function') log('URLをコピーしました: ' + url, 'ok');
  } catch {
    if (typeof log === 'function') log('URLのコピーに失敗しました', 'err');
  }
}

function focusAddressInput() {
  const input = document.getElementById('address-input');
  if (input) {
    input.focus();
    input.select();
  }
}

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
      scheduleExtensions(iframe);
      onFrameLoad(tab.id, iframe);
      attachFrameTracker(tab.id, iframe);
      applyTabMuteToFrame(tab);
      attachLinkPrefetcher(iframe);
      if (typeof applyUserscriptsToFrame === 'function') applyUserscriptsToFrame(iframe, tab);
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
    if (typeof applyUserscriptsToFrame === 'function') applyUserscriptsToFrame(iframe, tab);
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
        scheduleExtensions(iframe);
        onFrameLoad(tabId, iframe);
        attachFrameTracker(tabId, iframe);
        applyTabMuteToFrame(tab);
        attachLinkPrefetcher(iframe);
        if (typeof applyUserscriptsToFrame === 'function') applyUserscriptsToFrame(iframe, tab);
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

function clearHistory() {
  if (!confirm('すべての履歴を削除しますか？')) return;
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
    '#userscript-panel',
  ].some(sel => document.querySelector(sel)?.classList.contains('open')) ||
    (document.getElementById('go-account-menu')?.style.display === 'block');
  scrim.classList.toggle('open', anyOpen);
}

function closeAllPanels() {
  ['#bookmark-panel', '#history-panel', '#more-options-panel', '#ext-panel', '#cookie-panel', '#site-panel', '#translate-panel', '#userscript-panel'].forEach(sel => {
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
  } else if (kind === 'userscript') {
    openUserscriptPanel();
  }
}
window.closeAllPanels = closeAllPanels;
window.openSinglePanel = openSinglePanel;

function toggleMoreOptions() {
  const panel = document.getElementById('more-options-panel');
  if (!panel) return;
  const willOpen = !panel.classList.contains('open');
  closeAllPanels();
  if (willOpen) {
    panel.classList.add('open');
    _syncMobileScrim();
  }
}

function toggleExtPanel() {
  const panel = document.getElementById('ext-panel');
  if (!panel) return;
  const willOpen = !panel.classList.contains('open');
  closeAllPanels();
  if (willOpen) {
    panel.classList.add('open');
    if (typeof updateTabSleepUi === 'function') updateTabSleepUi();
    if (typeof updateUserscriptCountUi === 'function') updateUserscriptCountUi();
    positionExtPanel();
    _syncMobileScrim();
  }
}
function positionExtPanel() {
  const panel = document.getElementById('ext-panel');
  const btn = document.getElementById('ext-btn');
  if (!panel || !btn) return;
  const r = btn.getBoundingClientRect();
  const w = panel.offsetWidth || 260;
  let left = r.left + r.width / 2 - w / 2;
  left = Math.max(8, Math.min(left, window.innerWidth - w - 8));
  panel.style.left = left + 'px';

  const h = panel.offsetHeight || 160;
  if (r.bottom + 4 + h + 8 <= window.innerHeight) {
    panel.style.top = (r.bottom + 4) + 'px';
    panel.style.bottom = 'auto';
  } else {
    panel.style.top = 'auto';
    panel.style.bottom = (window.innerHeight - r.top + 4) + 'px';
  }
}
window.addEventListener('resize', () => {
  const panel = document.getElementById('ext-panel');
  if (panel && panel.classList.contains('open')) positionExtPanel();
});
window.toggleExtPanel = toggleExtPanel;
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

const ADBLOCK_KEY = 'ext_adblock';

const AD_CSS_SELECTOR = (window.TC_AD_RULES && window.TC_AD_RULES.cssSelector) || 'ins.adsbygoogle';
function adblockEnabled() { return localStorage.getItem(ADBLOCK_KEY) !== 'false'; }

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
    const target = (_adFixedOverlayAncestor(el) || el);
    _adHide(target, st);
  }

  try {
    const slots = doc.querySelectorAll('[id^="prm_ad_"]');
    for (let i = 0; i < slots.length; i++) {
      const el = slots[i];
      const p = el.parentElement;
      if (p && p !== doc.body && !p.querySelector('img,a,article,h1,h2,h3,p')) _adHide(p, st);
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

function toggleAdblock() {
  localStorage.setItem(ADBLOCK_KEY, adblockEnabled() ? 'false' : 'true');
  syncAdblockToSW();
  updateAdblockBtn();
  document.querySelectorAll('iframe.browser-frame').forEach(f => {
    if (adblockEnabled()) { applyAdblock(f); return; }
    _adTeardown(f);
  });
}

function updateAdblockBtn() {
  const on = adblockEnabled();
  const sw = document.getElementById('ext-switch-adblock');
  if (sw) sw.classList.toggle('on', on);
  const row = document.getElementById('ext-row-adblock');
  if (row) row.classList.toggle('ext-off', !on);
}
window.toggleAdblock = toggleAdblock;
updateAdblockBtn();
syncAdblockToSW();

function applyAllExtensions(frame) {

  applyAdblock(frame);
  if (typeof applyUserscriptsToFrame === 'function' && frame) {
    const tid = Number(String(frame.id || '').replace(/^frame-/, ''));
    const tab = tabs.find(t => t.id === tid) || null;
    applyUserscriptsToFrame(frame, tab);
  }
}
function scheduleExtensions(frame) {
  applyAllExtensions(frame);
  setTimeout(() => applyAllExtensions(frame), 1500);
  setTimeout(() => applyAllExtensions(frame), 4000);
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
    subEl.textContent = adblockEnabled() ? 'このサイトで無効' : '全体で無効';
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
    label.textContent = 'Velo 未起動';
    pill.textContent = '未接続';
    if (cacheVal) cacheVal.textContent = '-';
    if (cacheSub) cacheSub.textContent = 'SW 未登録';
    return;
  }
  const tr = st.transport || {};
  if (tr.muxState === 'open') {
    dot.classList.add('is-mux');
    label.textContent = 'Velo 接続中';
    pill.textContent = 'Mux WS';
  } else if (tr.muxState === 'connecting') {
    dot.classList.add('is-warn');
    label.textContent = 'Velo 接続準備中';
    pill.textContent = 'Mux 待機';
  } else if ((tr.bareRequests || 0) > 0 || tr.lastTransport === 'bare') {
    dot.classList.add('is-bare');
    label.textContent = 'Velo 接続中';
    pill.textContent = 'Bare HTTP';
  } else {
    dot.classList.add('is-bare');
    label.textContent = 'Velo 待機中';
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
  if (!tab || tab.id === activeTabId || tab.isNew || tab.sleeping || tab.lazy || tab.audible) return false;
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
function collectTranslatableNodes(doc) {
  const nodes = [];
  if (!doc || !doc.body) return nodes;
  const walker = doc.createTreeWalker(doc.body, NodeFilter.SHOW_TEXT, {
    acceptNode(node) {
      const parent = node.parentElement;
      if (!parent) return NodeFilter.FILTER_REJECT;
      if (TRANSLATE_SKIP_TAGS.has(parent.tagName)) return NodeFilter.FILTER_REJECT;
      if (parent.closest && parent.closest('[translate="no"], .notranslate')) return NodeFilter.FILTER_REJECT;
      const txt = node.nodeValue || '';
      const trimmed = txt.trim();
      if (trimmed.length < 2) return NodeFilter.FILTER_SKIP;
      if (/^[\d\s.,:;!?/\\|@#$%^&*()_+\-=[\]{}<>~`"'・…]+$/.test(trimmed)) return NodeFilter.FILTER_SKIP;
      return NodeFilter.FILTER_ACCEPT;
    }
  });
  let n;
  while ((n = walker.nextNode())) {
    nodes.push(n);
    if (nodes.length >= 600) break;
  }
  return nodes;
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
    if (cur.length >= 25 || (cur.length > 0 && curLen + trimmed.length > 3200)) {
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
    if (statusEl) statusEl.textContent = `翻訳完了（${doneCount}箇所 → ${target}）`;
  } catch (e) {
    failed = true;
    if (statusEl) statusEl.textContent = '翻訳に失敗しました（接続を確認してください）';
  } finally {
    _translateInFlight = false;
    if (runBtn) runBtn.disabled = false;
    updateTranslateButtonState();
    if (!failed && statusEl) statusEl.textContent = `翻訳完了（${doneCount}箇所 → ${target}）`;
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

const USERSCRIPTS_KEY = 'libreda_userscripts';
let _usFormType = 'css';

function loadUserscripts() {
  try {
    const raw = JSON.parse(localStorage.getItem(USERSCRIPTS_KEY) || '[]');
    if (Array.isArray(raw)) return raw;
  } catch {}
  return [];
}

function saveUserscripts(list, skipSync) {
  try { localStorage.setItem(USERSCRIPTS_KEY, JSON.stringify(list)); } catch {}
  if (!skipSync && typeof TC_ACCOUNT !== 'undefined' && TC_ACCOUNT.currentUser && TC_ACCOUNT.currentUser() && typeof TC_ACCOUNT.saveUserscripts === 'function') {
    try { TC_ACCOUNT.saveUserscripts(list); } catch {}
  }
  updateUserscriptCountUi();
}

async function _syncUserscripts() {
  if (typeof TC_ACCOUNT === 'undefined' || !TC_ACCOUNT.currentUser || !TC_ACCOUNT.currentUser() || typeof TC_ACCOUNT.getUserscripts !== 'function') return;
  try {
    const remote = await TC_ACCOUNT.getUserscripts();
    if (Array.isArray(remote)) {
      saveUserscripts(remote, true);
      if (document.getElementById('userscript-panel')?.classList.contains('open') && typeof renderUserscriptList === 'function') {
        renderUserscriptList();
      }
      tabs.forEach(t => {
        if (t.isNew) return;
        const f = document.getElementById('frame-' + t.id);
        if (f) applyUserscriptsToFrame(f, t);
      });
    } else if (remote === undefined) {
      const local = loadUserscripts();
      if (local.length > 0) await TC_ACCOUNT.saveUserscripts(local);
    }
  } catch {}
}

function updateUserscriptCountUi() {
  const el = document.getElementById('ext-us-count');
  if (!el) return;
  const list = loadUserscripts();
  const activeCount = list.filter(r => r.enabled).length;
  el.textContent = String(activeCount);
}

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

function getCurrentTabHostname() {
  const tab = tabs.find(t => t.id === activeTabId);
  if (!tab || tab.isNew) return '';
  const iframe = getActiveProxiedIframe();
  const raw = resolveFrameRealUrl(iframe, tab);
  try { return new URL(raw).hostname.toLowerCase(); } catch { return ''; }
}

function normalizeUserscriptHostPattern(part) {
  let d = String(part || '').trim().toLowerCase();
  if (!d) return '';
  if (d === '*') return '*';
  if (/^https?:\/\//i.test(d)) {
    try { d = new URL(d).hostname.toLowerCase(); } catch {}
  } else {
    d = d.split(/[/?#]/)[0].replace(/:\d+$/, '');
  }
  return d.replace(/^\*\./, '').replace(/^www\./, '');
}

function matchUserscriptHost(pattern, hostname) {
  const p = String(pattern || '*').trim().toLowerCase();
  if (!p || p === '*') return true;
  if (!hostname) return false;
  const h = hostname.toLowerCase().replace(/^www\./, '');
  return p.split(',').some(part => {
    const d = normalizeUserscriptHostPattern(part);
    if (!d) return false;
    if (d === '*') return true;
    return h === d || h.endsWith('.' + d);
  });
}

function runUserscriptJs(win, doc, rule) {
  const code = String(rule.code || '');
  try {
    const fn = new Function('window', 'document', 'self', 'globalThis', 'with (window) {\n' + code + '\n}');
    fn.call(win, win, doc, win, win);
    return;
  } catch (e) {
    if (!(e instanceof SyntaxError)) {
      console.warn('[Libreda CustomJS]', rule.name, e);
      if (typeof addLog === 'function') addLog(`CustomJS エラー (${rule.name}): ${e.message || e}`, 'err');
      return;
    }
  }
  try {
    const fn2 = new Function('window', 'document', 'self', 'globalThis', code);
    fn2.call(win, win, doc, win, win);
  } catch (e2) {
    console.warn('[Libreda CustomJS]', rule.name, e2);
    if (typeof addLog === 'function') addLog(`CustomJS エラー (${rule.name}): ${e2.message || e2}`, 'err');
  }
}

function applyUserscriptsToFrame(iframe, tab) {
  if (!iframe) return;
  let doc, win;
  try {
    doc = iframe.contentDocument;
    win = iframe.contentWindow;
  } catch { return; }
  if (!doc || !doc.documentElement) return;
  try {
    if (win && win.location && win.location.href === 'about:blank') return;
  } catch {}

  const rawUrl = resolveFrameRealUrl(iframe, tab);
  let hostname = '';
  try { hostname = new URL(rawUrl).hostname.toLowerCase(); } catch {}

  const list = loadUserscripts();
  const activeCssIds = new Set();
  const activeJsIds = new Set();
  const styleRoot = doc.head || doc.documentElement;
  if (!(doc.__libredaUsRan instanceof Map)) doc.__libredaUsRan = new Map();

  list.forEach(rule => {
    if (!rule || !rule.enabled || !rule.code) return;
    if (!matchUserscriptHost(rule.host, hostname)) return;
    if (rule.type === 'css') {
      activeCssIds.add(rule.id);
      let style = null;
      doc.querySelectorAll('style[data-libreda-us]').forEach(el => {
        if (el.getAttribute('data-libreda-us') === rule.id) style = el;
      });
      if (!style) {
        style = doc.createElement('style');
        style.setAttribute('data-libreda-us', rule.id);
        styleRoot.appendChild(style);
      } else if (style.parentNode !== styleRoot) {
        styleRoot.appendChild(style);
      }
      if (style.textContent !== rule.code) style.textContent = rule.code;
    } else if (rule.type === 'js' && win) {
      activeJsIds.add(rule.id);
      if (doc.__libredaUsRan.get(rule.id) === rule.code) return;
      doc.__libredaUsRan.set(rule.id, rule.code);
      runUserscriptJs(win, doc, rule);
    }
  });

  doc.querySelectorAll('style[data-libreda-us]').forEach(el => {
    const id = el.getAttribute('data-libreda-us');
    if (!activeCssIds.has(id)) el.remove();
  });
  for (const id of Array.from(doc.__libredaUsRan.keys())) {
    if (!activeJsIds.has(id)) doc.__libredaUsRan.delete(id);
  }
}

function applyUserscriptsToAllTabs() {
  tabs.forEach(tab => {
    if (!tab || tab.isNew || tab.sleeping) return;
    const iframe = document.getElementById('frame-' + tab.id);
    if (iframe) applyUserscriptsToFrame(iframe, tab);
  });
}

function applyUserscriptsToActiveTab() {
  applyUserscriptsToAllTabs();
}

function setUserscriptFormType(type) {
  _usFormType = type === 'js' ? 'js' : 'css';
  const seg = document.getElementById('us-type-seg');
  if (seg) {
    seg.querySelectorAll('button[data-type]').forEach(b => {
      b.classList.toggle('active', b.dataset.type === _usFormType);
    });
  }
}

function resetUserscriptForm(prefillHost) {
  const idEl = document.getElementById('us-edit-id');
  const nameEl = document.getElementById('us-name');
  const hostEl = document.getElementById('us-host');
  const codeEl = document.getElementById('us-code');
  const cancelBtn = document.getElementById('us-cancel-btn');
  const saveBtn = document.getElementById('us-save-btn');
  if (idEl) idEl.value = '';
  if (nameEl) nameEl.value = '';
  if (hostEl) hostEl.value = prefillHost !== undefined ? prefillHost : (getCurrentTabHostname() || '*');
  if (codeEl) codeEl.value = '';
  if (cancelBtn) cancelBtn.style.display = 'none';
  if (saveBtn) saveBtn.textContent = '保存して適用';
  setUserscriptFormType('css');
}

function renderUserscriptList() {
  const container = document.getElementById('us-list');
  if (!container) return;
  const list = loadUserscripts();
  if (!list.length) {
    container.innerHTML = '<div class="us-empty">ルールはまだありません。上のプリセットまたは下のフォームから追加できます。</div>';
    return;
  }
  container.innerHTML = list.map(r => `
    <div class="us-item" data-us-id="${escHtml(r.id)}">
      <div class="us-item-meta">
        <div class="us-item-name">${escHtml(r.name)}</div>
        <div class="us-item-sub">
          <span class="us-type-pill">${r.type === 'js' ? 'JS' : 'CSS'}</span>
          <span>${escHtml(r.host || '*')}</span>
        </div>
      </div>
      <span class="ext-switch ${r.enabled ? 'on' : ''}" role="switch" aria-checked="${r.enabled ? 'true' : 'false'}"
            onclick="event.stopPropagation();toggleUserscriptRule('${escHtml(r.id)}')" title="${r.enabled ? '無効化' : '有効化'}"></span>
      <button type="button" class="us-item-btn" onclick="event.stopPropagation();editUserscriptRule('${escHtml(r.id)}')" title="編集" aria-label="編集">
        <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 20h9"/><path d="M16.5 3.5a2.121 2.121 0 0 1 3 3L7 19l-4 1 1-4L16.5 3.5z"/></svg>
      </button>
      <button type="button" class="us-item-btn danger" onclick="event.stopPropagation();deleteUserscriptRule('${escHtml(r.id)}')" title="削除" aria-label="削除">
        <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="3 6 5 6 21 6"/><path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6"/></svg>
      </button>
    </div>
  `).join('');
}

function openUserscriptPanel(prefillCurrentHost) {
  const panel = document.getElementById('userscript-panel');
  if (!panel) return;
  closeAllPanels();
  resetUserscriptForm(prefillCurrentHost ? (getCurrentTabHostname() || '*') : (getCurrentTabHostname() || '*'));
  renderUserscriptList();
  panel.classList.add('open');
  positionPanelNearBtn(panel, document.getElementById('ext-btn') || document.getElementById('more-options-btn'), 360);
  _syncMobileScrim();
}

function saveUserscriptFromForm(e) {
  if (e) e.preventDefault();
  const idEl = document.getElementById('us-edit-id');
  const name = String(document.getElementById('us-name')?.value || '').trim();
  const host = String(document.getElementById('us-host')?.value || '*').trim() || '*';
  const code = String(document.getElementById('us-code')?.value || '').trim();
  if (!name || !code) return;

  const list = loadUserscripts();
  const editId = idEl && idEl.value;
  if (editId) {
    const idx = list.findIndex(r => r.id === editId);
    if (idx >= 0) {
      list[idx] = { ...list[idx], name, host, type: _usFormType, code };
    }
  } else {
    list.push({
      id: 'us-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 6),
      name,
      host,
      type: _usFormType,
      code,
      enabled: true,
    });
  }
  saveUserscripts(list);
  renderUserscriptList();
  resetUserscriptForm();
  applyUserscriptsToActiveTab();
  if (typeof showToast === 'function') showToast('カスタムルールを保存して適用しました');
}

function toggleUserscriptRule(id) {
  const list = loadUserscripts();
  const item = list.find(r => r.id === id);
  if (!item) return;
  item.enabled = !item.enabled;
  saveUserscripts(list);
  renderUserscriptList();
  applyUserscriptsToActiveTab();
}

function editUserscriptRule(id) {
  const list = loadUserscripts();
  const item = list.find(r => r.id === id);
  if (!item) return;
  document.getElementById('us-edit-id').value = item.id;
  document.getElementById('us-name').value = item.name;
  document.getElementById('us-host').value = item.host || '*';
  document.getElementById('us-code').value = item.code || '';
  setUserscriptFormType(item.type);
  const cancelBtn = document.getElementById('us-cancel-btn');
  const saveBtn = document.getElementById('us-save-btn');
  if (cancelBtn) cancelBtn.style.display = '';
  if (saveBtn) saveBtn.textContent = '更新して適用';
}

function deleteUserscriptRule(id) {
  const list = loadUserscripts().filter(r => r.id !== id);
  saveUserscripts(list);
  renderUserscriptList();
  applyUserscriptsToActiveTab();
}

const USERSCRIPT_PRESETS = {
  unlock_copy: {
    name: 'コピー禁止解除',
    host: '*',
    type: 'js',
    code:
      '(function(){' +
      'var evs=["contextmenu","copy","cut","selectstart","dragstart"];' +
      'var clear=function(el){if(!el)return;evs.forEach(function(ev){try{el["on"+ev]=null;}catch(e){}});};' +
      'clear(window);clear(document);clear(document.body);' +
      'document.querySelectorAll("[oncontextmenu],[oncopy],[oncut],[onselectstart],[ondragstart]").forEach(clear);' +
      'if(!window.__libredaUnlockCopy){' +
      'window.__libredaUnlockCopy=true;' +
      'evs.forEach(function(ev){' +
      'window.addEventListener(ev,function(e){e.stopPropagation();},true);' +
      'document.addEventListener(ev,function(e){e.stopPropagation();},true);' +
      '});' +
      'window.addEventListener("keydown",function(e){' +
      'if((e.ctrlKey||e.metaKey)&&/^[cax]$/i.test(e.key||""))e.stopPropagation();' +
      '},true);' +
      '}' +
      'if(!document.querySelector("style[data-libreda-unlock-copy]")){' +
      'var s=document.createElement("style");' +
      's.setAttribute("data-libreda-unlock-copy","1");' +
      's.textContent="*,*::before,*::after{user-select:text!important;-webkit-user-select:text!important;-moz-user-select:text!important;-ms-user-select:text!important;-webkit-touch-callout:default!important;}";' +
      '(document.head||document.documentElement).appendChild(s);' +
      '}' +
      '})();',
  },
};

function addUserscriptPreset(key) {
  const preset = USERSCRIPT_PRESETS[key];
  if (!preset) return;
  const host = preset.host === '__CURRENT__' ? (getCurrentTabHostname() || '*') : preset.host;
  const list = loadUserscripts();
  const existing = list.find(r => r && r.name === preset.name && (r.host || '*') === host && r.type === preset.type);
  if (existing) {
    existing.code = preset.code;
    existing.enabled = true;
  } else {
    list.push({
      id: 'us-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 6),
      name: preset.name,
      host,
      type: preset.type,
      code: preset.code,
      enabled: true,
    });
  }
  saveUserscripts(list);
  renderUserscriptList();
  applyUserscriptsToActiveTab();
  if (typeof showToast === 'function') showToast(`「${preset.name}」を追加して適用しました`);
}

window.openUserscriptPanel = openUserscriptPanel;
window.saveUserscriptFromForm = saveUserscriptFromForm;
window.setUserscriptFormType = setUserscriptFormType;
window.resetUserscriptForm = resetUserscriptForm;
window.toggleUserscriptRule = toggleUserscriptRule;
window.editUserscriptRule = editUserscriptRule;
window.deleteUserscriptRule = deleteUserscriptRule;
window.addUserscriptPreset = addUserscriptPreset;
window.applyUserscriptsToFrame = applyUserscriptsToFrame;
window.updateUserscriptCountUi = updateUserscriptCountUi;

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
