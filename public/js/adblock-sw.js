(function () {
  var CACHE = 'tc-ext-v1', KEY = '/__tc_adblock', ALLOW_KEY = '/__tc_adblock_allow';
  var enabled = true, disabledHosts = [], loaded = false;

  function normHost(h) { return String(h || '').toLowerCase().replace(/^www\./, ''); }
  function hostDisabled(url) {
    if (!disabledHosts.length || !url) return false;
    try {
      var h = normHost(new URL(String(url)).hostname);
      for (var i = 0; i < disabledHosts.length; i++) {
        var d = disabledHosts[i];
        if (h === d || h.endsWith('.' + d)) return true;
      }
    } catch (e) {}
    return false;
  }
  async function fromDisabledPage(event, cfg) {
    if (!disabledHosts.length) return false;
    var ref = event.request.referrer || '';
    if (ref.indexOf(self.location.origin + cfg.prefix) === 0 && hostDisabled(decodeTarget(ref, cfg))) return true;
    try {
      var client = event.clientId ? await self.clients.get(event.clientId) : null;
      if (client && client.url && client.url.indexOf(self.location.origin + cfg.prefix) === 0) {
        return hostDisabled(decodeTarget(client.url, cfg));
      }
    } catch (e) {}
    return false;
  }

  // 広告ブロックは標準機能（常時有効）。キャッシュに残った旧「全体OFF」設定は無視する。
  async function load() {
    try {
      var c = await caches.open(CACHE);
      var a = await c.match(ALLOW_KEY);
      if (a) {
        var arr = JSON.parse(await a.text());
        if (Array.isArray(arr)) disabledHosts = arr.map(normHost).filter(Boolean);
      }
    } catch (e) {}
    loaded = true;
  }
  self.addEventListener('message', function (e) {
    var d = e.data;
    if (!d || d.type !== 'tc-adblock') return;
    enabled = true;
    if (Array.isArray(d.disabledHosts)) {
      disabledHosts = d.disabledHosts.map(normHost).filter(Boolean);
    }
    loaded = true;
    var p = caches.open(CACHE)
      .then(function (c) {
        return Promise.all([
          c.put(KEY, new Response('1')),
          c.put(ALLOW_KEY, new Response(JSON.stringify(disabledHosts))),
        ]);
      })
      .catch(function () {});
    if (e.waitUntil) e.waitUntil(p);
  });

  function decodeTarget(url, cfg) {
    try {
      var base = self.location.origin + cfg.prefix;
      if (url.indexOf(base) !== 0) return null;
      var rest = url.slice(base.length).split('#')[0];
      var dec = cfg.decodeUrl(rest);
      return (typeof dec === 'string' && /^https?:\/\//i.test(dec)) ? dec : null;
    } catch (e) { return null; }
  }

  var YT_HOST_RE = /(^|\.)(youtube\.com|youtube-nocookie\.com|youtu\.be|googlevideo\.com|ytimg\.com|ggpht\.com)$/i;

  var CHALLENGE_AUTH_RE = /(^|\.)(challenges\.cloudflare\.com|accounts\.google\.com|recaptcha\.net|hcaptcha\.com)$/i;
  function isChallengeOrAuth(url) {
    try {
      var u = new URL(String(url));
      return CHALLENGE_AUTH_RE.test(u.hostname) ||
        u.pathname.indexOf('/cdn-cgi/') === 0 ||
        u.pathname.indexOf('/recaptcha/') === 0;
    } catch (e) { return false; }
  }
  function isYoutubeHost(url) {
    try { return YT_HOST_RE.test(new URL(String(url)).hostname); } catch (e) { return false; }
  }
  function isYoutubePageUrl(url, cfg) {
    try {
      if (!url || url.indexOf(self.location.origin + cfg.prefix) !== 0) return false;
      return isYoutubeHost(decodeTarget(url, cfg));
    } catch (e) { return false; }
  }

  async function fromYoutubePage(event, cfg) {
    if (isYoutubePageUrl(event.request.referrer, cfg)) return true;
    try {
      var client = event.clientId ? await self.clients.get(event.clientId) : null;
      return !!client && isYoutubePageUrl(client.url, cfg);
    } catch (e) { return false; }
  }

  function blockedResponse(dest) {
    var h = { 'x-tc-adblock': 'blocked', 'cache-control': 'no-store' };
    switch (dest) {
      case 'script': case 'worker': case 'sharedworker':
        h['content-type'] = 'application/javascript'; return new Response('/* blocked by Libreda */', { status: 200, headers: h });
      case 'style':
        h['content-type'] = 'text/css'; return new Response('', { status: 200, headers: h });
      case 'iframe': case 'frame': case 'document':
        h['content-type'] = 'text/html'; return new Response('<!doctype html><title></title>', { status: 200, headers: h });
      default:
        return new Response(null, { status: 204, headers: h });
    }
  }

  async function resolvePageInfo(event, cfg, fallbackUrl) {
    var ref = (event && event.request && event.request.referrer) || '';
    var pageUrl = null;
    if (ref.indexOf(self.location.origin + cfg.prefix) === 0) {
      pageUrl = decodeTarget(ref, cfg);
    }
    if (!pageUrl && event && event.clientId) {
      try {
        var client = await self.clients.get(event.clientId);
        if (client && client.url && client.url.indexOf(self.location.origin + cfg.prefix) === 0) {
          pageUrl = decodeTarget(client.url, cfg);
        }
      } catch (e) {}
    }
    var src = pageUrl || fallbackUrl || '';
    var pageHost = '';
    try { pageHost = normHost(new URL(src).hostname); } catch (e) {}
    return { pageUrl: pageUrl || '', pageHost: pageHost };
  }

  function notifyBlocked(event, cfg, target, dest) {
    var job = (async function () {
      try {
        var info = await resolvePageInfo(event, cfg, target);
        var list = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
        for (var i = 0; i < list.length; i++) {
          var c = list[i];
          if (!c || !c.url) continue;
          if (c.url.indexOf(self.location.origin + '/pages/') === 0 || c.url.indexOf(self.location.origin + '/worksheets/') === 0) {
            c.postMessage({
              type: 'velo-adblock-hit',
              pageHost: info.pageHost,
              pageUrl: info.pageUrl,
              dest: dest || '',
            });
          }
        }
      } catch (e) {}
    })();
    if (event && event.waitUntil) { try { event.waitUntil(job); } catch (e) {} }
  }

  function isHtml(res) {
    var ct = (res.headers && res.headers.get('content-type')) || '';
    return /text\/html/i.test(ct);
  }

  // プロキシされたページ内で動く広告対策ガード（自己完結・ES5）
  function pageGuard() {
    if (window.__tcAdGuard) return;
    window.__tcAdGuard = 1;

    var NOTICE_RE = /(1日間[^。\n]{0,24}広告[^。\n]{0,24}(?:表示されなくな|非表示)|広告が表示されなくなります|広告を非表示に(?:する|して)|広告ブロッカーを(?:検出|無効)|広告ブロックを(?:検出|解除)|adblock(?:er)?\s*(?:detected|disable)|disable\s+(?:your\s+)?adblock)/i;
    var MARK_RE = /(prm_ad_\d|prmtag|promo-sp|data-clocid|\bclocid\b|_cl_ab|onclick_static|letterrecovery)/i;

    function looksAd(s) {
      if (!s) return false;
      s = String(s);
      if (s.length > 400000) s = s.slice(0, 400000);
      if (MARK_RE.test(s)) return true;
      if (/document\.currentScript/i.test(s) && /atob\s*\(/i.test(s) && /charCodeAt\s*\([^)]*%/i.test(s)) return true;
      if (window.__tcAdDomains && !/<video\b|allowfullscreen/i.test(s) &&
          /<(?:script|iframe|ins|embed|object)\b/i.test(s)) {
        var low = s.toLowerCase();
        for (var i = 0; i < window.__tcAdDomains.length; i++) {
          if (low.indexOf(window.__tcAdDomains[i]) !== -1) return true;
        }
      }
      return false;
    }

    // document.write で書き込まれる広告マークアップを止める
    try {
      var dp = Document.prototype;
      var ow = dp.write, owl = dp.writeln;
      var filter = function (args) {
        try {
          var s = Array.prototype.join.call(args, '');
          if (looksAd(s)) return true;
          if (NOTICE_RE.test(s) && !/<video\b|allowfullscreen/i.test(s) &&
              /<(?:div|span|p|iframe|script|style)\b/i.test(s)) return true;
        } catch (e) {}
        return false;
      };
      dp.write = function () { if (filter(arguments)) return; return ow.apply(this, arguments); };
      dp.writeln = function () { if (filter(arguments)) return; return owl.apply(this, arguments); };
    } catch (e) {}

    // 広告 iframe の srcdoc 生成を止める
    try {
      var sd = Object.getOwnPropertyDescriptor(HTMLIFrameElement.prototype, 'srcdoc');
      if (sd && sd.set) {
        Object.defineProperty(HTMLIFrameElement.prototype, 'srcdoc', {
          configurable: true,
          enumerable: sd.enumerable,
          get: sd.get,
          set: function (v) {
            try {
              var s = String(v || '');
              if (looksAd(s) || (NOTICE_RE.test(s) && !/<video\b|allowfullscreen/i.test(s))) return;
            } catch (e) {}
            return sd.set.call(this, v);
          }
        });
      }
    } catch (e) {}

    // ユーザー操作なしのポップアップ（ポップアンダー）を抑止
    try {
      var owOpen = window.open;
      window.open = function (url) {
        try {
          var u = String(url || '');
          if (MARK_RE.test(u)) return null;
          var act = navigator.userActivation;
          if (act && !act.isActive) return null;
        } catch (e) {}
        return owOpen.apply(window, arguments);
      };
    } catch (e) {}

    var PLAYER = window.__tcAdPlayer || { lib: '.video-js', content: 'video' };
    function has(el, sel) {
      try { return el.matches(sel) || !!el.querySelector(sel); } catch (e) { return false; }
    }

    function isHidden(el) {
      try { return el.getAttribute('data-tc-adhidden') === '1'; } catch (e) { return false; }
    }
    function hide(el) {
      if (!el || el.nodeType !== 1 || isHidden(el)) return;
      if (el === document.body || el === document.documentElement) return;
      if (el.id && el.id.indexOf('tc-adblock-') === 0) return;
      try {
        el.style.setProperty('display', 'none', 'important');
        el.setAttribute('data-tc-adhidden', '1');
      } catch (e) {}
    }
    function adish(el) {
      if (!el || el.nodeType !== 1) return false;
      var s = String(el.className || '') + ' ' + String(el.id || '');
      return /adblock|adguard|clickadu|clocid|prmtag|promo-sp|video-slider|vslider|preroll|popunder|interstitial|rewarded-ad|video-ad/i.test(s) ||
        /(^|[\s_-])(ad|ads|advert|banner|pop|popup|overlay|modal|notice|sponsor)([\s_-]|$)/i.test(s);
    }
    function overlayAncestor(el) {
      var best = null, n = el, i = 0;
      while (n && n.nodeType === 1 && i++ < 8) {
        try {
          var cs = window.getComputedStyle(n);
          if (cs && (cs.position === 'fixed' || cs.position === 'absolute' || cs.position === 'sticky')) {
            var z = parseInt(cs.zIndex, 10);
            if (isNaN(z)) z = 0;
            var r = n.getBoundingClientRect();
            if (z >= 50 || (r.width >= window.innerWidth * 0.45 && r.height >= 60)) best = n;
          }
        } catch (e) {}
        n = n.parentNode;
        // 再生欄を含む階層まで来たら、それより外側は隠さない
        if (n && n.nodeType === 1 && has(n, PLAYER.content)) break;
      }
      return best;
    }
    function scanText(root) {
      if (!root || !document.createTreeWalker) return;
      var walker, n, count = 0;
      try { walker = document.createTreeWalker(root, 4, null, false); } catch (e) { return; }
      while ((n = walker.nextNode()) && count++ < 5000) {
        var v = n.nodeValue;
        if (!v || v.length > 300 || !NOTICE_RE.test(v)) continue;
        var el = n.parentNode;
        if (!el || el.nodeType !== 1) continue;
        if (/^(SCRIPT|STYLE|NOSCRIPT|TEXTAREA|TITLE|META|LINK)$/i.test(el.tagName)) continue;
        if (has(el, PLAYER.content)) continue;
        var target = overlayAncestor(el);
        if (!target && adish(el)) target = el;
        if (target) hide(target);
      }
    }

    // 汎用的な名前（ad-block, video-ad など）は、再生欄を考慮するCSS側だけで隠す
    var SEL = [
      '[id^="prm_ad_"]', '[class*="prm_ad_"]',
      '[data-clocid]', '[class*="clocid" i]', '[id*="clocid" i]',
      '[class*="clickadu" i]', '[id*="clickadu" i]',
      'iframe[src*="promo-sp"]', 'iframe[src*="clickadu"]',
      '[class*="video-slider" i]', '[id*="video-slider" i]',
      '[class*="vslider" i]', '[id*="vslider" i]'
    ].join(',');

    function hideAd(el) {
      if (/^(VIDEO|INPUT|PROGRESS)$/.test(el.tagName) || has(el, PLAYER.lib)) return;
      hide(el);
    }

    function scrubElements(root) {
      if (!root) return;
      try {
        if (root.nodeType === 1) {
          if (root.matches && root.matches(SEL)) hideAd(root);
          var list = root.querySelectorAll ? root.querySelectorAll(SEL) : [];
          for (var i = 0; i < list.length; i++) hideAd(list[i]);
        }
      } catch (e) {}
      try {
        var slots = document.querySelectorAll('[id^="prm_ad_"]');
        for (var j = 0; j < slots.length; j++) {
          var p = slots[j].parentNode;
          if (p && p.nodeType === 1 && p !== document.body &&
              !has(p, PLAYER.content) && !p.querySelector('img,a,article,h1,h2,h3,p')) hide(p);
        }
      } catch (e) {}
    }

    function start() {
      scrubElements(document.documentElement);
      scanText(document.documentElement);
      if (!window.MutationObserver) return;
      var timer = 0, pendingText = false;
      var mo = new MutationObserver(function (records) {
        try {
          for (var i = 0; i < records.length; i++) {
            var r = records[i];
            if (r.type === 'characterData') { pendingText = true; continue; }
            if (r.type === 'childList') {
              for (var j = 0; j < r.addedNodes.length; j++) {
                var a = r.addedNodes[j];
                if (a.nodeType === 3 || (a.nodeType === 1 && a.textContent)) pendingText = true;
              }
            }
          }
        } catch (e) {}
        if (timer) return;
        timer = setTimeout(function () {
          timer = 0;
          scrubElements(document.documentElement);
          if (pendingText) {
            pendingText = false;
            scanText(document.body || document.documentElement);
          }
        }, 400);
      });
      try {
        mo.observe(document.documentElement, {
          childList: true, subtree: true, characterData: true,
          attributes: true, attributeFilter: ['src', 'srcdoc', 'class', 'id']
        });
      } catch (e) {}
    }

    if (document.readyState === 'loading') {
      setTimeout(start, 0);
      document.addEventListener('DOMContentLoaded', start, { once: true });
    } else {
      start();
    }
  }

  function sanitizeHtml(html, pageTarget) {
    var R = self.TC_AD_RULES;
    if (!R || typeof html !== 'string' || !html) return html;

    // 1) Clickadu: data-clocid の外部スクリプトと、その直前の難読化ローダーを削除
    try {
      var clocidRe = /<script\b[^>]*\bdata-clocid\b[^>]*>[\s\S]*?<\/script\s*>/gi;
      var m;
      while ((m = clocidRe.exec(html))) {
        var start = m.index, end = start + m[0].length;
        var before = html.slice(0, start);
        var rmStart = start;
        // 直前に隣接する inline ローダーだけを対象にする（他のscriptを巻き込まない）
        var prevClose = before.lastIndexOf('</script');
        if (prevClose !== -1 && /^\s*>\s*$/.test(before.slice(prevClose + 8))) {
          var prevOpen = before.lastIndexOf('<script', prevClose);
          if (prevOpen !== -1) {
            var openEnd = before.indexOf('>', prevOpen);
            if (openEnd !== -1 && openEnd < prevClose) {
              var pattrs = before.slice(prevOpen + 7, openEnd);
              var pbody = before.slice(openEnd + 1, prevClose);
              if (!/\bsrc\s*=/i.test(pattrs) && pbody.length > 1000 && !R.isPlayerScript(pbody) &&
                  /WebAssembly|atob\s*\(|decodeURI\s*\(/.test(pbody)) {
                rmStart = prevOpen;
              }
            }
          }
        }
        html = html.slice(0, rmStart) + html.slice(end);
        clocidRe.lastIndex = rmStart;
      }
    } catch (e) {}

    // 2) 広告の inline スクリプト / 広告URLを指す script タグを削除
    try {
      html = html.replace(/<script\b([^>]*)>([\s\S]*?)<\/script\s*>/gi, function (all, attrs, body) {
        var srcM = /\bsrc\s*=\s*(["'])([\s\S]*?)\1/i.exec(attrs);
        if (srcM) {
          if (pageTarget) {
            try {
              if (R.urlBlocked(new URL(srcM[2], pageTarget).href)) return '';
            } catch (e) {}
          }
          return all;
        }
        var typeM = /\btype\s*=\s*(["'])([\s\S]*?)\1/i.exec(attrs);
        if (typeM) {
          var t = typeM[2].trim().toLowerCase().split(';')[0];
          if (t && !/^(?:text\/javascript|application\/javascript|application\/x-javascript|text\/ecmascript|application\/ecmascript|module)$/.test(t)) return all;
        }
        if (R.scriptIsAd && R.scriptIsAd(body, attrs)) return '';
        return all;
      });
    } catch (e) {}

    // 3) サーバー側で埋め込まれた広告 iframe を削除
    try {
      html = html.replace(/<iframe\b([^>]*)>[\s\S]*?<\/iframe\s*>/gi, function (all, attrs) {
        var srcM = /\bsrc\s*=\s*(["'])([\s\S]*?)\1/i.exec(attrs);
        if (srcM && pageTarget) {
          try { if (R.urlBlocked(new URL(srcM[2], pageTarget).href)) return ''; } catch (e) {}
        }
        var sdM = /\bsrcdoc\s*=\s*(["'])([\s\S]*?)\1/i.exec(attrs);
        if (sdM && R.scriptIsAd && R.scriptIsAd(sdM[2], '')) return '';
        return all;
      });
    } catch (e) {}

    // 4) 空になった広告用ラッパーを削除
    try {
      html = html.replace(/<div\b[^>]*\bclass\s*=\s*(["'])[^"']*\bpop--excl\b[^"']*\1[^>]*>\s*<\/div\s*>/gi, '');
    } catch (e) {}

    return html;
  }

  function injectStyle(html) {
    var css = (self.TC_AD_RULES && self.TC_AD_RULES.cssSelector) || '';
    var tag = '';
    if (css) {
      tag += '<style id="tc-adblock-sw">' + css + '{display:none!important;visibility:hidden!important;height:0!important;width:0!important;}</style>';
    }
    var doms = (self.TC_AD_RULES && self.TC_AD_RULES.domains) || [];
    var domJson = JSON.stringify(doms).replace(/</g, '\\u003c');
    var R = self.TC_AD_RULES || {};
    var playerJson = JSON.stringify({ lib: R.playerLib, content: R.playerContent }).replace(/</g, '\\u003c');
    tag += '<script id="tc-adblock-guard" data-tc-adguard="1">window.__tcAdDomains=' + domJson + ';window.__tcAdPlayer=' + playerJson + ';(' + pageGuard.toString() + ')();<\/script>';
    var m = /<head[^>]*>/i.exec(html);
    if (m) return html.slice(0, m.index + m[0].length) + tag + html.slice(m.index + m[0].length);
    var hm = /<html[^>]*>/i.exec(html);
    if (hm) return html.slice(0, hm.index + hm[0].length) + tag + html.slice(hm.index + hm[0].length);
    return tag + html;
  }

  function injectHtmlSync(html, pageTarget) {
    if (!enabled || !self.TC_AD_RULES || typeof html !== 'string' || !html) return html;
    if (isYoutubeHost(pageTarget) || isChallengeOrAuth(pageTarget) || hostDisabled(pageTarget)) return html;
    if (html.indexOf('id="tc-adblock-sw"') !== -1 || html.indexOf('id="tc-adblock-guard"') !== -1) return html;
    html = sanitizeHtml(html, pageTarget);
    return injectStyle(html);
  }

  async function wrap(event, run, cfg) {
    if (!loaded) await load();
    if (!enabled || !self.TC_AD_RULES) return run();
    var req = event.request, dest = req.destination;
    var inProxy = req.url.indexOf(self.location.origin + cfg.prefix) === 0;
    if (inProxy) {

      var ref = req.referrer || '';
      var refInProxy = ref.indexOf(self.location.origin + cfg.prefix) === 0;
      var refIsApp = ref.indexOf(self.location.origin + '/pages/') === 0 || ref.indexOf(self.location.origin + '/worksheets/') === 0;
      var isTopDoc = dest === 'document';
      var isNestedFrame = dest === 'iframe' || dest === 'frame';
      if ((!isTopDoc && !isNestedFrame) || refInProxy || (isNestedFrame && !refIsApp)) {
        var target = decodeTarget(req.url, cfg);
        if (target && !isChallengeOrAuth(target) && self.TC_AD_RULES.urlBlocked(target) &&
            !isYoutubeHost(target) && !(await fromYoutubePage(event, cfg)) &&
            !hostDisabled(target) && !(await fromDisabledPage(event, cfg))) {
          notifyBlocked(event, cfg, target, dest);
          return blockedResponse(dest);
        }
      }
    }
    return run();
  }

  self.TCAdblock = {
    wrap: wrap,
    injectHtmlSync: injectHtmlSync,
    isEnabled: async function () { return enabled; },
    isEnabledSync: function () { return enabled; },
    isHostDisabledSync: function (url) { return hostDisabled(url); },
  };
})();
