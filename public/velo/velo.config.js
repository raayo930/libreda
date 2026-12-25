(function () {
    const PREFIX = '/velo-service/';
    const LEGACY_PREFIXES = ['/velo-service/', '/xr1-service/', '/service3/'];
    const PASS_THROUGH_SCHEMES = /^(#|about:|data:|mailto:|tel:|blob:|ws:|wss:)/i;
    // Blob workers built from UV-rewritten function sources reference `__uv` in their
    // own global scope (e.g. hls.js transmuxer). Prepend a tiny shim before the blob code.
    const XR1_WORKER_SHIM = [
        '(function(){',
        'try{',
        'var uv={methods:{setSource:"__uv$setSource",source:"__uv$source",location:"__uv$location",function:"__uv$function",string:"__uv$string",eval:"__uv$eval",parent:"__uv$parent",top:"__uv$top"}};',
        'uv.$wrap=function(t){return t==="location"?uv.methods.location:t==="eval"?uv.methods.eval:t};',
        'uv.$get=function(t){return t};',
        'uv.$set=function(t,r){return r};',
        'uv.location=self.location;',
        'uv.eval=function(s){return (0,eval)(s)};',
        'self.__uv=uv;',
        'if(!self.__uv$config)self.__uv$config={prefix:location.origin+"/velo-service/",encodeUrl:function(u){return u},decodeUrl:function(u){return u}};',
        'var dp=Object.defineProperty;',
        'function def(n,g){try{var d=Object.getOwnPropertyDescriptor(Object.prototype,n);if(d&&d.get)return;dp(Object.prototype,n,{configurable:true,enumerable:false,get:g});}catch(e){}}',
        'try{if(!Object.getOwnPropertyDescriptor(Object.prototype,"__uv$setSource"))dp(Object.prototype,"__uv$setSource",{configurable:true,writable:true,enumerable:false,value:function(){return this;}});}catch(e){}',
        'def("__uv$source",function(){return self.__uv});',
        'def("__uv$location",function(){return self.__uv.location});',
        'def("__uv$parent",function(){return self});',
        'def("__uv$top",function(){return self});',
        'def("__uv$eval",function(){return self.__uv.eval});',
        '}catch(e){}',
        '})();',
        ''
    ].join('\n');

    const _encMemo = new Map();
    const _decMemo = new Map();
    const URL_MEMO_MAX = 512;

    function base64Encode(url) {
        if (!url) return url;
        const s = String(url);
        const hit = _encMemo.get(s);
        if (hit !== undefined) return hit;
        const encoded = Ultraviolet.codec.base64.encode(s);
        if (s.length <= 2048) {
            if (_encMemo.size >= URL_MEMO_MAX) _encMemo.delete(_encMemo.keys().next().value);
            _encMemo.set(s, encoded);
        }
        return encoded;
    }

    function base64DecodeRaw(token) {
        if (!token) return '';
        const rawKey = String(token);
        const memoHit = _decMemo.get(rawKey);
        if (memoHit !== undefined) return memoHit;
        let t = rawKey;
        const hashIdx = t.indexOf('#');
        const hash = hashIdx >= 0 ? t.slice(hashIdx) : '';
        if (hashIdx >= 0) t = t.slice(0, hashIdx);
        const qIdx = t.indexOf('?');
        const extraQuery = qIdx >= 0 ? t.slice(qIdx) : '';
        if (qIdx >= 0) t = t.slice(0, qIdx);
        t = t.replace(/^\/+/, '');

        const slashIdx = t.indexOf('/');
        const extraPath = slashIdx >= 0 ? t.slice(slashIdx) : '';
        if (slashIdx >= 0) t = t.slice(0, slashIdx);
        t = t.replace(/-/g, '+').replace(/_/g, '/').replace(/[^A-Za-z0-9+/=]/g, '').replace(/=+$/, '');
        if (!t || t.length % 4 === 1) return '';
        while (t.length % 4 !== 0) t += '=';
        let decoded = '';
        try {
            decoded = Ultraviolet.codec.base64.decode(t);
        } catch (e) {
            return '';
        }
        if (!decoded) return '';
        let result = decoded;
        if (extraPath || extraQuery || hash) {
            try {
                const u = new URL(decoded);
                if (extraPath && (u.pathname === '/' || !u.pathname)) {
                    u.pathname = extraPath;
                }
                if (extraQuery && !u.search) {
                    u.search = extraQuery;
                } else if (extraQuery && u.search) {
                    u.search += '&' + extraQuery.slice(1);
                }
                if (hash && !u.hash) u.hash = hash;
                result = u.href;
            } catch (e) {
                result = decoded + extraPath + extraQuery + hash;
            }
        }
        if (rawKey.length <= 2048) {
            if (_decMemo.size >= URL_MEMO_MAX) _decMemo.delete(_decMemo.keys().next().value);
            _decMemo.set(rawKey, result);
        }
        return result;
    }

    function safeDecodeUrl(input) {
        if (input == null) return '';
        let s = String(input).trim();
        if (!s) return '';
        for (const p of LEGACY_PREFIXES) {
            const idx = s.lastIndexOf(p);
            if (idx >= 0) {
                s = s.slice(idx + p.length);
                break;
            }
        }

        if (/^(https?:|wss?:|about:|data:|blob:|mailto:|javascript:)/i.test(s)) {
            return s;
        }
        try {
            const dec = base64DecodeRaw(s);
            if (dec && /^(https?:|wss?:|about:|data:|blob:|mailto:|javascript:)/i.test(dec)) {
                return dec;
            }
        } catch (e) {}
        return 'about:blank';
    }

    function extractEncodedPart(str, prefix, origin) {
        const s = String(str);
        if (origin && s.startsWith(origin + prefix)) {
            return s.slice(origin.length + prefix.length);
        }
        if (s.startsWith(prefix)) {
            return s.slice(prefix.length);
        }
        for (const p of LEGACY_PREFIXES) {
            const idx = s.indexOf(p);
            if (idx >= 0) {

                const head = s.slice(0, idx);
                if (!head || head === origin || /^https?:\/\/[^/]+$/i.test(head)) {
                    return s.slice(idx + p.length);
                }
            }
        }
        return null;
    }

    function patchBareClientClass(BareClient) {
        if (!BareClient || BareClient.__xr1Patched) return;
        BareClient.__xr1Patched = true;

        const origFetch = BareClient.prototype.fetch;
        const REDIRECT_STATUS = [301, 302, 303, 307, 308];
        const NULL_BODY_STATUS = [101, 204, 205, 304];
        if (typeof origFetch === 'function') {
            BareClient.prototype.fetch = async function (url, init) {
                let req;
                try { req = new Request(url, init); } catch (e) { return origFetch.call(this, url, init); }
                let target;
                try { target = new URL(req.url); } catch (e) { return origFetch.call(this, url, init); }
                const method = String(req.method || 'GET').toUpperCase();
                const worker = this && this.worker;

                if (target.protocol.startsWith('blob:') || !worker || typeof worker.sendMessage !== 'function' ||
                    method === 'GET' || method === 'HEAD') {
                    return origFetch.call(this, url, init);
                }
                const rawHeaders = (init && init.headers) || req.headers;
                const headers = rawHeaders instanceof Headers ? Object.fromEntries(rawHeaders) : rawHeaders;
                let buf = null;
                try {
                    if (req.body) buf = await req.arrayBuffer();
                } catch (e) { buf = null; }

                let current = target;
                for (let i = 0; ; i++) {
                    const payload = buf && buf.byteLength ? buf.slice(0) : undefined;
                    const msg = { type: 'fetch', fetch: { remote: current.toString(), method, headers, body: payload } };
                    const res = (await worker.sendMessage(msg, payload ? [payload] : [])).fetch;
                    const response = new Response(NULL_BODY_STATUS.includes(res.status) ? undefined : res.body, {
                        headers: new Headers(res.headers),
                        status: res.status,
                        statusText: res.statusText,
                    });
                    response.rawHeaders = res.headers;
                    response.finalURL = current.toString();
                    const redirect = (init && init.redirect) || req.redirect;
                    if (!REDIRECT_STATUS.includes(response.status)) return response;
                    if (redirect === 'follow') {
                        const loc = response.headers.get('location');
                        if (i < 20 && loc !== null) { current = new URL(loc, current); continue; }
                        throw new TypeError('Failed to fetch');
                    }
                    if (redirect === 'error') throw new TypeError('Failed to fetch');
                    return response;
                }
            };
        }

        const origCreateWS = BareClient.prototype.createWebSocket;
        if (typeof origCreateWS === 'function') {
            BareClient.prototype.createWebSocket = function (url, protocols, webSocketImpl, requestHeaders) {
                let normProtos = [];
                if (protocols != null && protocols !== '') {
                    normProtos = Array.isArray(protocols)
                        ? protocols.filter((p) => p != null && String(p) !== '').map(String)
                        : [String(protocols)];
                }
                const bws = origCreateWS.call(this, url, normProtos, webSocketImpl, requestHeaders);
                if (bws && !bws.__xr1PatchedSend) {
                    bws.__xr1PatchedSend = true;

                    bws.addEventListener('open', () => {
                        if (typeof bws.protocols === 'string') {
                            bws.protocol = bws.protocols;
                        } else if (Array.isArray(bws.protocols)) {
                            bws.protocol = bws.protocols[0] || '';
                        }
                    });
                    const origSend = bws.send;
                    bws.send = function (data) {
                        if (typeof Blob !== 'undefined' && data instanceof Blob) {
                            data.arrayBuffer().then((ab) => {
                                try { origSend.call(bws, ab); } catch (_) {}
                            }).catch(() => {});
                            return;
                        }
                        return origSend.call(bws, data);
                    };
                }
                return bws;
            };
        }
    }

    function patchUltravioletClass(UV) {
        if (!UV || UV.__xr1Patched) return;
        UV.__xr1Patched = true;

        if (UV.BareClient) {
            patchBareClientClass(UV.BareClient);
        }

        UV.prototype.rewriteImport = function (first, second, meta = this.meta) {
            let base = first;
            let spec = second;
            if (second === undefined) {
                spec = first;
                base = meta && (meta.url || meta.base);
            }
            return this.rewriteUrl(spec, {
                ...(meta || this.meta || {}),
                base: base || (meta && (meta.url || meta.base)),
            });
        };

        UV.prototype.rewriteUrl = function (str, meta = this.meta) {
            if (str == null) return str;

            if (typeof str === 'object' && Object.prototype.toString.call(str) === '[object Request]') return str;
            str = String(str).trim();
            if (!str) return str;
            if (/^blob:/i.test(str)) {
                if (this.blobUrls && typeof this.blobUrls.get === 'function') {
                    const mapped = this.blobUrls.get(str);
                    if (mapped) return mapped;
                }
                const realOrigin = (meta && meta.origin) || (this.meta && this.meta.origin) || (typeof location !== 'undefined' ? location.origin : '');
                if (realOrigin && realOrigin !== 'null' && !str.startsWith('blob:' + realOrigin + '/')) {
                    const m = str.match(/^blob:https?:\/\/[^/]+(\/.*)$/i);
                    if (m) return 'blob:' + realOrigin + m[1];
                }
                return str;
            }
            if (PASS_THROUGH_SCHEMES.test(str)) return str;

            if (/^javascript:/i.test(str)) {
                return 'javascript:' + this.js.rewrite(str.slice('javascript:'.length));
            }

            const origin = (meta && meta.origin) || (this.meta && this.meta.origin) || (typeof location !== 'undefined' ? location.origin : '');
            const prefix = this.prefix || PREFIX;

            const already = extractEncodedPart(str, prefix, origin);
            if (already !== null) {
                const dec = safeDecodeUrl(already);
                if (dec && dec !== 'about:blank') {
                    return (origin || '') + prefix + base64Encode(dec);
                }
            }

            const base = (meta && (meta.base || meta.url)) || (this.meta && (this.meta.base || this.meta.url)) || undefined;
            try {
                const resolved = base ? new URL(str, String(base)).href : new URL(str).href;
                if (PASS_THROUGH_SCHEMES.test(resolved)) return resolved;
                return (origin || '') + prefix + this.encodeUrl(resolved);
            } catch (e) {
                return str;
            }
        };

        UV.prototype.sourceUrl = function (str, meta = this.meta) {
            if (str == null) return str;
            str = String(str).trim();
            if (!str || PASS_THROUGH_SCHEMES.test(str) || /^javascript:/i.test(str)) return str;

            const origin = (meta && meta.origin) || (this.meta && this.meta.origin) || (typeof location !== 'undefined' ? location.origin : '');
            const prefix = this.prefix || PREFIX;

            const encodedPart = extractEncodedPart(str, prefix, origin);
            if (encodedPart === null) {
                if (origin && str.startsWith(origin + '/')) {
                    return 'about:blank';
                }
                if (/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(str)) {
                    return str;
                }
                const base = (meta && (meta.base || meta.url)) || (this.meta && (this.meta.base || this.meta.url));
                if (base) {
                    try { return new URL(str, String(base)).href; } catch (e) {}
                }
                return str;
            }

            const decoded = this.decodeUrl(encodedPart);
            if (!decoded || decoded === 'about:blank') return 'about:blank';

            if (/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(decoded)) {
                try { return new URL(decoded).href; } catch (e) { return decoded; }
            }
            const base = (meta && (meta.base || meta.url)) || (this.meta && (this.meta.base || this.meta.url));
            try {
                return base ? new URL(decoded, String(base)).href : new URL(decoded).href;
            } catch (e) {
                return decoded;
            }
        };

        const origImplement = UV.prototype.implementUVMiddleware;
        UV.prototype.implementUVMiddleware = function () {
            const res = origImplement.apply(this, arguments);
            try {

                const htmlTextListeners = this.html.listeners('text');
                this.html.removeAllListeners('text');
                const jsTypes = new Set([
                    '',
                    'text/javascript',
                    'application/javascript',
                    'application/ecmascript',
                    'text/ecmascript',
                    'module',
                    'text/jscript',
                    'application/x-javascript',
                ]);
                this.html.on('text', (textEvt, type) => {
                    const tag = textEvt.element && textEvt.element.tagName;
                    if (tag === 'script') {
                        const rawType = String(textEvt.element.getAttribute('type') || '').trim().toLowerCase().split(';')[0].trim();
                        if (!jsTypes.has(rawType)) {
                            if (type === 'rewrite' && rawType === 'importmap') {
                                try {
                                    const map = JSON.parse(textEvt.value);
                                    if (map && typeof map === 'object') {
                                        if (map.imports && typeof map.imports === 'object') {
                                            for (const k of Object.keys(map.imports)) {
                                                if (typeof map.imports[k] === 'string') {
                                                    map.imports[k] = this.rewriteUrl(map.imports[k]);
                                                }
                                            }
                                        }
                                        textEvt.value = JSON.stringify(map);
                                    }
                                } catch (e) {}
                            }
                            return;
                        }
                    }
                    for (const fn of htmlTextListeners) {
                        fn.call(this.html, textEvt, type);
                    }
                });

                this.html.on('element', (el, type) => {
                    if (type !== 'rewrite') return;
                    if (el.tagName === 'meta') {
                        const eq = String(el.getAttribute('http-equiv') || '').toLowerCase();
                        if (eq === 'refresh') {
                            const content = el.getAttribute('content');
                            if (content && /url\s*=/i.test(content)) {
                                el.setAttribute('content', content.replace(/url\s*=\s*(['"]?)([^'";\s]+)\1/i, (_m, q, u) => {
                                    return 'url=' + q + this.rewriteUrl(u) + q;
                                }));
                            }
                        }
                    }
                });

                this.js.on('MemberExpression', (node, data, type) => {
                    if (type !== 'rewrite') return;
                    if (
                        node.object &&
                        node.object.type === 'MetaProperty' &&
                        node.object.meta &&
                        node.object.meta.name === 'import' &&
                        node.object.property &&
                        node.object.property.name === 'meta' &&
                        !node.computed &&
                        node.property &&
                        node.property.name === 'url'
                    ) {
                        const metaUrl = String((this.meta && (this.meta.url || this.meta.base)) || '');
                        if (metaUrl) {
                            data.changes.push({
                                start: node.start,
                                end: node.end,
                                node: JSON.stringify(metaUrl),
                            });
                        }
                    }
                });
            } catch (e) {}
            return res;
        };
    }

    function cookieMatches(cookie, meta, js = false) {
        if (!cookie || !meta || !meta.url) return false;
        if (cookie.httpOnly && !!js) return false;
        const host = String(meta.url.hostname || '').toLowerCase();
        const dom = String(cookie.domain || '').toLowerCase().replace(/^\./, '');
        if (!host || !dom) return false;
        if (host !== dom && !host.endsWith('.' + dom)) return false;
        if (cookie.secure && meta.url.protocol === 'http:') return false;
        const cPath = cookie.path || '/';
        const reqPath = meta.url.pathname || '/';
        if (cPath !== '/' && reqPath !== cPath && !reqPath.startsWith(cPath.endsWith('/') ? cPath : cPath + '/')) {
            return false;
        }
        return true;
    }

    function cookieExpired(cookie, now) {
        if (typeof cookie.maxAge === 'number' && !isNaN(cookie.maxAge)) {
            if (cookie.maxAge <= 0) return true;
            const setAt = cookie.set ? new Date(cookie.set).getTime() : NaN;
            return !isNaN(setAt) && setAt + cookie.maxAge * 1000 <= now;
        }
        if (cookie.expires) {
            const at = new Date(cookie.expires).getTime();
            return !isNaN(at) && at <= now;
        }
        return false;
    }

    const IN_SW = typeof ServiceWorkerGlobalScope !== 'undefined' && self instanceof ServiceWorkerGlobalScope;
    let swDbPromise = null;
    let swCookieCache = null;
    let swCookieCacheAt = 0;
    let swCookieInFlight = null;
    const SW_COOKIE_TTL_MS = 15000;
    if (IN_SW) {
        self.__tcCookieInvalidate = () => {
            swCookieCache = null;
            swCookieCacheAt = 0;
            swCookieInFlight = null;
        };
    }

    function patchCookieJar(uv) {
        const jar = uv && uv.cookie;
        if (!jar || jar.__xr1Patched) return;
        jar.__xr1Patched = true;
        jar.validateCookie = cookieMatches;
        jar.serialize = (cookies = [], meta, js) => {
            let out = '';
            for (const cookie of cookies) {
                if (!cookieMatches(cookie, meta, js)) continue;
                out += (out ? '; ' : '') + cookie.name + '=' + cookie.value;
            }
            return out;
        };
        if (IN_SW && typeof jar.db === 'function') {
            const origDb = jar.db.bind(jar);
            jar.db = () => {
                if (!swDbPromise) {
                    swDbPromise = Promise.resolve().then(() => origDb()).catch((err) => {
                        swDbPromise = null;
                        throw err;
                    });
                }
                return swDbPromise;
            };
        }
        if (IN_SW && typeof jar.setCookies === 'function') {
            const origSetCookies = jar.setCookies.bind(jar);
            jar.setCookies = async (...args) => {
                swCookieCache = null;
                swCookieCacheAt = 0;
                return origSetCookies(...args);
            };
        }
        jar.getCookies = async (db) => {
            const now = Date.now();
            if (IN_SW && swCookieCache && now - swCookieCacheAt < SW_COOKIE_TTL_MS) {
                return swCookieCache.filter((cookie) => !cookieExpired(cookie, now));
            }
            if (IN_SW && swCookieInFlight) {
                const shared = await swCookieInFlight;
                return shared.filter((cookie) => !cookieExpired(cookie, Date.now()));
            }
            const loadPromise = (async () => {
                let raw;
                try {
                    raw = await db.getAll('cookies');
                } catch (e) {
                    if (IN_SW) swDbPromise = null;
                    throw e;
                }
                const ts = Date.now();
                const valid = raw.filter((cookie) => {
                    if (!cookieExpired(cookie, ts)) return true;
                    db.delete('cookies', cookie.id);
                    return false;
                });
                if (IN_SW) {
                    swCookieCache = valid;
                    swCookieCacheAt = ts;
                }
                return valid;
            })();
            if (IN_SW) {
                swCookieInFlight = loadPromise;
                try {
                    return await loadPromise;
                } finally {
                    if (swCookieInFlight === loadPromise) swCookieInFlight = null;
                }
            }
            return await loadPromise;
        };

        jar.withSetCookies = (cookies, setCookieHeader, meta) => {
            const byId = new Map((cookies || []).map((c) => [c.id, c]));
            const now = Date.now();
            for (const c of jar.setCookie(setCookieHeader, { decodeValues: false })) {
                if (!c.domain) c.domain = '.' + meta.url.hostname;
                if (!c.path) c.path = '/';
                if (!c.domain.startsWith('.')) c.domain = '.' + c.domain;
                c.id = `${c.domain}@${c.path}@${c.name}`;
                c.set = new Date(now);
                if (cookieExpired(c, now)) byId.delete(c.id);
                else byId.set(c.id, c);
            }
            return Array.from(byId.values());
        };
    }

    function patchRuntimeEnvironment(globalScope) {
        if (!globalScope || globalScope.__xr1EnvPatched) return;

        if (typeof ServiceWorkerGlobalScope !== 'undefined' && globalScope instanceof ServiceWorkerGlobalScope) return;
        globalScope.__xr1EnvPatched = true;

        const isWindow = typeof globalScope.window !== 'undefined' && !!globalScope.document;

        let realSWContainer = null;
        try {
            if (isWindow && globalScope.navigator) realSWContainer = globalScope.navigator.serviceWorker || null;
        } catch (e) {}

        // ページ内スクリプトが __uv-attr-* を参照する前に、元の href/src/crossorigin を
        // querySelector / hasAttribute / StyleSheet.href で扱えるようにする。
        // __uv の生成後に適用すると、CSS の link を同期検索するプレイヤー（Pornhub 等）と競合する。
        if (isWindow && !globalScope.__xr1AttrSelectorPatched) {
            try {
                globalScope.__xr1AttrSelectorPatched = true;
                if (globalScope.URL && typeof globalScope.URL.createObjectURL === 'function' && !globalScope.__tcBlobDebug) {
                    globalScope.__tcBlobDebug = true;
                    const _origCOU = globalScope.URL.createObjectURL;
                    globalScope.URL.createObjectURL = function (blob) {
                        try {
                            if (blob && typeof blob.text === 'function') {
                                blob.text().then((txt) => {
                                    try {
                                        (globalScope.__tcBlobs = globalScope.__tcBlobs || []).push({ size: txt.length, text: txt });
                                    } catch (e) {}
                                }).catch(() => {});
                            }
                        } catch (e) {}
                        return _origCOU.apply(this, arguments);
                    };
                }
                if (globalScope.Element && typeof globalScope.Element.prototype.hasAttribute === 'function') {
                    const origHasAttr = globalScope.Element.prototype.hasAttribute;
                    globalScope.Element.prototype.hasAttribute = function (name) {
                        if (origHasAttr.call(this, name)) return true;
                        if (typeof name === 'string' && !name.startsWith('__uv-attr-')) {
                            return origHasAttr.call(this, '__uv-attr-' + name);
                        }
                        return false;
                    };
                }

                if (globalScope.StyleSheet && globalScope.StyleSheet.prototype) {
                    const ssDesc = Object.getOwnPropertyDescriptor(globalScope.StyleSheet.prototype, 'href');
                    if (ssDesc && ssDesc.get && ssDesc.configurable) {
                        const origSsHrefGet = ssDesc.get;
                        const svcPrefix = (globalScope.__uv$config && globalScope.__uv$config.prefix) || PREFIX;
                        Object.defineProperty(globalScope.StyleSheet.prototype, 'href', {
                            get() {
                                const raw = origSsHrefGet.call(this);
                                if (typeof raw === 'string' && raw.includes(svcPrefix)) {
                                    try {
                                        const uvInst = globalScope.__uv;
                                        if (uvInst && typeof uvInst.sourceUrl === 'function') {
                                            const src = uvInst.sourceUrl(raw);
                                            if (src && src !== 'about:blank') return src;
                                        }
                                    } catch (e) {}
                                }
                                return raw;
                            },
                            enumerable: ssDesc.enumerable,
                            configurable: true,
                        });
                    }
                }

                const rewriteAttrSelector = (sel) => {
                    if (typeof sel !== 'string') return null;
                    if (sel.indexOf('[href') === -1 && sel.indexOf('[src') === -1) return null;
                    return sel
                        .replace(/\[\s*href(?=[\s\]=~|^$*])/g, '[__uv-attr-href')
                        .replace(/\[\s*src(?=[\s\]=~|^$*])/g, '[__uv-attr-src');
                };
                for (const Proto of [globalScope.Document && globalScope.Document.prototype, globalScope.Element && globalScope.Element.prototype]) {
                    if (!Proto) continue;
                    if (typeof Proto.querySelector === 'function' && !Proto.querySelector.__xr1AttrSelPatched) {
                        const origQS = Proto.querySelector;
                        const wrappedQS = function (sel) {
                            const res = origQS.call(this, sel);
                            if (res) return res;
                            const alt = rewriteAttrSelector(sel);
                            if (alt && alt !== sel) {
                                try { return origQS.call(this, alt); } catch (e) {}
                            }
                            return res;
                        };
                        wrappedQS.__xr1AttrSelPatched = true;
                        Proto.querySelector = wrappedQS;
                    }
                    if (typeof Proto.querySelectorAll === 'function' && !Proto.querySelectorAll.__xr1AttrSelPatched) {
                        const origQSA = Proto.querySelectorAll;
                        const wrappedQSA = function (sel) {
                            const res = origQSA.call(this, sel);
                            if (res && res.length > 0) return res;
                            const alt = rewriteAttrSelector(sel);
                            if (alt && alt !== sel) {
                                try {
                                    const altRes = origQSA.call(this, alt);
                                    if (altRes && altRes.length > 0) return altRes;
                                } catch (e) {}
                            }
                            return res;
                        };
                        wrappedQSA.__xr1AttrSelPatched = true;
                        Proto.querySelectorAll = wrappedQSA;
                    }
                }
            } catch (e) {}
        }

        try {
            const NativeProxy = globalScope.Proxy;
            if (typeof NativeProxy === 'function' && !NativeProxy.__xr1ProxyWrapped) {
                const dedupeKeys = (keys) => {
                    if (!keys || typeof keys.length !== 'number') return keys;
                    const seen = new Set();
                    const out = [];
                    for (let i = 0; i < keys.length; i++) {
                        const k = keys[i];
                        if (seen.has(k)) continue;
                        seen.add(k);
                        out.push(k);
                    }
                    return out.length === keys.length ? keys : out;
                };
                const wrappedHandlers = new WeakSet();
                const SafeProxy = new NativeProxy(NativeProxy, {
                    construct(target, args) {
                        let handler = args[1];
                        if (handler && typeof handler === 'object' && typeof handler.ownKeys === 'function' && !wrappedHandlers.has(handler)) {
                            const origOwnKeys = handler.ownKeys;
                            try {

                                const copy = Object.create(handler);
                                copy.ownKeys = function () {
                                    return dedupeKeys(origOwnKeys.apply(this === copy ? handler : this, arguments));
                                };
                                wrappedHandlers.add(copy);
                                handler = copy;
                            } catch (e) {}
                        }
                        return new NativeProxy(args[0], handler);
                    },
                    get(target, prop, receiver) {
                        if (prop === '__xr1ProxyWrapped') return true;
                        return Reflect.get(target, prop, receiver);
                    },
                });
                globalScope.Proxy = SafeProxy;
            }
        } catch (e) {}

        const applyPostUvPatches = () => {
            const __uv = globalScope.__uv;
            if (!__uv || globalScope.__xr1PostUvApplied) return false;
            globalScope.__xr1PostUvApplied = true;

            const xr1JsBlobs = new Map();
            const xr1WrapperBlobs = new WeakSet();
            const xr1WrappedWorkerUrls = new Map();

            try {
                const m = __uv.methods || {};
                const realWin = globalScope;
                const objProto = realWin.Object && realWin.Object.prototype;
                const fallbacks = {
                    location: () => __uv.location,
                    eval: () => __uv.eval,
                    parent: () => realWin.parent,
                    top: () => realWin.top,
                };
                if (objProto) {
                    for (const key of Object.keys(fallbacks)) {
                        const name = m[key];
                        if (!name) continue;
                        const desc = Object.getOwnPropertyDescriptor(objProto, name);
                        if (!desc || typeof desc.get !== 'function' || desc.get.__xr1Safe) continue;
                        const origGet = desc.get;
                        const safeGet = function () {
                            try {
                                return origGet.call(this);
                            } catch (err) {
                                return fallbacks[key]();
                            }
                        };
                        safeGet.__xr1Safe = true;
                        Object.defineProperty(objProto, name, {
                            configurable: true,
                            enumerable: desc.enumerable,
                            get: safeGet,
                            set: desc.set,
                        });
                    }
                }
            } catch (e) {}

            try {
                const navProto = globalScope.Navigator && globalScope.Navigator.prototype;
                if (navProto) {
                    Object.defineProperty(navProto, 'onLine', {
                        get: () => true,
                        configurable: true,
                        enumerable: true,
                    });
                } else if (globalScope.navigator) {
                    Object.defineProperty(globalScope.navigator, 'onLine', {
                        get: () => true,
                        configurable: true,
                        enumerable: true,
                    });
                }
            } catch (e) {}

            if (isWindow) {
                try {

                    if (globalScope.navigator) {

                        let resolveReady;
                        const fakeReady = new Promise((resolve) => { resolveReady = resolve; });
                        const makeFakeWorker = (scriptURL) => {
                            const worker = new EventTarget();
                            Object.defineProperties(worker, {
                                scriptURL: { value: scriptURL, enumerable: true },
                                state: { value: 'activated', enumerable: true },
                                postMessage: { value: () => {}, enumerable: true },
                                onstatechange: { get: () => null, set: () => {}, enumerable: true },
                                onerror: { get: () => null, set: () => {}, enumerable: true },
                            });
                            return worker;
                        };

                        const fakeRegs = [];
                        const fakeSWContainer = new EventTarget();
                        const makeFakeReg = (scriptURL, scopeOpt) => {
                            const reg = new EventTarget();
                            const scope = scopeOpt || (__uv.location ? __uv.location.origin + '/' : '/');
                            Object.defineProperties(reg, {
                                scope: { value: scope, enumerable: true },
                                active: { value: makeFakeWorker(scriptURL), enumerable: true },
                                installing: { value: null, enumerable: true },
                                waiting: { value: null, enumerable: true },
                                navigationPreload: {
                                    value: {
                                        enable: () => Promise.resolve(),
                                        disable: () => Promise.resolve(),
                                        setHeaderValue: () => Promise.resolve(),
                                        getState: () => Promise.resolve({ enabled: false, headerValue: '' }),
                                    },
                                    enumerable: true,
                                },
                                sync: {
                                    value: {
                                        register: () => Promise.resolve(),
                                        getTags: () => Promise.resolve([]),
                                    },
                                    enumerable: true,
                                },
                                pushManager: {
                                    value: {
                                        getSubscription: () => Promise.resolve(null),
                                        permissionState: () => Promise.resolve(
                                            (globalScope.Notification && globalScope.Notification.permission) || 'prompt'
                                        ),
                                        subscribe: () => Promise.reject(new DOMException('Push service unavailable in proxy', 'NotSupportedError')),
                                    },
                                    enumerable: true,
                                },
                                showNotification: {
                                    value: (title, opts) => {
                                        try {
                                            if (typeof globalScope.Notification === 'function') {
                                                new globalScope.Notification(String(title || ''), opts || {});
                                            }
                                        } catch (_) {}
                                        return Promise.resolve();
                                    },
                                    enumerable: true,
                                },
                                getNotifications: { value: () => Promise.resolve([]), enumerable: true },
                                update: { value: () => Promise.resolve(reg), enumerable: true },
                                unregister: {
                                    value: () => {
                                        const idx = fakeRegs.indexOf(reg);
                                        if (idx >= 0) fakeRegs.splice(idx, 1);
                                        return Promise.resolve(true);
                                    },
                                    enumerable: true,
                                },
                                onupdatefound: { get: () => null, set: () => {}, enumerable: true },
                            });
                            return reg;
                        };
                        Object.defineProperties(fakeSWContainer, {
                            controller: { get: () => (fakeRegs[0] ? fakeRegs[0].active : null), enumerable: true },
                            ready: { get: () => fakeReady, enumerable: true },
                            register: {
                                value: (scriptURL, opts) => {
                                    let resolved = '';
                                    try { resolved = new URL(String(scriptURL), __uv.location.href).href; } catch (_) {}
                                    let scope = __uv.location ? __uv.location.origin + '/' : '/';
                                    if (opts && opts.scope) {
                                        try { scope = new URL(String(opts.scope), __uv.location.href).href; } catch (_) {}
                                    }
                                    const registration = makeFakeReg(resolved, scope);
                                    fakeRegs.push(registration);
                                    resolveReady(registration);
                                    return Promise.resolve(registration);
                                },
                                enumerable: true,
                            },
                            getRegistration: { value: () => Promise.resolve(fakeRegs[0]), enumerable: true },
                            getRegistrations: { value: () => Promise.resolve(fakeRegs.slice()), enumerable: true },
                            startMessages: { value: () => {}, enumerable: true },
                            oncontrollerchange: { get: () => null, set: () => {}, enumerable: true },
                            onmessage: { get: () => null, set: () => {}, enumerable: true },
                            onmessageerror: { get: () => null, set: () => {}, enumerable: true },
                        });
                        Object.defineProperty(globalScope.navigator, 'serviceWorker', {
                            get: () => fakeSWContainer,
                            configurable: true,
                        });
                    }
                } catch (e) {}

                try {
                    const docProto = globalScope.Document && globalScope.Document.prototype;
                    const desc = docProto && Object.getOwnPropertyDescriptor(docProto, 'cookie');
                    if (desc && typeof desc.get === 'function' && typeof desc.set === 'function' && !desc.get.__xr1CookieWrapped && __uv.cookie) {
                        patchCookieJar(__uv);
                        const origGet = desc.get;
                        const origSet = desc.set;
                        const doc = globalScope.document;
                        let cookieView = origGet.call(doc) || '';
                        let refreshSeq = 0;
                        const refreshCookieView = () => {
                            const seq = ++refreshSeq;
                            __uv.cookie.db().then((db) => __uv.cookie.getCookies(db)).then((cookies) => {

                                if (seq === refreshSeq) cookieView = __uv.cookie.serialize(cookies, __uv.meta, true);
                            }).catch(() => {});
                        };

                        const applyToCookieView = (setCookie, host) => {
                            for (const cookie of __uv.cookie.setCookie(setCookie, { decodeValues: false })) {
                                if (!cookie || !cookie.name) continue;
                                if (!cookie.path) cookie.path = '/';
                                if (!cookie.domain) cookie.domain = host;
                                if (!cookieMatches(cookie, __uv.meta, true)) continue;
                                const parts = cookieView ? cookieView.split('; ').filter((c) => !c.startsWith(cookie.name + '=')) : [];
                                if (!cookieExpired(cookie, Date.now())) parts.push(cookie.name + '=' + cookie.value);
                                cookieView = parts.join('; ');
                            }
                        };
                        const wrappedGet = function () {
                            return this === doc ? cookieView : origGet.call(this);
                        };
                        wrappedGet.__xr1CookieWrapped = true;
                        const wrappedSet = function (v) {
                            const r = origSet.call(this, v);
                            if (this === doc) {
                                try { applyToCookieView(String(v), __uv.meta.url.hostname); } catch (e) {}
                                refreshCookieView();
                            }
                            return r;
                        };
                        Object.defineProperty(docProto, 'cookie', {
                            get: wrappedGet,
                            set: wrappedSet,
                            configurable: true,
                            enumerable: true,
                        });
                        if (realSWContainer) {
                            EventTarget.prototype.addEventListener.call(realSWContainer, 'message', (ev) => {
                                const d = ev && ev.data;
                                if (!d || d.msg !== 'updateCookies') return;
                                try {
                                    if (d.setCookie) applyToCookieView(d.setCookie, new URL(d.url).hostname);
                                } catch (e) {}
                                refreshCookieView();
                            });

                            try { realSWContainer.startMessages(); } catch (e) {}
                        }

                        refreshCookieView();
                    }
                } catch (e) {}

                try {
                    const origOpen = globalScope.open;
                    if (typeof origOpen === 'function') {
                        globalScope.open = function (url, target, features) {
                            if (url != null && String(url) !== '' && String(url) !== 'about:blank') {
                                const raw = String(url);
                                url = __uv.rewriteUrl(raw);
                                try {

                                    let hostWin = null;
                                    let w = globalScope;
                                    for (let i = 0; i < 8 && w; i++) {
                                        if (w.TC_AD_RULES) { hostWin = w; break; }
                                        if (w === w.parent) break;
                                        w = w.parent;
                                    }
                                    if (hostWin && hostWin.TC_AD_RULES && typeof hostWin.TC_AD_RULES.urlBlocked === 'function') {
                                        const enabled = typeof hostWin.adblockEnabled === 'function'
                                            ? hostWin.adblockEnabled()
                                            : true;
                                        if (enabled) {
                                            const resolved = __uv.sourceUrl(url);
                                            if (hostWin.TC_AD_RULES.urlBlocked(resolved)) return null;
                                        }
                                    }
                                } catch (e) {}
                            }
                            return origOpen.call(this, url, target, features);
                        };
                    }
                } catch (e) {}

            }

            try {
                const OrigWS = globalScope.WebSocket;
                if (typeof OrigWS === 'function' && !OrigWS.__xr1WsWrapped) {
                    const WrappedWS = function (url, protocols) {
                        let u = String(url);
                        try {
                            const baseHref = (__uv.location && __uv.location.href) || (__uv.meta && __uv.meta.url && __uv.meta.url.href) || '';
                            const resolved = baseHref ? new URL(u, String(baseHref)) : new URL(u);
                            if (resolved.protocol === 'http:') resolved.protocol = 'ws:';
                            else if (resolved.protocol === 'https:') resolved.protocol = 'wss:';
                            u = resolved.href;
                        } catch (e) {}

                        if (arguments.length < 2 || protocols === undefined || protocols === null || protocols === '') {
                            return new OrigWS(u, []);
                        }
                        return new OrigWS(u, protocols);
                    };
                    WrappedWS.prototype = OrigWS.prototype;
                    WrappedWS.__xr1WsWrapped = true;
                    Object.defineProperties(WrappedWS, {
                        CONNECTING: { value: 0, enumerable: true },
                        OPEN: { value: 1, enumerable: true },
                        CLOSING: { value: 2, enumerable: true },
                        CLOSED: { value: 3, enumerable: true },
                    });
                    globalScope.WebSocket = WrappedWS;
                }
            } catch (e) {}

            if (isWindow && typeof globalScope.Worker === 'function' && !globalScope.Worker.__xr1WorkerWrapped) {
                try {
                    const OrigWorker = globalScope.Worker;
                    const WrappedWorker = function (scriptURL, options) {
                        let url = scriptURL;
                        let isBlob = false;
                        try {
                            const origS = String(url);
                            if (origS.startsWith('blob:')) {
                                isBlob = true;
                                const realOrigin = globalScope.location && globalScope.location.origin;
                                if (realOrigin && realOrigin !== 'null' && !origS.startsWith('blob:' + realOrigin + '/')) {
                                    const m = origS.match(/^blob:https?:\/\/[^/]+(\/.*)$/);
                                    if (m) url = 'blob:' + realOrigin + m[1];
                                }
                                const blob = xr1JsBlobs.get(origS) || xr1JsBlobs.get(String(url));
                                if (blob && typeof globalScope.Blob === 'function' && globalScope.URL && typeof globalScope.URL.createObjectURL === 'function') {
                                    try {
                                        const cacheKey = origS;
                                        let wrappedUrl = xr1WrappedWorkerUrls.get(cacheKey);
                                        if (!wrappedUrl) {
                                            const wrappedBlob = new globalScope.Blob([XR1_WORKER_SHIM, blob], { type: blob.type || 'text/javascript' });
                                            xr1WrapperBlobs.add(wrappedBlob);
                                            wrappedUrl = globalScope.URL.createObjectURL(wrappedBlob);
                                            xr1WrappedWorkerUrls.set(cacheKey, wrappedUrl);
                                        }
                                        url = wrappedUrl;
                                    } catch (e) {}
                                }
                            }
                        } catch (e) {}

                        const w = arguments.length > 1 ? new OrigWorker(url, options) : new OrigWorker(url);
                        if (isBlob && w) {
                            try { w.__xr1IsBlobWorker = true; } catch (e) {}
                        }
                        return w;
                    };
                    WrappedWorker.prototype = OrigWorker.prototype;
                    WrappedWorker.__xr1WorkerWrapped = true;
                    globalScope.Worker = WrappedWorker;
                } catch (e) {}
            }

            if (isWindow && typeof globalScope.addEventListener === 'function' && !globalScope.__xr1TopTargetPatched) {
                try {
                    const isTabTopFrame = (() => {
                        try {
                            return globalScope.parent !== globalScope &&
                                (String(globalScope.parent.location.pathname || '').includes('/pages/browser.html') ||
                                 String(globalScope.parent.location.pathname || '').includes('/worksheets/go.html'));
                        } catch (e) { return false; }
                    })();
                    if (isTabTopFrame) {
                        globalScope.__xr1TopTargetPatched = true;
                        globalScope.addEventListener('click', (ev) => {
                            try {
                                const a = ev.target && ev.target.closest ? ev.target.closest('a[target]') : null;
                                if (!a) return;
                                const t = (a.getAttribute('target') || '').toLowerCase();
                                if (t === '_top' || t === '_parent') {
                                    a.setAttribute('target', '_self');
                                }
                            } catch (e) {}
                        }, true);
                        globalScope.addEventListener('submit', (ev) => {
                            try {
                                const f = ev.target;
                                if (!f || !f.getAttribute) return;
                                const t = (f.getAttribute('target') || '').toLowerCase();
                                if (t === '_top' || t === '_parent') {
                                    f.setAttribute('target', '_self');
                                }
                            } catch (e) {}
                        }, true);
                    }
                } catch (e) {}
            }

            if (typeof globalScope.Error === 'function' && !globalScope.__xr1ErrorStackPatched) {
                try {
                    const realOrigin = (globalScope.location && globalScope.location.origin) || '';
                    const proxyPrefixUrl = realOrigin + PREFIX;
                    const ownPrefixUrl = realOrigin + '/velo/';
                    const origErrorToString = globalScope.Error.prototype.toString;
                    const cleanStack = (error, frames) => {
                        let out;
                        try {
                            out = origErrorToString.call(error);
                        } catch (e) {
                            out = 'Error';
                        }
                        if (!Array.isArray(frames)) return out;
                        for (let i = 0; i < frames.length; i++) {
                            let file = null;
                            let shown = null;
                            try {
                                file = frames[i].getFileName();
                                shown = frames[i].getScriptNameOrSourceURL();
                            } catch (e) {}
                            if (file && String(file).startsWith(ownPrefixUrl)) continue;
                            let line = String(frames[i]);
                            if (shown && String(shown).startsWith(proxyPrefixUrl)) {
                                try {
                                    const decoded = safeDecodeUrl(String(shown).slice(proxyPrefixUrl.length));
                                    if (decoded) line = line.split(String(shown)).join(decoded);
                                } catch (e) {}
                            }
                            out += '\n    at ' + line;
                        }
                        return out;
                    };
                    Object.defineProperty(globalScope.Error, 'prepareStackTrace', {
                        get() { return cleanStack; },
                        set() {},
                        enumerable: false,
                        configurable: true,
                    });
                    globalScope.__xr1ErrorStackPatched = true;
                } catch (e) {}
            }

            if (isWindow && typeof globalScope.PerformanceEntry === 'function' && !globalScope.__xr1PerfPatched) {
                try {
                    const realOrigin = (globalScope.location && globalScope.location.origin) || '';
                    const proxyPrefixUrl = realOrigin + PREFIX;
                    const ownPrefixUrl = realOrigin + '/velo/';
                    const nameDesc = Object.getOwnPropertyDescriptor(globalScope.PerformanceEntry.prototype, 'name');
                    const origNameGet = nameDesc && nameDesc.get;
                    const unmaskName = (raw) => {
                        const s = String(raw || '');
                        if (s.startsWith(proxyPrefixUrl)) {
                            try {
                                const dec = safeDecodeUrl(s.slice(proxyPrefixUrl.length));
                                if (dec) return dec;
                            } catch (e) {}
                        }
                        return s;
                    };
                    const isOwnEntry = (entry) => {
                        if (!entry || !origNameGet) return false;
                        try {
                            const raw = String(origNameGet.call(entry) || '');
                            return raw.startsWith(ownPrefixUrl);
                        } catch (e) { return false; }
                    };
                    if (origNameGet && nameDesc.configurable) {
                        Object.defineProperty(globalScope.PerformanceEntry.prototype, 'name', {
                            get() { return unmaskName(origNameGet.call(this)); },
                            enumerable: nameDesc.enumerable,
                            configurable: true,
                        });
                    }
                    const patchToJson = (Ctor) => {
                        if (!Ctor || !Ctor.prototype || typeof Ctor.prototype.toJSON !== 'function') return;
                        const orig = Ctor.prototype.toJSON;
                        Ctor.prototype.toJSON = function () {
                            const json = orig.apply(this, arguments);
                            if (json && typeof json.name === 'string') json.name = unmaskName(json.name);
                            return json;
                        };
                    };
                    patchToJson(globalScope.PerformanceEntry);
                    patchToJson(globalScope.PerformanceResourceTiming);
                    patchToJson(globalScope.PerformanceNavigationTiming);

                    const patchEntryList = (proto) => {
                        if (!proto) return;
                        if (typeof proto.getEntries === 'function') {
                            const orig = proto.getEntries;
                            proto.getEntries = function () {
                                return orig.apply(this, arguments).filter((e) => !isOwnEntry(e));
                            };
                        }
                        if (typeof proto.getEntriesByType === 'function') {
                            const orig = proto.getEntriesByType;
                            proto.getEntriesByType = function () {
                                return orig.apply(this, arguments).filter((e) => !isOwnEntry(e));
                            };
                        }
                        if (typeof proto.getEntriesByName === 'function') {
                            const orig = proto.getEntriesByName;
                            proto.getEntriesByName = function (name, type) {
                                const list = (type === undefined || type === null)
                                    ? proto.getEntries.call(this)
                                    : proto.getEntriesByType.call(this, type);
                                const target = String(name);
                                return list.filter((e) => e && e.name === target);
                            };
                        }
                    };
                    if (globalScope.Performance) patchEntryList(globalScope.Performance.prototype);
                    if (globalScope.PerformanceObserverEntryList) patchEntryList(globalScope.PerformanceObserverEntryList.prototype);
                    globalScope.__xr1PerfPatched = true;
                } catch (e) {}
            }

            if (typeof globalScope.BroadcastChannel === 'function' && !globalScope.BroadcastChannel.__xr1Wrapped) {
                try {
                    const OrigBC = globalScope.BroadcastChannel;
                    const origNameDesc = Object.getOwnPropertyDescriptor(OrigBC.prototype, 'name');
                    const WrappedBC = function (channelName) {
                        let scopeOrigin = '';
                        try {
                            scopeOrigin = (__uv.location && __uv.location.origin) ||
                                (__uv.meta && __uv.meta.url && __uv.meta.url.origin) || '';
                        } catch (e) {}
                        return new OrigBC(scopeOrigin ? `${scopeOrigin}@${String(channelName)}` : String(channelName));
                    };
                    WrappedBC.prototype = OrigBC.prototype;
                    WrappedBC.__xr1Wrapped = true;
                    if (origNameDesc && origNameDesc.get && origNameDesc.configurable) {
                        Object.defineProperty(OrigBC.prototype, 'name', {
                            get() {
                                const raw = String(origNameDesc.get.call(this) || '');
                                const idx = raw.indexOf('@');
                                return idx >= 0 ? raw.slice(idx + 1) : raw;
                            },
                            enumerable: origNameDesc.enumerable,
                            configurable: true,
                        });
                    }
                    globalScope.BroadcastChannel = WrappedBC;
                } catch (e) {}
            }

            if (isWindow && !globalScope.__xr1NavUaPatched) {
                try {
                    const UA_DESKTOP = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
                    const UA_MOBILE = 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_6 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.6 Mobile/15E148 Safari/604.1';
                    let rawModes = null;
                    try { rawModes = globalScope.localStorage && globalScope.localStorage.getItem('tc_site_ua_modes'); } catch (e) {}
                    if (!rawModes) {
                        try { rawModes = globalScope.parent && globalScope.parent.localStorage && globalScope.parent.localStorage.getItem('tc_site_ua_modes'); } catch (e) {}
                    }
                    if (!rawModes) {
                        try { rawModes = globalScope.top && globalScope.top.localStorage && globalScope.top.localStorage.getItem('tc_site_ua_modes'); } catch (e) {}
                    }
                    const modes = rawModes ? JSON.parse(rawModes) : null;
                    if (modes && typeof modes === 'object') {
                        const hosts = [];
                        try {
                            const h0 = (__uv.location && __uv.location.hostname) || (__uv.meta && __uv.meta.url && __uv.meta.url.hostname) || '';
                            if (h0) hosts.push(String(h0).toLowerCase().replace(/^www\./, ''));
                        } catch (e) {}

                        try {
                            let w = globalScope.parent;
                            for (let depth = 0; w && w !== globalScope && depth < 3; depth++) {
                                const pHref = String(w.location && w.location.href || '');
                                const enc = extractEncodedPart(pHref, PREFIX, w.location.origin);
                                if (enc) {
                                    const dec = safeDecodeUrl(enc);
                                    if (dec) {
                                        const ph = new URL(dec).hostname.toLowerCase().replace(/^www\./, '');
                                        if (ph && !hosts.includes(ph)) hosts.push(ph);
                                    }
                                }
                                if (w === w.parent) break;
                                w = w.parent;
                            }
                        } catch (e) {}
                        let matchedMode = null;
                        for (const h of hosts) {
                            for (const [k, m] of Object.entries(modes)) {
                                const d = String(k).toLowerCase().replace(/^www\./, '');
                                if (h === d || h.endsWith('.' + d)) { matchedMode = m; break; }
                            }
                            if (matchedMode) break;
                        }
                        if (matchedMode === 'desktop' || matchedMode === 'mobile') {
                            const navProto = globalScope.Navigator && globalScope.Navigator.prototype;
                            const targetUa = matchedMode === 'desktop' ? UA_DESKTOP : UA_MOBILE;
                            const targetPlatform = matchedMode === 'desktop' ? 'Win32' : 'iPhone';
                            const targetAppVer = targetUa.replace(/^Mozilla\//, '');
                            const targetTouch = matchedMode === 'desktop' ? 0 : 5;
                            const defNav = (prop, val) => {
                                try {
                                    Object.defineProperty(navProto || globalScope.navigator, prop, {
                                        get: () => val,
                                        configurable: true,
                                    });
                                } catch (e) {}
                            };
                            defNav('userAgent', targetUa);
                            defNav('appVersion', targetAppVer);
                            defNav('platform', targetPlatform);
                            defNav('maxTouchPoints', targetTouch);
                            globalScope.__xr1NavUaPatched = true;
                        }
                    }
                } catch (e) {}
            }

            if (isWindow && !globalScope.__xr1MediaBlobPatched) {
                try {
                    const realOrigin = (globalScope.location && globalScope.location.origin) || '';
                    const restoreBlobOrigin = (val) => {
                        if (typeof val !== 'string' || !/^blob:/i.test(val)) return val;
                        if (realOrigin && realOrigin !== 'null' && !val.startsWith('blob:' + realOrigin + '/')) {
                            const m = val.match(/^blob:https?:\/\/[^/]+(\/.*)$/i);
                            if (m) return 'blob:' + realOrigin + m[1];
                        }
                        return val;
                    };
                    if (globalScope.URL && typeof globalScope.URL.createObjectURL === 'function') {
                        const uvCreateObjUrl = globalScope.URL.createObjectURL;
                        globalScope.URL.createObjectURL = function (obj) {
                            const out = restoreBlobOrigin(uvCreateObjUrl.apply(this, arguments));
                            try {
                                if (obj && typeof globalScope.Blob === 'function' && obj instanceof globalScope.Blob && !xr1WrapperBlobs.has(obj) && typeof out === 'string') {
                                    const t = String(obj.type || '').toLowerCase();
                                    if (!t || /(?:java|ecma)script|text\/plain/.test(t)) xr1JsBlobs.set(out, obj);
                                }
                            } catch (e) {}
                            return out;
                        };
                    }
                    if (globalScope.URL && typeof globalScope.URL.revokeObjectURL === 'function') {
                        const uvRevokeObjUrl = globalScope.URL.revokeObjectURL;
                        globalScope.URL.revokeObjectURL = function (url) {
                            const target = restoreBlobOrigin(url);
                            try {
                                const wrapped = xr1WrappedWorkerUrls.get(String(url)) || xr1WrappedWorkerUrls.get(String(target));
                                if (wrapped) {
                                    xr1WrappedWorkerUrls.delete(String(url));
                                    xr1WrappedWorkerUrls.delete(String(target));
                                    xr1JsBlobs.delete(wrapped);
                                    try { uvRevokeObjUrl.call(this, wrapped); } catch (e) {}
                                }
                                xr1JsBlobs.delete(String(url));
                                xr1JsBlobs.delete(String(target));
                            } catch (e) {}
                            return uvRevokeObjUrl.call(this, target);
                        };
                    }
                    if (typeof globalScope.fetch === 'function') {
                        const origFetch = globalScope.fetch;
                        globalScope.fetch = function (input, init) {
                            if (typeof input === 'string' && /^blob:/i.test(input)) {
                                return origFetch.call(this, restoreBlobOrigin(input), init);
                            }
                            return origFetch.apply(this, arguments);
                        };
                    }
                    const patchSrcProp = (Ctor) => {
                        if (!Ctor || !Ctor.prototype) return;
                        const desc = Object.getOwnPropertyDescriptor(Ctor.prototype, 'src');
                        if (!desc || !desc.set || !desc.configurable) return;
                        Object.defineProperty(Ctor.prototype, 'src', {
                            get: desc.get,
                            set(v) { return desc.set.call(this, restoreBlobOrigin(v)); },
                            enumerable: desc.enumerable,
                            configurable: true,
                        });
                    };
                    patchSrcProp(globalScope.HTMLMediaElement);
                    patchSrcProp(globalScope.HTMLSourceElement);
                    patchSrcProp(globalScope.HTMLImageElement);
                    if (globalScope.Element && typeof globalScope.Element.prototype.setAttribute === 'function') {
                        const origSetAttr = globalScope.Element.prototype.setAttribute;
                        globalScope.Element.prototype.setAttribute = function (name, value) {
                            if (typeof name === 'string' && name.toLowerCase() === 'src' && typeof value === 'string' && /^blob:/i.test(value)) {
                                return origSetAttr.call(this, name, restoreBlobOrigin(value));
                            }
                            return origSetAttr.call(this, name, value);
                        };
                    }
                    globalScope.__xr1MediaBlobPatched = true;
                } catch (e) {}
            }

            if (isWindow && !globalScope.__xr1NotifPatched) {
                try {
                    const NativeNotif = globalScope.Notification;
                    const topWin = (() => {
                        try { return (globalScope.top && globalScope.top !== globalScope && globalScope.top.location.origin === globalScope.location.origin) ? globalScope.top : null; }
                        catch (e) { return null; }
                    })();
                    const getSourceUrl = () => {
                        try {
                            const loc = globalScope.__uv && globalScope.__uv.location;
                            if (loc && loc.href) return String(loc.href);
                        } catch (e) {}
                        return String(globalScope.location.href || '');
                    };
                    const rewriteNotifAsset = (u) => {
                        if (typeof u !== 'string' || !u) return undefined;
                        if (/^(data:|blob:)/i.test(u)) return u;
                        try {
                            if (u.startsWith(globalScope.location.origin + PREFIX)) return u;
                            const base = getSourceUrl();
                            const abs = new URL(u, /^https?:\/\//i.test(base) ? base : undefined).href;
                            if (/^https?:\/\//i.test(abs)) return globalScope.location.origin + PREFIX + base64Encode(abs);
                        } catch (e) {}
                        return undefined;
                    };
                    const showViaSw = async (title, opts) => {
                        const swContainer = (topWin && topWin.navigator && topWin.navigator.serviceWorker) ||
                            (globalScope.navigator && globalScope.navigator.serviceWorker);
                        if (!swContainer) return false;
                        try {
                            const regs = typeof swContainer.getRegistrations === 'function'
                                ? await swContainer.getRegistrations()
                                : [];
                            const reg = regs.find((r) => r && r.active && typeof r.showNotification === 'function') ||
                                (await Promise.race([swContainer.ready, new Promise((r) => setTimeout(() => r(null), 1500))]));
                            if (reg && typeof reg.showNotification === 'function') {
                                await reg.showNotification(title, opts);
                                return true;
                            }
                        } catch (e) {}
                        return false;
                    };

                    if (typeof NativeNotif === 'function') {
                        const WrappedNotif = function LibredaNotification(title, options) {
                            const tStr = String(title == null ? '' : title);
                            const rawOpts = (options && typeof options === 'object') ? options : {};
                            const cleanOpts = Object.assign({}, rawOpts);
                            const iconUrl = rewriteNotifAsset(rawOpts.icon);
                            const badgeUrl = rewriteNotifAsset(rawOpts.badge);
                            const imgUrl = rewriteNotifAsset(rawOpts.image);
                            if (iconUrl) cleanOpts.icon = iconUrl; else delete cleanOpts.icon;
                            if (badgeUrl) cleanOpts.badge = badgeUrl; else delete cleanOpts.badge;
                            if (imgUrl) cleanOpts.image = imgUrl; else delete cleanOpts.image;
                            cleanOpts.data = Object.assign(
                                (rawOpts.data && typeof rawOpts.data === 'object') ? rawOpts.data : {},
                                { __libredaUrl: getSourceUrl() }
                            );

                            let nativeInst = null;
                            let nativeOk = false;
                            if (NativeNotif.permission === 'granted') {
                                try {
                                    nativeInst = new NativeNotif(tStr, cleanOpts);
                                    nativeOk = true;
                                } catch (e) {
                                    nativeOk = false;
                                }
                            }
                            if (nativeOk && nativeInst) {
                                if (topWin) {
                                    try {
                                        topWin.postMessage({
                                            type: 'tc-site-notification',
                                            title: tStr,
                                            body: cleanOpts.body || '',
                                            url: getSourceUrl(),
                                            osShown: true,
                                        }, globalScope.location.origin);
                                    } catch (e) {}
                                }
                                return nativeInst;
                            }

                            const shim = {
                                title: tStr,
                                body: cleanOpts.body || '',
                                tag: cleanOpts.tag || '',
                                data: cleanOpts.data,
                                onclick: null,
                                onclose: null,
                                onerror: null,
                                onshow: null,
                                close() {},
                                addEventListener() {},
                                removeEventListener() {},
                                dispatchEvent() { return true; },
                            };
                            (async () => {
                                const swOk = (NativeNotif.permission === 'granted') ? await showViaSw(tStr, cleanOpts) : false;
                                if (swOk && typeof shim.onshow === 'function') {
                                    try { shim.onshow(new Event('show')); } catch (e) {}
                                }
                                if (topWin) {
                                    try {
                                        topWin.postMessage({
                                            type: 'tc-site-notification',
                                            title: tStr,
                                            body: cleanOpts.body || '',
                                            url: getSourceUrl(),
                                            osShown: !!swOk,
                                        }, globalScope.location.origin);
                                    } catch (e) {}
                                }
                            })();
                            return shim;
                        };
                        WrappedNotif.prototype = NativeNotif.prototype;
                        Object.defineProperty(WrappedNotif, 'permission', {
                            get() {
                                try {
                                    if (topWin && topWin.Notification) return topWin.Notification.permission;
                                } catch (e) {}
                                return NativeNotif.permission;
                            },
                            configurable: true,
                        });
                        if ('maxActions' in NativeNotif) {
                            Object.defineProperty(WrappedNotif, 'maxActions', {
                                get() { return NativeNotif.maxActions; },
                                configurable: true,
                            });
                        }
                        WrappedNotif.requestPermission = function (cb) {
                            const reqFn = (topWin && topWin.Notification && typeof topWin.Notification.requestPermission === 'function')
                                ? () => topWin.Notification.requestPermission()
                                : () => NativeNotif.requestPermission();
                            const p = Promise.resolve().then(reqFn).catch(() => NativeNotif.permission || 'default');
                            if (typeof cb === 'function') p.then((res) => { try { cb(res); } catch (e) {} });
                            return p;
                        };
                        globalScope.Notification = WrappedNotif;
                    }
                    globalScope.__xr1NotifPatched = true;
                } catch (e) {}
            }

            if (!globalScope.__xr1CompatKPatched) {
                globalScope.__xr1CompatKPatched = true;

                try {
                    const Wasm = globalScope.WebAssembly;
                    if (Wasm) {
                        if (typeof Wasm.instantiateStreaming === 'function' && typeof Wasm.instantiate === 'function') {
                            const origInstStream = Wasm.instantiateStreaming.bind(Wasm);
                            Wasm.instantiateStreaming = async function (source, importObject) {
                                const res = await Promise.resolve(source);
                                if (res && typeof res.clone === 'function') {
                                    const cloned = res.clone();
                                    try {
                                        return await origInstStream(res, importObject);
                                    } catch (streamErr) {
                                        const buf = await cloned.arrayBuffer();
                                        return Wasm.instantiate(buf, importObject);
                                    }
                                }
                                return origInstStream(res, importObject);
                            };
                        }
                        if (typeof Wasm.compileStreaming === 'function' && typeof Wasm.compile === 'function') {
                            const origCompStream = Wasm.compileStreaming.bind(Wasm);
                            Wasm.compileStreaming = async function (source) {
                                const res = await Promise.resolve(source);
                                if (res && typeof res.clone === 'function') {
                                    const cloned = res.clone();
                                    try {
                                        return await origCompStream(res);
                                    } catch (streamErr) {
                                        const buf = await cloned.arrayBuffer();
                                        return Wasm.compile(buf);
                                    }
                                }
                                return origCompStream(res);
                            };
                        }
                    }
                } catch (e) {}

                if (isWindow) {
                    try {
                        const NativeRTC = globalScope.RTCPeerConnection || globalScope.webkitRTCPeerConnection;
                        if (typeof NativeRTC === 'function' && !NativeRTC.__xr1LeakGuard) {
                            const isLeakyCandidate = (candStr) => {
                                if (!candStr) return false;
                                return /\btyp\s+host\b/i.test(String(candStr));
                            };
                            const sanitizeSdp = (desc) => {
                                if (!desc || typeof desc.sdp !== 'string') return desc;
                                const cleaned = desc.sdp
                                    .split('\r\n')
                                    .filter((line) => !(/^a=candidate:/i.test(line) && isLeakyCandidate(line)))
                                    .join('\r\n');
                                return { type: desc.type, sdp: cleaned };
                            };
                            const GuardedRTC = function (config, constraints) {
                                const pc = arguments.length > 1
                                    ? new NativeRTC(config, constraints)
                                    : (arguments.length === 1 ? new NativeRTC(config) : new NativeRTC());
                                const origAddListener = pc.addEventListener.bind(pc);
                                pc.addEventListener = function (type, listener, options) {
                                    if (type === 'icecandidate' && typeof listener === 'function') {
                                        return origAddListener(type, function (ev) {
                                            if (ev && ev.candidate && isLeakyCandidate(ev.candidate.candidate)) return;
                                            return listener.call(this, ev);
                                        }, options);
                                    }
                                    return origAddListener(type, listener, options);
                                };
                                let _onIce = null;
                                Object.defineProperty(pc, 'onicecandidate', {
                                    get() { return _onIce; },
                                    set(fn) {
                                        _onIce = typeof fn === 'function' ? fn : null;
                                        origAddListener('icecandidate', (ev) => {
                                            if (!_onIce) return;
                                            if (ev && ev.candidate && isLeakyCandidate(ev.candidate.candidate)) return;
                                            _onIce.call(pc, ev);
                                        });
                                    },
                                    configurable: true,
                                });
                                const origLocalDesc = Object.getOwnPropertyDescriptor(NativeRTC.prototype, 'localDescription');
                                if (origLocalDesc && typeof origLocalDesc.get === 'function') {
                                    Object.defineProperty(pc, 'localDescription', {
                                        get() { return sanitizeSdp(origLocalDesc.get.call(pc)); },
                                        configurable: true,
                                    });
                                }
                                return pc;
                            };
                            GuardedRTC.prototype = NativeRTC.prototype;
                            GuardedRTC.__xr1LeakGuard = true;
                            globalScope.RTCPeerConnection = GuardedRTC;
                            if ('webkitRTCPeerConnection' in globalScope) {
                                globalScope.webkitRTCPeerConnection = GuardedRTC;
                            }
                        }
                    } catch (e) {}
                }

                if (isWindow && globalScope.document && realSWContainer) {
                    try {
                        let _lastPrefetchHref = '';
                        let _lastPrefetchAt = 0;
                        const UNSAFE_NAV_RE = /\/(?:logout|signout|sign-out|log-out|delete|remove|auth|oauth|callback|cdn-cgi)\b/i;
                        globalScope.document.addEventListener('pointerdown', (ev) => {
                            if (ev.button !== 0 || ev.metaKey || ev.ctrlKey || ev.shiftKey || ev.altKey) return;
                            const a = ev.target && ev.target.closest ? ev.target.closest('a[href]') : null;
                            if (!a || a.hasAttribute('download')) return;
                            const tgt = (a.getAttribute('target') || '').toLowerCase();
                            if (tgt && tgt !== '_self') return;
                            const href = a.href || '';
                            if (!href || href.indexOf(PREFIX) === -1) return;
                            if (href === globalScope.location.href || href.indexOf('#') !== -1 && href.split('#')[0] === globalScope.location.href.split('#')[0]) return;
                            const now = Date.now();
                            if (href === _lastPrefetchHref && now - _lastPrefetchAt < 4000) return;
                            try {
                                const decoded = __uv.decodeUrl(href.slice(href.indexOf(PREFIX) + PREFIX.length));
                                if (!/^https?:\/\//i.test(decoded) || UNSAFE_NAV_RE.test(decoded)) return;
                            } catch (_) { return; }
                            _lastPrefetchHref = href;
                            _lastPrefetchAt = now;
                            try {
                                const ctrl = realSWContainer.controller;
                                if (ctrl && typeof ctrl.postMessage === 'function') {
                                    ctrl.postMessage({ type: 'velo-prefetch-nav', url: href });
                                }
                            } catch (_) {}
                        }, { passive: true, capture: true });
                    } catch (e) {}
                }
            }

            if (!globalScope.__veloScramjetPatched) {
                globalScope.__veloScramjetPatched = true;
                const getScopeOrigin = () => {
                    try {
                        const o = (__uv.location && __uv.location.origin) || (__uv.meta && __uv.meta.url && __uv.meta.url.origin) || '';
                        if (o && o !== 'null') return String(o);
                    } catch (e) {}
                    return '';
                };
                const getRealHref = () => {
                    try {
                        const h = (__uv.location && __uv.location.href) || (__uv.meta && __uv.meta.url && __uv.meta.url.href) || '';
                        if (h) return String(h);
                    } catch (e) {}
                    return '';
                };

                try {
                    const idbProto = globalScope.IDBFactory && globalScope.IDBFactory.prototype;
                    const idbDbProto = globalScope.IDBDatabase && globalScope.IDBDatabase.prototype;
                    if (idbProto && !idbProto.__veloScoped) {
                        idbProto.__veloScoped = true;
                        const scopeDbName = (name) => {
                            const s = String(name);
                            if (s === '__op') return s;
                            const orig = getScopeOrigin();
                            if (!orig) return s;
                            const pfx = orig + '@';
                            return s.startsWith(pfx) ? s : (pfx + s);
                        };
                        if (typeof idbProto.open === 'function') {
                            const origOpen = idbProto.open;
                            idbProto.open = function (name, version) {
                                const scoped = scopeDbName(name);
                                return arguments.length > 1 ? origOpen.call(this, scoped, version) : origOpen.call(this, scoped);
                            };
                        }
                        if (typeof idbProto.deleteDatabase === 'function') {
                            const origDel = idbProto.deleteDatabase;
                            idbProto.deleteDatabase = function (name) {
                                return origDel.call(this, scopeDbName(name));
                            };
                        }
                        if (typeof idbProto.databases === 'function') {
                            const origDbs = idbProto.databases;
                            idbProto.databases = async function () {
                                const all = await origDbs.call(this);
                                const orig = getScopeOrigin();
                                if (!orig || !Array.isArray(all)) return [];
                                const pfx = orig + '@';
                                const out = [];
                                for (let i = 0; i < all.length; i++) {
                                    const entry = all[i];
                                    if (!entry || typeof entry.name !== 'string' || !entry.name.startsWith(pfx)) continue;
                                    out.push({ name: entry.name.slice(pfx.length), version: entry.version });
                                }
                                return out;
                            };
                        }
                        if (idbDbProto) {
                            const nameDesc = Object.getOwnPropertyDescriptor(idbDbProto, 'name');
                            if (nameDesc && typeof nameDesc.get === 'function' && nameDesc.configurable) {
                                const origNameGet = nameDesc.get;
                                Object.defineProperty(idbDbProto, 'name', {
                                    get() {
                                        const raw = String(origNameGet.call(this) || '');
                                        const orig = getScopeOrigin();
                                        const pfx = orig ? orig + '@' : '';
                                        return pfx && raw.startsWith(pfx) ? raw.slice(pfx.length) : raw;
                                    },
                                    enumerable: nameDesc.enumerable,
                                    configurable: true,
                                });
                            }
                        }
                    }
                } catch (e) {}

                try {
                    const csProto = globalScope.CacheStorage && globalScope.CacheStorage.prototype;
                    if (csProto && !csProto.__veloScoped) {
                        csProto.__veloScoped = true;
                        const scopeCacheName = (name) => {
                            const s = String(name);
                            const orig = getScopeOrigin();
                            if (!orig) return s;
                            const pfx = orig + '@';
                            return s.startsWith(pfx) ? s : (pfx + s);
                        };
                        for (const method of ['open', 'has', 'delete']) {
                            if (typeof csProto[method] === 'function') {
                                const origFn = csProto[method];
                                csProto[method] = function (name) {
                                    return origFn.call(this, scopeCacheName(name));
                                };
                            }
                        }
                        if (typeof csProto.keys === 'function') {
                            const origKeys = csProto.keys;
                            csProto.keys = async function () {
                                const all = await origKeys.call(this);
                                const orig = getScopeOrigin();
                                if (!orig || !Array.isArray(all)) return [];
                                const pfx = orig + '@';
                                const out = [];
                                for (let i = 0; i < all.length; i++) {
                                    if (typeof all[i] === 'string' && all[i].startsWith(pfx)) {
                                        out.push(all[i].slice(pfx.length));
                                    }
                                }
                                return out;
                            };
                        }
                    }
                } catch (e) {}

                if (isWindow && globalScope.Document && globalScope.Document.prototype) {
                    try {
                        const docProto = globalScope.Document.prototype;
                        const proxyPfxHref = (globalScope.location && globalScope.location.origin ? globalScope.location.origin : '') + PREFIX;
                        const unmaskDocUrl = (raw) => {
                            const s = String(raw || '');
                            if (proxyPfxHref && s.startsWith(proxyPfxHref)) {
                                const dec = safeDecodeUrl(s.slice(proxyPfxHref.length));
                                if (dec && dec !== 'about:blank') return dec;
                                return getRealHref() || s;
                            }
                            return s;
                        };
                        const domDesc = Object.getOwnPropertyDescriptor(docProto, 'domain');
                        if (domDesc && domDesc.configurable) {
                            Object.defineProperty(docProto, 'domain', {
                                get() {
                                    const orig = getScopeOrigin();
                                    if (!orig) return '';
                                    try { return new URL(orig).hostname; } catch (e) { return ''; }
                                },
                                set(val) {
                                    const orig = getScopeOrigin();
                                    if (!orig) {
                                        throw new DOMException('Assignment is forbidden for sandboxed iframes.', 'SecurityError');
                                    }
                                    let host = '';
                                    try { host = new URL(orig).hostname.toLowerCase(); } catch (e) {}
                                    const target = String(val || '').toLowerCase();
                                    if (!host || (target !== host && !host.endsWith('.' + target))) {
                                        throw new DOMException(`'${val}' is not a suffix of '${host}'.`, 'SecurityError');
                                    }
                                },
                                enumerable: domDesc.enumerable,
                                configurable: true,
                            });
                        }
                        for (const prop of ['URL', 'documentURI']) {
                            const d = Object.getOwnPropertyDescriptor(docProto, prop);
                            if (d && typeof d.get === 'function' && d.configurable) {
                                const origGet = d.get;
                                Object.defineProperty(docProto, prop, {
                                    get() { return unmaskDocUrl(origGet.call(this)); },
                                    enumerable: d.enumerable,
                                    configurable: true,
                                });
                            }
                        }
                        const refDesc = Object.getOwnPropertyDescriptor(docProto, 'referrer');
                        if (refDesc && typeof refDesc.get === 'function' && refDesc.configurable) {
                            const origRefGet = refDesc.get;
                            const ownOriginSlash = (globalScope.location && globalScope.location.origin ? globalScope.location.origin : '') + '/';
                            Object.defineProperty(docProto, 'referrer', {
                                get() {
                                    const raw = String(origRefGet.call(this) || '');
                                    if (!raw) return '';
                                    if (proxyPfxHref && raw.startsWith(proxyPfxHref)) {
                                        const dec = safeDecodeUrl(raw.slice(proxyPfxHref.length));
                                        return (dec && dec !== 'about:blank') ? dec : '';
                                    }
                                    if (raw === ownOriginSlash) return '';
                                    return raw;
                                },
                                enumerable: refDesc.enumerable,
                                configurable: true,
                            });
                        }
                    } catch (e) {}

                    try {
                        for (const Ctor of [globalScope.HTMLScriptElement, globalScope.HTMLLinkElement]) {
                            if (!Ctor || !Ctor.prototype) continue;
                            const iDesc = Object.getOwnPropertyDescriptor(Ctor.prototype, 'integrity');
                            if (iDesc && iDesc.configurable) {
                                Object.defineProperty(Ctor.prototype, 'integrity', {
                                    get() { return this.getAttribute('data-velo-integrity') || ''; },
                                    set(v) {
                                        if (v) this.setAttribute('data-velo-integrity', String(v));
                                        else this.removeAttribute('data-velo-integrity');
                                        try { this.removeAttribute('integrity'); } catch (e) {}
                                    },
                                    enumerable: iDesc.enumerable,
                                    configurable: true,
                                });
                            }
                        }
                        if (globalScope.Element && globalScope.Element.prototype) {
                            const origSA = globalScope.Element.prototype.setAttribute;
                            if (typeof origSA === 'function' && !origSA.__veloSriPatched) {
                                const wrappedSA = function (name, value) {
                                    if (typeof name === 'string' && name.toLowerCase() === 'integrity') {
                                        const tag = this && this.tagName ? this.tagName.toUpperCase() : '';
                                        if (tag === 'SCRIPT' || tag === 'LINK') {
                                            return origSA.call(this, 'data-velo-integrity', String(value || ''));
                                        }
                                    }
                                    return origSA.call(this, name, value);
                                };
                                wrappedSA.__veloSriPatched = true;
                                globalScope.Element.prototype.setAttribute = wrappedSA;
                            }
                        }
                    } catch (e) {}
                }

                try {
                    const OrigES = globalScope.EventSource;
                    if (typeof OrigES === 'function' && !OrigES.__veloWrapped) {
                        const WrappedES = function EventSource(url, config) {
                            let target = String(url || '');
                            try {
                                const base = getRealHref();
                                const abs = base ? new URL(target, base).href : target;
                                target = __uv.rewriteUrl(abs);
                            } catch (e) {}
                            return arguments.length > 1 ? new OrigES(target, config) : new OrigES(target);
                        };
                        WrappedES.prototype = OrigES.prototype;
                        WrappedES.__veloWrapped = true;
                        Object.defineProperties(WrappedES, {
                            CONNECTING: { value: 0, enumerable: true },
                            OPEN: { value: 1, enumerable: true },
                            CLOSED: { value: 2, enumerable: true },
                        });
                        globalScope.EventSource = WrappedES;
                    }
                } catch (e) {}

                try {
                    const navProto = globalScope.Navigator && globalScope.Navigator.prototype;
                    if (navProto && typeof navProto.sendBeacon === 'function' && !navProto.sendBeacon.__veloWrapped) {
                        const origBeacon = navProto.sendBeacon;
                        const wrappedBeacon = function (url, data) {
                            let target = String(url || '');
                            try {
                                const base = getRealHref();
                                const abs = base ? new URL(target, base).href : target;
                                target = __uv.rewriteUrl(abs);
                            } catch (e) {}
                            return arguments.length > 1 ? origBeacon.call(this, target, data) : origBeacon.call(this, target);
                        };
                        wrappedBeacon.__veloWrapped = true;
                        navProto.sendBeacon = wrappedBeacon;
                    }
                } catch (e) {}
            }

            return true;
        };

        if (!applyPostUvPatches()) {
            if (typeof queueMicrotask === 'function') queueMicrotask(applyPostUvPatches);
            setTimeout(applyPostUvPatches, 0);
        }
    }

    if (typeof self !== 'undefined' && self.Ultraviolet) {
        patchUltravioletClass(self.Ultraviolet);
    }

    self.__uv$config = {
        prefix: PREFIX,
        bare: '/bare/',
        encodeUrl: base64Encode,
        decodeUrl: safeDecodeUrl,
        handler: '/velo/velo.handler.js',
        client: '/velo/velo.client.js',
        bundle: '/velo/velo.bundle.js',
        config: '/velo/velo.config.js',
        sw: '/velo/velo.sw.js',
        construct(uv, _context) {
            try {
                if (uv && uv.constructor) patchUltravioletClass(uv.constructor);
            } catch (e) {}
            try { patchCookieJar(uv); } catch (e) {}
        },
    };

    if (typeof self !== 'undefined') {
        patchRuntimeEnvironment(self);
    }
})();
