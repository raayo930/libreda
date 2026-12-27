import { readFile } from "node:fs/promises";
import { createHash } from "node:crypto";
import { join } from "node:path";
import { uvPath } from "@titaniumnetwork-dev/ultraviolet";
import { mintYoutubePoToken } from "./yt-pot.js";
import express from "express";
import { veloCustomPath, publicPath, createRateLimit, baremuxPath } from "./api.js";

export const veloSwRouter = express.Router();

export const staticRouter = express.Router();


async function sendServiceWorker(res, mainFile, imports) {
  res.setHeader("Cache-Control", "no-cache");
  try {
    const main = await readFile(mainFile, "utf8");
    const hash = createHash("sha1").update(main);
    for (const src of imports) {
      hash.update(typeof src === "function" ? await src() : await readFile(src));
    }
    res.setHeader("Content-Type", "application/javascript; charset=utf-8");
    res.send(`${main}\nself.__tcSwBuild = "${hash.digest("hex").slice(0, 16)}";\n`);
  } catch (e) {
    console.error("service worker stamp error:", e);
    res.sendFile(mainFile);
  }
}

veloSwRouter.get("/velo/sw.js", (req, res) => {
  res.setHeader("Service-Worker-Allowed", "/velo-service/");

  sendServiceWorker(res, veloCustomPath + "sw.js", [
    getPatchedBundle,
    veloCustomPath + "velo.config.js",
    join(uvPath, "uv.client.js"),
    getPatchedHandler,
    veloCustomPath + "sw-cache.js",
    join(uvPath, "uv.sw.js"),
    join(publicPath, "js/adblock-rules.js"),
    join(publicPath, "js/adblock-sw.js"),
    veloCustomPath + "yt-diag.js",
    veloCustomPath + "yt-pot.js",
    veloCustomPath + "yt-fallback.js",
  ]);
});

veloSwRouter.get(["/velo/yt-pot", "/xr1/yt-pot"], createRateLimit(), async (req, res) => {
  res.setHeader("Cache-Control", "no-store");
  const videoId = String(req.query.v || "");
  if (!/^[A-Za-z0-9_-]{11}$/.test(videoId)) return res.status(400).json({ error: "bad video id" });
  try {
    res.json({ token: await mintYoutubePoToken(videoId) });
  } catch (e) {
    console.error("yt-pot error:", e?.message || e);
    res.status(503).json({ error: "token unavailable" });
  }
});

const appStaticOpts = {
  etag: true,
  setHeaders(res, filePath) {
    if (/\.(html?|json)$/i.test(filePath) || /sw\.js$/i.test(filePath)) {
      res.setHeader("Cache-Control", "no-cache");
    } else if (/[\\/]public[\\/](icons|backgrounds)[\\/]/.test(filePath)) {
      // アイコンと背景画像はめったに変わらないので長く持たせる
      res.setHeader("Cache-Control", "public, max-age=604800, stale-while-revalidate=2592000");
    } else {
      res.setHeader("Cache-Control", "public, max-age=300, stale-while-revalidate=3600");
    }
  },
};
const vendorStaticOpts = {
  etag: true,
  maxAge: "1d",
};
staticRouter.use(express.static(publicPath, appStaticOpts));

let patchedBundleCache = null;
async function getPatchedBundle() {
  if (patchedBundleCache) return patchedBundleCache;
  const src = await readFile(join(uvPath, "uv.bundle.js"), "utf8");
  const needle = 'a.type==="MethodDefinition"||a.type==="ClassDeclaration"';
  const repl =
    'a.type==="MethodDefinition"||a.type==="PropertyDefinition"&&a.key===r&&!a.computed' +
    '||a.type==="LabeledStatement"||a.type==="BreakStatement"||a.type==="ContinueStatement"' +
    '||a.type==="CatchClause"&&a.param===r||a.type==="ClassExpression"&&a.id===r' +
    '||a.type==="ImportDefaultSpecifier"||a.type==="ImportNamespaceSpecifier"||a.type==="ArrayPattern"' +
    '||a.type==="ClassDeclaration"';
  if (!src.includes(needle)) {
    console.warn("[xr1] Velo V1 bundle patch target not found (base package updated?). Serving unpatched bundle.");
    patchedBundleCache = src;
  } else {
    patchedBundleCache = src.split(needle).join(repl);
  }
  return patchedBundleCache;
}
staticRouter.get(["/velo/velo.bundle.js", "/velo/uv.bundle.js"], async (req, res) => {
  try {
    const body = await getPatchedBundle();
    res.setHeader("Content-Type", "application/javascript; charset=utf-8");
    res.setHeader("Cache-Control", "no-cache");
    res.send(body);
  } catch (e) {
    console.error("bundle patch error:", e);
    res.sendFile(join(uvPath, "uv.bundle.js"));
  }
});

let patchedHandlerCache = null;
async function getPatchedHandler() {
  if (patchedHandlerCache) return patchedHandlerCache;
  let src = await readFile(join(uvPath, "uv.handler.js"), "utf8");
  const pNeedle = 'get(){let t=this.parent;if(this===o)try{return"__uv"in t?t:this}catch{return this}return t}';
  const pRepl = 'get(){let t=this.parent;if(this===o)try{if("__uv"in t){try{t[e.methods.setSource](e)}catch{}return t}return this}catch{return this}return t}';
  const tNeedle = 'if("__uv"in t)return t;{let r=this;for(;r.parent!==t;)r=r.parent;return"__uv"in r?r:this}';
  const tRepl = 'if("__uv"in t){try{t[e.methods.setSource](e)}catch{}return t}{let r=this;for(;r.parent!==t;)r=r.parent;if("__uv"in r){try{r[e.methods.setSource](e)}catch{}return r}return this}';
  const oNeedle = 'typeof r=="object"&&r.__data&&r.__origin&&t.respondWith(r.__origin)';
  const oRepl = 'r&&typeof r=="object"&&"__origin"in r&&r.__origin&&t.respondWith(r.__origin)';
  const cNeedle = 'e.call$=function(t,r,l=[]){return t[r].apply(t,l)}';
  const cRepl = 'e.call$=function(t,r,l=[]){if(r==="postMessage"&&t&&typeof t[e.methods.setSource]==="function"){try{t[e.methods.setSource](e)}catch{}}return t[r].apply(t,l)}';
  const initNeedle = 'set(t){this.eval=t}})}})();';
  const initRepl =
    'set(t){this.eval=t}}),(()=>{try{' +
    'try{let rid="";try{const tp=o.top||o;const seq=tp.__xr1WinSeq=(tp.__xr1WinSeq||0)+1;rid="xr1_"+seq+"_"+Math.random().toString(36).slice(2,8);' +
    'const reg=tp.__xr1WinReg||(tp.__xr1WinReg=Object.create(null));' +
    'try{for(const k in reg){if(k!==rid&&reg[k]===o)delete reg[k]}}catch{}' +
    'reg[rid]=o;o.__xr1WinId=rid;e.__xr1WinId=rid;e.__xr1Win=o;' +
    'try{if(reg&&Object.keys(reg).length>512){const fk=Object.keys(reg)[0];delete reg[fk]}}catch{}' +
    '}catch{}' +
    'try{if(o.MessageEvent&&o.MessageEvent.prototype){a.overrideDescriptor(o.MessageEvent.prototype,"source",{get:(t,r)=>{try{const d=a.message.messageData.get.call(r);if(d&&typeof d=="object"&&typeof d.__source=="string"){let rg=null;try{rg=o.top.__xr1WinReg}catch{}const rw=(rg&&rg[d.__source])||null;if(rw)return rw}}catch{}return t.call(r)}})}}catch{}' +
    '}catch{}' +
    '}catch{}})()}})();';
  const pmNeedle = 'a.message.on("postMessage",t=>{let r=t.data.origin,l=e.call;t.that&&(l=t.that.__uv$source.call),t.data.origin="*",t.data.message={__data:t.data.message,__origin:(t.that||t.target).__uv$source.location.origin,__to:r},t.respondWith(h?l(t.target,[t.data.message,t.data.transfer],t.that):l(t.target,[t.data.message,t.data.origin,t.data.transfer],t.that))})';
  const pmFn = function (t) {
    let r = t.data.origin;
    let s = (t.that || t.target).__uv$source;
    let fallbackOrig = "";
    try {
      const nt = o.top || o;
      let tabRoot = o;
      try {
        for (let k = 0; k < 16; k++) {
          const p = tabRoot.parent;
          if (!p || p === tabRoot || p === nt) break;
          tabRoot = p;
        }
      } catch {}
      const sameTab = (w) => {
        try {
          let r = w;
          const t = w.top || w;
          for (let k = 0; k < 16; k++) {
            const p = r.parent;
            if (!p || p === r || p === t) break;
            r = p;
          }
          return r === tabRoot;
        } catch { return false; }
      };
      const all = [];
      const add = (w) => {
        if (!w || all.indexOf(w) >= 0) return;
        try {
          if (!w.__uv || !w.__uv.location) return;
        } catch { return; }
        if (!sameTab(w)) return;
        const uvh = String(w.__uv.location.href || "").split("#")[0];
        const scripts = [];
        try {
          const ss = w.document.querySelectorAll("script[src]");
          for (let i = 0; i < ss.length; i++) {
            try { scripts.push(String(ss[i].src || "").split("#")[0]); } catch {}
          }
        } catch {}
        all.push({ w: w, uv: w.__uv, href: uvh, scripts: scripts });
      };
      add(o);
      try { if (s && s.__xr1Win) add(s.__xr1Win); } catch {}
      try {
        const rg = nt.__xr1WinReg || {};
        for (const k in rg) { try { add(rg[k]); } catch {} }
      } catch {}
      const pfx = e.prefix || (A && A.prefix) || "/velo-service/";
      const po = self.location.origin;
      const norm = (u) => {
        let x = String(u || "").split("#")[0];
        try {
          if (x.indexOf(po + pfx) === 0) {
            const seg = x.slice((po + pfx).length).split(/[?#]/)[0];
            const dec = e.decodeUrl ? e.decodeUrl(seg) : A.decodeUrl(seg);
            if (dec) x = String(dec).split("#")[0];
          }
        } catch {}
        return x;
      };
      const stackUrls = [];
      const st = String(new Error().stack || "");
      const lines = st.split("\n");
      for (let i = 0; i < lines.length && stackUrls.length < 12; i++) {
        const m = /(https?:\/\/[^\s()]+?):\d+:\d+\)?$/.exec(lines[i].trim());
        if (m && stackUrls.indexOf(m[1]) < 0) stackUrls.push(m[1]);
      }
      let pick = null;
      for (let i = 0; i < stackUrls.length && !pick; i++) {
        const su = norm(stackUrls[i]);
        if (!/^https?:\/\//i.test(su)) continue;
        if (su.indexOf(po + "/velo/") === 0) continue;
        const sp = su.replace(/\?.*$/, "");
        const cs = [];
        for (let j = 0; j < all.length; j++) {
          const fh = all[j].href;
          if (!fh || fh === "about:blank") continue;
          if (fh === su || fh.replace(/\?.*$/, "") === sp) cs.push(all[j]);
        }
        if (!cs.length) {
          for (let j = 0; j < all.length; j++) {
            const sc = all[j].scripts;
            if (sc && (sc.indexOf(su) >= 0 || sc.indexOf(sp) >= 0)) { cs.push(all[j]); break; }
          }
        }
        if (cs.length === 1) pick = cs[0];
        else if (cs.length > 1) pick = cs.find((f) => f.uv === s) || cs.find((f) => f.w === o) || cs[0];
      }
      if (!pick && stackUrls.length) {
        for (let i = 0; i < stackUrls.length && !pick; i++) {
          let oo = "";
          try { oo = new URL(norm(stackUrls[i])).origin; } catch {}
          if (!oo || oo === e.location.origin || oo === self.location.origin) continue;
          const cs = [];
          for (let j = 0; j < all.length; j++) {
            try {
              if (all[j].uv && all[j].uv.location && all[j].uv.location.origin === oo) cs.push(all[j]);
            } catch {}
          }
          if (cs.length === 1) pick = cs[0];
          else if (cs.length > 1) pick = cs.find((f) => f.uv === s) || null;
        }
      }
      if (pick) {
        s = pick.uv;
        try { fallbackOrig = pick.uv.location.origin || ""; } catch {}
      }
    } catch {}
    const l = (s && s.call) || e.call;
    const orig = fallbackOrig || (s && s.location && s.location.origin) || e.location.origin;
    let sw = null;
    try { if (s && s.__xr1Win) sw = s.__xr1Win; } catch {}
    if (!sw && s) {
      try {
        const rg = (o.top || o).__xr1WinReg;
        if (rg && s.__xr1WinId) sw = rg[s.__xr1WinId];
      } catch {}
    }
    if (!sw && s === e) sw = o;
    if (!sw) sw = o;
    let sid = "";
    try {
      if (sw && sw.__xr1WinId) sid = sw.__xr1WinId;
      else if (s && s.__xr1WinId) sid = s.__xr1WinId;
      else if (e && e.__xr1WinId) sid = e.__xr1WinId;
    } catch {}
    if (r && typeof r === "object") {
      t.data.transfer = r.transfer || t.data.transfer;
      r = r.targetOrigin || "*";
    }
    t.data.origin = "*";
    t.data.message = { __data: t.data.message, __origin: orig, __source: sid, __to: r };
    t.respondWith(h ? l(t.target, [t.data.message, t.data.transfer], t.that) : l(t.target, [t.data.message, t.data.origin, t.data.transfer], t.that));
  };
  const pmRepl = 'a.message.on("postMessage",' + pmFn.toString() + ')';
  const wkNeedle = 'a.workers.on("worker",t=>{t.data.url=e.rewriteUrl(t.data.url)})';
  const wkRepl = 'a.workers.on("worker",t=>{const raw=String(t.data.url||"");const opts=t.data.options;const isMod=!!(opts&&typeof opts==="object"&&opts.type==="module");if(raw.startsWith("blob:")){const mapped=(e.blobUrls&&e.blobUrls.get(raw))||raw.replace(/^blob:https?:\\/\\/[^/]+/,"blob:"+location.origin);const w=Reflect.construct(t.target,opts?[mapped,opts]:[mapped]);try{w.__xr1IsBlobWorker=!0;if(isMod)w.__xr1IsModuleWorker=!0}catch{}return t.respondWith(w)}t.data.url=e.rewriteUrl(t.data.url);if(isMod){const w=Reflect.construct(t.target,[t.data.url,opts]);try{w.__xr1IsModuleWorker=!0}catch{}return t.respondWith(w)}})';
  const wpmNeedle = 'a.workers.on("postMessage",t=>{let r=t.data.origin;t.data.origin="*",t.data.message={__data:t.data.message,__origin:e.meta.url.origin,__to:r}})';
  const wpmRepl = 'a.workers.on("postMessage",t=>{if(t.that&&(t.that.__xr1IsBlobWorker||t.that.__xr1IsModuleWorker))return;let r=t.data.origin;t.data.origin="*",t.data.message={__data:t.data.message,__origin:e.meta.url.origin,__to:r}})';
  if (src.includes(wkNeedle)) src = src.split(wkNeedle).join(wkRepl);
  else console.warn("[xr1] Velo V1 handler worker patch target not found");
  if (src.includes(wpmNeedle)) src = src.split(wpmNeedle).join(wpmRepl);
  else console.warn("[xr1] Velo V1 handler worker postMessage patch target not found");
  if (src.includes(initNeedle)) src = src.split(initNeedle).join(initRepl);
  else console.warn("[xr1] Velo V1 handler init patch target not found");
  if (src.includes(pNeedle)) src = src.split(pNeedle).join(pRepl);
  else console.warn("[xr1] Velo V1 handler parent patch target not found");
  if (src.includes(tNeedle)) src = src.split(tNeedle).join(tRepl);
  else console.warn("[xr1] Velo V1 handler top patch target not found");
  if (src.includes(oNeedle)) src = src.split(oNeedle).join(oRepl);
  else console.warn("[xr1] Velo V1 handler origin patch target not found");
  if (src.includes(cNeedle)) src = src.split(cNeedle).join(cRepl);
  else console.warn("[xr1] Velo V1 handler call$ patch target not found");
  if (src.includes(pmNeedle)) src = src.split(pmNeedle).join(pmRepl);
  else console.warn("[xr1] Velo V1 handler postMessage patch target not found");
  patchedHandlerCache = src;
  return patchedHandlerCache;
}
staticRouter.get(["/velo/velo.handler.js", "/velo/uv.handler.js"], async (req, res) => {
  try {
    const body = await getPatchedHandler();
    res.setHeader("Content-Type", "application/javascript; charset=utf-8");
    res.setHeader("Cache-Control", "no-cache");
    res.send(body);
  } catch (e) {
    console.error("handler patch error:", e);
    res.sendFile(join(uvPath, "uv.handler.js"));
  }
});
for (const kind of ["client", "sw"]) {
  staticRouter.get(`/velo/velo.${kind}.js`, (req, res) => {
    res.sendFile(join(uvPath, `uv.${kind}.js`));
  });
  staticRouter.get(`/velo/uv.${kind}.js.map`, (req, res) => {
    res.sendFile(join(uvPath, `uv.${kind}.js.map`));
  });
}
staticRouter.get("/velo/uv.handler.js.map", (req, res) => {
  res.sendFile(join(uvPath, "uv.handler.js.map"));
});
staticRouter.use("/velo/", express.static(veloCustomPath, appStaticOpts));
staticRouter.use("/velo/", express.static(uvPath, vendorStaticOpts));
staticRouter.use("/baremux/", express.static(baremuxPath, vendorStaticOpts));
