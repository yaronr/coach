import { esc } from '../charts/svg.js';
import { weeklySwimKm } from '../metrics/swim.js';
import { profileSummary } from '../profile.js';
import { dayLong, fmtHM, goalHtml, plural, type Ctx } from './context.js';
import type { Sport } from '../types.js';

const SPORT: Record<Sport, string> = { swim_pool: 'Pool swim', swim_open: 'Open water', run: 'Run', ride: 'Ride', strength: 'Strength', other: 'Other' };
const row = (dt: string, dd: string, small?: string) =>
  `<div><dt>${esc(dt)}</dt><dd>${dd}${small ? `<small>${esc(small)}</small>` : ''}</dd></div>`;
const card = (title: string, rows: string) => `<article class="card info"><h3>${esc(title)}</h3><dl class="rows">${rows}</dl></article>`;
const round = (x: number, d = 0) => { const k = 10 ** d; return Math.round(x * k) / k; };

export function buildProfile(c: Ctx): { html: Record<string, string>; text: Record<string, string> } {
  // profileSummary computes as of the newest data day when the data is stale, the same as the page.
  const p = profileSummary(c.a, c.r, c.now);
  const na = '<small>Not enough data</small>';
  const rng = (r: { lo: number; hi: number; n: number } | null, unit: string, d = 0) =>
    r ? `${r.lo.toFixed(d)}–${r.hi.toFixed(d)} <small>${unit} · ${r.n} of 28 days</small>` : na;
  const weeks = weeklySwimKm(c.acts, c.asOf, c.zone, 9).filter((w) => !w.partial).slice(-8);
  const usual = weeks.some((w) => w.km > 0) ? `${round(weeks.reduce((s, w) => s + w.km, 0) / weeks.length, 1)} <small>km swum · 8 weeks</small>` : na;
  const normal = card('Your normal',
    `<div><dt>Resting HR</dt><dd>${rng(p.wellness.restingHr, 'bpm')}</dd></div>` +
    `<div><dt>HRV</dt><dd>${rng(p.wellness.hrvMs, 'ms')}</dd></div>` +
    `<div><dt>Sleep</dt><dd>${rng(p.wellness.sleepH, 'hours', 1)}</dd></div>` +
    `<div><dt>Usual week</dt><dd>${usual}</dd></div>`);
  const sports = card('Last year',
    (p.sportsMix.length ? p.sportsMix.map((s) => row(SPORT[s.sport], `${s.hours} h`, plural(s.sessions, 'session'))).join('') : row('Sessions', '–', 'None')) +
    (p.swim ? row('Longest swim', p.swim.longestHours === null ? '–' : fmtHM(p.swim.longestHours)) + row('In a pool', `${Math.round(p.swim.poolShare * 100)}%`, 'of swims') : ''));
  const cov = (m: string) => p.coverage.find((x) => x.metric === m)!;
  const sw = cov('swims'), wd = cov('wellness_days');
  const span = (x: { first: string | null; last: string | null }) => (x.first && x.last ? `${dayLong(x.first)} to ${dayLong(x.last)}` : undefined);
  const data = card('Data behind this',
    row('Swims', String(sw.n), span(sw)) +
    row('Wellness days', wd.n.toLocaleString('en-US'), span(wd)) +
    `<div><dt>Profile confirmed</dt><dd>${p.confirmed ? '<span class="chip ok">Yes</span>' : '<span class="chip note">Not yet</span>'}</dd></div>`);
  const health = c.r.notes('health').slice(-5);
  const watch = health.length ? `<h2>Watch</h2><div class="grid2">${card('Care points', health.map((n) => row(n.day, esc(n.text))).join(''))}</div>` : '';
  const st = p.stroke;
  const tile = (l: string, b: string) => `<article class="card tile"><span>${esc(l)}</span><b>${esc(b)}</b></article>`;
  const tiles = '<div class="tiles">' + (st ? tile('Stroke rate', `${round(st.strokeRate)} /min`) + tile('Strokes per length', String(round(st.strokesPerLength, 1)))
    : tile('Stroke rate', '–') + tile('Strokes per length', '–')) + '</div>';
  const html = {
    goal: goalHtml(c),
    normal_sports: `<div class="grid2">${normal}${sports}</div>`,
    watch,
    data: `<div class="grid2">${data}</div>`,
    tiles,
  };
  return { html, text: {} };
}
