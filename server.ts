import express from "express";
import path from "path";
import fs from "fs";
import zlib from "zlib";
import crypto from "crypto";
import { WebSocketServer } from "ws";
import cors from "cors";
import dotenv from "dotenv";
import { apiRouter } from "./server/routes";
import { metricsEngine } from "./server/metrics";
import { syncManager } from "./server/sync";
import { dbEngine } from "./server/db";
import { authenticateRequest } from "./server/auth";
import { triggerInitialSheetSync } from "./server/sheets";
import { initBackupScheduler } from "./server/backupScheduler";

dotenv.config();

// Run initial server-side sheet sync immediately on startup (awaited with timeout by cold-start GET /api/members)
triggerInitialSheetSync();
// Initialize scheduled automated local backup snapshots
initBackupScheduler();

const app = express();
const PORT = 3000;
const isProd = process.env.NODE_ENV === "production";

const allowedOrigins = [
  "https://deodatusmaliti2-tech.github.io",
  "https://ais-dev-k5agrjystjzpo24cuatqra-300519060027.europe-west2.run.app",
  "https://ais-pre-k5agrjystjzpo24cuatqra-300519060027.europe-west2.run.app",
  "https://ais-dev-eghyyu5v5dome452e47als-300519060027.europe-west2.run.app",
  "https://ais-pre-eghyyu5v5dome452e47als-300519060027.europe-west2.run.app",
];

const corsOptions: cors.CorsOptions = {
  origin: (origin, callback) => {
    // Allow requests with no origin (like mobile apps, curl, or server-to-server)
    if (!origin) return callback(null, true);

    // Explicit check for GitHub Pages origin (e.g. https://deodatusmaliti2-tech.github.io)
    if (origin === "https://deodatusmaliti2-tech.github.io" || origin.endsWith(".github.io")) {
      return callback(null, true);
    }

    if (
      allowedOrigins.includes(origin) ||
      origin.endsWith(".run.app") ||
      origin.endsWith(".ai.studio") ||
      origin.endsWith(".researchlinktz.com") ||
      origin.endsWith(".workers.dev") ||
      origin.endsWith(".pages.dev") ||
      origin.includes("localhost") ||
      origin.includes("127.0.0.1")
    ) {
      return callback(null, true);
    }

    // Deny unlisted third-party cross-origin requests
    return callback(null, false);
  },
  credentials: true,
  methods: ["GET", "POST", "PUT", "DELETE", "OPTIONS", "PATCH"],
  allowedHeaders: [
    "Content-Type",
    "Authorization",
    "X-Firebase-Id-Token",
    "X-Requested-With",
    "Accept",
    "Origin",
    "If-None-Match",
    "X-Idempotency-Key",
    "X-Submission-Id",
    "Cache-Control",
    "Pragma"
  ],
  exposedHeaders: ["Content-Length", "ETag", "X-JSON-Sha", "X-Record-Count"],
  maxAge: 86400
};

app.use(cors(corsOptions));
app.options("*", cors(corsOptions));

// Explicit header fallback to guarantee Access-Control headers for GitHub Pages and remote AI Studio origins
app.use((req, res, next) => {
  const origin = req.headers.origin;
  if (
    origin &&
    (origin === "https://deodatusmaliti2-tech.github.io" ||
      origin.endsWith(".github.io") ||
      origin.endsWith(".ai.studio") ||
      origin.endsWith(".run.app") ||
      origin.endsWith(".researchlinktz.com") ||
      origin.endsWith(".workers.dev") ||
      origin.endsWith(".pages.dev"))
  ) {
    res.setHeader("Access-Control-Allow-Origin", origin);
    res.setHeader("Access-Control-Allow-Credentials", "true");
    res.setHeader("Access-Control-Allow-Methods", "GET, POST, PUT, DELETE, OPTIONS, PATCH");
    res.setHeader("Access-Control-Allow-Headers", "Content-Type, Authorization, X-Firebase-Id-Token, X-Requested-With, Accept, Origin, If-None-Match, X-Idempotency-Key, X-Submission-Id, Cache-Control, Pragma");
    res.setHeader("Access-Control-Expose-Headers", "Content-Length, ETag, X-JSON-Sha, X-Record-Count");
  }
  next();
});

app.use(express.json({
  limit: "50mb",
  verify: (req: any, res, buf) => {
    if (req.originalUrl && req.originalUrl.includes("/webhook")) {
      req.rawBody = buf;
    }
  }
}));
app.use(express.urlencoded({ extended: true, limit: "50mb" }));

// Safe HTTP Security Headers (intentionally omitting X-Frame-Options to preserve iframe embedding)
app.use((_req, res, next) => {
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("Referrer-Policy", "strict-origin-when-cross-origin");
  res.setHeader("Permissions-Policy", "camera=(), microphone=(), geolocation=(self)");
  next();
});

// Lightweight Sliding-Window Rate Limiter for sensitive auth & public contact endpoints
interface RateLimitRule {
  windowMs: number;
  maxRequests: number;
  message: string;
}
const rateLimitRules: Record<string, RateLimitRule> = {
  "/api/auth/login": { windowMs: 5 * 60 * 1000, maxRequests: 15, message: "Too many sign-in attempts. Please wait a few minutes before trying again." },
  "/api/auth/register": { windowMs: 15 * 60 * 1000, maxRequests: 8, message: "Too many registration attempts. Please try again shortly." },
  "/api/auth/password-reset": { windowMs: 15 * 60 * 1000, maxRequests: 6, message: "Too many password reset requests. Please wait before trying again." },
  "/api/contact": { windowMs: 10 * 60 * 1000, maxRequests: 10, message: "Too many contact messages submitted. Please wait a few minutes." },
};
const rateLimitBuckets = new Map<string, number[]>();

// Periodically prune expired rate-limit buckets to keep memory footprint tiny
setInterval(() => {
  const now = Date.now();
  for (const [key, timestamps] of rateLimitBuckets.entries()) {
    const fresh = timestamps.filter((t) => now - t < 15 * 60 * 1000);
    if (fresh.length === 0) rateLimitBuckets.delete(key);
    else rateLimitBuckets.set(key, fresh);
  }
}, 5 * 60 * 1000).unref();

app.use((req, res, next) => {
  if (req.method !== "POST") return next();
  const rule = rateLimitRules[req.path];
  if (!rule) return next();

  const forwarded = String(req.headers["x-forwarded-for"] || "").split(",")[0].trim();
  const clientIp = forwarded || req.socket.remoteAddress || "unknown";
  const bucketKey = `${req.path}:${clientIp}`;
  const now = Date.now();
  const recent = (rateLimitBuckets.get(bucketKey) || []).filter((ts) => now - ts < rule.windowMs);

  if (recent.length >= rule.maxRequests) {
    const retryAfterSec = Math.max(1, Math.ceil((rule.windowMs - (now - recent[0])) / 1000));
    res.setHeader("Retry-After", String(retryAfterSec));
    return res.status(429).json({
      success: false,
      error: rule.message,
      retryAfterSeconds: retryAfterSec,
    });
  }

  recent.push(now);
  rateLimitBuckets.set(bucketKey, recent);
  next();
});

// Built-in Gzip Compression for JSON & API payloads (explicitly skipping SSE streams)
app.use((req, res, next) => {
  if (req.method === "HEAD" || req.path === "/api/sync/stream") return next();
  const acceptEncoding = String(req.headers["accept-encoding"] || "");
  const supportsGzip = /\bgzip\b/i.test(acceptEncoding);
  if (!supportsGzip) return next();

  const origJson = res.json.bind(res);
  res.json = ((body: any) => {
    try {
      if (res.headersSent || res.getHeader("Content-Encoding")) {
        return origJson(body);
      }
      const jsonStr = JSON.stringify(body);
      const rawBuf = Buffer.from(jsonStr, "utf-8");
      if (rawBuf.length < 1024) {
        return origJson(body);
      }
      res.setHeader("Content-Type", "application/json; charset=utf-8");
      res.setHeader("Vary", "Accept-Encoding");
      const compressed = zlib.gzipSync(rawBuf, { level: 6 });
      res.setHeader("Content-Encoding", "gzip");
      res.setHeader("Content-Length", String(compressed.length));
      return res.end(compressed);
    } catch (_err) {
      return origJson(body);
    }
  }) as any;
  next();
});

app.use((req, res, next) => {
  const start = Date.now();
  res.on("finish", () => {
    const duration = Date.now() - start;
    if (!req.path.includes("/db/pulse") && !req.path.includes("/metrics")) {
      console.log(JSON.stringify({
        timestamp: new Date().toISOString(),
        method: req.method,
        path: req.path,
        statusCode: res.statusCode,
        durationMs: duration
      }));
    }
  });
  next();
});

app.get("/api/health", async (req, res) => {
  const uptimeSeconds = process.uptime();
  try {
    const caller = await authenticateRequest(req).catch(() => null);
    const isStaff = Boolean(
      caller &&
      caller.active !== false &&
      (caller.role === "admin" || caller.role === "editor" || String(caller.email || "").toLowerCase().trim() === "deodatusmaliti2@gmail.com")
    );
    const stats = await dbEngine.getStats();
    if (!isStaff) {
      return res.json({
        status: "ok",
        database: {
          status: "connected",
          recordsCount: stats.totalRecords,
        },
        timestamp: new Date().toISOString(),
      });
    }
    res.json({
      status: "ok",
      version: "3.0.0",
      engine: "Cloud Firestore Enterprise Database Engine",
      uptime: Math.floor(uptimeSeconds),
      clientsConnected: syncManager.getActiveClientCount(),
      database: {
        status: "connected",
        authority: "Cloud Firestore Enterprise (Verified Native Project)",
        recordsCount: stats.totalRecords,
        recycleBinCount: stats.recycleBinCount,
        usersCount: stats.totalUsers,
        approvedUsers: stats.approvedUsers,
        projectId: stats.projectId,
        databaseId: stats.databaseId,
      },
      timestamp: new Date().toISOString(),
    });
  } catch (err: any) {
    res.status(500).json({ status: "error", error: err.message });
  }
});

app.use("/api", apiRouter);

// Guarantee all unmatched /api/* requests (including POST/PUT/DELETE) return JSON instead of HTML
app.all("/api/*", (req, res) => {
  res.status(404).json({ success: false, error: `API route not found: ${req.method} ${req.path}` });
});

// Guarantee body-parser and middleware errors on /api/* return structured JSON instead of HTML
app.use((err: any, req: express.Request, res: express.Response, next: express.NextFunction) => {
  if (!err) return next();
  if (req.path.startsWith("/api")) {
    const status = Number(err.status || err.statusCode) || (err.type === "entity.too.large" ? 413 : 500);
    const message =
      err.type === "entity.too.large"
        ? "Request payload too large. Try exporting in smaller batches."
        : err.message || "Internal server error";
    return res.status(status).json({ success: false, error: message });
  }
  return next(err);
});

function resolveSpaEntry(): string {
  const possiblePaths = [
    path.join(process.cwd(), "index.html"),
    path.join(process.cwd(), "dist", "index.html"),
    path.join(process.cwd(), "SiaraMainaInformatics.html"),
  ];
  for (const p of possiblePaths) {
    if (fs.existsSync(p)) return p;
  }
  return path.join(process.cwd(), "index.html");
}

// Pre-compressed (Brotli + Gzip) + ETag-cached SPA entry delivery (cuts ~2.4 MB index.html to ~320 KB br / ~420 KB gzip & 0 bytes on 304)
interface CachedSpaEntry {
  filePath: string;
  mtimeMs: number;
  etag: string;
  raw: Buffer;
  gzip: Buffer;
  brotli: Buffer;
}
let spaEntryCache: CachedSpaEntry | null = null;

function getCompressedSpaEntry(): CachedSpaEntry {
  const filePath = resolveSpaEntry();
  const stat = fs.statSync(filePath);
  if (spaEntryCache && spaEntryCache.filePath === filePath && spaEntryCache.mtimeMs === stat.mtimeMs) {
    return spaEntryCache;
  }
  const raw = fs.readFileSync(filePath);
  const etag = `"spa-${crypto.createHash("sha1").update(raw).digest("hex").slice(0, 16)}"`;
  const gzip = zlib.gzipSync(raw, { level: 6 });
  const brotli = zlib.brotliCompressSync(raw, {
    params: {
      [zlib.constants.BROTLI_PARAM_QUALITY]: 5,
      [zlib.constants.BROTLI_PARAM_MODE]: zlib.constants.BROTLI_MODE_TEXT,
    },
  });
  spaEntryCache = { filePath, mtimeMs: stat.mtimeMs, etag, raw, gzip, brotli };
  return spaEntryCache;
}

function sendCompressedSpaEntry(req: express.Request, res: express.Response) {
  try {
    const entry = getCompressedSpaEntry();
    res.setHeader("Content-Type", "text/html; charset=utf-8");
    res.setHeader("Cache-Control", "no-cache, must-revalidate");
    res.setHeader("ETag", entry.etag);
    res.setHeader("Vary", "Accept-Encoding");

    const ifNoneMatch = String(req.headers["if-none-match"] || "").trim();
    if (ifNoneMatch && (ifNoneMatch === entry.etag || ifNoneMatch === `W/${entry.etag}`)) {
      return res.status(304).end();
    }

    const acceptEncoding = String(req.headers["accept-encoding"] || "");
    if (/\bbr\b/i.test(acceptEncoding) && entry.brotli.length < entry.gzip.length) {
      res.setHeader("Content-Encoding", "br");
      res.setHeader("Content-Length", String(entry.brotli.length));
      return res.status(200).end(entry.brotli);
    }
    if (/\bgzip\b/i.test(acceptEncoding)) {
      res.setHeader("Content-Encoding", "gzip");
      res.setHeader("Content-Length", String(entry.gzip.length));
      return res.status(200).end(entry.gzip);
    }
    res.setHeader("Content-Length", String(entry.raw.length));
    return res.status(200).end(entry.raw);
  } catch (_err) {
    res.setHeader("Cache-Control", "no-cache, must-revalidate");
    return res.sendFile(resolveSpaEntry());
  }
}

app.get(["/", "/index.html", "/SiaraMainaInformatics.html"], (req, res) => {
  sendCompressedSpaEntry(req, res);
});

// Block direct static downloads of sensitive data dumps, config files, source files, and internal diagnostics
// Explicitly allow /manifest.json for PWA installability while keeping all other .json files blocked
app.use((req, res, next) => {
  if (req.path.startsWith("/api")) return next();
  const normalizedPath = decodeURIComponent(req.path || "").toLowerCase();
  if (normalizedPath === "/manifest.json") {
    res.setHeader("Content-Type", "application/manifest+json; charset=utf-8");
    res.setHeader("Cache-Control", "no-cache");
    return next();
  }
  if (normalizedPath === "/sw.js") {
    res.setHeader("Cache-Control", "no-cache");
    res.setHeader("Service-Worker-Allowed", "/");
  }
  const isBlockedFile =
    /\.(csv|json|env|ts|tsx|rules|bak|sql|log|md)$/i.test(normalizedPath) ||
    /(^|\/)\./.test(normalizedPath) ||
    normalizedPath.endsWith("/diagnostic.html") ||
    normalizedPath === "/diagnostic.html";
  if (isBlockedFile) {
    return res.status(403).json({
      success: false,
      error: "Access Restricted: Direct file download is not permitted.",
    });
  }
  next();
});

// Pre-compressed + ETag static text asset middleware for public/ and dist/
const STATIC_COMPRESS_MIME: Record<string, string> = {
  ".js": "application/javascript; charset=utf-8",
  ".mjs": "application/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".svg": "image/svg+xml; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".txt": "text/plain; charset=utf-8",
  ".csv": "text/csv; charset=utf-8",
};
interface StaticCompressedEntry {
  mtimeMs: number;
  etag: string;
  contentType: string;
  raw: Buffer;
  gzip: Buffer;
  brotli: Buffer;
}
const staticCompressedCache = new Map<string, StaticCompressedEntry>();

function createCompressedStaticMiddleware(rootDir: string, fixedRelPath?: string) {
  const resolvedRoot = path.resolve(rootDir);
  return (req: express.Request, res: express.Response, next: express.NextFunction) => {
    if (req.method !== "GET" && req.method !== "HEAD") return next();
    const rawUrlPath = fixedRelPath || decodeURIComponent(req.path || "/");
    if (!rawUrlPath || rawUrlPath === "/" || rawUrlPath.includes("..")) return next();
    const ext = path.extname(rawUrlPath).toLowerCase();
    const contentType = STATIC_COMPRESS_MIME[ext];
    if (!contentType) return next();

    const fullPath = path.resolve(resolvedRoot, rawUrlPath.replace(/^\/+/, ""));
    if (!fullPath.startsWith(resolvedRoot + path.sep)) return next();

    try {
      const stat = fs.statSync(fullPath);
      if (!stat.isFile() || stat.size > 4 * 1024 * 1024) return next();

      let entry = staticCompressedCache.get(fullPath);
      if (!entry || entry.mtimeMs !== stat.mtimeMs) {
        const raw = fs.readFileSync(fullPath);
        const etag = `"st-${crypto.createHash("sha1").update(raw).digest("hex").slice(0, 16)}"`;
        const gzip = zlib.gzipSync(raw, { level: 6 });
        const brotli = zlib.brotliCompressSync(raw, {
          params: {
            [zlib.constants.BROTLI_PARAM_QUALITY]: 5,
            [zlib.constants.BROTLI_PARAM_MODE]: zlib.constants.BROTLI_MODE_TEXT,
          },
        });
        entry = { mtimeMs: stat.mtimeMs, etag, contentType, raw, gzip, brotli };
        if (staticCompressedCache.size > 64) {
          const oldestKey = staticCompressedCache.keys().next().value;
          if (oldestKey) staticCompressedCache.delete(oldestKey);
        }
        staticCompressedCache.set(fullPath, entry);
      }

      const normPath = rawUrlPath.toLowerCase();
      if (normPath === "/manifest.json") {
        res.setHeader("Content-Type", "application/manifest+json; charset=utf-8");
        res.setHeader("Cache-Control", "no-cache");
      } else if (normPath === "/sw.js") {
        res.setHeader("Content-Type", entry.contentType);
        res.setHeader("Cache-Control", "no-cache");
      } else if (normPath.startsWith("/assets/")) {
        res.setHeader("Content-Type", entry.contentType);
        res.setHeader("Cache-Control", "public, max-age=31536000, immutable");
      } else if (normPath.endsWith(".js")) {
        res.setHeader("Content-Type", entry.contentType);
        res.setHeader("Cache-Control", "no-cache, must-revalidate");
      } else {
        res.setHeader("Content-Type", entry.contentType);
        res.setHeader("Cache-Control", "public, max-age=300, stale-while-revalidate=86400");
      }

      res.setHeader("ETag", entry.etag);
      res.setHeader("Vary", "Accept-Encoding");

      const ifNoneMatch = String(req.headers["if-none-match"] || "").trim();
      if (ifNoneMatch && (ifNoneMatch === entry.etag || ifNoneMatch === `W/${entry.etag}`)) {
        return res.status(304).end();
      }

      const acceptEncoding = String(req.headers["accept-encoding"] || "");
      const useBrotli = /\bbr\b/i.test(acceptEncoding) && entry.brotli.length < entry.gzip.length && entry.brotli.length < entry.raw.length;
      if (useBrotli) {
        res.setHeader("Content-Encoding", "br");
        res.setHeader("Content-Length", String(entry.brotli.length));
        return req.method === "HEAD" ? res.status(200).end() : res.status(200).end(entry.brotli);
      }
      const useGzip = /\bgzip\b/i.test(acceptEncoding) && entry.gzip.length < entry.raw.length;
      if (useGzip) {
        res.setHeader("Content-Encoding", "gzip");
        res.setHeader("Content-Length", String(entry.gzip.length));
        return req.method === "HEAD" ? res.status(200).end() : res.status(200).end(entry.gzip);
      }
      res.setHeader("Content-Length", String(entry.raw.length));
      return req.method === "HEAD" ? res.status(200).end() : res.status(200).end(entry.raw);
    } catch {
      return next();
    }
  };
}

const publicPath = path.join(process.cwd(), "public");
if (fs.existsSync(publicPath)) {
  app.use(createCompressedStaticMiddleware(publicPath));
  app.use(express.static(publicPath, { dotfiles: "deny", maxAge: "1d" }));
}
const distPath = path.join(process.cwd(), "dist");
if (fs.existsSync(distPath)) {
  app.use(createCompressedStaticMiddleware(distPath));
  app.use(express.static(distPath, { dotfiles: "deny", maxAge: "1d" }));
}

app.get("/src/api.js", createCompressedStaticMiddleware(path.join(process.cwd(), "src"), "/api.js"));

app.get("*", (req, res) => {
  if (req.path.startsWith("/api")) {
    return res.status(404).json({ error: "API route not found" });
  }
  sendCompressedSpaEntry(req, res);
});

const server = app.listen(Number(PORT), "0.0.0.0", () => {
  console.log(`SiaraMaina Hardened Backend Engine running on http://0.0.0.0:${PORT} [${isProd ? "PROD" : "DEV"}]`);
});

server.on("error", (err: any) => {
  if (err.code === "EADDRINUSE") {
    console.warn(`[Server] Port ${PORT} is temporarily busy. Retrying bind to port ${PORT} in 1 second...`);
    setTimeout(() => {
      try { server.close(); } catch(e){}
      server.listen(Number(PORT), "0.0.0.0");
    }, 1000);
  } else {
    console.error("[Server] Listen error:", err);
  }
});

const wss = new WebSocketServer({ server, path: "/api/sync/ws" });
wss.on("connection", (ws, req) => {
  syncManager.registerWebSocket(ws, req);
});

const shutdown = (signal: string) => {
  console.log(`[Server] Received ${signal}. Closing server gracefully...`);
  server.close(() => {
    console.log("[Server] Closed gracefully.");
    process.exit(0);
  });
};

// Resilient handling for all uncaught rejections & errors to ensure high uptime
process.on("unhandledRejection", (reason: any) => {
  const msg = reason?.message || String(reason || "");
  console.warn(`[Server] Handled async notice: ${msg}`);
});

process.on("uncaughtException", (err: any) => {
  const msg = err?.message || String(err || "");
  const code = err?.code;
  if (code === "EADDRINUSE" || msg.includes("EADDRINUSE")) {
    console.warn(`[Server] Port 3000 already in use (handled gracefully).`);
    return;
  }
  console.warn(`[Server] Handled uncaught exception: ${msg}`);
});

process.on("SIGTERM", () => shutdown("SIGTERM"));
process.on("SIGINT", () => shutdown("SIGINT"));

