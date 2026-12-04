/**
 * HTTP surface: API routes, then static frontend assets with SPA fallback.
 */
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { config } from './config';
import { handleApi, type ApiContext } from './api/api';

const MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
  '.txt': 'text/plain; charset=utf-8',
  '.map': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json',
};

const gzipCache = new Map<string, { mtimeMs: number; body: Uint8Array }>();

function securityHeaders(res: ServerResponse): void {
  const csp = [
    "default-src 'self'",
    "script-src 'self'",
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data: blob:",
    "media-src 'self' blob:",
    "font-src 'self' data:",
    "connect-src 'self' ws: wss:",
    "frame-ancestors 'none'",
    "base-uri 'self'",
    "form-action 'self'",
    "object-src 'none'",
  ].join('; ');
  res.setHeader('Content-Security-Policy', csp);
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=(), payment=()');
  if (config.publicOrigin.startsWith('https://')) {
    res.setHeader('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
  }
}

function acceptsGzip(req: IncomingMessage): boolean {
  return /\bgzip\b/.test(String(req.headers['accept-encoding'] ?? ''));
}

function placeholderPage(): string {
  return `<!doctype html><html><head><meta charset="utf-8"><title>PlayMyDeck</title>
<style>body{background:#07090c;color:#e8eef5;font-family:system-ui,sans-serif;display:grid;place-items:center;min-height:100vh;margin:0}
main{max-width:560px;padding:32px;border:1px solid #1e2732;border-radius:18px;background:#0d1117}
code{background:#11161d;padding:2px 6px;border-radius:6px;color:#66c0f4}a{color:#1a9fff}</style></head>
<body><main><h1>PlayMyDeck server is running</h1>
<p>The frontend has not been built yet. Run <code>bun run build</code> (or <code>npm run build</code>),
then restart the server. In development, open the Vite server instead: <a href="http://localhost:5173">http://localhost:5173</a>.</p>
<p>Mode: <code>${config.mode}</code> · Version <code>${config.version}</code></p></main></body></html>`;
}

async function serveStatic(req: IncomingMessage, res: ServerResponse, url: URL): Promise<void> {
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    res.writeHead(405, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Method not allowed');
    return;
  }
  securityHeaders(res);

  const dist = config.frontendDist;
  if (!fs.existsSync(dist)) {
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
    res.end(placeholderPage());
    return;
  }

  let pathname: string;
  try {
    pathname = decodeURIComponent(url.pathname);
  } catch {
    pathname = '/';
  }
  if (pathname === '/' || pathname === '') pathname = '/index.html';

  const safe = path.resolve(dist, `.${pathname}`);
  const inside = safe === dist || safe.startsWith(dist + path.sep);
  let file = inside ? safe : path.join(dist, 'index.html');

  let stat: fs.Stats | null = null;
  try {
    stat = await fs.promises.stat(file);
  } catch {
    stat = null;
  }
  if (!stat || !stat.isFile()) {
    file = path.join(dist, 'index.html');
    try {
      stat = await fs.promises.stat(file);
    } catch {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Not found');
      return;
    }
  }

  const ext = path.extname(file).toLowerCase();
  const isIndex = path.basename(file) === 'index.html';
  const headers: Record<string, string> = {
    'Content-Type': MIME[ext] ?? 'application/octet-stream',
    'Cache-Control': isIndex
      ? 'no-cache'
      : /\.[a-f0-9]{8,}\./i.test(path.basename(file))
        ? 'public, max-age=31536000, immutable'
        : 'public, max-age=3600',
  };

  try {
    let body: Uint8Array = await fs.promises.readFile(file);
    if ((ext === '.js' || ext === '.css' || ext === '.html' || ext === '.svg' || ext === '.json') && acceptsGzip(req) && body.length > 1024) {
      const cached = gzipCache.get(file);
      if (cached && cached.mtimeMs === stat.mtimeMs) {
        body = cached.body;
      } else {
        const compressed = zlib.gzipSync(body);
        gzipCache.set(file, { mtimeMs: stat.mtimeMs, body: compressed });
        body = compressed;
      }
      headers['Content-Encoding'] = 'gzip';
      headers.Vary = 'Accept-Encoding';
    }
    headers['Content-Length'] = String(body.byteLength);
    res.writeHead(200, headers);
    if (req.method === 'HEAD') res.end();
    else res.end(body);
  } catch {
    res.writeHead(500, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Could not read asset');
  }
}

export function createRequestHandler(ctx: ApiContext) {
  return async (req: IncomingMessage, res: ServerResponse): Promise<void> => {
    let url: URL;
    try {
      url = new URL(req.url ?? '/', `http://${req.headers.host ?? 'localhost'}`);
    } catch {
      res.writeHead(400).end('Bad request');
      return;
    }
    try {
      if (url.pathname.startsWith('/api/')) {
        const handled = await handleApi(req, res, url, ctx);
        if (!handled) {
          res.writeHead(404, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ error: 'not found' }));
        }
        return;
      }
      if (url.pathname === '/ws') {
        res.writeHead(426, { 'Content-Type': 'text/plain' });
        res.end('WebSocket upgrade required');
        return;
      }
      await serveStatic(req, res, url);
    } catch (error) {
      if (!res.headersSent) {
        res.writeHead(500, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: 'internal error' }));
      } else {
        res.end();
      }
      // eslint-disable-next-line no-console
      console.error('[http]', error);
    }
  };
}
