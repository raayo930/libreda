(function () {
  'use strict';

  const DEFAULT_CUSTOM = {
    bg: '#1c1e24',
    surface: '#262932',
    accent: '#8ab4f8',
    text: '#e8eaed',
  };

  const CUSTOM_PRESETS = {
    midnight: { label: 'ミッドナイト', bg: '#151821', surface: '#1e2230', accent: '#7aa2f7', text: '#e5e9f0' },
    forest:   { label: 'ディープグリーン', bg: '#161f1c', surface: '#202d28', accent: '#6ec89b', text: '#e4ede8' },
    warm:     { label: 'ウォームライト', bg: '#f6f3ee', surface: '#ffffff', accent: '#c06c3e', text: '#24211e' },
    mono:     { label: 'モノクロ', bg: '#141414', surface: '#1f1f1f', accent: '#d4d4d4', text: '#f0f0f0' },
  };

  function svgDataUri(svg) {
    return 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(svg);
  }

  const CLOAK_PRESETS = {
    default: {
      label: 'デフォルト (Libreda)',
      title: '',
      icon: '',
    },
    google: {
      label: 'Google',
      title: 'Google',
      icon: svgDataUri('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 48 48"><path fill="#EA4335" d="M24 9.5c3.5 0 6.7 1.2 9.2 3.6l6.9-6.9C35.9 2.4 30.4 0 24 0 14.6 0 6.5 5.4 2.6 13.2l8 6.2C12.5 13.5 17.8 9.5 24 9.5z"/><path fill="#4285F4" d="M46.5 24.5c0-1.6-.1-3.2-.4-4.7H24v9h12.7c-.6 3-2.3 5.5-4.9 7.2l7.6 5.9c4.4-4.1 7.1-10.1 7.1-17.4z"/><path fill="#FBBC05" d="M10.6 28.6A14.5 14.5 0 0 1 9.8 24c0-1.6.3-3.2.8-4.6l-8-6.2A24 24 0 0 0 0 24c0 3.9.9 7.5 2.6 10.8l8-6.2z"/><path fill="#34A853" d="M24 48c6.5 0 11.9-2.1 15.9-5.8l-7.6-5.9c-2.1 1.4-4.9 2.3-8.3 2.3-6.2 0-11.5-4-13.4-9.6l-8 6.2C6.5 42.6 14.6 48 24 48z"/></svg>'),
    },
    gmail: {
      label: 'Gmail',
      title: '受信トレイ - Gmail',
      icon: svgDataUri('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 48 48"><rect width="48" height="48" rx="8" fill="#ffffff"/><path fill="#EA4335" d="M8 14v20h6V22l10 7.5L34 22v12h6V14l-16 12z"/><path fill="#C5221F" d="M8 14l6 4.5V34H8z"/><path fill="#34A853" d="M40 14l-6 4.5V34h6z"/></svg>'),
    },
    classroom: {
      label: 'Google Classroom',
      title: 'ホーム - Classroom',
      icon: svgDataUri('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 48 48"><rect x="4" y="8" width="40" height="32" rx="4" fill="#0F9D58"/><rect x="8" y="12" width="32" height="24" rx="2" fill="#137333"/><circle cx="24" cy="21" r="4.5" fill="#fff"/><path d="M16 32c0-4 3.6-6.5 8-6.5s8 2.5 8 6.5" fill="#fff"/><rect x="28" y="33" width="9" height="3" rx="1" fill="#F4B400"/></svg>'),
    },
    drive: {
      label: 'Google ドライブ',
      title: 'マイドライブ - Google ドライブ',
      icon: svgDataUri('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 48 48"><path fill="#0066DA" d="M16.5 8L4 30l6.5 11L23 19z"/><path fill="#00AC47" d="M31.5 8H16.5l12.5 22h15z"/><path fill="#EA4335" d="M10.5 41h27l6.5-11h-27z"/></svg>'),
    },
    wikipedia: {
      label: 'Wikipedia',
      title: 'Wikipedia',
      icon: svgDataUri('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 48 48"><rect width="48" height="48" rx="8" fill="#ffffff"/><text x="24" y="34" text-anchor="middle" font-family="Georgia,serif" font-size="28" font-weight="700" fill="#111111">W</text></svg>'),
    },
  };

  function clamp(n, min, max) {
    return Math.max(min, Math.min(max, n));
  }

  function hexToRgb(hex) {
    const clean = String(hex || '').replace('#', '').trim();
    if (!/^[0-9a-fA-F]{6}$/.test(clean)) return null;
    return {
      r: parseInt(clean.slice(0, 2), 16),
      g: parseInt(clean.slice(2, 4), 16),
      b: parseInt(clean.slice(4, 6), 16),
    };
  }

  function rgbToHex(r, g, b) {
    return '#' + [r, g, b].map((v) => clamp(Math.round(v), 0, 255).toString(16).padStart(2, '0')).join('');
  }

  function mixHex(a, b, ratio) {
    const c1 = hexToRgb(a);
    const c2 = hexToRgb(b);
    if (!c1 || !c2) return a;
    return rgbToHex(
      c1.r + (c2.r - c1.r) * ratio,
      c1.g + (c2.g - c1.g) * ratio,
      c1.b + (c2.b - c1.b) * ratio
    );
  }

  function isLightHex(hex) {
    const c = hexToRgb(hex);
    if (!c) return false;
    const lum = (0.299 * c.r + 0.587 * c.g + 0.114 * c.b) / 255;
    return lum > 0.56;
  }

  function getCustomTheme() {
    try {
      const raw = JSON.parse(localStorage.getItem('go_custom_theme') || '{}');
      return {
        bg: hexToRgb(raw.bg) ? raw.bg : DEFAULT_CUSTOM.bg,
        surface: hexToRgb(raw.surface) ? raw.surface : DEFAULT_CUSTOM.surface,
        accent: hexToRgb(raw.accent) ? raw.accent : DEFAULT_CUSTOM.accent,
        text: hexToRgb(raw.text) ? raw.text : DEFAULT_CUSTOM.text,
      };
    } catch {
      return { ...DEFAULT_CUSTOM };
    }
  }

  function saveCustomTheme(cfg) {
    const clean = {
      bg: hexToRgb(cfg && cfg.bg) ? cfg.bg : DEFAULT_CUSTOM.bg,
      surface: hexToRgb(cfg && cfg.surface) ? cfg.surface : DEFAULT_CUSTOM.surface,
      accent: hexToRgb(cfg && cfg.accent) ? cfg.accent : DEFAULT_CUSTOM.accent,
      text: hexToRgb(cfg && cfg.text) ? cfg.text : DEFAULT_CUSTOM.text,
    };
    localStorage.setItem('go_custom_theme', JSON.stringify(clean));
    return clean;
  }

  const LIGHT_VARS = {
    '--bg': '#f3f4f8',
    '--sidebar-bg': '#eceff5',
    '--surface': '#ffffff',
    '--surface2': '#e9ecf3',
    '--surface3': '#dfe4ef',
    '--border': 'rgba(20, 25, 38, 0.12)',
    '--border-hover': 'rgba(20, 25, 38, 0.24)',
    '--text': '#1f2430',
    '--muted': '#5f687e',
    '--accent': '#3b6ef6',
    '--active-bg': '#e2e7f2',
    '--active-border': 'rgba(20, 25, 38, 0.16)',
    '--ts-bg': '#e6e9f0',
    '--ts-tab-bg': '#d8dce7',
    '--ts-tab-active': '#f3f4f8',
    '--ts-tab-text': '#5f687e',
    '--ts-tab-active-text': '#1f2430',
    '--ts-border': '#cfd5e4',
    '--nav-bg': '#ffffff',
    '--nav-border': '#dde1eb',
    '--addr-bg': '#eef0f5',
    '--addr-text': '#1c1c1e',
    '--addr-placeholder': '#7a8190',
    '--nav-btn-color': '#3a3d46',
    '--nav-btn-hover-bg': 'rgba(30, 35, 50, 0.08)',
  };

  const MANAGED_VARS = Object.keys(LIGHT_VARS);

  function clearInlineThemeVars(root) {
    MANAGED_VARS.forEach((k) => root.style.removeProperty(k));
  }

  function applyTheme(mode) {
    const root = document.documentElement;
    const targetMode = mode || localStorage.getItem('go_theme') || 'dark';
    clearInlineThemeVars(root);

    let resolved = targetMode;
    if (targetMode === 'system') {
      resolved = window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
    }

    if (targetMode === 'custom') {
      const c = getCustomTheme();
      const light = isLightHex(c.bg);
      const surface2 = mixHex(c.surface, light ? '#000000' : '#ffffff', light ? 0.07 : 0.09);
      const surface3 = mixHex(c.surface, light ? '#000000' : '#ffffff', light ? 0.13 : 0.16);
      const tsBg = mixHex(c.bg, '#000000', light ? 0.05 : 0.18);
      const muted = mixHex(c.text, c.bg, 0.42);
      const border = light ? 'rgba(18, 22, 32, 0.13)' : 'rgba(255, 255, 255, 0.11)';
      const borderHover = light ? 'rgba(18, 22, 32, 0.25)' : 'rgba(255, 255, 255, 0.22)';
      const vars = {
        '--bg': c.bg,
        '--sidebar-bg': tsBg,
        '--surface': c.surface,
        '--surface2': surface2,
        '--surface3': surface3,
        '--border': border,
        '--border-hover': borderHover,
        '--text': c.text,
        '--muted': muted,
        '--accent': c.accent,
        '--active-bg': surface2,
        '--active-border': borderHover,
        '--ts-bg': tsBg,
        '--ts-tab-bg': surface2,
        '--ts-tab-active': c.bg,
        '--ts-tab-text': muted,
        '--ts-tab-active-text': c.text,
        '--ts-border': border,
        '--nav-bg': c.surface,
        '--nav-border': border,
        '--addr-bg': surface2,
        '--addr-text': c.text,
        '--addr-placeholder': muted,
        '--nav-btn-color': muted,
        '--nav-btn-hover-bg': light ? 'rgba(0,0,0,0.07)' : 'rgba(255,255,255,0.09)',
      };
      Object.keys(vars).forEach((k) => root.style.setProperty(k, vars[k]));
      root.setAttribute('data-theme', light ? 'light' : 'dark');
      root.setAttribute('data-custom-theme', '1');
      updateThemeColorMeta(tsBg);
      return;
    }

    root.removeAttribute('data-custom-theme');
    root.setAttribute('data-theme', resolved);
    if (resolved === 'light') {
      Object.keys(LIGHT_VARS).forEach((k) => root.style.setProperty(k, LIGHT_VARS[k]));
      updateThemeColorMeta(LIGHT_VARS['--ts-bg']);
    } else {
      updateThemeColorMeta('#1a1b1e');
    }
  }

  function updateThemeColorMeta(color) {
    const meta = document.querySelector('meta[name="theme-color"]');
    if (meta && color) meta.setAttribute('content', color);
  }

  const ORIGINAL_TITLE = document.title;

  function setFavicon(href) {
    const existing = document.querySelectorAll("link[rel='icon'], link[rel='shortcut icon']");
    if (existing.length) {
      existing.forEach((el) => {
        el.removeAttribute('type');
        el.href = href;
      });
    } else {
      const link = document.createElement('link');
      link.rel = 'icon';
      link.href = href;
      document.head.appendChild(link);
    }
  }

  function getCloakState() {
    let sitename = (localStorage.getItem('sitename') || '').trim();
    let faviconurl = (localStorage.getItem('faviconurl') || '').trim();
    const presetKey = (localStorage.getItem('favicon_preset') || '').trim();
    if (!faviconurl && presetKey && CLOAK_PRESETS[presetKey] && CLOAK_PRESETS[presetKey].icon) {
      faviconurl = CLOAK_PRESETS[presetKey].icon;
    }
    if (!sitename && !faviconurl) {
      try {
        const old = JSON.parse(localStorage.getItem('site-settings') || '{}');
        if (old.siteName) sitename = String(old.siteName).trim();
        if (old.favicon && old.favicon.indexOf('/worksheets/assets/favicon/') === -1) {
          faviconurl = String(old.favicon).trim();
        }
      } catch {}
    }
    return { sitename, faviconurl, presetKey };
  }

  function applyCloak() {
    const { sitename, faviconurl } = getCloakState();
    if (sitename) {
      document.title = sitename;
    } else if (ORIGINAL_TITLE) {
      document.title = ORIGINAL_TITLE;
    }
    if (faviconurl) {
      setFavicon(faviconurl);
    }
  }

  function resetCloak() {
    localStorage.removeItem('sitename');
    localStorage.removeItem('faviconurl');
    localStorage.removeItem('favicon');
    localStorage.removeItem('favicon_preset');
    localStorage.removeItem('site-settings');
    if (ORIGINAL_TITLE) document.title = ORIGINAL_TITLE;
    setFavicon('/icons/icon.svg');
  }

  function isCloaked() {
    const s = getCloakState();
    return !!(s.sitename || s.faviconurl);
  }

  function normalizeUrl(raw, fallback) {
    const u = String(raw || '').trim();
    if (!u) return fallback || 'https://classroom.google.com';
    if (/^https?:\/\//i.test(u)) return u;
    return 'https://' + u;
  }

  function openAboutBlank(targetUrl) {
    const url = targetUrl || window.location.href;
    const redirectTo = normalizeUrl(localStorage.getItem('ABCDirect'), 'https://classroom.google.com');
    const win = window.open('about:blank', '_blank');
    if (!win) return false;
    const { sitename, faviconurl } = getCloakState();
    const safeTitle = (sitename || 'Libreda').replace(/[<>&"]/g, '');
    const iconTag = faviconurl ? '<link rel="icon" href="' + faviconurl.replace(/"/g, '&quot;') + '">' : '';
    try {
      win.document.open();
      win.document.write(
        '<!DOCTYPE html><html><head><meta charset="utf-8"><title>' + safeTitle + '</title>' + iconTag +
        '<style>html,body,iframe{margin:0;padding:0;width:100%;height:100%;border:0;overflow:hidden;background:#000}</style>' +
        '</head><body><iframe src="' + url.replace(/"/g, '&quot;') + '" allowfullscreen allow="fullscreen; autoplay; clipboard-read; clipboard-write"></iframe></body></html>'
      );
      win.document.close();
      window.location.replace(redirectTo);
      return true;
    } catch {
      return false;
    }
  }

  function maybeAutoAboutBlank() {
    if (localStorage.getItem('ABC') !== 'true') return;
    if (window.top !== window.self) return;
    if (location.pathname.indexOf('settings.html') !== -1) return;
    if (sessionStorage.getItem('tc_abc_tried') === '1') return;
    sessionStorage.setItem('tc_abc_tried', '1');
    openAboutBlank(window.location.href);
  }

  document.addEventListener('keydown', (e) => {
    const pk = (localStorage.getItem('panicKey') || '').trim();
    if (!pk) return;
    const tag = (e.target && e.target.tagName) ? e.target.tagName.toLowerCase() : '';
    const typing = tag === 'input' || tag === 'textarea' || (e.target && e.target.isContentEditable);
    const isSpecialKey = pk === 'Escape' || /^F([1-9]|1[0-2])$/i.test(pk);
    if (typing && !isSpecialKey && !e.ctrlKey && !e.altKey && !e.metaKey) return;
    if (e.key && e.key.toLowerCase() === pk.toLowerCase()) {
      e.preventDefault();
      e.stopPropagation();
      const dest = normalizeUrl(localStorage.getItem('panicURL'), 'https://classroom.google.com');
      window.location.replace(dest);
    }
  }, true);

  window.addEventListener('beforeunload', (e) => {
    if (localStorage.getItem('onbeforeunload') === 'true') {
      e.preventDefault();
      e.returnValue = '';
      return '';
    }
  });

  try {
    window.matchMedia('(prefers-color-scheme: dark)').addEventListener('change', () => {
      if ((localStorage.getItem('go_theme') || 'dark') === 'system') applyTheme('system');
    });
  } catch {}

  const NEWS_SEEN_KEY = 'libreda_news_seen';

  function computeNewsDigest(md) {
    if (typeof md !== 'string') return '';
    const lines = md.split(/\r?\n/);
    let start = -1;
    for (let i = 0; i < lines.length; i++) {
      if (/^#{1,2}\s+更新履歴\s*$/.test(lines[i])) { start = i + 1; break; }
    }
    if (start === -1) return '';
    let end = lines.length;
    for (let i = start; i < lines.length; i++) {
      if (/^#\s+/.test(lines[i]) || /^##\s+(?!v[0-9])/i.test(lines[i])) { end = i; break; }
    }
    const body = lines.slice(start, end).map(l => l.trim()).filter(Boolean).join('\n');
    if (!body) return '';
    let h = 2166136261;
    for (let i = 0; i < body.length; i++) {
      h ^= body.charCodeAt(i);
      h = Math.imul(h, 16777619);
    }
    return (h >>> 0).toString(36) + ':' + body.length;
  }

  function ensureNewsDotStyle() {
    if (document.getElementById('libreda-news-dot-style')) return;
    const style = document.createElement('style');
    style.id = 'libreda-news-dot-style';
    style.textContent =
      '.nav-btn.has-news-unread{position:relative;}' +
      '.news-unread-dot{display:inline-block;width:7px;height:7px;border-radius:50%;background:#3b82f6;box-shadow:0 0 0 2px rgba(59,130,246,0.28);flex-shrink:0;margin-left:2px;}';
    (document.head || document.documentElement).appendChild(style);
  }

  function findNewsNavLinks() {
    return Array.from(document.querySelectorAll('a.nav-btn[href]')).filter(a => {
      const href = String(a.getAttribute('href') || '');
      return /(?:^|\/)news\.html(?:[?#]|$)/i.test(href);
    });
  }

  function setNewsUnreadDot(show) {
    const links = findNewsNavLinks();
    if (!links.length) return;
    if (show) ensureNewsDotStyle();
    links.forEach(link => {
      const existing = link.querySelector('.news-unread-dot');
      if (show) {
        link.classList.add('has-news-unread');
        if (!existing) {
          const dot = document.createElement('span');
          dot.className = 'news-unread-dot';
          dot.setAttribute('aria-label', '未読のニュースあり');
          link.appendChild(dot);
        }
      } else {
        link.classList.remove('has-news-unread');
        if (existing) existing.remove();
      }
    });
  }

  let _latestNewsDigest = '';

  function markNewsSeen(md) {
    const digest = computeNewsDigest(md);
    if (!digest) return;
    _latestNewsDigest = digest;
    try { localStorage.setItem(NEWS_SEEN_KEY, digest); } catch {}
    setNewsUnreadDot(false);
  }

  async function syncNewsUnreadBadge() {
    const links = findNewsNavLinks();
    if (!links.length) return;
    if (location.pathname.indexOf('news.html') !== -1) {
      setNewsUnreadDot(false);
      return;
    }
    try {
      const res = await fetch('/api/news', { cache: 'no-cache' });
      if (!res.ok) return;
      const md = await res.text();
      const digest = computeNewsDigest(md);
      if (!digest) return;
      _latestNewsDigest = digest;
      let seen = '';
      try { seen = localStorage.getItem(NEWS_SEEN_KEY) || ''; } catch {}
      setNewsUnreadDot(seen !== digest);
    } catch {}
  }

  window.addEventListener('storage', (e) => {
    if (!e || !e.key) return;
    if (e.key === 'go_theme' || e.key === 'go_custom_theme') applyTheme();
    if (e.key === 'sitename' || e.key === 'faviconurl' || e.key === 'favicon_preset' || e.key === 'site-settings') applyCloak();
    if (e.key === NEWS_SEEN_KEY && _latestNewsDigest) {
      setNewsUnreadDot((e.newValue || '') !== _latestNewsDigest);
    }
  });

  applyTheme();
  applyCloak();
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', () => {
      applyCloak();
      maybeAutoAboutBlank();
      syncNewsUnreadBadge();
    });
  } else {
    maybeAutoAboutBlank();
    syncNewsUnreadBadge();
  }

  window.TC_PREFS = {
    DEFAULT_CUSTOM,
    CUSTOM_PRESETS,
    CLOAK_PRESETS,
    getCustomTheme,
    saveCustomTheme,
    applyTheme,
    applyCloak,
    resetCloak,
    isCloaked,
    openAboutBlank,
    getCloakState,
    markNewsSeen,
    syncNewsUnreadBadge,
  };
})();
