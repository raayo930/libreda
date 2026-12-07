/* =====================================================================
   Libreda V1 広告ブロック: Service Worker 側
   従来の広告ブロックはページ読み込み後にDOMを隠すだけで、広告の通信も
   スクリプト実行も止められなかった（読み込み後1.5秒/4秒で走査していたため
   表示済み広告・ポップアップ・追跡が残った）。
   ここではプロキシのService Worker内で
     1) 広告URLへのリクエストをネットワークに出す前に遮断
     2) HTMLの先頭に非表示CSSを注入（描画前から広告枠を隠す）
   を行う。ON/OFFはページからpostMessageで受け取りCache Storageに保存する。
   読み込み順: adblock-rules.js → このファイル
   ===================================================================== */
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

  /* YouTube 系ページ（および YouTube 系ホスト宛て）の通信は遮断しない。
     YouTube の再生スクリプトは googleads.g.doubleclick.net/pagead/id などを必ず取得し、
     それが遮断(204 即応答)されると広告ブロックと判定して SABR 配信を絞る。
     その結果、再生開始から約30秒でメディアデータが 107 バイトの空応答になり、
     先読みバッファが尽きる 59〜60 秒で再生が止まる（全通信は 200 のまま）。
     YouTube 自身の広告は SABR 配信内で来るため、ここで遮断する意味もない。 */
  var YT_HOST_RE = /(^|\.)(youtube\.com|youtube-nocookie\.com|youtu\.be|googlevideo\.com|ytimg\.com|ggpht\.com)$/i;
  // Cloudflare Turnstile / Challenge・Google認証・主要CAPTCHAは広告ブロック対象外にする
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
  // リファラが付かない要求（実機の iPad で確認）は、要求元ページの URL で判定する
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
        h['content-type'] = 'application/javascript'; return new Response('/* blocked by Libreda V1 */', { status: 200, headers: h });
      case 'style':
        h['content-type'] = 'text/css'; return new Response('', { status: 200, headers: h });
      case 'iframe': case 'frame': case 'document':
        h['content-type'] = 'text/html'; return new Response('<!doctype html><title></title>', { status: 200, headers: h });
      default:
        return new Response(null, { status: 204, headers: h });
    }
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

  /* wrap(event, run, cfg)
       run: 元のプロキシ処理を実行して Response を返す関数
       cfg: { prefix, decodeUrl } */
  async function wrap(event, run, cfg) {
    if (!loaded) await load();
    if (!enabled || !self.TC_AD_RULES) return run();
    var req = event.request, dest = req.destination;
    var inProxy = req.url.indexOf(self.location.origin + cfg.prefix) === 0;
    if (inProxy) {
      // 最上位のタブ遷移(アプリ画面が親)は遮断しない。ページ内の子リクエストと
      // 広告iframe(referrerpolicy="no-referrer" 等でリファラが空の場合を含む)を遮断する。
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
          return blockedResponse(dest);
        }
      }
    }
    var res = await run();
    try {
      // YouTube・認証/チャレンジ系・サイト別許可リストのページには非表示CSSを入れない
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
