import { randomBytes } from 'node:crypto';
import { createServer, type Server } from 'node:http';
import type { PageName } from './pages/engine.js';

export interface LivePages { url(page: PageName): string; close(): void }

const HEAD = {
  'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store', 'referrer-policy': 'no-referrer',
  'x-content-type-options': 'nosniff',
  'content-security-policy': "default-src 'none'; style-src 'unsafe-inline'; img-src data:; frame-ancestors 'none'",
};

/**
 * Serves the coach pages to the browser of this computer only: 127.0.0.1, a random port, a secret path, GET only.
 * Each request renders the page again, so the page shows the running sync.
 */
export function startLivePages(render: (page: PageName, base: string) => string): Promise<LivePages> {
  const base = `/p/${randomBytes(18).toString('base64url')}/`;
  let port = 0;
  const server: Server = createServer((req, res) => {
    const name = req.url?.startsWith(base) ? req.url.slice(base.length) : null;
    const page = name === 'dashboard' || name === 'profile' || name === 'review' ? name : null;
    if (req.headers.host !== `127.0.0.1:${port}` || page === null || req.method !== 'GET') {
      res.writeHead(404, HEAD); res.end('<!DOCTYPE html><title>Not found</title><h1>Not found</h1>');
      return;
    }
    try {
      const body = render(page, base);
      res.writeHead(200, HEAD); res.end(body);
    } catch {
      res.writeHead(500, HEAD); res.end('<!DOCTYPE html><title>Coach</title><h1>The page is not ready. Ask your coach.</h1>');
    }
  });
  return new Promise((ok, fail) => {
    server.once('error', fail);
    server.listen(0, '127.0.0.1', () => {
      const a = server.address();
      port = typeof a === 'object' && a ? a.port : 0;
      server.unref();
      ok({ url: (page) => `http://127.0.0.1:${port}${base}${page}`, close: () => server.close() });
    });
  });
}
