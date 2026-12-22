(function () {
  const STORAGE_KEY = 'libreda_shortcuts';
  const MAX_SHORTCUTS = 12;

  const DEFAULT_SHORTCUTS = [
    { id: 'sc-google',  name: 'Google',  url: 'https://google.com' },
    { id: 'sc-youtube', name: 'YouTube', url: 'https://youtube.com' },
    { id: 'sc-discord', name: 'Discord', url: 'https://discord.com' },
    { id: 'sc-github',  name: 'GitHub',  url: 'https://github.com' },
  ];

  const BRAND_SVGS = {
    'google.com': '<svg width="24" height="24" viewBox="0 0 24 24"><path fill="#4285F4" d="M23.745 12.27c0-.7-.06-1.4-.19-2.07H12v4.51h6.6c-.29 1.52-1.14 2.82-2.4 3.68v3.05h3.88c2.27-2.09 3.665-5.17 3.665-9.17z"/><path fill="#34A853" d="M12 24c3.24 0 5.95-1.08 7.93-2.91l-3.88-3.05c-1.08.72-2.45 1.16-4.05 1.16-3.12 0-5.77-2.11-6.72-4.96H1.29v3.14C3.26 21.3 7.31 24 12 24z"/><path fill="#FBBC05" d="M5.28 14.24c-.24-.72-.38-1.49-.38-2.24s.14-1.52.38-2.24V6.62H1.29C.47 8.24 0 10.06 0 12s.47 3.76 1.29 5.38l3.99-3.14z"/><path fill="#EA4335" d="M12 4.75c1.77 0 3.35.61 4.6 1.8l3.42-3.42C17.95 1.19 15.24 0 12 0 7.31 0 3.26 2.7 1.29 6.62l3.99 3.14c.95-2.85 3.6-4.96 6.72-4.96z"/></svg>',
    'youtube.com': '<svg width="24" height="24" viewBox="0 0 24 24"><path fill="#FF0000" d="M23.5 6.2a3 3 0 0 0-2.1-2.1C19.5 3.5 12 3.5 12 3.5s-7.5 0-9.4.6A3 3 0 0 0 .5 6.2 31.4 31.4 0 0 0 0 12a31.4 31.4 0 0 0 .5 5.8 3 3 0 0 0 2.1 2.1c1.9.6 9.4.6 9.4.6s7.5 0 9.4-.6a3 3 0 0 0 2.1-2.1A31.4 31.4 0 0 0 24 12a31.4 31.4 0 0 0-.5-5.8z"/><polygon fill="#FFFFFF" points="9.6,15.6 15.8,12 9.6,8.4"/></svg>',
    'discord.com': '<svg width="24" height="24" viewBox="0 0 24 24"><path fill="#5865F2" d="M20.317 4.37a19.79 19.79 0 0 0-4.885-1.515.074.074 0 0 0-.079.037c-.21.375-.444.865-.608 1.25a18.27 18.27 0 0 0-5.487 0 12.64 12.64 0 0 0-.617-1.25.077.077 0 0 0-.079-.037A19.74 19.74 0 0 0 3.677 4.37a.07.07 0 0 0-.032.027C.533 9.046-.32 13.58.099 18.057a.082.082 0 0 0 .031.057 19.9 19.9 0 0 0 5.993 3.03.078.078 0 0 0 .084-.028c.462-.63.874-1.295 1.226-1.994a.076.076 0 0 0-.041-.106 13.11 13.11 0 0 1-1.872-.892.077.077 0 0 1-.008-.128c.126-.094.252-.192.372-.291a.074.074 0 0 1 .078-.01c3.927 1.793 8.18 1.793 12.061 0a.074.074 0 0 1 .078.01c.12.099.246.198.373.292a.077.077 0 0 1-.006.127 12.3 12.3 0 0 1-1.873.892.077.077 0 0 0-.041.107c.36.698.772 1.362 1.225 1.993a.076.076 0 0 0 .084.028 19.84 19.84 0 0 0 6.002-3.03.077.077 0 0 0 .032-.054c.5-5.177-.838-9.674-3.549-13.66a.061.061 0 0 0-.031-.029zM8.02 15.33c-1.183 0-2.157-1.086-2.157-2.419 0-1.333.956-2.419 2.157-2.419 1.21 0 2.176 1.096 2.157 2.42 0 1.333-.956 2.418-2.157 2.418zm7.975 0c-1.183 0-2.157-1.086-2.157-2.419 0-1.333.955-2.419 2.157-2.419 1.21 0 2.176 1.096 2.157 2.42 0 1.333-.946 2.418-2.157 2.418z"/></svg>',
    'github.com': '<svg width="24" height="24" viewBox="0 0 24 24"><path fill="var(--text, #e8eaed)" d="M12 .3a12 12 0 0 0-3.79 23.38c.6.11.82-.26.82-.58v-2.02c-3.34.73-4.04-1.61-4.04-1.61-.55-1.39-1.33-1.76-1.33-1.76-1.09-.74.08-.73.08-.73 1.2.09 1.84 1.24 1.84 1.24 1.07 1.83 2.81 1.3 3.49 1 .11-.78.42-1.3.76-1.6-2.67-.3-5.47-1.33-5.47-5.93 0-1.31.47-2.38 1.24-3.22-.12-.3-.54-1.52.12-3.18 0 0 1.01-.32 3.3 1.23a11.5 11.5 0 0 1 6.01 0c2.29-1.55 3.3-1.23 3.3-1.23.66 1.66.24 2.88.12 3.18.77.84 1.24 1.91 1.24 3.22 0 4.61-2.81 5.62-5.48 5.92.43.37.81 1.1.81 2.22v3.29c0 .32.22.7.82.58A12 12 0 0 0 12 .3z"/></svg>',
    'x.com': '<svg width="22" height="22" viewBox="0 0 24 24"><path fill="var(--text, #e8eaed)" d="M18.244 2.25h3.308l-7.227 8.26 8.502 11.24H16.17l-5.214-6.817L4.99 21.75H1.68l7.73-8.835L1.254 2.25H8.08l4.713 6.231zm-1.161 17.52h1.833L7.084 4.126H5.117z"/></svg>',
    'twitter.com': '<svg width="22" height="22" viewBox="0 0 24 24"><path fill="var(--text, #e8eaed)" d="M18.244 2.25h3.308l-7.227 8.26 8.502 11.24H16.17l-5.214-6.817L4.99 21.75H1.68l7.73-8.835L1.254 2.25H8.08l4.713 6.231zm-1.161 17.52h1.833L7.084 4.126H5.117z"/></svg>',
    'nicovideo.jp': '<svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="var(--text, #e8eaed)" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="6" width="18" height="13" rx="2"/><path d="M8 2l4 4 4-4"/><circle cx="9.5" cy="12.5" r="1.2" fill="currentColor"/><circle cx="14.5" cy="12.5" r="1.2" fill="currentColor"/></svg>',
  };

  const BADGE_COLORS = ['#8ab4f8', '#81c995', '#fdd663', '#f28b82', '#c58af9', '#78d9ec'];

  function _esc(s) {
    return String(s || '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  }

  function normalizeUrl(raw) {
    let s = String(raw || '').trim();
    if (!s) return '';
    if (!/^https?:\/\//i.test(s)) s = 'https://' + s;
    try {
      const u = new URL(s);
      if (u.protocol !== 'http:' && u.protocol !== 'https:') return '';
      return u.toString();
    } catch {
      return '';
    }
  }

  function faviconUrl(url) {
    try {
      const host = new URL(url).hostname.toLowerCase();
      if (!host || host === 'localhost') return '';
      return '/api/favicon?host=' + encodeURIComponent(host);
    } catch {
      return '';
    }
  }

  function load() {
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (!raw) return DEFAULT_SHORTCUTS.map(s => Object.assign({}, s));
      const parsed = JSON.parse(raw);
      if (!Array.isArray(parsed)) return DEFAULT_SHORTCUTS.map(s => Object.assign({}, s));
      return parsed
        .filter(s => s && typeof s.url === 'string' && s.url.trim())
        .slice(0, MAX_SHORTCUTS)
        .map((s, i) => {
          const url = s.url.trim();
          const favicon = (typeof s.favicon === 'string' && s.favicon.trim()) ? s.favicon.trim() : faviconUrl(url);
          return {
            id: s.id || ('sc-' + i + '-' + Date.now()),
            name: String(s.name || url).trim().slice(0, 24),
            url,
            favicon,
          };
        });
    } catch {
      return DEFAULT_SHORTCUTS.map(s => Object.assign({}, s));
    }
  }

  function save(list, opts) {
    const clean = (Array.isArray(list) ? list : []).slice(0, MAX_SHORTCUTS).map(s => ({
      id: s.id,
      name: s.name,
      url: s.url,
      favicon: (typeof s.favicon === 'string' && s.favicon.trim()) ? s.favicon.trim() : faviconUrl(s.url),
    }));
    try { localStorage.setItem(STORAGE_KEY, JSON.stringify(clean)); } catch {}
    if (!(opts && opts.skipSync) && window.TC_ACCOUNT && typeof window.TC_ACCOUNT.currentUser === 'function' && window.TC_ACCOUNT.currentUser() && typeof window.TC_ACCOUNT.saveShortcuts === 'function') {
      try { window.TC_ACCOUNT.saveShortcuts(clean); } catch {}
    }
    return clean;
  }

  function reset(opts) {
    try { localStorage.removeItem(STORAGE_KEY); } catch {}
    if (!(opts && opts.skipSync) && window.TC_ACCOUNT && typeof window.TC_ACCOUNT.currentUser === 'function' && window.TC_ACCOUNT.currentUser() && typeof window.TC_ACCOUNT.saveShortcuts === 'function') {
      try { window.TC_ACCOUNT.saveShortcuts(null); } catch {}
    }
    return load();
  }

  function applyRemote(list) {
    if (list === null) return reset({ skipSync: true });
    if (Array.isArray(list)) return save(list, { skipSync: true });
    return load();
  }

  async function syncFromAccount() {
    if (!window.TC_ACCOUNT || typeof window.TC_ACCOUNT.currentUser !== 'function' || !window.TC_ACCOUNT.currentUser()) return false;
    if (typeof window.TC_ACCOUNT.getShortcuts !== 'function') return false;
    try {
      const remote = await window.TC_ACCOUNT.getShortcuts();
      if (Array.isArray(remote) || remote === null) {
        applyRemote(remote);
        return true;
      }
      if (remote === undefined && isCustomized()) {
        await window.TC_ACCOUNT.saveShortcuts(load());
      }
    } catch {}
    return false;
  }

  function isCustomized() {
    try { return localStorage.getItem(STORAGE_KEY) !== null; } catch { return false; }
  }

  function badgeSvgHtml(sc, host) {
    const ch = (String(sc.name || host || '?').trim().charAt(0) || '?').toUpperCase();
    let hash = 0;
    const src = host || sc.name || 'x';
    for (let i = 0; i < src.length; i++) hash = ((hash << 5) - hash + src.charCodeAt(i)) | 0;
    const color = BADGE_COLORS[Math.abs(hash) % BADGE_COLORS.length];
    return '<svg width="26" height="26" viewBox="0 0 26 26" aria-hidden="true">' +
      '<circle cx="13" cy="13" r="12" fill="' + color + '" fill-opacity="0.16" stroke="' + color + '" stroke-opacity="0.45" stroke-width="1"/>' +
      '<text x="13" y="17.5" text-anchor="middle" font-size="13" font-weight="600" font-family="Inter,system-ui,sans-serif" fill="' + color + '">' + _esc(ch) + '</text>' +
      '</svg>';
  }

  function iconHtml(sc) {
    let host = '';
    try { host = new URL(sc.url).hostname.replace(/^www\./, '').toLowerCase(); } catch {}
    for (const key of Object.keys(BRAND_SVGS)) {
      if (host === key || host.endsWith('.' + key)) return BRAND_SVGS[key];
    }
    const fallback = badgeSvgHtml(sc, host);
    const fav = (sc && typeof sc.favicon === 'string' && sc.favicon.trim()) ? sc.favicon.trim() : faviconUrl(sc && sc.url);
    if (fav) {
      return '<img class="sc-favicon-img" src="' + _esc(fav) + '" alt="" loading="lazy" decoding="async" ' +
        'onerror="this.style.display=\'none\';if(this.nextElementSibling)this.nextElementSibling.style.display=\'inline-flex\';">' +
        '<span class="sc-favicon-fallback" style="display:none;align-items:center;justify-content:center;">' + fallback + '</span>';
    }
    return fallback;
  }

  window.LIBREDA_SHORTCUTS = {
    MAX_SHORTCUTS,
    load,
    save,
    reset,
    applyRemote,
    syncFromAccount,
    isCustomized,
    normalizeUrl,
    faviconUrl,
    iconHtml,
  };
})();
