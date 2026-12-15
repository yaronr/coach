import type { RecordsStore } from '../store/records.js';
import { barChart } from '../charts/bars.js';
import { gauge } from '../charts/gauge.js';
import { stackChart } from '../charts/stack.js';
import { lineChart } from '../charts/lines.js';
import { chip, emptyChart, esc, type ChipKind } from '../charts/svg.js';
import { goalTarget, readiness, type Readiness } from '../metrics/readiness.js';
import { fmtPace, repGroups, repsOf } from '../metrics/reps.js';
import { loadSeries, loadTrend } from '../metrics/load.js';
import { normalRange, position, type Range } from '../metrics/range.js';
import { longestSwimByMonth, median, mostCommon, strokeStats, weeklySwimKm } from '../metrics/swim.js';
import { freestyleTrend, type FreestyleNumbers, type FreestyleTrend } from '../metrics/freestyle.js';
import { coldRecord } from '../metrics/cold.js';
import { BANDS } from '../metrics/openwater.js';
import { addDays, daysBetween, localDay } from '../metrics/time.js';
import { owRows } from '../openwater.js';
import { dayLabel, fmtHM, goalHtml, monthName, plural, tile as statTile, type Ctx } from './context.js';
import { paceAxis, spreadLabels, withFinding } from './review.js';

/** Step key, label of the done list, and the action that finishes the step. */
const SETUP: [string, string, string][] = [
  ['garmin_connected', 'Garmin connected', 'connect Garmin'], ['history_loaded', 'History loaded', 'load your history'],
  ['profile_confirmed', 'Profile confirmed', 'confirm your profile'],
  ['goal_set', 'Goal set', 'set a goal'],
];

/** The one place that builds the setup list; the status tool and the dashboard both call it. */
export function setupSteps(r: RecordsStore, garminConnected: boolean, historyLoaded: boolean): Record<string, boolean> {
  return {
    garmin_connected: garminConnected,
    history_loaded: historyLoaded,
    profile_confirmed: r.setting('profile_confirmed') === 'true',
    goal_set: r.goals().length > 0,
  };
}

export function setupState(c: Ctx): Record<string, boolean> {
  return setupSteps(c.r, c.r.setting('garmin_connected') === 'true', c.acts.length > 0);
}

export function setupHtml(c: Ctx): { list: string; next: string } {
  const st = setupState(c);
  const open = SETUP.find(([k]) => !st[k]);
  const rows = SETUP.map(([k, label]) => `<div><dt>${esc(label)}</dt><dd>${st[k] ? '<span class="chip ok">Done</span>' : '<span class="chip note">Open</span>'}</dd></div>`).join('');
  return {
    list: open ? `<details class="more"><summary>Setup</summary><article class="card info"><dl class="rows">${rows}</dl></article></details>` : '',
    next: open ? `<p class="btn">Next: ${esc(open[2])}</p>` : '',
  };
}

const round = (x: number, d = 0) => { const k = 10 ** d; return Math.round(x * k) / k; };

interface BodyOpts { label: string; unit: string; pick: 'restingHr' | 'hrvMs' | 'sleepH'; decimals: number; concern: 'below' | 'above'; needNights?: number }

function bodyGauge(c: Ctx, o: BodyOpts): string {
  const wk = c.a.wellness(addDays(c.asOf, -400), c.asOf);
  const series = wk.map((w) => ({ day: w.day, v: w[o.pick] }));
  const byDay = new Map(series.map((s) => [s.day, s.v]));
  const pts: (number | null)[] = [];
  for (let k = 27; k >= 0; k--) pts.push(byDay.get(addDays(c.asOf, -k)) ?? null);
  const nights7 = pts.slice(-7).filter((v) => v !== null).length;
  const enough = o.needNights === undefined || nights7 >= o.needNights;
  let cur: number | null = null;
  for (let k = 0; k < 3 && cur === null; k++) cur = byDay.get(addDays(c.asOf, -k)) ?? null;
  if (!enough) cur = null;
  const range: Range | null = enough ? normalRange(series, c.asOf) : null;
  const fmt = (x: number) => (o.decimals ? x.toFixed(o.decimals) : String(Math.round(x)));
  const base = { label: o.label, unit: o.unit, value: cur === null ? '–' : fmt(cur), spark: pts };
  if (cur === null || range === null) {
    const aria = cur === null ? `${o.label}: not enough data` : `${o.label} ${fmt(cur)} ${o.unit}, not enough data for a normal range`;
    return gauge({ ...base, min: 0, max: 1, v: null,       hint: 'Not enough data', aria });
  }
  const vals = pts.filter((v): v is number => v !== null);
  const lo0 = Math.min(range.lo, cur, ...vals), hi0 = Math.max(range.hi, cur, ...vals);
  const pad = (hi0 - lo0) * 0.15 || 1;
  const pos = position(cur, range);
  const words = { below: 'Low', within: 'Normal', above: 'High' } as const;
  let kind: ChipKind = 'ok';
  if (pos === 'below') kind = 'low';
  else if (pos === 'above') kind = o.concern === 'above' ? 'high' : 'up';
  const nm = `${fmt(range.lo)}–${fmt(range.hi)}`;
  return gauge({ ...base, min: lo0 - pad, max: hi0 + pad, v: cur, band: [range.lo, range.hi], status: { kind, text: words[pos] },
    hint: range.n < 28 ? `Normal ${nm} · ${plural(range.n, 'day')}` : `Normal ${nm}`,
    aria: `${o.label} ${fmt(cur)} ${o.unit}, ${pos === 'within' ? 'inside' : pos} your normal ${fmt(range.lo)} to ${fmt(range.hi)}` });
}

const niceMax = (v: number, step: number) => Math.max(step, Math.ceil((v * 1.1) / step) * step);
const weekLabels = (starts: string[], c: Ctx, partialLast: boolean) =>
  starts.map((w, i) => (i === starts.length - 1 ? (partialLast && !c.stale ? 'Now' : dayLabel(w)) : i % 4 === 0 ? dayLabel(w) : ''));

function volumeChart(c: Ctx): string {
  const weeks = weeklySwimKm(c.acts, c.asOf, c.zone, 12);
  if (!weeks.some((w) => w.km > 0)) return emptyChart('Weekly distance', 'No swims in 12 weeks', 'Load a Garmin export');
  const partial = weeks[weeks.length - 1]!.partial;
  const full = partial ? weeks.slice(0, -1) : weeks;
  const last = full[full.length - 1]!;
  const first = full.find((w) => w.km > 0);
  const diff = first && first.week !== last.week ? Math.round((last.km - first.km) * 10) / 10 : null;
  const nWeeks = first ? full.findIndex((w) => w === first) : 0;
  const yMax = niceMax(Math.max(...weeks.map((w) => w.km)), 10);
  const labels = weekLabels(weeks.map((w) => w.week), c, partial);
  return barChart({
    id: 'c-vol', title: 'Weekly distance', value: String(last.km), unit: 'km last week',
    chip: diff === null ? undefined : { kind: diff >= 0 ? 'up' : 'low', text: `${diff >= 0 ? '+' : '−'}${Math.abs(diff)} km in ${plural(full.length - 1 - nWeeks, 'week')}` },
    bars: weeks.map((w, i) => ({ label: labels[i]!, v: w.km, partial: partial && i === weeks.length - 1, tip: `Week of ${dayLabel(w.week)}: ${w.km} km` })),
    yMax, yTicks: [0, yMax / 2, yMax],
    legend: [{ cls: 'k-bar', text: 'Swum' }, ...(partial ? [{ cls: 'k-now', text: c.stale ? 'Week not complete' : 'This week so far' }] : [])],
    table: { head: ['Week', 'Swum km'], rows: weeks.map((w) => [dayLabel(w.week), w.km]) },
  });
}

function longestChart(c: Ctx): string {
  const months = longestSwimByMonth(c.acts, c.asOf, c.zone, 6);
  const have = months.map((m, i) => ({ ...m, i })).filter((m) => m.hours !== null);
  if (have.length === 0) return emptyChart('Longest swim', 'No swims in 6 months', 'Load a Garmin export');
  const lastM = have[have.length - 1]!, firstM = have[0]!;
  const yMax = Math.max(2, Math.ceil((Math.max(...have.map((m) => m.hours!)) * 1.1) / 2) * 2);
  const label = (m: string) => monthName(Number(m.slice(5, 7)));
  const diff = have.length >= 2 ? Math.round((lastM.hours! - firstM.hours!) * 100) / 100 : null;
  return lineChart({
    id: 'c-long', title: 'Longest swim', value: fmtHM(lastM.hours!), unit: `in ${label(lastM.month)}`,
    chip: diff === null ? undefined : { kind: diff >= 0 ? 'up' : 'low', text: `${diff >= 0 ? '+' : '−'}${fmtHM(Math.abs(diff))} in ${plural(lastM.i - firstM.i, 'month')}` },
    pts: months.map((m) => m.hours), tips: months.map((m) => `${label(m.month)}: ${m.hours ?? 'no swim'} h`),
    xLabels: months.map((m) => label(m.month)), yMin: 0, yMax, yTicks: [0, yMax / 2, yMax], tickFmt: (t) => `${t} h`,
    legend: [{ cls: 'k-line', text: 'Longest swim each month' }],
    table: { head: ['Month', 'Hours'], rows: months.map((m) => [label(m.month), m.hours ?? '–']) },
  });
}

function loadChart(c: Ctx): string {
  const trend = loadTrend(c.acts, c.asOf, c.zone);
  if (!trend) return emptyChart('Training load', 'Needs 4 weeks of swims with heart rate', 'Load a Garmin export');
  const series = loadSeries(c.acts, c.asOf, c.zone, 84);
  const picks = Array.from({ length: 12 }, (_, i) => series[series.length - 1 - 7 * (11 - i)]!);
  const pts = picks.map((p) => (p.avg4w === null ? null : p.last7));
  const vals = pts.filter((v): v is number => v !== null);
  // Coach judgement: usual range = the 4-week average, plus and minus 10 percent.
  const band: [number, number] = [trend.avg4w * 0.9, trend.avg4w * 1.1];
  const yMin = Math.max(0, Math.floor((Math.min(...vals, band[0]) * 0.85) / 100) * 100);
  const yMax = Math.max(yMin + 100, Math.ceil((Math.max(...vals, band[1]) * 1.1) / 100) * 100);
  const kind: ChipKind = trend.pct > 15 ? 'high' : trend.pct < -15 ? 'low' : 'ok';
  const labels = weekLabels(picks.map((p) => p.day), c, false);
  return lineChart({
    id: 'c-load', title: 'Training load', value: `${trend.pct > 0 ? '+' : trend.pct < 0 ? '−' : ''}${Math.abs(trend.pct)}%`,
    unit: trend.pct >= 0 ? 'above your usual' : 'below your usual',
    chip: { kind, text: kind === 'ok' ? 'Normal' : kind === 'high' ? 'High' : 'Low' },
    pts, tips: picks.map((p, i) => `${dayLabel(p.day)}: ${pts[i] ?? 'no data'}`), xLabels: labels,
    yMin, yMax, yTicks: [yMin, (yMin + yMax) / 2, yMax], band,
    legend: [{ cls: 'k-line', text: 'Your last 7 days' }, { cls: 'k-band', text: 'Your usual range' }],
    table: { head: ['Week to', 'Load'], rows: picks.map((p, i) => [dayLabel(p.day), pts[i] ?? '–']) },
  }).replace('</p><details', `${trend.excluded > 0 ? `<span class="key">${plural(trend.excluded, 'session')} without heart rate not counted</span>` : ''}</p><details`);
}

/** Coach judgement: the cold water card shows when the last 26 weeks hold at least this many counted swims with a known water temperature. */
export const MIN_COLD_SWIMS = 3;
/** One hue: the colder the band, the darker the blue. Unknown is grey. The card brings its own style, so the other pages stay as they are. */
const COLD_CSS = '<style>.cb0{fill:#0B3C5D}.cb1{fill:#2C6E98}.cb2{fill:#6FA3C4}.cb3{fill:#B5D0E2}.cbu{fill:#9AA7AF}' +
  '.k-cb0{background:#0B3C5D}.k-cb1{background:#2C6E98}.k-cb2{background:#6FA3C4}.k-cb3{background:#B5D0E2}.k-cbu{background:#9AA7AF}' +
  '@media (prefers-color-scheme:dark){.cb0{fill:#1F5F8C}.cb1{fill:#3D87B5}.cb2{fill:#74AFD3}.cb3{fill:#B0D3E8}.cbu{fill:#6B7C87}' +
  '.k-cb0{background:#1F5F8C}.k-cb1{background:#3D87B5}.k-cb2{background:#74AFD3}.k-cb3{background:#B0D3E8}.k-cbu{background:#6B7C87}}</style>';
const COLD_CLS: Record<string, string> = { ...Object.fromEntries(BANDS.map((b, i) => [b.band, `cb${i}`])), unknown: 'cbu' };

function coldCard(c: Ctx): string {
  const rows = owRows(c.a, c.r), target = c.r.setting('cold_target_c');
  const rec = coldRecord(rows, c.asOf, target === null || Number.isNaN(Number(target)) ? null : Number(target));
  const from = rec.weeks[0]!.start;
  if (rows.filter((x) => x.counted && x.waterTempC !== null && x.day >= from).length < MIN_COLD_SWIMS) return '';
  const names = [...BANDS.map((b) => b.band), 'unknown'];
  const total = (w: (typeof rec.weeks)[number]) => names.reduce((s, n) => s + (w.hours[n] ?? 0), 0);
  const yMax = niceMax(Math.max(...rec.weeks.map(total)), 2);
  // A label on every 4th week, counted from the newest week, so that the last two labels do not touch.
  const labels = rec.weeks.map((w, i) => ((rec.weeks.length - 1 - i) % 4 === 0 ? dayLabel(w.start) : ''));
  const chart = stackChart({
    id: 'c-cold', title: 'Hours in open water by water temperature', value: String(round(rec.weeks.reduce((s, w) => s + total(w), 0), 1)), unit: 'hours in 26 weeks',
    bars: rec.weeks.map((w, i) => ({ label: labels[i]!, segs: [...names].map((n) => ({ cls: COLD_CLS[n]!, v: w.hours[n] ?? 0,
      tip: `Week of ${dayLabel(w.start)}, ${n === 'unknown' ? 'unknown temperature' : `${n} °C`}: ${round(w.hours[n] ?? 0, 1)} h` })) })),
    yMax, yTicks: [0, yMax / 2, yMax], tickFmt: (t) => `${round(t, 1)} h`,
    legend: names.map((n) => ({ cls: COLD_CLS[n]!.replace('cb', 'k-cb'), text: n === 'unknown' ? 'Unknown' : `${n} °C` })),
    table: { head: ['Week', ...names.map((n) => (n === 'unknown' ? 'Unknown h' : `${n} °C h`))], rows: rec.weeks.map((w) => [dayLabel(w.start), ...names.map((n) => round(w.hours[n] ?? 0, 1))]) },
  });
  const coldest = rec.bands.find((b) => b.band !== 'unknown');
  const tiles: string[] = [];
  if (coldest) tiles.push(statTile(`${coldest.band} °C`, `Last swim ${plural(coldest.daysSince, 'day')} ago`, esc(`longest ${fmtHM(coldest.longestS / 3600)}`)));
  if (rec.target) tiles.push(statTile(`At or below ${rec.target.atOrBelowC} °C`, `${plural(rec.target.swims90, 'swim')} in 90 days`));
  return COLD_CSS + '<h2>Cold water</h2><div class="grid2">' + chart + (tiles.length ? `<div class="tiles" style="align-self:start">${tiles.join('')}</div>` : '') + '</div>' +
    '<p class="hint">A record of logged swims, not a measure of acclimation.</p>';
}

const poolName = (m: number) => (Math.abs(m - 22.86) < 0.1 ? '25 yd' : `${round(m, 2)} m`);

/** Four charts of the same freestyle lengths, so the athlete reads SWOLF together with its parts and the pace. */
function freestyleSection(c: Ctx, t: FreestyleTrend | null): string {
  if (!t) return '';
  const pool = poolName(t.poolLengthM), labels = weekLabels(t.weeks.map((w) => w.week), c, true);
  const lastI = t.weeks.reduce((m, w, i) => (w.n ? i : m), 0), lastW = t.weeks[lastI]!;
  const unit = lastW.partial && !c.stale ? 'this week' : `week of ${dayLabel(lastW.week)}`;
  const card = (id: string, title: string, what: string, pick: (n: FreestyleNumbers) => number, fmt: (v: number) => string, pace = false) => {
    const vals = t.weeks.map((w) => (w.n ? pick(w.n) : null)), have = vals.filter((v): v is number => v !== null);
    const yMin = Math.max(0, Math.floor(Math.min(...have)) - 1);
    let yMax = Math.ceil(Math.max(...have)) + 1;
    if ((yMax - yMin) % 2) yMax++;
    const ax = pace ? paceAxis(have) : { yMin, yMax, yTicks: [yMin, (yMin + yMax) / 2, yMax], tickFmt: String };
    const { first, last } = t;
    const finding = first && last ? `First 4 weeks ${fmt(pick(first))}, last 4 weeks ${fmt(pick(last))}.` +
      (id === 'c-fr-swolf' ? ` Pace ${fmtPace(first.pace100S)}, then ${fmtPace(last.pace100S)}.` : '') : '';
    return withFinding(lineChart({
      id, title, value: fmt(vals[lastI]!), unit,
      pts: pace ? vals.map((v) => (v === null ? null : -v)) : vals,
      tips: t.weeks.map((w, i) => `Week of ${dayLabel(w.week)}: ${vals[i] === null ? 'not enough lengths' : `${fmt(vals[i]!)}, ${plural(w.lengths, 'length')}`}`),
      xLabels: labels, yMin: ax.yMin, yMax: ax.yMax, yTicks: ax.yTicks, tickFmt: ax.tickFmt,
      legend: [{ cls: 'k-line', text: what }],
      table: { head: ['Week', title, 'Lengths'], rows: t.weeks.map((w, i) => [dayLabel(w.week), vals[i] === null ? '–' : fmt(vals[i]!), w.lengths]) },
    }), finding);
  };
  const one = (v: number) => String(round(v, 1));
  return `<h2>Freestyle in the ${esc(pool)} pool</h2><div class="grid2">` +
    card('c-fr-swolf', 'SWOLF', 'Seconds plus strokes for one length', (n) => n.swolf, one) +
    card('c-fr-rate', 'Stroke rate', 'Strokes per minute, watch arm', (n) => n.strokeRate, one) +
    card('c-fr-spl', 'Strokes per length', 'Strokes for one length, watch arm', (n) => n.strokesPerLength, one) +
    card('c-fr-pace', 'Freestyle pace', 'Per 100 m, without rest', (n) => n.pace100S, fmtPace, true) + '</div>' +
    '<p class="hint">Freestyle only. Other strokes, drills and other pool lengths do not count.' +
    (t.leftOut > 0 ? ` ${plural(t.leftOut, 'odd length')} left out.` : '') +
    ' At the same pace, a lower SWOLF is better. A drill without the drill mode of the watch can still count.</p>';
}

function tiles(c: Ctx, fr: FreestyleTrend | null): string {
  const months = longestSwimByMonth(c.acts, c.asOf, c.zone, 6);
  const best = months.reduce<number | null>((m, x) => (x.hours !== null && (m === null || x.hours > m) ? x.hours : m), null);
  const pool = c.acts.filter((x) => x.sport === 'swim_pool' && x.startUtc >= addDays(c.asOf, -60));
  const st = strokeStats(c.acts, c.a.lengths(pool.map((x) => x.id)), c.asOf, c.zone);
  const bb = c.a.wellness(addDays(c.asOf, -2), c.asOf).map((w) => w.bodyBattery).filter((v): v is number => v !== null).pop();
  const t = (label: string, big: string, note: string) => `<article class="card tile"><span>${esc(label)}</span><b>${esc(big)}</b><span>${esc(note)}</span></article>`;
  const charted = fr !== null && (st === null || st.stroke === 'freestyle');
  return '<div class="tiles">' + [
    t('Longest swim, 6 months', best === null ? '–' : fmtHM(best), best === null ? 'No swims' : ''),
    ...(charted ? [] : [
    st ? t('Stroke rate', `${round(st.strokeRate)} /min`, `${st.stroke}, ${plural(st.lengths, 'length')}`) : t('Stroke rate', '–', 'Not enough data'),
    st ? t(`Strokes per ${poolName(st.poolLengthM)}`, String(round(st.strokesPerLength, 1)), `${st.stroke}, ${plural(st.lengths, 'length')}`) : t('Strokes per length', '–', 'Not enough data')]),
    t('Pace at steady heart rate', '–', 'Not available yet'),
    bb === undefined ? t('Body Battery', '–', 'Needs the Garmin API') : t('Body Battery', String(Math.round(bb)), "Garmin's estimate"),
  ].join('') + '</div>';
}

/** Coach judgement: the pace chart looks at the swims of the last 8 weeks. */
const PACE_WINDOW_DAYS = 56;
/** Coach judgement: a pace change of up to 2 s per 100 m between the first and last set is "near". */
const PACE_NEAR_S = 2;

const nearestTarget = (c: Ctx) => {
  for (const g of c.r.goals().filter((x) => x.day === null || x.day >= c.today)) {
    const target = goalTarget(g);
    if (target) return { title: g.title, target };
  }
  return null;
};

const paceChip = (r: Readiness) => r.paceStatus === 'no_data' ? '<span>Not enough data</span>'
  : r.paceStatus === 'steady' ? chip('ok', 'Steady') : r.paceStatus === 'fading' ? chip('note', 'Fading') : chip('up', 'Faster at the end');
const distChip = (r: Readiness) => r.distanceStatus === 'no_data' ? '<span>Not enough data</span>'
  : r.distanceStatus === 'proven' ? chip('ok', 'Proven') : r.distanceStatus === 'half' ? chip('note', 'Half proven') : chip('low', 'Not proven');
const km = (m: number) => String(round(m / 1000, 1));

function readinessCard(c: Ctx, text: Record<string, string>): string {
  const g = nearestTarget(c);
  if (!g) return '';
  const r = readiness(g.target, c.acts, (ids) => c.a.lengths(ids), c.asOf, c.zone);
  const rep = g.target.reps !== null;
  const tiles: string[] = [];
  if (rep) {
    tiles.push(statTile('Pace per 100 m', r.best ? fmtPace(r.best.avgPace100S) : '–', paceChip(r)));
    tiles.push(statTile('Rest', r.best?.restS == null ? '–' : `${Math.round(r.best.restS)} s`));
    tiles.push(statTile('Most in one swim', r.best ? `${r.best.reps} of ${g.target.reps}` : '–'));
  }
  const bar = r.distanceShare === null ? '' : `<svg class="prog" viewBox="0 0 100 6" role="img" aria-label="Longest swim: ${Math.round(r.distanceShare * 100)}% of the goal distance"><rect class="pt" width="100" height="6" rx="3"/><rect class="pf" width="${round(r.distanceShare * 100, 1)}" height="6" rx="3"/></svg>`;
  tiles.push(statTile('Longest swim', r.longestM === null ? '–' : `${km(r.longestM)} km of ${km(g.target.totalM)} km`, distChip(r), bar));
  if (!rep) {
    const wk = weeklySwimKm(c.acts, c.asOf, c.zone, 12).filter((w) => !w.partial).pop();
    tiles.push(statTile('Swum last week', wk ? `${wk.km} km` : '–'));
  }
  const bySend = r.projectedBy === 'sendoffs';
  const proj = r.projectedS === null ? '' : `<p class="hint">${bySend ? `${esc(fmtHM(r.projectedS / 3600))} on your send-offs` : `About ${esc(fmtHM(r.projectedS / 3600))} at this pace and rest`}</p>`;
  const sends = r.sendoffs.length === 0 ? '' : `<p class="hint">Send-offs: ${r.sendoffs.map((o) => {
    const t = fmtPace(o.sendoffS);
    return o.status === 'makes' ? chip('ok', `${t} Makes`) : o.status === 'tight' ? chip('note', `${t} Tight`) : o.status === 'misses' ? chip('low', `${t} Misses`) : o.status === 'untested' ? chip('note', `${t} Not tried yet`) : `<span>${t}</span>`;
  }).join(' ')}</p>`;
  return `<article class="card readiness"><h3>${esc(g.title)}</h3><div class="tiles">${tiles.join('')}</div>${proj}${sends}` +
    `<p class="next">Next: ${esc(text.readiness_next ?? '')}</p></article>`;
}

/** Without a rep goal: the rep distance the athlete swims most in the last 8 weeks. */
function commonRepM(c: Ctx): number | null {
  const pools = c.acts.filter((a) => a.sport === 'swim_pool' && a.poolLengthM && daysBetween(localDay(a.startUtc, a.utcOffsetMin, c.zone), c.asOf) <= PACE_WINDOW_DAYS);
  if (pools.length === 0) return null;
  const all = c.a.lengths(pools.map((a) => a.id));
  return mostCommon(pools.flatMap((a) => repGroups(repsOf(a, all)).map((s) => s.distanceM)));
}

function paceChart(c: Ctx): string {
  const title = 'Pace per 100 m', g = nearestTarget(c);
  const repM = g?.target.repM ?? commonRepM(c);
  const none = emptyChart(title, 'Needs two rep sets');
  if (repM === null) return none;
  const target = g?.target.reps != null ? g.target : { reps: 2, repM, totalM: 0, sendoffs: [] };
  const sets = readiness(target, c.acts, (ids) => c.a.lengths(ids), c.asOf, c.zone).sets;
  if (sets.length < 2) return none;
  const ax = paceAxis(sets.map((s) => s.avgPace100S)), last = sets[sets.length - 1]!, first = sets[0]!;
  const near = fmtPace(median(sets.map((s) => s.avgPace100S))!), diff = last.avgPace100S - first.avgPace100S;
  const finding = Math.abs(diff) <= PACE_NEAR_S ? `Your pace on ${repM} m reps stays near ${near}.`
    : `Your pace on ${repM} m reps got ${diff < 0 ? 'faster' : 'slower'}: ${fmtPace(first.avgPace100S)} to ${fmtPace(last.avgPace100S)}.`;
  return withFinding(lineChart({
    id: 'c-pace', title, value: fmtPace(last.avgPace100S), unit: 'last set',
    pts: ax.pts, tips: sets.map((s) => `${dayLabel(s.day)}: ${fmtPace(s.avgPace100S)}`), xLabels: spreadLabels(sets.length, (i) => dayLabel(sets[i]!.day)),
    yMin: ax.yMin, yMax: ax.yMax, yTicks: ax.yTicks, tickFmt: ax.tickFmt,
    legend: [{ cls: 'k-line', text: `Average of each ${repM} m set` }],
    table: { head: ['Day', 'Reps', 'Pace per 100 m'], rows: sets.map((s) => [dayLabel(s.day), s.reps, fmtPace(s.avgPace100S)]) },
  }), finding);
}

export function buildDashboard(c: Ctx, written: Record<string, string> = {}): { html: Record<string, string>; text: Record<string, string> } {
  const setup = setupHtml(c);
  const text = { body_title: c.stale ? `Body on ${dayLabel(c.asOf)}` : 'Body today' };
  const fr = freestyleTrend(c.acts, (ids) => c.a.lengths(ids), c.asOf, c.zone);
  const html = {
    setup: setup.list, next_action: setup.next,
    body: '<div class="grid3">' +
      bodyGauge(c, { label: 'HRV', unit: 'ms', pick: 'hrvMs', decimals: 0, concern: 'below' }) +
      bodyGauge(c, { label: 'Resting HR', unit: 'bpm', pick: 'restingHr', decimals: 0, concern: 'above' }) +
      bodyGauge(c, { label: 'Sleep', unit: 'hours', pick: 'sleepH', decimals: 1, concern: 'below', needNights: 5 }) + '</div>',
    goal: goalHtml(c), readiness: readinessCard(c, written),
    charts: '<div class="grid2">' + volumeChart(c) + longestChart(c) + loadChart(c) +
      paceChart(c) + '</div>' + freestyleSection(c, fr) + coldCard(c),
    tiles: tiles(c, fr),
  };
  return { html, text };
}
