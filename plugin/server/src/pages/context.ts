import { paths } from '../paths.js';
import { openAnalyzed, type AnalyzedStore } from '../store/analyzed.js';
import { openRecords, type RecordsStore } from '../store/records.js';
import { zoneOf } from '../profile.js';
import { daysBetween, localDay } from '../metrics/time.js';
import { newestDataDay } from '../metrics/newest.js';
import type { Activity } from '../types.js';
import { esc } from '../charts/svg.js';
import type { PageName } from './engine.js';

export interface Ctx {
  a: AnalyzedStore; r: RecordsStore; now: Date; zone: string;
  today: string;            // local day of now
  newest: string | null;    // newest day with any data
  stale: boolean;
  asOf: string;             // day every element is computed for: today, or the newest data day when stale
  acts: Activity[];         // not deleted
}

export function makeCtx(root: string, now: Date, stores?: { a: AnalyzedStore; r: RecordsStore }): Ctx {
  const p = paths(root);
  const a = stores?.a ?? openAnalyzed(p.analyzedDb), r = stores?.r ?? openRecords(p.recordsDb);
  const zone = zoneOf(r);
  const today = localDay(now.toISOString(), null, zone);
  const acts = a.activities({}).filter((x) => !x.deletedAt);
  const newest = newestDataDay(acts, a.wellness('0000-01-01', '9999-12-31'), zone);
  const stale = newest !== null && daysBetween(newest, today) > 28;
  return { a, r, now, zone, today, newest, stale, asOf: stale ? newest! : today, acts };
}

const WD = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
export const monthName = (m: number) => MON[m - 1]!;
/** 'Tue 1 Jan'. */
export const dayShort = (day: string) => `${WD[new Date(`${day}T00:00:00Z`).getUTCDay()]} ${dayLabel(day)}`;
export const dayLabel = (day: string) => `${Number(day.slice(8, 10))} ${monthName(Number(day.slice(5, 7)))}`;
/** '1 Jan 2030'. Athletes never see ISO dates. */
export const dayLong = (day: string) => `${dayLabel(day)} ${day.slice(0, 4)}`;
/** '1 session', '2 sessions'. */
export const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`;

/** 'Tue 1 Jan 14:05' in the athlete's zone. */
export function stamp(d: Date, zone: string): string {
  const parts = Object.fromEntries(new Intl.DateTimeFormat('en-GB', { timeZone: zone, day: 'numeric', month: 'numeric',
    hour: '2-digit', minute: '2-digit', hourCycle: 'h23', year: 'numeric' }).formatToParts(d).map((x) => [x.type, x.value]));
  const day = `${parts.year}-${String(parts.month).padStart(2, '0')}-${String(parts.day).padStart(2, '0')}`;
  const wd = WD[new Date(`${day}T00:00:00Z`).getUTCDay()];
  return `${wd} ${Number(parts.day)} ${monthName(Number(parts.month))} ${parts.hour}:${parts.minute}`;
}

export function isHttps(url: string): boolean {
  try { return new URL(url).protocol === 'https:'; } catch { return false; }
}

export function navHtml(c: Ctx, current: PageName, localBase?: string): string {
  const items: [PageName, string][] = [['dashboard', 'Today'], ['review', 'Last swim'], ['profile', 'Me']];
  return '<ul class="nav">' + items.map(([page, label]) => {
    const stored = c.r.pageAddress(page);
    const addr = localBase ? { url: localBase + page } : stored && isHttps(stored.url) ? stored : null;
    const cur = page === current ? ' aria-current="page"' : '';
    return `<li>${addr ? `<a href="${esc(addr.url)}"${cur}>${label}</a>` : `<span${cur}>${label}</span>`}</li>`;
  }).join('') + '</ul>';
}

export function headerDate(c: Ctx): string {
  const sync = c.a.meta('last_sync');
  const asOf = stamp(c.now, c.zone);
  if (!sync) return `As of ${asOf}`;
  const synced = new Date(sync);
  if (stamp(synced, c.zone) === asOf) return `As of ${asOf}`;
  return `As of ${asOf} · synced ${dayLabel(localDay(synced.toISOString(), null, c.zone))}`;
}

export function bannerHtml(c: Ctx): string {
  return c.stale ? `<p class="banner">Showing data up to ${esc(dayLong(c.newest!))}. Sync or load a new export.</p>` : '';
}

/** Goal cards: goals that are not over, the nearest first. At most three. */
export function goalHtml(c: Ctx): string {
  const open = c.r.goals().filter((g) => g.day === null || g.day >= c.today).slice(0, 3);
  if (open.length === 0) return '<article class="card stat empty"><h3>No goal yet</h3><p class="hint">Tell your coach your goal</p></article>';
  const card = (g: { title: string; day: string | null }) => {
    const n = g.day === null ? null : daysBetween(c.today, g.day);
    const big = n === null ? '' : n === 0 ? '<b class="gnum">Today</b>' : `<b class="gnum">${n}</b><span class="hint">${n === 1 ? 'day' : 'days'} to go</span>`;
    return `<article class="card stat goalcard"><h3>${esc(g.title)}</h3>${big}<p class="hint">${g.day === null ? 'No date yet' : esc(dayLong(g.day))}</p></article>`;
  };
  return open.length === 1 ? card(open[0]!) : `<div class="grid${open.length}">${open.map(card).join('')}</div>`;
}

export function fmtHM(h: number): string {
  let hh = Math.floor(h), mm = Math.round((h - hh) * 60);
  if (mm === 60) { hh++; mm = 0; }
  return `${hh} h ${String(mm).padStart(2, '0')}`;
}

/** A small stat tile. `noteHtml` is a fragment that server code builds: escaped text or a chip. */
export const tile = (label: string, big: string, noteHtml = '', extraHtml = '') =>
  `<article class="card tile"><span>${esc(label)}</span><b>${esc(big)}</b>${noteHtml ? `<span>${noteHtml}</span>` : ''}${extraHtml}</article>`;
