import { expect, test } from 'vitest';
import { addDays, localDay, weekStart } from '../src/metrics/time.js';
import { normalRange, position } from '../src/metrics/range.js';
import { loadSeries, loadTrend } from '../src/metrics/load.js';
import { longestSwimByMonth, strokeStats, weeklySwimKm } from '../src/metrics/swim.js';
import { coverage } from '../src/metrics/coverage.js';
import { CALC_VERSION, type Activity, type Length } from '../src/types.js';

const ZONE = 'Europe/Athens';
const TODAY = '2027-04-14';

let seq = 0;
function act(p: Partial<Activity> & { day?: string }): Activity {
  const { day, ...rest } = p;
  seq++;
  return {
    id: `x${seq}`, source: 'garmin_export', startUtc: `${day ?? TODAY}T09:00:00Z`, utcOffsetMin: 120,
    sport: 'run', rawSport: 'running', deviceKey: 'd', timerS: 3600, elapsedS: 3600, distanceM: 5000,
    poolLengthM: null, avgHr: 140, hrCoverage: 1, load: 100, rawPath: '/r', calcVersion: CALC_VERSION,
    deletedAt: null, ...rest,
  };
}

// n values spread over the 28 days before TODAY, value f(i)
function series(n: number, f: (i: number) => number = () => 50) {
  return Array.from({ length: n }, (_, i) => ({ day: addDays(TODAY, -1 - i), v: f(i) as number | null }));
}

test('time helpers', () => {
  expect(weekStart('2027-04-11')).toBe('2027-04-05');
  expect(weekStart('2027-04-12')).toBe('2027-04-12');
  expect(localDay('2027-04-11T21:30:00Z', null, ZONE)).toBe('2027-04-12'); // zone used when offset is null (+3 in April)
  expect(localDay('2027-04-11T21:30:00Z', 120, ZONE)).toBe('2027-04-11');
});

test('normal range needs 14 of 28 values', () => {
  expect(normalRange(series(13), TODAY)).toBeNull();
  const r = normalRange(series(26, (i) => 50 + (i % 11)), TODAY);
  // 20th and 80th percentile, linear interpolation: sorted[5] = 51, sorted[20] = 58
  expect(r).toMatchObject({ lo: 51, hi: 58, n: 26, of: 28 });
  expect(position(49, r!)).toBe('below');
  expect(position(55, r!)).toBe('within');
  expect(position(60, r!)).toBe('above');
});

test('today is not part of its own normal range', () => {
  const s = [...series(14, () => 50), { day: TODAY, v: 999 }];
  expect(normalRange(s, TODAY)).toMatchObject({ lo: 50, hi: 50, n: 14 });
  expect(normalRange([...series(13), { day: TODAY, v: 50 }], TODAY)).toBeNull();
});

test('a swim at 23:30 local on Sunday counts in that week', () => {
  const a = act({ sport: 'swim_pool', startUtc: '2027-04-11T21:30:00Z', utcOffsetMin: 120, distanceM: 3800, poolLengthM: 25 });
  expect(weeklySwimKm([a], TODAY, ZONE, 2)).toEqual([
    { week: '2027-04-05', km: 3.8, partial: false }, { week: '2027-04-12', km: 0, partial: true }]);
});

test('weekly km and longest swim can count one swim type only', () => {
  const pool = act({ sport: 'swim_pool', day: '2027-04-13', distanceM: 2000, timerS: 3600, poolLengthM: 25 });
  const sea = act({ sport: 'swim_open', day: '2027-04-13', distanceM: 5000, timerS: 7200 });
  expect(weeklySwimKm([pool, sea], TODAY, ZONE, 1)).toEqual([{ week: '2027-04-12', km: 7, partial: true }]);
  expect(weeklySwimKm([pool, sea], TODAY, ZONE, 1, 'swim_pool')).toEqual([{ week: '2027-04-12', km: 2, partial: true }]);
  expect(weeklySwimKm([pool, sea], TODAY, ZONE, 1, 'swim_open')).toEqual([{ week: '2027-04-12', km: 5, partial: true }]);
  expect(longestSwimByMonth([pool, sea], TODAY, ZONE, 1, 'swim_pool')).toEqual([{ month: '2027-04', hours: 1 }]);
  expect(longestSwimByMonth([pool, sea], TODAY, ZONE, 1, 'swim_open')).toEqual([{ month: '2027-04', hours: 2 }]);
});

function loadActs(): Activity[] {
  return [
    act({ day: addDays(TODAY, -40), load: 50 }),
    act({ day: addDays(TODAY, -10), load: 2360 }),
    act({ day: addDays(TODAY, -3), load: 840 }),
    act({ day: addDays(TODAY, -2), load: null }),
    act({ day: addDays(TODAY, -15), load: null, avgHr: null, hrCoverage: 0 }),
    act({ day: addDays(TODAY, -1), load: 9999, deletedAt: '2027-04-13T00:00:00Z' }),
  ];
}

test('load trend: 840 against 800 is +5 %, and counts excluded sessions', () => {
  expect(loadTrend(loadActs(), TODAY, ZONE)).toEqual({ last7: 840, avg4w: 800, pct: 5, excluded: 2 });
});

test('load trend is null with less than 28 days of history or zero load', () => {
  expect(loadTrend([act({ day: addDays(TODAY, -5), load: 100 })], TODAY, ZONE)).toBeNull();
  expect(loadTrend([act({ day: addDays(TODAY, -40), load: 0 })], TODAY, ZONE)).toBeNull();
  expect(loadTrend([], TODAY, ZONE)).toBeNull();
});

test('load series gives 7 day sums and a 4 week average once history is long enough', () => {
  const s = loadSeries(loadActs(), TODAY, ZONE, 3);
  expect(s.map((x) => x.day)).toEqual(['2027-04-12', '2027-04-13', '2027-04-14']);
  expect(s[2]).toEqual({ day: TODAY, last7: 840, avg4w: 800 });
});

test('a session without heart rate still counts for volume', () => {
  const a = act({ sport: 'swim_pool', day: '2027-04-13', load: null, avgHr: null, hrCoverage: 0, distanceM: 2000 });
  expect(weeklySwimKm([a], TODAY, ZONE, 1)).toEqual([{ week: '2027-04-12', km: 2, partial: true }]);
  expect(longestSwimByMonth([a], TODAY, ZONE, 2)).toEqual([{ month: '2027-03', hours: null }, { month: '2027-04', hours: 1 }]);
});

function swimSetup(specs: { pool: number; stroke: string; n: number; strokes: number }[]) {
  const acts: Activity[] = [];
  const lens: Length[] = [];
  specs.forEach((sp, k) => {
    const a = act({ sport: 'swim_pool', day: addDays(TODAY, -2 - k), poolLengthM: sp.pool });
    acts.push(a);
    for (let i = 0; i < sp.n; i++) lens.push({ activityId: a.id, idx: i, timerS: 30, strokes: sp.strokes, stroke: sp.stroke, cadence: 30, active: true });
  });
  return { acts, lens };
}

test('25 yd and 25 m lengths are never pooled', () => {
  const { acts, lens } = swimSetup([
    { pool: 25, stroke: 'freestyle', n: 60, strokes: 19 },
    { pool: 22.86, stroke: 'freestyle', n: 50, strokes: 16 }]);
  expect(strokeStats(acts, lens, TODAY, ZONE)).toMatchObject({ poolLengthM: 25, strokesPerLength: 19, lengths: 60 });
});

test('the dominant stroke is used and named', () => {
  const { acts, lens } = swimSetup([
    { pool: 25, stroke: 'breaststroke', n: 80, strokes: 12 },
    { pool: 25, stroke: 'freestyle', n: 30, strokes: 18 }]);
  expect(strokeStats(acts, lens, TODAY, ZONE)).toMatchObject({ stroke: 'breaststroke', strokesPerLength: 12, lengths: 80 });
});

test('fewer than 40 lengths gives null', () => {
  const { acts, lens } = swimSetup([{ pool: 25, stroke: 'freestyle', n: 39, strokes: 18 }]);
  expect(strokeStats(acts, lens, TODAY, ZONE)).toBeNull();
});

test('swims older than 8 weeks are not used for stroke stats', () => {
  const a = act({ sport: 'swim_pool', day: addDays(TODAY, -70), poolLengthM: 25 });
  const lens: Length[] = Array.from({ length: 60 }, (_, i) => ({ activityId: a.id, idx: i, timerS: 30, strokes: 18, stroke: 'freestyle', cadence: 30, active: true }));
  expect(strokeStats([a], lens, TODAY, ZONE)).toBeNull();
});

test('coverage counts data per metric and ignores deleted activities', () => {
  const acts = [act({ day: '2027-04-01' }), act({ day: '2027-04-05', load: null }), act({ day: '2027-04-06', deletedAt: 'x' })];
  const c = coverage(acts, [{ day: '2027-04-02', restingHr: 50, hrvMs: null, sleepH: 7, bodyBattery: null, steps: null, intensityMin: null, stressAvg: null }]);
  expect(c.find((x) => x.metric === 'activities')).toEqual({ metric: 'activities', n: 2, first: '2027-04-01', last: '2027-04-05' });
  expect(c.find((x) => x.metric === 'heart_rate_load')!.n).toBe(1);
  expect(c.find((x) => x.metric === 'hrv')).toEqual({ metric: 'hrv', n: 0, first: null, last: null });
});
