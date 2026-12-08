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

  async function load() {
    try {
      var c = await caches.open(CACHE);
      var r = await c.match(KEY);
      if (r) enabled = (await r.text()) !== '0';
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
    enabled = !!d.enabled;
    if (Array.isArray(d.disabledHosts)) {
      disabledHosts = d.disabledHosts.map(normHost).filter(Boolean);
    }
    loaded = true;
    var p = caches.open(CACHE)
      .then(function (c) {
        return Promise.all([
          c.put(KEY, new Response(enabled ? '1' : '0')),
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

  function injectStyle(html) {
    var css = (self.TC_AD_RULES && self.TC_AD_RULES.cssSelector) || '';
    if (!css) return html;
    var tag = '<style id="tc-adblock-sw">' + css + '{display:none!important;visibility:hidden!important;height:0!important;width:0!important;}</style>';
    var m = /<head[^>]*>/i.exec(html);
    if (m) return html.slice(0, m.index + m[0].length) + tag + html.slice(m.index + m[0].length);
    return tag + html;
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
    var res = await run();
    try {

      var pageTarget = inProxy ? decodeTarget(req.url, cfg) : null;
      if (inProxy && (dest === 'document' || dest === 'iframe' || dest === 'frame') && res && res.status === 200 && isHtml(res) &&
          !isYoutubeHost(pageTarget) && !isChallengeOrAuth(pageTarget) && !hostDisabled(pageTarget)) {
        var text = await res.text();
        var headers = new Headers(res.headers);
        headers.delete('content-length');
        return new Response(injectStyle(text), { status: res.status, statusText: res.statusText, headers: headers });
      }
    } catch (e) {}
    return res;
  }

  self.TCAdblock = { wrap: wrap, isEnabled: async function () { if (!loaded) await load(); return enabled; } };
})();
