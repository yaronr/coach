import { randomBytes } from 'node:crypto';
import { createServer, type Server } from 'node:http';
import type { PageName } from './pages/engine.js';

export interface LivePages {
  url(page: PageName): string;
  close(): void;
  /** When a browser tab last asked for a page or for the data version (ms since 1970). Null: never. */
  lastSeen(): number | null;
}

const POLL_MS = 4000;
/** An open tab asks at least once a minute, also in the background. After this time without a request no tab is open. */
export const TAB_GONE_MS = 150_000;

const HEAD = {
  'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store', 'referrer-policy': 'no-referrer',
  'x-content-type-options': 'nosniff',
  'content-security-policy': "default-src 'none'; style-src 'unsafe-inline'; img-src data:; frame-ancestors 'none'",
};

/**
 * The script of a live page. It asks for the data version and loads the page again only when the data changed, so the
 * page does not jump while the athlete reads. When the coach is closed, the page stays readable and says so.
 */
const liveScript = (nonce: string, base: string, version: string): string => `<script nonce="${nonce}">(() => {
const v = ${JSON.stringify(version).replace(/</g, '\\u003c')}, at = new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
let misses = 0, busy = false, note = null;
// Sections that the athlete opened stay open after a reload.
const folds = () => [...document.querySelectorAll('details')], KEY = 'open:' + location.pathname;
document.addEventListener('DOMContentLoaded', () => {
  const was = (sessionStorage.getItem(KEY) ?? '').split(',');
  sessionStorage.removeItem(KEY);
  folds().forEach((d, i) => { if (was.includes(String(i))) d.open = true; });
});
const tick = async () => {
  if (busy) return;
  busy = true;
  try {
    const r = await fetch('${base}version', { cache: 'no-store' });
    if (!r.ok) throw new Error();
    const now = await r.text();
    misses = 0;
    if (note) { note.remove(); note = null; }
    if (now !== v) { sessionStorage.setItem(KEY, folds().flatMap((d, i) => (d.open ? [i] : [])).join()); location.reload(); }
  } catch {
    if (++misses >= 3 && !note) {
      note = document.createElement('p');
      note.className = 'banner sync'; note.setAttribute('role', 'status');
      note.textContent = 'The coach is closed. This page shows the data from ' + at + '. You can close this tab. Your coach opens a new one next time.';
      (document.querySelector('main') ?? document.body).prepend(note);
    }
  } finally { busy = false; }
};
setInterval(tick, ${POLL_MS});
document.addEventListener('visibilitychange', () => { if (!document.hidden) tick(); });
})();</script>`;

/**
 * Serves the coach pages to the browser of this computer only: 127.0.0.1, a random port, a secret path, GET only.
 * Each request renders the page again. `version` changes when the data or the running sync changes; open tabs then reload.
 */
export function startLivePages(render: (page: PageName, base: string) => string, version: () => string = () => ''): Promise<LivePages> {
  const base = `/p/${randomBytes(18).toString('base64url')}/`;
  let port = 0;
  let seen: number | null = null;
  const server: Server = createServer((req, res) => {
    const name = req.url?.startsWith(base) ? req.url.slice(base.length) : null;
    const page = name === 'dashboard' || name === 'profile' || name === 'review' ? name : null;
    if (req.headers.host !== `127.0.0.1:${port}` || (page === null && name !== 'version') || req.method !== 'GET') {
      res.writeHead(404, HEAD); res.end('<!DOCTYPE html><title>Not found</title><h1>Not found</h1>');
      return;
    }
    seen = Date.now();
    if (page === null) {
      try {
        const v = version();
        res.writeHead(200, { ...HEAD, 'content-type': 'text/plain; charset=utf-8' }); res.end(v);
      } catch { res.writeHead(500, HEAD); res.end(); }
      return;
    }
    const nonce = randomBytes(16).toString('base64');
    const head = { ...HEAD, 'content-security-policy': `${HEAD['content-security-policy']}; script-src 'nonce-${nonce}'; connect-src 'self'` };
    // The version is read before the page, so a change during the render gives one more reload and is never lost.
    const live = (html: string, v: string) => html.replace('</head>', () => `${liveScript(nonce, base, v)}\n</head>`);
    try {
      const v = version(), body = live(render(page, base), v);
      res.writeHead(200, head); res.end(body);
    } catch {
      // This version never matches, so the tab tries again until the page is ready.
      res.writeHead(500, head); res.end(live('<!DOCTYPE html><html lang="en"><head><title>Coach</title></head><body><h1>The page is not ready. Ask your coach.</h1></body></html>', 'not ready'));
    }
  });
  return new Promise((ok, fail) => {
    server.once('error', fail);
    server.listen(0, '127.0.0.1', () => {
      const a = server.address();
      port = typeof a === 'object' && a ? a.port : 0;
      server.unref();
      ok({ url: (page) => `http://127.0.0.1:${port}${base}${page}`, lastSeen: () => seen, close: () => { server.close(); server.closeAllConnections(); } });
    });
  });
}
