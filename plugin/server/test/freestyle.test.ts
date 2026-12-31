import { expect, test } from 'vitest';
import { freestyleTrend } from '../src/metrics/freestyle.js';
import { readiness } from '../src/metrics/readiness.js';
import { strokeStats } from '../src/metrics/swim.js';
import { addDays } from '../src/metrics/time.js';
import { CALC_VERSION, type Activity, type Length } from '../src/types.js';

const TODAY = '2027-04-14', ZONE = 'UTC'; // a Wednesday; the week starts 2027-04-12
let seq = 0;
type Spec = Partial<Pick<Length, 'timerS' | 'strokes' | 'stroke' | 'cadence' | 'active'>> & { n: number };
function swim(day: string, specs: Spec[], o: Partial<Activity> = {}): { a: Activity; ls: Length[] } {
  const id = `f${seq++}`;
  const a: Activity = { id, source: 'garmin_export', startUtc: `${day}T08:00:00.000Z`, utcOffsetMin: 0, sport: 'swim_pool', rawSport: 'swim_pool', deviceKey: 't',
    timerS: 3600, elapsedS: 3600, distanceM: 1000, poolLengthM: 25, avgHr: 130, hrCoverage: 1, load: 50, rawPath: 'x', calcVersion: CALC_VERSION, deletedAt: null, ...o };
  let idx = 0;
  const ls = specs.flatMap(({ n, ...x }) => Array.from({ length: n }, () => ({ activityId: id, idx: idx++, timerS: 25, strokes: 10, stroke: 'freestyle', cadence: 24, active: true, ...x })));
  return { a, ls };
}
const trend = (...s: { a: Activity; ls: Length[] }[]) =>
  freestyleTrend(s.map((x) => x.a), (ids) => s.filter((x) => ids.includes(x.a.id)).flatMap((x) => x.ls), TODAY, ZONE);
const NORMAL = { swolf: 35, strokeRate: 24, strokesPerLength: 10, pace100S: 100 };

test('only normal freestyle lengths count', () => {
  const noise: Spec[] = [{ n: 90, stroke: 'breaststroke', strokes: 5, timerS: 40 }, { n: 90, stroke: 'drill', strokes: 0, cadence: 0, timerS: 45 },
    { n: 30, stroke: null, strokes: null, cadence: null, active: false, timerS: 20 }];
  const odd: Spec[] = [{ n: 3, strokes: 0, cadence: 0, timerS: 45 }, { n: 1, strokes: 64000 }, { n: 1, timerS: 30000 }, { n: 2, strokes: null }, { n: 2, strokes: 4, cadence: 10 }];
  const t = trend(swim('2027-04-06', [{ n: 30 }, ...noise, ...odd]), swim('2027-04-13', [{ n: 25 }]))!;
  expect(t.weeks).toHaveLength(12);
  expect(t.weeks[10]).toMatchObject({ week: '2027-04-05', partial: false, lengths: 30, n: { lengths: 30, ...NORMAL } });
  expect(t.weeks[11]).toMatchObject({ week: '2027-04-12', partial: true, lengths: 25, n: NORMAL });
  expect(t.leftOut).toBe(9);
});
test('one pool length: the one with the most freestyle', () => {
  const t = trend(swim('2027-04-06', [{ n: 30 }]), swim('2027-04-07', [{ n: 40, timerS: 52, strokes: 22 }], { poolLengthM: 50 }), swim('2027-04-13', [{ n: 25 }]))!;
  expect(t).toMatchObject({ poolLengthM: 25, leftOut: 0 });
  expect(t.weeks[10]!.lengths).toBe(30);
});
test('a thin week has no point, and one week alone gives nothing', () => {
  const t = trend(swim('2027-03-30', [{ n: 30 }]), swim('2027-04-06', [{ n: 19 }]), swim('2027-04-13', [{ n: 20 }]))!;
  expect(t.weeks.slice(9).map((w) => [w.lengths, w.n !== null])).toEqual([[30, true], [19, false], [20, true]]);
  expect(trend(swim('2027-04-13', [{ n: 200 }]))).toBeNull();
  expect(trend()).toBeNull();
  expect(trend(swim('2027-04-06', [{ n: 60, stroke: 'drill' }]), swim('2027-04-13', [{ n: 60, strokes: 0 }]))).toBeNull();
});
test('deleted, open-water, old and future swims do not count', () => {
  const ok = [swim('2027-04-06', [{ n: 30 }]), swim('2027-04-13', [{ n: 25 }])];
  const t = trend(...ok, swim('2027-04-06', [{ n: 50 }], { deletedAt: 'x' }), swim('2027-04-06', [{ n: 50 }], { sport: 'swim_open' }),
    swim(addDays('2027-04-12', -78), [{ n: 50 }]), swim('2027-04-15', [{ n: 50 }]))!;
  expect(t.weeks.reduce((s, w) => s + w.lengths, 0)).toBe(55);
});
test('the first and the last 4 weeks are compared only with enough lengths', () => {
  const t = trend(swim('2027-01-26', [{ n: 40, timerS: 30, strokes: 12 }]), swim('2027-03-23', [{ n: 20 }]), swim('2027-04-13', [{ n: 20 }]))!;
  expect(t.first).toMatchObject({ lengths: 40, swolf: 42, pace100S: 120 });
  expect(t.last).toMatchObject({ lengths: 40, ...NORMAL });
  expect(trend(swim('2027-01-26', [{ n: 39 }]), swim('2027-04-13', [{ n: 20 }]))).toMatchObject({ first: null, last: null });
});
test('drills never become the main stroke', () => {
  const s = swim('2027-04-13', [{ n: 100, stroke: 'drill', strokes: 0, cadence: 0 }, { n: 50 }]);
  expect(strokeStats([s.a], s.ls, TODAY, ZONE)).toMatchObject({ stroke: 'freestyle', lengths: 50 });
  const rest = { n: 1, stroke: null, strokes: null, cadence: null, active: false, timerS: 20 };
  const reps = (n: number) => Array.from({ length: n }, () => [{ n: 4 }, rest]).flat();
  const r = swim('2027-04-13', [...reps(6), { n: 80, stroke: 'drill', strokes: 0, cadence: 0 }]);
  expect(readiness({ reps: 10, repM: 100, totalM: 1000, sendoffs: [] }, [r.a], () => r.ls, TODAY, ZONE).sets).toHaveLength(1);
});

test('distance per stroke and stroke rate are weekly means, not whole-stroke medians', () => {
  const t = trend(swim('2027-04-06', [{ n: 15, strokes: 18, cadence: 30 }, { n: 15, strokes: 19, cadence: 31 }]), swim('2027-04-13', [{ n: 20, strokes: 20, cadence: 30 }]))!;
  expect(t.weeks[10]!.n!.strokeM).toBeCloseTo((25 * 30) / (15 * 18 + 15 * 19));
  expect(t.weeks[10]!.n!.strokeRate).toBeCloseTo(30.5);
  expect(t.weeks[11]!.n!.strokeM).toBeCloseTo(1.25);
});
