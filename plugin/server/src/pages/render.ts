import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { paths, templatesDir } from '../paths.js';
import { ensureDir, writePrivate } from '../private.js';
import type { AnalyzedStore } from '../store/analyzed.js';
import type { RecordsStore } from '../store/records.js';
import { bannerHtml, headerDate, makeCtx, navHtml } from './context.js';
import { esc } from '../charts/svg.js';
import { buildDashboard } from './dashboard.js';
import { checkWritten, fill, DEFAULT_TEXT, WRITTEN, type PageName } from './engine.js';
import { buildProfile } from './profile.js';
import { buildReview } from './review.js';

export { fill, WRITTEN, type PageName };
export const SIZE_LIMIT = 80000;

/** Live view: the page is not written to a file. It can carry a notice, reload by itself and link to local pages. */
export interface LiveOpts { notice?: string; refreshS?: number; navBase?: string }

export function renderPage(root: string, page: PageName, written: Record<string, string>, now: Date, stores?: { a: AnalyzedStore; r: RecordsStore }, live?: LiveOpts):
  { path: string; bytes: number; missingWritten: string[]; html: string } {
  checkWritten(page, written);
  const c = makeCtx(root, now, stores);
  try {
    const dir = templatesDir();
    const css = readFileSync(join(dir, 'base.css'), 'utf8');
    const template = readFileSync(join(dir, `${page}.html`), 'utf8');
    const missingWritten = Object.keys(WRITTEN[page]).filter((k) => !written[k]);
    const text: Record<string, string> = {};
    for (const k of Object.keys(WRITTEN[page])) text[k] = written[k] || DEFAULT_TEXT[page][k]!;
    text.date = headerDate(c);
    const built = page === 'dashboard' ? buildDashboard(c, text) : page === 'review' ? buildReview(c, text) : buildProfile(c);
    const notice = live?.notice ? `<p class="banner sync" role="status">${esc(live.notice)}</p>` : '';
    const html: Record<string, string> = { css, nav: navHtml(c, page, live?.navBase), banner: notice + bannerHtml(c), ...built.html };
    let out = fill(template, { ...text, ...built.text }, html);
    if (live?.refreshS) out = out.replace('</head>', `<meta http-equiv="refresh" content="${Math.round(live.refreshS)}">\n</head>`);
    if (live) return { path: '', bytes: Buffer.byteLength(out), missingWritten, html: out };
    const bytes = Buffer.byteLength(out);
    if (bytes >= SIZE_LIMIT) throw new Error(`Page is ${bytes} bytes; the limit is ${SIZE_LIMIT}`);
    ensureDir(paths(root).pages);
    const path = join(paths(root).pages, `${page}.html`);
    writePrivate(path, out);
    return { path, bytes, missingWritten, html: out };
  } finally {
    if (!stores) { c.a.close(); c.r.close(); }
  }
}
