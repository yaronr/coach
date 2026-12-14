import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { saveKey } from './key.js';
import type { SecretStore } from './secretstore.js';

export type KeyCheck = 'ok' | 'rejected' | 'unknown';
export interface KeyPanelOpts {
  keyFile: string;
  /** Where the key goes first (the macOS keychain). Null or absent: the key file. */
  store?: SecretStore | null;
  /** Asks Garmin if the key works. 'unknown' means Garmin could not be reached. */
  check?: (key: string) => Promise<KeyCheck>;
  /** Opens the address in the user's browser. Tests replace it. */
  open?: (url: string) => void;
  timeoutMs?: number;
  onSaved?: (check: KeyCheck) => void;
}
export interface KeyPanel { url: string; close: () => void; closed: Promise<void> }

const MAX_BODY = 8192;
const esc = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

/** Opens an address in the default browser on macOS, Windows and Linux. Never throws. */
export function openInBrowser(url: string, platform: NodeJS.Platform = process.platform): void {
  const [cmd, args] =
    platform === 'darwin' ? ['open', [url]] :
    platform === 'win32' ? ['rundll32', ['url.dll,FileProtocolHandler', url]] :
    ['xdg-open', [url]];
  try {
    const child = spawn(cmd as string, args as string[], { stdio: 'ignore', detached: true });
    child.on('error', () => {});
    child.unref();
  } catch { /* The tool answer carries the address, so the user can open it by hand. */ }
}

function page(title: string, body: string): string {
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="color-scheme" content="light dark"><title>${esc(title)}</title><style>
:root{--bg:#F5F7F9;--card:#fff;--ink:#0F1E28;--muted:#586973;--line:#D5DEE4;--accent:#0B5F8A;--bad:#9A2A00}
@media(prefers-color-scheme:dark){:root{--bg:#0D1820;--card:#15242E;--ink:#E8EEF2;--muted:#9FB0BA;--line:#2A3C48;--accent:#3D97C9;--bad:#F0A080}}
*{box-sizing:border-box}body{margin:0;background:var(--bg);color:var(--ink);font:17px/1.5 system-ui,-apple-system,"Segoe UI",sans-serif}
main{max-width:30rem;margin:0 auto;padding:3rem 1rem}
.card{background:var(--card);border:1px solid var(--line);border-radius:14px;padding:1.5rem}
h1{font-size:1.5rem;margin:0 0 .5rem}p{margin:0 0 1rem;color:var(--muted)}
label{display:block;font-weight:600;margin-bottom:.4rem}
input{width:100%;font:inherit;padding:.8rem;border:1px solid var(--line);border-radius:10px;background:var(--bg);color:var(--ink)}
input:focus-visible,button:focus-visible{outline:3px solid var(--accent);outline-offset:2px}
button{margin-top:1rem;width:100%;font:inherit;font-weight:600;padding:.9rem;border:0;border-radius:10px;background:var(--accent);color:#fff;cursor:pointer}
.err{color:var(--bad);font-weight:600}.small{font-size:.9rem;margin:1rem 0 0}
</style></head><body><main><div class="card">${body}</div></main></body></html>`;
}

const form = (error = '') => page('Connect Garmin',
  `<h1>Connect Garmin</h1><p>Paste your Garmin key here. It is saved on this computer only. Your coach never sees it.</p>
${error ? `<p class="err" role="alert">${esc(error)}</p>` : ''}
<form method="post" autocomplete="off"><label for="key">Garmin key</label>
<input id="key" name="key" type="password" required autofocus autocomplete="off" spellcheck="false">
<button type="submit">Save key</button></form>
<p class="small">This page closes by itself after 10 minutes.</p>`);

const done = (check: KeyCheck, where: 'store' | 'file') => page('Garmin connected',
  (check === 'ok'
    ? '<h1>Garmin is connected</h1><p>Garmin accepted the key.'
    : '<h1>Key saved</h1><p>Garmin could not be reached now, so the key is not checked yet.')
  + (where === 'file' && process.platform === 'darwin' ? ' The keychain was not available, so the key is in a private file on this computer.' : '')
  + ' Close this page and go back to your chat.</p>');

/**
 * A one-time local page where the user pastes the Garmin key.
 * The key goes from the browser to this process and into the key file. It is never returned or logged.
 */
export async function startKeyPanel(o: KeyPanelOpts): Promise<KeyPanel> {
  const token = randomBytes(24).toString('base64url');
  const path = `/k/${token}`;
  let server: Server;
  let finish!: () => void;
  const closed = new Promise<void>((res) => { finish = res; });
  let timer: NodeJS.Timeout | undefined;
  const close = () => {
    if (timer) clearTimeout(timer);
    server.close(() => finish());
    server.closeAllConnections();
  };
  const send = (res: ServerResponse, status: number, html: string) => {
    res.writeHead(status, {
      'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store', 'referrer-policy': 'same-origin',
      'x-content-type-options': 'nosniff', 'x-frame-options': 'DENY',
      'content-security-policy': "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; frame-ancestors 'none'",
    });
    res.end(html);
  };
  const handle = async (req: IncomingMessage, res: ServerResponse) => {
    const port = (server.address() as AddressInfo).port;
    const origin = `http://127.0.0.1:${port}`;
    // Only this exact local address is served: this blocks other sites that point a name at 127.0.0.1.
    if (req.headers.host !== `127.0.0.1:${port}` || req.url !== path) return send(res, 404, page('Not found', '<h1>Not found</h1>'));
    if (req.method === 'GET') return send(res, 200, form());
    if (req.method !== 'POST') return send(res, 405, page('Not allowed', '<h1>Not allowed</h1>'));
    // The page uses 'referrer-policy: same-origin', so a browser sends the real Origin on the form post.
    // With 'no-referrer' the browser sends 'Origin: null' and the save fails.
    const site = req.headers['sec-fetch-site'];
    if (site && site !== 'same-origin') return send(res, 403, page('Not allowed', '<h1>Not allowed</h1>'));
    if (req.headers.origin && req.headers.origin !== origin) return send(res, 403, page('Not allowed', '<h1>Not allowed</h1>'));
    let body = '';
    for await (const chunk of req) {
      body += chunk;
      if (body.length > MAX_BODY) return send(res, 413, form('That text is too long for a Garmin key.'));
    }
    const key = (new URLSearchParams(body).get('key') ?? '').trim();
    if (key.length < 8 || /\s/.test(key)) return send(res, 400, form('That does not look like a Garmin key. Copy the whole key and paste it again.'));
    let check: KeyCheck = 'unknown';
    try { if (o.check) check = await o.check(key); } catch { check = 'unknown'; }
    if (check === 'rejected') return send(res, 400, form('Garmin did not accept this key. Copy the whole key and paste it again, or create a new key.'));
    let where: 'store' | 'file';
    try { where = saveKey(o.keyFile, key, o.store ?? null); } catch { return send(res, 500, form('The key could not be saved on this computer. Tell your coach.')); }
    send(res, 200, done(check, where));
    o.onSaved?.(check);
    setTimeout(close, 200);
  };
  server = createServer((req, res) => { handle(req, res).catch(() => { try { send(res, 500, form('Something went wrong. Try again.')); } catch { /* closed */ } }); });
  await new Promise<void>((res, rej) => { server.once('error', rej); server.listen(0, '127.0.0.1', res); });
  timer = setTimeout(close, o.timeoutMs ?? 10 * 60 * 1000);
  timer.unref();
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}${path}`;
  (o.open ?? openInBrowser)(url);
  return { url, close, closed };
}
