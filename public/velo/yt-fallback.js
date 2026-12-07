(function () {
  'use strict';

  var CACHE = 'tc-yt-fallback';
  var KEY = '/velo/yt-fallback-state';
  var ON_MS = 12 * 60 * 60 * 1000;
  var OFF_MS = 60 * 60 * 1000;
  var MOBILE_HOST_RE = /^m\.youtube\.com$/i;

  var FAIL_SIGNAL_RE = /^https:\/\/m\.youtube\.com\/__tc_yt_fallback_fail(\?|$)/i;

  var state = null;

  function load() {
    if (state) return Promise.resolve(state);
    return caches.open(CACHE)
      .then(function (c) { return c.match(KEY); })
      .then(function (r) { return r ? r.json() : null; })
      .catch(function () { return null; })
      .then(function (s) {
        if (!state) state = s && typeof s.until === 'number' ? { on: !!s.on, until: s.until } : { on: false, until: 0 };
        return state;
      });
  }

  function save(on, ms) {
    state = { on: on, until: Date.now() + ms };
    return caches.open(CACHE)
      .then(function (c) { return c.put(KEY, new Response(JSON.stringify(state))); })
      .catch(function () {});
  }

  function notifyApp(text) {
    try { self.TCYtDiag.log(text); } catch (e) {}
    var proxyBase = self.location.origin + __uv$config.prefix;
    self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then(function (clients) {
      clients.forEach(function (c) {
        if (c.url.indexOf(proxyBase) === 0) return;
        try { c.postMessage({ msg: 'tcYtFallback' }); } catch (e) {}
      });
    }).catch(function () {});
  }

  var PAGE_SCRIPT = '<script>(function(){try{var w=window,sent=0;' +
    '["ManagedMediaSource","MediaSource","WebKitMediaSource"].forEach(function(k){' +
    'try{Object.defineProperty(w,k,{value:void 0,configurable:true,writable:true})}catch(e){}});' +
    'var p=w.HTMLMediaElement&&w.HTMLMediaElement.prototype;if(p){var o=p.canPlayType;' +
    'p.canPlayType=function(t){return /mpegurl/i.test(String(t))?"":o.apply(this,arguments)}}' +
    'document.addEventListener("error",function(e){var t=e.target;' +
    'if(sent||!t||t.tagName!=="VIDEO"||!t.error||!t.currentSrc||/^blob:/.test(t.currentSrc))return;sent=1;' +
    'fetch("https://m.youtube.com/__tc_yt_fallback_fail?code="+t.error.code,{method:"POST"}).catch(function(){})},true);' +
    '}catch(e){}})();</script>';

  self.TCYtFallback = {
    active: function () {
      return load().then(function (s) { return s.on && s.until > Date.now(); });
    },

    trip: function () {
      return load().then(function (s) {
        if (s.until > Date.now()) return false;
        return save(true, ON_MS).then(function () {
          notifyApp('再生トークンの証明が通らないため、MSE を使わない再生(360p)に切り替えます');
          return true;
        });
      });
    },

    fail: function (why) {
      return load().then(function (s) {
        if (!s.on || s.until <= Date.now()) return false;
        return save(false, OFF_MS).then(function () {
          notifyApp('MSE を使わない再生に失敗したため(' + why + ')、元の再生方式へ戻します');
          return true;
        });
      });
    },
    isMobileHost: function (hostname) { return MOBILE_HOST_RE.test(hostname); },
    isFailSignal: function (remote) { return FAIL_SIGNAL_RE.test(remote); },
    patchHtml: function (html) {
      var m = /<head\b[^>]*>/i.exec(html);
      if (!m) return html;
      var at = m.index + m[0].length;
      return html.slice(0, at) + PAGE_SCRIPT + html.slice(at);
    },
  };
})();
