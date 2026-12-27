import express from "express";
import dotenv from "dotenv";
import compression from "compression";
import { attachAuthRoutes } from "./auth.js";
import { createServer } from "node:http";
import { userDataReadRouter, infoRouter, faviconRouter, translateRouter, userDataWriteRouter } from "./api.js";
import { veloSwRouter, staticRouter } from "./velo.js";
import { veloServiceRouter, MAX_UPSTREAM_HEADER_SIZE, prewarmRouter, bare, prepareBareRequest, _extractBareCacheKey, _bareRamGet, _isH2SafeBareV3Request, _handleBareV3Http2, _collectResHeaders, _bareCacheTtlMs, BARE_RAM_MAX_ITEM, _bareRamSet, xrMuxWss } from "./proxy.js";

const app = express();
dotenv.config();

app.use((req, res, next) => {
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("X-Frame-Options", "SAMEORIGIN");
  res.setHeader("Referrer-Policy", "no-referrer-when-downgrade");
  res.setHeader("X-XSS-Protection", "0");
  res.setHeader("Permissions-Policy", "geolocation=(self), microphone=(self), camera=(self), fullscreen=*");

  next();
});

app.use(compression());

app.use(express.json({ limit: "1mb" }));

attachAuthRoutes(app);

app.get("/favicon.ico", (req, res) => res.redirect(301, "/icons/icon.svg"));
app.get("/worksheets/go.html", (req, res) => res.redirect(301, "/pages/browser.html"));
app.get("/worksheets/news.html", (req, res) => res.redirect(301, "/pages/news.html"));
app.get("/worksheets/settings.html", (req, res) => res.redirect(301, "/pages/settings.html"));
app.get("/worksheets/libreda-icon.svg", (req, res) => res.redirect(301, "/icons/icon.svg"));
app.use(userDataReadRouter);
app.use(infoRouter);
app.use(veloSwRouter);
app.use(infoRouter);
app.use(faviconRouter);
app.use(translateRouter);
app.use(staticRouter);
app.use(staticRouter);
app.use(staticRouter);
app.use(veloServiceRouter);
app.use(userDataWriteRouter);

app.use((err, req, res, next) => {
  if (res.headersSent) return next(err);
  if (err && (err.type === "entity.parse.failed" || err.type === "entity.too.large")) {
    return res.status(err.status || 400).json({ error: "Invalid request body" });
  }
  console.error("unhandled error:", err && err.stack ? err.stack : err);
  res.status(500).json({ error: "Internal Server Error" });
});

const server = createServer({ maxHeaderSize: MAX_UPSTREAM_HEADER_SIZE });
server.on("connection", (socket) => {
  try { socket.setNoDelay(true); } catch {}
});
app.use(prewarmRouter);

server.on("request", (req, res) => {
  if (bare.shouldRoute(req)) {
    delete req.headers.cookie;
    prepareBareRequest(req);
    const cacheKey = _extractBareCacheKey(req);
    if (cacheKey) {
      const hit = _bareRamGet(cacheKey);
      if (hit) {
        res.writeHead(hit.statusCode, {
          ...hit.headers,
          "Cache-Control": "no-store, no-cache, must-revalidate",
          "Pragma": "no-cache",
          "Vary": "*",
          "x-libreda-ram-cache": "hit",
        });
        res.end(hit.body);
        return;
      }
    }
    if (_isH2SafeBareV3Request(req)) {
      _handleBareV3Http2(req, res, cacheKey).catch(() => {
        if (!res.headersSent && !res.destroyed) {
          bare.routeRequest(req, res);
        } else if (!res.writableEnded && !res.destroyed) {
          try { res.end(); } catch {}
        }
      });
      return;
    }

    const _origWriteHead = res.writeHead;
    const _origWrite = res.write;
    const _origEnd = res.end;
    let _capture = false;
    let _ttlMs = 0;
    let _savedStatus = 200;
    let _savedHeaders = null;
    let _chunks = [];
    let _totalBytes = 0;

    res.writeHead = function (statusCode, ...rest) {
      try {
        res.setHeader("Cache-Control", "no-store, no-cache, must-revalidate");
        res.setHeader("Pragma", "no-cache");
        res.setHeader("Vary", "*");
      } catch {}
      if (cacheKey && statusCode === 200) {
        const extraHdrs = typeof rest[0] === "string" ? rest[1] : rest[0];
        const merged = _collectResHeaders(res, extraHdrs);
        const ttl = _bareCacheTtlMs(merged);
        if (ttl > 0) {
          _capture = true;
          _ttlMs = ttl;
          _savedStatus = statusCode;
          _savedHeaders = merged;
        }
      }
      return _origWriteHead.apply(this, [statusCode, ...rest]);
    };

    if (cacheKey) {
      res.write = function (chunk, encoding, cb) {
        if (_capture && chunk != null) {
          const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk, typeof encoding === "string" ? encoding : undefined);
          _totalBytes += buf.length;
          if (_totalBytes > BARE_RAM_MAX_ITEM) {
            _capture = false;
            _chunks = [];
          } else {
            _chunks.push(buf);
          }
        }
        return _origWrite.apply(this, arguments);
      };
      res.end = function (chunk, encoding, cb) {
        if (_capture && chunk != null && typeof chunk !== "function") {
          const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk, typeof encoding === "string" ? encoding : undefined);
          _totalBytes += buf.length;
          if (_totalBytes > BARE_RAM_MAX_ITEM) {
            _capture = false;
            _chunks = [];
          } else {
            _chunks.push(buf);
          }
        }
        if (_capture && _savedHeaders && _totalBytes > 0) {
          const body = Buffer.concat(_chunks, _totalBytes);
          _bareRamSet(cacheKey, {
            statusCode: _savedStatus,
            headers: _savedHeaders,
            body,
            size: body.length,
            exp: Date.now() + _ttlMs,
          });
        }
        _chunks = [];
        return _origEnd.apply(this, arguments);
      };
    }
    bare.routeRequest(req, res);
  } else {
    app(req, res);
  }
});

server.on("upgrade", (req, socket, head) => {
  let pathname = "";
  try {
    pathname = new URL(req.url, `http://${req.headers.host || "localhost"}`).pathname;
  } catch {

    try { socket.destroy(); } catch {}
    return;
  }
  if (pathname === "/velo-mux" || pathname === "/xr1-mux") {
    xrMuxWss.handleUpgrade(req, socket, head, (ws) => {
      xrMuxWss.emit("connection", ws, req);
    });
    return;
  }
  if (bare.shouldRoute(req)) {
    delete req.headers.cookie;
    prepareBareRequest(req);
    bare.routeUpgrade(req, socket, head);
  } else {
    socket.destroy();
  }
});

const port = process.env.PORT || 3300;
server.on("listening", () => {
  console.log(`UP http://localhost:${port}`);
});

server.listen({
  port,
  host: "0.0.0.0",
});

