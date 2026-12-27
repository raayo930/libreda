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

// ホーム画面で先読みされた場合は、開かれるまでここで待つ。
// 待つ間はタブを表示しないので、ページの読み込みやタブの保存は起きない
function _waitForActivation() {
  let frame = null;
  try { frame = window.frameElement; } catch {}
  if (!frame || frame.dataset.preload !== '1') return Promise.resolve();
  return new Promise(resolve => window.addEventListener('tc:activate', resolve, { once: true }));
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
            _syncSiteZoom(),
            (window.LIBREDA_SHORTCUTS && LIBREDA_SHORTCUTS.syncFromAccount) ? LIBREDA_SHORTCUTS.syncFromAccount() : Promise.resolve(),
          ]), 5000, 'syncExtendedData');
        } catch (e) {
          try { console.warn('[go] syncExtendedData timeout/fail:', e && e.message); } catch {}
        }
      }
    }

    _showLoading('プロキシを準備しています...');
    await Promise.all([purgePromise, proxyPromise, xr1Promise]);

    try { localStorage.removeItem('tc_yt_edu_keys_v1'); } catch {}

    _showLoading('タブを復元しています...');
    try {
      await _withTimeout(loadTabsFromStorage(), 8000, 'loadTabsFromStorage');
    } catch (e) {
      try { console.warn('[go] loadTabsFromStorage timeout/fail:', e && e.message); } catch {}
    }

    _hideLoading();
    await _waitForActivation();

    // 開く URL は、開かれた時点のものを読む
    const plainInitial = sessionStorage.getItem('xrInitialUrl');
    sessionStorage.removeItem('xrInitialUrl');
    const initialURL = sessionStorage.getItem('uvURL');
    sessionStorage.removeItem('uvURL');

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
    drainExternalHistory();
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
