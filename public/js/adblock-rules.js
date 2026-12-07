/* =====================================================================
   Libreda V1 広告ブロック 共通ルール
   ページ(go.js)とプロキシのService Worker(sw.js / xr1/sw.js)の両方が
   読み込む唯一のルール定義。ここを編集すればネットワーク遮断(SW)と
   表示非表示(ページ)の両方に反映される。
   ===================================================================== */
(function (root) {
var CSS_LIST = [
  // AdSense / Google Publisher Tag
  'ins.adsbygoogle', 'ins[data-ad-slot]', '[data-ad-client]',
  '[id^="google_ads"]', '[id^="div-gpt-ad"]', '[id^="aswift"]', '[id^="gpt_unit"]',
  'iframe[id^="google_ads_iframe"]', '[data-google-query-id]',
  // Taboola / Outbrain
  '[id^="taboola-"]', '[class*="taboola"]', '[class*="outbrain"]', '[id^="outbrain"]', '.OUTBRAIN',
  // 広告クラス/IDのトークン（先頭・トークン境界のみに一致させ "read-" 等の誤爆を防ぐ）
  '[class^="ad-"]', '[class*=" ad-"]', '[id^="ad-"]', '[id*=" ad-"]',
  '[class*="adsbygoogle"]', '[class*="advert"]', '[class*="AdSlot"]', '[class*="adbox" i]',
  // ポップアップ / 割り込み広告
  '[class*="popunder"]', '[id*="popunder"]', '[class*="interstitial"]', '[id*="interstitial"]',
  'amp-ad', 'amp-embed', 'amp-fx-flying-carpet',
  // URL根拠の判定（広告ドメイン・パス・アフィリエイトリンク）はJS側で復号して行う
  // （プロキシがURLをエンコードするため属性セレクタでは一致しない）
  // 汎用の広告ラベル
  '[aria-label*="advertisement" i]', '[title*="advertisement" i]',
  // 広告コンテナで頻出するクラス・ID（アダルトサイトのウィジェット含む）
  '[class*="exoclick"]', '[id*="exoclick"]',
  '[class*="adbanner" i]', '[id*="adbanner" i]',
  '[class*="ad-slot" i]', '[id*="ad-slot" i]', '[class*="adslot" i]', '[id*="adslot" i]',
  '[class*="clickunder"]', '[id*="clickunder"]',
  '[class*="preroll"]', '[id*="preroll"]',
  '[class*="overlay-ad"]', '[id*="overlay-ad"]',
  '[class*="sponsor"]', '[id*="sponsor"]',
  // アフィリエイト等の広告リンクもJS側のURL判定で非表示にする
  // WordPress系まとめサイト（エロ漫画まとめ等）の広告コンテナ
  '[class*="ad-wrap"]', '[class*="ad-area"]', '[class*="ad-box"]', '[class*="ad-space"]',
  '[class*="ad-label"]', '[class*="adsense"]', '[id*="adsense"]', '[class*="my-ad"]',
  '[class*="post-ad"]', '[class*="article-ad"]', '[class*="entry-ad"]', '[class*="single-ad"]',
  '[id*="ad-wrap"]', '[id*="ad-area"]', '[id*="ad-box"]',
  // R18サイト・国内SSP/DSP・ポップアンダー/フローティング広告
  '[id^="prm_ad_"]', '[id^="gladIL_"]', 'a.pr_url',
  '[class*="exo-native"]', '[class*="exo_wrapper"]', '[class*="eas6a97888e"]',
  '[class*="tj-ad"]', '[id*="tj-ad"]', '[class*="trafficjunky"]', '[id*="trafficjunky"]',
  '[class*="juicyads"]', '[id*="juicyads"]',
  '[class*="ts-ad"]', '[id*="ts-ad"]', '[class*="ts-interstitial"]', '[id*="ts-interstitial"]',
  '[class*="adsterra"]', '[id*="adsterra"]',
  '[class*="pop-under"]', '[id*="pop-under"]',
  '[class*="ad-overlay"]', '[id*="ad-overlay"]', '[class*="ad_overlay"]', '[id*="ad_overlay"]',
  '[class*="floating-ad"]', '[id*="floating-ad"]', '[class*="sticky-ad"]', '[id*="sticky-ad"]',
  '[class*="footer-ad"]', '[id*="footer-ad"]', '[class*="banner-ad"]', '[id*="banner-ad"]',
  '[class*="sidebar-ad"]', '[id*="sidebar-ad"]',
  '[class*="ad_banner"]', '[id*="ad_banner"]', '[class*="ad_box"]', '[id*="ad_box"]',
  '[class*="ad_wrap"]', '[id*="ad_wrap"]', '[class*="ad_area"]', '[id*="ad_area"]',
  '[class*="ad_slot"]', '[id*="ad_slot"]', '[class*="ad_space"]', '[id*="ad_space"]',
  'ins[data-zoneid]', 'iframe[data-zoneid]', '[data-ad-zone]', '[data-adzone]', '[data-spot-id]'
];
// 既知の広告配信ドメイン（URL一致はJS側で復号して照合する）

  var DOMAINS = [
    'doubleclick.net', 'googlesyndication', 'googleadservices', 'adservice.google', 'amazon-adsystem',
    'adnxs', 'adsafeprotected', 'adform', 'adroll', 'adsrvr.org', 'bidswitch', 'sharethrough',
    '33across', 'criteo', 'taboola', 'outbrain', 'mgid.com', 'revcontent', 'propellerads',
    'propellerclick', 'propellertracking', 'adsterra', 'exoclick', 'exdynsrv', 'exosrv', 'magsrv',
    'realsrv', 'pemsrv', 'hilltopads', 'popads', 'popcash', 'popmyads', 'trafficfactory', 'trafficjunky',
    'trafficstars', 'tsyndicate', 'traffichaus', 'trafficforce', 'traffichunt',
    'juicyads', 'plugrush', 'ero-advertising', 'eroadvertising', 'twinred', 'adxpansion',
    'crakrevenue', 'lospollos', 'clickadu', 'zeropark', 'admaven', 'ad-maven', 'galaksion',
    'adspyglass', 'adcash', 'acscdn', 'aducdn', 'onclickads', 'onclckds', 'onclickperformance',
    'onclickalgo', 'adsupply', 'adsco.re', 'evaadm', 'evadav', 'monetag', 'alwingulla',
    'waframedia', 'smartadserver', 'openx.net', 'teads.tv', 'moatads',
    'scorecardresearch', 'pubmatic', 'zedo.com', 'adcolony', 'applovin', 'vungle', 'inmobi',
    'startappservice', 'adskeeper', 'dditscdn', 'badoink', 'stripcash', 'bongacash', 'awempire',
    'wpadmngr', 'capndr', 'nawpush', 'metricswpsh', 'ntvpforever', 'protrafficinspector',
    'adultadworld', 'adultmoda', 'blacklabelads', 'bidvertiser', 'pushground', 'richpush',
    'rollerads', 'pushhouse', 'tubecorporate', 'cam4ads',
    // 日本のまとめサイト・R18系（裏広告 / 出会い系 / 広告リンク短縮 / 国内SSP）
    'pcmax.jp', 'happymail.co.jp', '550909.com', 'wakuwakumail.com', 'mintj.com', 'jmail.co.jp',
    'ikukuru.jp', '194964.com', 'i2i.jp', 'zucks.net', 'adf.ly', 'ouo.io', 'shrinkme.io',
    'ad-stir.com', 'fam-ad.com', 'fam-8.net', 'i-mobile.co.jp', 'im-apps.net', 'nend.net',
    'maist.jp', 'adsta.jp', 'adlantis.jp', 'genieessp.jp', 'genieesspv.jp', 'fluct.jp',
    'adingo.jp', 'socdm.com', 'medibaad.com', 'gmossp-sp.jp', 'taxel.jp', 'popin.cc',
    'logly.co.jp', 'uzou.jp', 'admatrix.jp', 'dtiserv2.com'
  ];

  // ネットワーク遮断(SW)用: ホスト名のパターン一致（使い捨て・ローテーションするR18広告ドメイン対策）
  var HOST_PATTERNS = [
    // 国内R18系SSP/DSP（bance.jp → promo-sp.com のようにドメインを変えても同じサブドメイン構造を使う）
    /^(?:js|bid|tr|img|ad|ads|cdn|static|track|click)\.(?:ssp|dsp)\./i,
    // ランダム16進サブドメイン＋16進ドメインの広告ローテーション（例: 3ac052f536.c7ea335d53.com）
    /^[0-9a-f]{8,}\.[0-9a-f]{8,}\.[a-z]{2,}$/i
  ];

  // パス根拠の広告（ホストは正規・使い捨てドメインでも広告スクリプトと分かるもの）
  var PATH_PATTERNS = [
    /\/pagead\//i, /adsbygoogle/i, /\/gampad\//i, /\/show_ads/i, /\/ads\/ga-audiences/i,
    /\/adserver\//i, /\/adview\//i, /doubleclick/i, /\/afs\/ads/i,
    // R18サイトのローテーション広告・ポップアンダー固有のパス構造
    /^\/[0-9a-f]{2}\/[0-9a-f]{2}\/[0-9a-f]{2}\/[0-9a-f]{32}\.js(\?|$)/i,
    /\/lv\/esnk\/\d+\/code\.js(\?|$)/i,
    /\/ssp-bid\/bid\/prm-bid\b/i,
    /\/dsp-track\/click-tag\b/i,
    /\/prm(?:tag|bf)\.js(\?|$)/i,
    /\/sdk\/v\d+\/(?:dd\.)?interstitial\.ts\.(?:js|css)(\?|$)/i,
    /\/static\/adManager\.js(\?|$)/i,
    /^\/advertising\.js(\?|$)/i,
    /^\/sfp\.js(\?|$)/i,
    /\/solid\.gif\?.*febuild=/i,
    /\/get\/\d+\?.*febuild=/i,
    /\/pixel\/ase(\?|$)/i,
    /\/popunder[\w.-]*\.js(\?|$)/i,
    /\/clickunder[\w.-]*\.js(\?|$)/i,
    /\/(?:ad|ads)[-_]?(?:banner|iframe|frame|widget|tag|script|loader|serve|delivery|rotator|engine)\.(?:js|html|php)(\?|$)/i
  ];
  // ホスト名がこれらと完全一致/サブドメイン一致するものは常に遮断
  var HOST_SUFFIXES = [
    'doubleclick.net', 'googlesyndication.com', 'googleadservices.com', 'adservice.google.com',
    'amazon-adsystem.com', 'adnxs.com', 'adsafeprotected.com', 'criteo.com', 'criteo.net',
    'taboola.com', 'outbrain.com', 'mgid.com', 'revcontent.com', 'popads.net', 'popcash.net',
    'exoclick.com', 'exdynsrv.com', 'exosrv.com', 'magsrv.com', 'realsrv.com', 'pemsrv.com',
    'trafficjunky.net', 'trafficjunky.com', 'adtng.com',
    'trafficstars.com', 'tsyndicate.com', 'ts-ads.com', 'trafficfactory.biz', 'traffichaus.com',
    'juicyads.com', 'jads.co', 'plugrush.com', 'twinred.com', 'adxpansion.com', 'clickadu.com',
    'propellerads.com', 'adsterra.com', 'highperformanceformat.com', 'highcpmgate.com',
    'effectivegatecpm.com', 'profitablegatecpm.com', 'topcreativeformat.com', 'wayfarerorthodox.com',
    'hilltopads.net', 'hilltopads.com', 'adcash.com', 'acscdn.com', 'ad-maven.com', 'admaven.com',
    'monetag.com', 'alwingulla.com', 'wpadmngr.com', 'capndr.com', 'nawpush.com', 'metricswpsh.com',
    'ntvpforever.com', 'notification.tubecup.net', 'protrafficinspector.com', 'bngpt.com',
    'xlirdr.com', 'mnaspm.com', 'adnium.com', 'richads.com', 'push.house',
    'adf.ly', 'pubmatic.com', 'openx.net', 'rubiconproject.com', 'moatads.com',
    'scorecardresearch.com', 'smartadserver.com', 'teads.tv', 'adskeeper.com', 'adskeeper.co.uk',
    'onclickads.net',
    // 国内SSP/DSP・R18バナー広告（momon-ga / まとめサイト・スマホ/iPad向け含む）
    'bance.jp', 'promo-sp.com', 'glssp.net', 'ademon.net', 'ad-nex.com', 'ad-nex.jp',
    'adone.yicha.jp', 'advtrack.yicha.jp', 'advisionweb.yicha.jp',
    'microad.jp', 'microad.net', 'geniee.jp', 'kau.li', 'bypass.jp',
    'amoad.com', 'adcrops.net', 'impact-ad.jp', 'circuit-x.jp', 'ad-cloud.jp', 'a8.net',
    'accesstrade.net', 'valuecommerce.com', 'felmat.net', 'afb.ne.jp', 'rentracks.jp',
    'ad.dmm.com', 'al.dmm.co.jp', 'al.fanza.co.jp', 'ad.fanza.co.jp', 'widget-view.dmm.co.jp',
    'ad.fc2.com', 'banner.fc2.com', 'as.fc2.com', 'adm.shinobi.jp', 'ad.ninja.co.jp',
    'ad.dtiserv.com', 'click.dtiserv2.com',
    // カム広告・リダイレクト・実サイトで観測したローテーション広告ドメイン
    'go.xhamsterlive.com', 'creative.xhamsterlive.com', 'xh.partners', 'rdrfw.com',
    'glimmersmugglingsullen.com', 'chaseherbalpasty.com', 'darnobedienceupscale.com',
    'baggycurrent.com', 'reservedghettocrimpycrimpy.com', 'portalfluently.com',
    'zoologyfibre.com', 'pulorahivotuto.com', 'mulewosizeseha.com'
  ];

  function hostBlocked(host) {
    host = String(host || '').toLowerCase();
    if (!host) return false;
    for (var i = 0; i < HOST_SUFFIXES.length; i++) {
      var s = HOST_SUFFIXES[i];
      if (host === s || host.length > s.length && host.slice(-s.length - 1) === '.' + s) return true;
    }
    for (var k = 0; k < HOST_PATTERNS.length; k++) {
      if (HOST_PATTERNS[k].test(host)) return true;
    }
    for (var j = 0; j < DOMAINS.length; j++) {
      if (host.indexOf(DOMAINS[j]) !== -1) return true;
    }
    return false;
  }
  // 復号済みの元URL(文字列)が広告かどうか
  function urlBlocked(url) {
    var u;
    try { u = new URL(String(url)); } catch (e) { return false; }
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return false;
    if (hostBlocked(u.hostname)) return true;
    var pq = u.pathname + u.search;
    for (var i = 0; i < PATH_PATTERNS.length; i++) if (PATH_PATTERNS[i].test(pq)) return true;
    return false;
  }

  root.TC_AD_RULES = {
    cssSelector: CSS_LIST.join(','),
    domains: DOMAINS,
    hostBlocked: hostBlocked,
    urlBlocked: urlBlocked
  };
})(typeof self !== 'undefined' ? self : this);
