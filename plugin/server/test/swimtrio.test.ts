import { expect, test } from 'vitest';
import { paceAxis } from '../src/pages/review.js';
import { niceAxis, perWeek, smoothPath, techniqueChart, trioChart } from '../src/charts/swimtrio.js';
import { freestyleTrend } from '../src/metrics/freestyle.js';
import { fadeOf, fastestStretch, longestStretch, rolling, swimTrio } from '../src/metrics/swimtrio.js';
import { CALC_VERSION, type Activity, type Length } from '../src/types.js';

const TODAY = '2027-04-14', ZONE = 'UTC';
let seq = 0;
/** A 25 m pool swim: reps of `per` lengths at lenS seconds, a 20 s rest between reps. */
function swim(day: string, reps: number, lenS: number, o: Partial<Activity> = {}, per = 4): { a: Activity; ls: Length[] } {
  const id = `t${seq++}`;
  const ls: Length[] = [];
  let idx = 0;
  for (let k = 0; k < reps; k++) {
    for (let j = 0; j < per; j++) ls.push({ activityId: id, idx: idx++, timerS: lenS, strokes: 16, stroke: 'freestyle', cadence: 30, active: true });
    if (k < reps - 1) ls.push({ activityId: id, idx: idx++, timerS: 20, strokes: null, stroke: null, cadence: null, active: false });
  }
  const a: Activity = { id, source: 'garmin_export', startUtc: `${day}T08:00:00.000Z`, utcOffsetMin: 0, sport: 'swim_pool', rawSport: 'swim_pool', deviceKey: 't',
    timerS: 3000, elapsedS: 3000, distanceM: reps * 100, poolLengthM: 25, avgHr: 120, hrCoverage: 1, load: 50, rawPath: 'x', calcVersion: CALC_VERSION, deletedAt: null, ...o };
  return { a, ls };
}
const trio = (...s: { a: Activity; ls: Length[] }[]) =>
  swimTrio(s.map((x) => x.a), (ids) => s.filter((x) => ids.includes(x.a.id)).flatMap((x) => x.ls), TODAY, ZONE);
const len = (timerS: number, active = true): Length => ({ activityId: 'x', idx: 0, timerS, strokes: active ? 16 : null, stroke: active ? 'freestyle' : null, cadence: null, active });

test('rolling: the mean of the last 28 days, null with fewer than 3 points', () => {
  const r = rolling([{ day: '2027-01-01', v: 10 }, { day: '2027-01-02', v: 20 }, { day: '2027-01-03', v: 30 }, { day: '2027-02-15', v: 40 }]);
  expect(r).toEqual([null, null, 20, null]);
});
test('fastestStretch: a rest or an unclean length breaks the stretch', () => {
  const clean = (l: Length) => l.active && l.stroke === 'freestyle';
  expect(fastestStretch([len(20), len(20), len(0, false), len(20), len(20)], clean, 4)).toBeNull();
  expect(fastestStretch([len(25), len(20), len(20), len(20), len(20)], clean, 4)).toBe(80);
  expect(fastestStretch([len(20), len(20), { ...len(20), stroke: 'drill' }, len(20)], clean, 3)).toBeNull();
});
test('niceAxis: at least 2 steps of span, never more than max ticks', () => {
  expect(niceAxis(90, 90, [2, 5])).toEqual({ lo: 88, hi: 92, ticks: [88, 90, 92] });
  expect(niceAxis(80, 100, [2, 5]).ticks).toEqual([80, 85, 90, 95, 100]);
  expect(niceAxis(0, 13, [2, 5], 8, true).ticks).toEqual([0, 2, 4, 6, 8, 10, 12, 14]);
});
test('swimTrio: gold is a new best 400 m, never the first; HR needs 80% coverage', () => {
  const t = trio(
    swim('2027-03-01', 2, 24, {}, 16), swim('2027-03-03', 2, 23, {}, 16), swim('2027-03-05', 2, 25, {}, 16),
    swim('2027-03-08', 2, 22, { hrCoverage: 0.5 }, 16), swim('2027-03-10', 4, 21),
  )!;
  expect(t.swims.map((w) => w.best400S)).toEqual([96, 92, 100, 88, null]);
  expect(t.swims.map((w) => w.gold)).toEqual([false, true, false, true, false]);
  expect(t.swims.map((w) => w.hr)).toEqual([120, 120, 120, null, 120]);
  expect(t.swims.map((w) => w.paceAvg === null)).toEqual([true, true, false, false, false]);
});
test('swimTrio: two swims on one day make one point; short swims and open water do not count', () => {
  const t = trio(swim('2027-03-01', 3, 24), swim('2027-03-01', 3, 24), swim('2027-03-02', 1, 24), swim('2027-03-03', 6, 24, { sport: 'swim_open', poolLengthM: null }))!;
  expect(t.swims).toHaveLength(1);
  expect(t.swims[0]).toMatchObject({ day: '2027-03-01', swims: 2, pace100S: 96 });
  expect(trio()).toBeNull();
});
test('trioChart: no NaN, every other date label hidden on small screens', () => {
  const s = Array.from({ length: 20 }, (_, i) => swim(`2027-0${i < 10 ? 2 : 3}-${String((i % 10) * 2 + 1).padStart(2, '0')}`, 6, 22 + (i % 3)));
  const html = trioChart(trio(...s)!, '25 m');
  expect(html).not.toMatch(/NaN|undefined|Infinity/);
  expect(html).toContain('class="t o"');
  expect(html.match(/<h3/g)).toHaveLength(3);
});
test('swimTrio: swims in the 4 weeks before the window seed the trends and the gold rule, but get no dot', () => {
  // The window starts on Monday 2027-01-25 (12 weeks up to the week of 2027-04-14).
  const t = trio(
    swim('2027-01-10', 2, 20, {}, 16), swim('2027-01-15', 2, 22, {}, 16), swim('2027-01-20', 2, 22, {}, 16),
    swim('2026-11-01', 2, 15, {}, 16),
    swim('2027-01-26', 2, 21, {}, 16), swim('2027-01-28', 2, 19, {}, 16),
  )!;
  expect(t.from).toBe('2027-01-25');
  expect(t.swims.map((w) => w.day)).toEqual(['2027-01-26', '2027-01-28']);
  expect(t.swims.map((w) => w.gold)).toEqual([false, true]);
  expect(t.swims[0]!.paceAvg).not.toBeNull();
});

/** One stretch of `n` lengths without a stop; the length times come from `t(j)`, with small stroke and cadence noise. */
function stretch(day: string, n: number, t: (j: number) => number): { a: Activity; ls: Length[] } {
  const x = swim(day, 1, 20, {}, n);
  x.ls = x.ls.map((l, j) => ({ ...l, timerS: t(j), strokes: 16 + (j % 2), cadence: 30 + (j % 3) - 1 }));
  return x;
}
test('fadeOf: last quarter minus first quarter per 100 m; null under 400 m or with quarters under 2 lengths', () => {
  const times = [...Array(4).fill(20), ...Array(8).fill(21), ...Array(4).fill(22)];
  expect(fadeOf(times, 25)).toBeCloseTo(8);
  expect(fadeOf(times.slice(0, 15), 25)).toBeNull(); // 375 m
  expect(fadeOf(Array(7).fill(60), 100)).toBeNull(); // 700 m, but a quarter is 1 length
  expect(fadeOf([...Array(8).fill(40), ...Array(8).fill(38)], 50)).toBeCloseTo(-4);
});
test('longestStretch: the longest run of clean lengths without a rest', () => {
  const clean = (l: Length) => l.active && l.stroke === 'freestyle';
  expect(longestStretch([len(20), len(21), len(0, false), len(22), len(23), len(24)], clean)).toEqual([22, 23, 24]);
  expect(longestStretch([len(0, false)], clean)).toEqual([]);
});
test('niceAxis: a span below zero keeps zero and signed ticks', () => {
  const ax = niceAxis(-3, 0, [1, 2, 5, 10], 4);
  expect(ax.ticks).toContain(0);
  expect(ax.lo).toBeLessThanOrEqual(-3);
  expect(ax.ticks.length).toBeLessThanOrEqual(4);
});
test('swimTrio: best 100 m and the weekly median fade', () => {
  const t = trio(
    stretch('2027-03-01', 16, (j) => (j < 4 ? 20 : j >= 12 ? 22 : 21)), // fade +8
    stretch('2027-03-03', 16, (j) => (j < 4 ? 21 : j >= 12 ? 21.5 : 21)), // fade +2
    stretch('2027-03-04', 16, (j) => (j === 5 ? 18 : 21)),
    swim('2027-03-09', 4, 24),
  )!;
  expect(t.swims.map((w) => w.best100S)).toEqual([80, 84, 81, 96]);
  const w = t.weeks.find((x) => x.week === '2027-03-01')!;
  expect(w.fadeN).toBe(3);
  expect(w.fadeS).toBeCloseTo(2); // median of 8, 2 and 0
  expect(t.weeks.find((x) => x.week === '2027-03-08')!).toMatchObject({ fadeS: null, fadeN: 0 });
});
test('swimTrio: the weekly km bars count pool swims only', () => {
  const sea = swim('2027-03-02', 0, 20, { sport: 'swim_open', rawSport: 'open_water', poolLengthM: null, distanceM: 5000 });
  const t = trio(swim('2027-03-01', 16, 20), swim('2027-03-03', 16, 21), swim('2027-03-04', 16, 21), sea)!;
  expect(t.weeks.find((x) => x.week === '2027-03-01')!.km).toBe(4.8);
  expect(trioChart(t, '25 m')).toContain('Weekly pool distance');
});
test('techniqueChart: three panels, signed fade ticks, a zero line, and an empty state without long swims', () => {
  const s = Array.from({ length: 12 }, (_, i) => stretch(`2027-0${i < 6 ? 2 : 3}-${String((i % 6) * 4 + 1).padStart(2, '0')}`, 16, (j) => 21 + (i % 3) * 0.2 + (j >= 12 ? 0.5 : 0)));
  const acts = s.map((x) => x.a), lengthsOf = (ids: string[]) => s.filter((x) => ids.includes(x.a.id)).flatMap((x) => x.ls);
  const fr = freestyleTrend(acts, lengthsOf, TODAY, ZONE)!;
  const t = trio(...s)!;
  const html = techniqueChart(fr, t.weeks, fr.weeks[0]!.week, 7 * fr.weeks.length);
  expect(html).not.toMatch(/NaN|undefined|Infinity/);
  expect(html.match(/<h3/g)).toHaveLength(3);
  expect(html).toContain('class="z"');
  expect(html).toMatch(/>\+\d/);
  expect(html).toContain('watch arm');
  const none = techniqueChart(fr, [], fr.weeks[0]!.week, 7 * fr.weeks.length);
  expect(none).toContain('No 400 m of freestyle without a stop yet');
  expect(none).not.toMatch(/NaN|undefined|Infinity/);
  expect(techniqueChart(fr, null, fr.weeks[0]!.week, 7 * fr.weeks.length)).toContain('Fade shows for the main pool only');
});
test('perWeek keeps the first point, the last point and the last point of each week', () => {
  const d = ['2027-03-01', '2027-03-02', '2027-03-04', '2027-03-09', '2027-03-10', '2027-03-15'].map((day) => ({ day }));
  expect(perWeek(d).map((p) => p.day)).toEqual(['2027-03-01', '2027-03-04', '2027-03-10', '2027-03-15']);
});
test('smoothPath never goes past the two ends of a step', () => {
  const nums = smoothPath([[0, 10], [10, 10], [20, 50], [30, 50]]).replace(/[MC]/g, ' ').trim().split(/\s+/).map(Number);
  const yv = nums.filter((_, i) => i % 2 === 1);
  expect(Math.min(...yv)).toBeGreaterThanOrEqual(10);
  expect(Math.max(...yv)).toBeLessThanOrEqual(50);
});

/** For each panel, the left axis labels from top to bottom, as numbers (m:ss is seconds). */
function leftAxes(html: string): number[][] {
  const val = (t: string) => (t.includes(':') ? t.split(':').reduce((a, b) => a * 60 + Number(b), 0) : Number(t.replace(/^\+/, '').replace('\u2212', '-')));
  return [...html.matchAll(/<svg class="p"[\s\S]*?<\/svg>/g)].map(([svg]) => [...svg.matchAll(/<text class="t" x="[\d.]+" y="([\d.]+)" text-anchor="end">([^<]+)</g)]
    .map((m) => [Number(m[1]), val(m[2]!)] as const).sort((a, b) => a[0] - b[0]).map(([, v]) => v));
}
test('every axis grows up: the top label is the largest number, for pace, SWOLF, fade and the rest', () => {
  const s = Array.from({ length: 12 }, (_, i) => stretch(`2027-0${i < 6 ? 2 : 3}-${String((i % 6) * 4 + 1).padStart(2, '0')}`, 16, (j) => 21 + (i % 3) * 0.2 + (j >= 12 ? 0.5 : 0)));
  const fr = freestyleTrend(s.map((x) => x.a), (ids) => s.filter((x) => ids.includes(x.a.id)).flatMap((x) => x.ls), TODAY, ZONE)!;
  const t = trio(...s)!;
  const axes = [...leftAxes(trioChart(t, '25 m')), ...leftAxes(techniqueChart(fr, t.weeks, fr.weeks[0]!.week, 7 * fr.weeks.length))].filter((a) => a.length > 1);
  expect(axes.length).toBeGreaterThanOrEqual(5);
  for (const a of axes) expect(a).toEqual([...a].sort((x, y) => y - x));
  const ax = paceAxis([80, 95]);
  expect(ax.pts).toEqual([80, 95]);
  expect(ax.yMin).toBeLessThan(ax.yMax);
});

test('every panel has its own date labels, empty panels too', () => {
  const s = Array.from({ length: 12 }, (_, i) => stretch(`2027-0${i < 6 ? 2 : 3}-${String((i % 6) * 4 + 1).padStart(2, '0')}`, 16, (j) => 21 + (i % 3) * 0.2 + (j >= 12 ? 0.5 : 0)));
  const fr = freestyleTrend(s.map((x) => x.a), (ids) => s.filter((x) => ids.includes(x.a.id)).flatMap((x) => x.ls), TODAY, ZONE)!;
  const t = trio(...s)!;
  for (const html of [trioChart(t, '25 m'), techniqueChart(fr, t.weeks, fr.weeks[0]!.week, 7 * fr.weeks.length), techniqueChart(fr, [], fr.weeks[0]!.week, 7 * fr.weeks.length)]) {
    const panels = html.match(/<svg class="p"[\s\S]*?<\/svg>/g)!;
    expect(panels).toHaveLength(3);
    for (const p of panels) expect(p).toMatch(/text-anchor="start">\d+ [A-Z][a-z]{2}</);
  }
});
