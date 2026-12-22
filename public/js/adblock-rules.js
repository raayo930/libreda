(function (root) {
var CSS_LIST = [

  'ins.adsbygoogle', 'ins[data-ad-slot]', '[data-ad-client]',
  '[id^="google_ads"]', '[id^="div-gpt-ad"]', '[id^="aswift"]', '[id^="gpt_unit"]',
  'iframe[id^="google_ads_iframe"]', '[data-google-query-id]',

  '[id^="taboola-"]', '[class*="taboola"]', '[class*="outbrain"]', '[id^="outbrain"]', '.OUTBRAIN',

  '[class^="ad-"]', '[class*=" ad-"]', '[id^="ad-"]', '[id*=" ad-"]',
  '[class*="adsbygoogle"]', '[class*="advert"]', '[class*="AdSlot"]', '[class*="adbox" i]',

  '[class*="popunder"]', '[id*="popunder"]', '[class*="interstitial"]', '[id*="interstitial"]',
  'amp-ad', 'amp-embed', 'amp-fx-flying-carpet',

  '[aria-label*="advertisement" i]', '[title*="advertisement" i]',

  '[class*="exoclick"]', '[id*="exoclick"]',
  '[class*="adbanner" i]', '[id*="adbanner" i]',
  '[class*="ad-slot" i]', '[id*="ad-slot" i]', '[class*="adslot" i]', '[id*="adslot" i]',
  '[class*="clickunder"]', '[id*="clickunder"]',
  '[class*="preroll"]', '[id*="preroll"]',
  '[class*="overlay-ad"]', '[id*="overlay-ad"]',
  '[class*="sponsor"]', '[id*="sponsor"]',

  '[class*="ad-wrap"]', '[class*="ad-area"]', '[class*="ad-box"]', '[class*="ad-space"]',
  '[class*="ad-label"]', '[class*="adsense"]', '[id*="adsense"]', '[class*="my-ad"]',
  '[class*="post-ad"]', '[class*="article-ad"]', '[class*="entry-ad"]', '[class*="single-ad"]',
  '[id*="ad-wrap"]', '[id*="ad-area"]', '[id*="ad-box"]',

  '[id^="prm_ad_"]', '[class*="prm_ad_"]', '[id*="prmtag" i]', '[class*="prmtag" i]',
  '[id*="prm-ad" i]', '[class*="prm-ad" i]',
  '[id^="gladIL_"]', 'a.pr_url',
  '[id^="vx_area_"]', '[id^="vx_load_"]', '[id^="vx_close_"]', '[class^="vx_ad_"]', '[class*=" vx_ad_"]',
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
  'ins[data-zoneid]', 'iframe[data-zoneid]', '[data-ad-zone]', '[data-adzone]', '[data-spot-id]',

  '[data-clocid]', '[class*="clocid" i]', '[id*="clocid" i]',
  '[class*="clickadu" i]', '[id*="clickadu" i]',
  '[class*="video-slider" i]', '[id*="video-slider" i]',
  '[class*="vslider" i]', '[id*="vslider" i]',
  '[class*="rewarded-ad" i]', '[id*="rewarded-ad" i]',
  '[class*="video-ad" i]', '[id*="video-ad" i]', '[class*="video_ad" i]', '[id*="video_ad" i]',
  '[class*="adblock-notice" i]', '[id*="adblock-notice" i]',
  '[class*="adblock-message" i]', '[id*="adblock-message" i]',
  '[class*="adblock-overlay" i]', '[id*="adblock-overlay" i]',
  '[class*="adblock-modal" i]', '[id*="adblock-modal" i]',
  '[class*="adblocker" i]:not(body):not(html)', '[id*="adblocker" i]:not(body):not(html)',
  '[class*="ad-block" i]:not(body):not(html)', '[id*="ad-block" i]:not(body):not(html)',
  '[class*="anti-ad" i]', '[id*="anti-ad" i]', '[class*="antiad" i]', '[id*="antiad" i]'
];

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

    'pcmax.jp', 'happymail.co.jp', '550909.com', 'wakuwakumail.com', 'mintj.com', 'jmail.co.jp',
    'ikukuru.jp', '194964.com', 'i2i.jp', 'zucks.net', 'adf.ly', 'ouo.io', 'shrinkme.io',
    'ad-stir.com', 'fam-ad.com', 'fam-8.net', 'i-mobile.co.jp', 'im-apps.net', 'nend.net',
    'maist.jp', 'adsta.jp', 'adlantis.jp', 'genieessp.jp', 'genieesspv.jp', 'fluct.jp',
    'adingo.jp', 'socdm.com', 'medibaad.com', 'gmossp-sp.jp', 'taxel.jp', 'popin.cc',
    'logly.co.jp', 'uzou.jp', 'admatrix.jp', 'dtiserv2.com',

    'letterrecoveryunplanted', 'promo-sp.com', 'prmtag', 'clickadu', 'clickadulla',
    'profitableratecpm', 'displaycontentnetwork', 'adsterra.org'
  ];

  var HOST_PATTERNS = [

    /^(?:js|bid|tr|img|ad|ads|cdn|static|track|click)\.(?:ssp|dsp)\./i,

    /^[0-9a-f]{8,}\.[0-9a-f]{8,}\.[a-z]{2,}$/i
  ];

  var PATH_PATTERNS = [
    /\/pagead\//i, /adsbygoogle/i, /\/gampad\//i, /\/show_ads/i, /\/ads\/ga-audiences/i,
    /\/adserver\//i, /\/adview\//i, /doubleclick/i, /\/afs\/ads/i,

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

    'bance.jp', 'promo-sp.com', 'glssp.net', 'ademon.net', 'ad-nex.com', 'ad-nex.jp',
    'adone.yicha.jp', 'advtrack.yicha.jp', 'advisionweb.yicha.jp',
    'microad.jp', 'microad.net', 'geniee.jp', 'kau.li', 'bypass.jp',
    'amoad.com', 'adcrops.net', 'impact-ad.jp', 'circuit-x.jp', 'ad-cloud.jp', 'a8.net',
    'accesstrade.net', 'valuecommerce.com', 'felmat.net', 'afb.ne.jp', 'rentracks.jp',
    'ad.dmm.com', 'al.dmm.co.jp', 'al.fanza.co.jp', 'ad.fanza.co.jp', 'widget-view.dmm.co.jp',
    'ad.fc2.com', 'banner.fc2.com', 'as.fc2.com', 'adm.shinobi.jp', 'ad.ninja.co.jp',
    'ad.dtiserv.com', 'click.dtiserv2.com',

    'go.xhamsterlive.com', 'creative.xhamsterlive.com', 'xh.partners', 'rdrfw.com',
    'glimmersmugglingsullen.com', 'chaseherbalpasty.com', 'darnobedienceupscale.com',
    'baggycurrent.com', 'reservedghettocrimpycrimpy.com', 'portalfluently.com',
    'zoologyfibre.com', 'pulorahivotuto.com', 'mulewosizeseha.com',

    'promo-sp.com', 'letterrecoveryunplanted.com', 'clickadu.com', 'clickadu.net',
    'clickadulla.com', 'profitableratecpm.com', 'displaycontentnetwork.com',
    'adsterra.org', 'exoclick.biz', 'exoclick.net', 'popads.one', 'adultforce.com',
    'prmtag.com', 'prmcdn.com'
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

  function urlBlocked(url) {
    var u;
    try { u = new URL(String(url)); } catch (e) { return false; }
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return false;
    if (hostBlocked(u.hostname)) return true;
    var pq = u.pathname + u.search;
    for (var i = 0; i < PATH_PATTERNS.length; i++) if (PATH_PATTERNS[i].test(pq)) return true;
    return false;
  }

  // 広告ローダー（inline / 外部JS）の特徴を判定する
  function scriptIsAd(text, attrs) {
    var t = String(text || '');
    var a = String(attrs || '');
    if (/\bdata-clocid\b/i.test(a)) return true;
    if (!t) return false;
    if (t.length > 600000) t = t.slice(0, 600000);

    // PRM / promo-sp の難読化ローダー・タグ
    if (/prm_ad_\d|prmtag\s*\.|promo-sp\.com|ssp\.promo-sp/i.test(t)) return true;
    if (/document\.currentScript/i.test(t) && /atob\s*\(/i.test(t) &&
        /charCodeAt\s*\([^)]*%/i.test(t) && /document\.write\s*\(/i.test(t)) return true;

    // Clickadu (onclick / popunder) ローダー
    if (/(?:^|[^\w])_cl_ab\b|onclick_static|jserror\?type=onclick|\bclocid\b/i.test(t)) return true;
    if (/WebAssembly/.test(t) && /atob\s*\(/i.test(t) &&
        /createElement\s*\(\s*["']script["']\s*\)/i.test(t) &&
        /["'][A-Za-z0-9+/=]{400,}["']/.test(t)) return true;

    return false;
  }

  // 「1日間広告が表示されなくなります」等の報酬型広告・アンチアドブロック表示
  var AD_NOTICE_RE = /(1日間[^。\n]{0,24}広告[^。\n]{0,24}(?:表示されなくな|非表示)|広告が表示されなくなります|広告を非表示に(?:する|して)|広告ブロッカーを(?:検出|無効)|広告ブロックを(?:検出|解除)|adblock(?:er)?\s*(?:detected|disable)|disable\s+(?:your\s+)?adblock)/i;
  function textIsAdNotice(text) {
    return AD_NOTICE_RE.test(String(text || ''));
  }

  root.TC_AD_RULES = {
    cssSelector: CSS_LIST.join(','),
    domains: DOMAINS,
    hostBlocked: hostBlocked,
    urlBlocked: urlBlocked,
    scriptIsAd: scriptIsAd,
    textIsAdNotice: textIsAdNotice
  };
})(typeof self !== 'undefined' ? self : this);
