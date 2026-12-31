import { expect, test } from 'vitest';
import { fmtPace, mainSet, repGroups, repsOf, sessionReview } from '../src/metrics/reps.js';
import { CALC_VERSION, type Activity, type Length } from '../src/types.js';

const ZONE = 'Europe/Athens';
let seq = 0;
export function pool(p: Partial<Activity> = {}): Activity {
  seq++;
  return { id: `p${seq}`, source: 'garmin_export', startUtc: '2027-04-14T09:00:00Z', utcOffsetMin: 120, sport: 'swim_pool',
    rawSport: 'lap_swimming', deviceKey: 'd', timerS: 3000, elapsedS: 3600, distanceM: 1000, poolLengthM: 50, avgHr: 130,
    hrCoverage: 1, load: 50, rawPath: '/r', calcVersion: CALC_VERSION, deletedAt: null, ...p };
}
/** n reps of `per` lengths; each length takes `t(rep)` s; rests[i] rows after rep i (list of seconds). */
function build(id: string, n: number, per: number, t: (r: number) => number, rests: number[][] = [], stroke: string | null = 'freestyle', spl = 20): Length[] {
  const out: Length[] = [];
  let idx = 0;
  for (let r = 0; r < n; r++) {
    for (let i = 0; i < per; i++) out.push({ activityId: id, idx: idx++, timerS: t(r), strokes: spl, stroke, cadence: 30, active: true });
    for (const s of rests[r] ?? []) out.push({ activityId: id, idx: idx++, timerS: s, strokes: null, stroke: null, cadence: null, active: false });
  }
  return out;
}

test('reps with rests, several rests in a row and last rep', () => {
  const a = pool();
  const ls = build(a.id, 3, 2, () => 50, [[10, 5], [20], [30]]);
  const reps = repsOf(a, ls);
  expect(reps.map((r) => r.restAfterS)).toEqual([15, 20, null]);
  expect(reps[0]).toMatchObject({ n: 1, lengths: 2, distanceM: 100, timeS: 100, pace100S: 100, stroke: 'freestyle', strokesPerLength: 20 });
});

test('other sports and no lengths give no reps', () => {
  expect(repsOf(pool({ sport: 'swim_open' }), [])).toEqual([]);
  expect(repsOf(pool(), [])).toEqual([]);
  expect(repsOf(pool({ poolLengthM: null }), build('x', 1, 2, () => 50))).toEqual([]);
});

test('mixed and unknown stroke', () => {
  const a = pool();
  const ls = build(a.id, 1, 4, () => 50);
  ls[0]!.stroke = 'backstroke'; ls[1]!.stroke = 'backstroke';
  expect(repsOf(a, ls)[0]!.stroke).toBe('mixed');
  expect(repsOf(a, build(a.id, 1, 2, () => 50, [], null))[0]!.stroke).toBe('unknown');
});

test('rep set thirds, fade, rest and cycle', () => {
  const a = pool();
  const ls = build(a.id, 6, 2, (r) => 45 + r, [[10], [10], [10], [10], [10], [10]]); // pace 90..100 per 100 m
  const set = mainSet(repsOf(a, ls))!;
  expect(set.reps).toHaveLength(6);
  expect(set.firstPace100S).toBeCloseTo(91);
  expect(set.lastPace100S).toBeCloseTo(99);
  expect(set.fade100S).toBeCloseTo(8);
  expect(set.restS).toBe(10);
  expect(set.cycleS).toBeCloseTo(95 + 10);
  expect(set.splFirst).toBe(20);
});

test('groups need not be consecutive, minReps and order', () => {
  const a = pool();
  const fast = build(a.id, 3, 2, () => 40, [[5], [5], [5]]);
  const odd = build(a.id, 1, 4, () => 40, [[5]]).map((l, i) => ({ ...l, idx: 100 + i }));
  const rest = repsOf(a, [...fast.slice(0, 3), ...odd, ...fast.slice(3).map((l) => ({ ...l, idx: l.idx + 200 }))]);
  const g = repGroups(rest, 3);
  expect(g).toHaveLength(1);
  expect(g[0]!.distanceM).toBe(100);
  expect(g[0]!.reps).toHaveLength(3);
  expect(repGroups(rest)).toEqual([]);
  expect(mainSet(rest)!.reps).toHaveLength(2); // only reps in a row count: the two last 100 m reps
  expect(mainSet(rest.slice(0, 1))).toBeNull();
});

test('session review pool', () => {
  const a = pool({ distanceM: 800 });
  const ls = build(a.id, 4, 4, () => 50, [[20], [20], [20], [20]]);
  const s = sessionReview(a, ls, ZONE);
  expect(s).toMatchObject({ day: '2027-04-14', swimS: 800, restS: 80, pace100S: 100, confidence: 'ok' });
  expect(s.strokeMix).toEqual([{ stroke: 'freestyle', distanceM: 800 }]);
  expect(s.main!.reps).toHaveLength(4);
});

test('session review open water', () => {
  const a = pool({ sport: 'swim_open', poolLengthM: null, distanceM: 2000, timerS: 2400 });
  const s = sessionReview(a, [], ZONE);
  expect(s.pace100S).toBe(120);
  expect(s.reps).toEqual([]);
  expect(s.main).toBeNull();
  expect(s.strokeMix).toEqual([]);
});

test('confidence low on drill share or distance gap', () => {
  const a = pool({ distanceM: 400 });
  const ls = build(a.id, 2, 4, () => 50);
  ls.slice(0, 3).forEach((l) => { l.stroke = 'drill'; }); // 150 of 400 m
  expect(sessionReview(a, ls, ZONE).confidence).toBe('low');
  const b = pool({ distanceM: 1000 });
  expect(sessionReview(b, build(b.id, 2, 4, () => 50), ZONE).confidence).toBe('low'); // 400 m of 1000 m
});

test('fmtPace', () => {
  expect(fmtPace(85)).toBe('1:25');
  expect(fmtPace(59.6)).toBe('1:00');
  expect(fmtPace(125.4)).toBe('2:05');
});

test('repBlocks: lists reps in a row as one line and names the largest group as the main set', async () => {
    const { repBlocks, mainSet } = await import('../src/metrics/reps.js');
    const rep = (n: number, distanceM: number, timeS: number, restAfterS: number | null) =>
      ({ n, lengths: distanceM / 25, distanceM, timeS, pace100S: (timeS / distanceM) * 100, stroke: 'freestyle', strokesPerLength: 8, restAfterS, swolf: null, strokeRate: null, strokeM: null });
    const reps = [rep(1, 400, 360, 20), rep(2, 600, 510, 40), rep(3, 600, 540, 60), rep(4, 600, 540, 90),
      rep(5, 100, 80, 10), rep(6, 100, 84, 12), rep(7, 100, 84, 14), rep(8, 100, 88, null)];
    const b = repBlocks(reps);
    expect(b.map((x) => `${x.count}x${x.distanceM}`)).toEqual(['1x400', '3x600', '4x100']);
    expect(b[0]!.restS).toBeNull();
    expect(b[1]!.restS).toBe(50);
    expect(b[2]!.avgPace100S).toBe(84);
    expect(mainSet(reps)!.distanceM).toBe(600);
    expect(repBlocks([])).toEqual([]);
  });

test('main set: consecutive reps only, so a warm-up and a cool-down of 400 m are not a set', () => {
  const a = pool({ poolLengthM: 25 });
  const ls: Length[] = [];
  let idx = 0;
  for (const m of [400, 50, 50, 50, 400]) {
    for (let i = 0; i < m / 25; i++) ls.push({ activityId: a.id, idx: idx++, timerS: 30, strokes: 18, stroke: 'freestyle', cadence: 30, active: true });
    ls.push({ activityId: a.id, idx: idx++, timerS: 20, strokes: null, stroke: null, cadence: null, active: false });
  }
  const set = mainSet(repsOf(a, ls))!;
  expect(set.distanceM).toBe(50);
  expect(set.reps).toHaveLength(3);
});

test('splits: 3 x 600 m in a 25 m pool give 6 splits of 100 m each', () => {
  const a = pool({ poolLengthM: 25 });
  const reps = repsOf(a, build(a.id, 3, 24, (r) => 20 + r, [[20], [20]]));
  expect(reps.map((r) => r.splits!.length)).toEqual([6, 6, 6]);
  expect(reps[1]!.splits![0]).toEqual({ distanceM: 100, timeS: 84, pace100S: 84 });
});

test('splits: 50 m pool cuts every 2 lengths', () => {
  const a = pool({ poolLengthM: 50 });
  const [rep] = repsOf(a, build(a.id, 1, 6, () => 45));
  expect(rep!.splits).toEqual([{ distanceM: 100, timeS: 90, pace100S: 90 }, { distanceM: 100, timeS: 90, pace100S: 90 }, { distanceM: 100, timeS: 90, pace100S: 90 }]);
});

test('splits: a rep shorter than 200 m has none', () => {
  const a = pool({ poolLengthM: 25 });
  const [rep] = repsOf(a, build(a.id, 1, 6, () => 20));
  expect(rep!.distanceM).toBe(150);
  expect(rep!.splits).toBeUndefined();
});

test('splits: an odd pool length of 33 m cuts every 3 lengths, the last may be shorter', () => {
  const a = pool({ poolLengthM: 33 });
  const [rep] = repsOf(a, build(a.id, 1, 8, () => 30));
  expect(rep!.splits!.map((s) => s.distanceM)).toEqual([99, 99, 66]);
  expect(rep!.splits![0]!.pace100S).toBeCloseTo((90 / 99) * 100);
});

test('pace jumps cut a set, slow drift and one odd rep do not', async () => {
  const { fewReps, mainSet, repBlocks, samePace } = await import('../src/metrics/reps.js');
  const reps = (distanceM: number, paces: number[]) => paces.map((pace100S, i) =>
    ({ n: i + 1, lengths: distanceM / 25, distanceM, timeS: (pace100S * distanceM) / 100, pace100S, stroke: 'freestyle', strokesPerLength: 16, restAfterS: 20, swolf: null, strokeRate: null, strokeM: null }));
  const count = (r: ReturnType<typeof reps>) => repBlocks(r).map((b) => b.count);
  const two = reps(400, [120, 84]);
  expect(count(two)).toEqual([1, 1]);
  expect(mainSet(two)).toBeNull();
  expect(fewReps(two)).toHaveLength(2); // still shown side by side
  expect(samePace(two)).toBe(false);
  expect(count(reps(100, [80, 83, 86, 89, 92, 95, 98]))).toEqual([7]);
  expect(count(reps(100, [80, 80, 100, 80, 80]))).toEqual([5]);
  expect(count(reps(100, [80, 80, 80, 80, 70]))).toEqual([5]);
  expect(count(reps(100, [100, 100, 100, 80, 80, 80]))).toEqual([3, 3]);
  expect(fewReps(reps(100, [80, 80, 80, 80]))).toBeNull();
  expect(fewReps(reps(100, [80]))).toBeNull();
});

test('the main set and the swims side by side: the right swims are chosen', async () => {
  const { fewReps, mainSet, repBlocks, samePace } = await import('../src/metrics/reps.js');
  const swim = (...sets: [number, number[]][]) => sets.flatMap(([distanceM, paces]) => paces.map((pace100S) => ({ distanceM, pace100S })))
    .map(({ distanceM, pace100S }, i) => ({ n: i + 1, lengths: distanceM / 25, distanceM, timeS: (pace100S * distanceM) / 100, pace100S, stroke: 'freestyle',
      strokesPerLength: 16, restAfterS: 20, swolf: null, strokeRate: null, strokeM: null,
      ...(distanceM >= 200 ? { splits: Array.from({ length: Math.ceil(distanceM / 100) }, (_, k) => ({ distanceM: Math.min(100, distanceM - k * 100), timeS: pace100S, pace100S })) } : {}) }));
  const paces = (r: { pace100S: number }[] | null | undefined) => r?.map((x) => x.pace100S) ?? null;
  const times = (n: number, v: number) => Array.from({ length: n }, () => v);
  // Equal distance easy and fast: the fast half is the main set.
  expect(paces(fewReps(swim([400, [110, 110, 85, 85]])))).toEqual([85, 85]);
  expect(paces(mainSet(swim([100, [110, 110, 110, 110, 85, 85, 85, 85]]))?.reps)).toEqual(times(4, 85));
  // One odd rep at the start of a longer set does not cut it.
  expect(repBlocks(swim([100, [110, 90, 90, 90]])).map((b) => b.count)).toEqual([4]);
  // A steady long set wins over mixed long swims and over one warm-up swim.
  expect(fewReps(swim([400, [110, 95, 80]], [100, times(10, 90)]))).toBeNull();
  expect(paces(fewReps(swim([400, [120]], [100, [90, 90, 90]])))).toEqual([90, 90, 90]);
  // A few short swims do not hide a long one.
  expect(fewReps(swim([1500, [100]], [50, [90, 90]]))).toHaveLength(1);
  expect(fewReps(swim([400, [120, 85]], [50, times(4, 80)]))).toHaveLength(2);
  // 250 m has only two full parts.
  expect(fewReps(swim([250, [90]]))).toBeNull();
  // The page and the main set agree on what one set is.
  const near = swim([400, [95, 85]]);
  expect(mainSet(near)).toBeNull();
  expect(samePace(near)).toBe(false);
});

test('the sentence on the pace inside a swim is true for the numbers', async () => {
  const { splitFinding } = await import('../src/pages/review.js');
  const say = (p: number[], last = 100) => splitFinding({ n: 1, lengths: 16, distanceM: 400, timeS: 400, pace100S: 100, stroke: 'freestyle', strokesPerLength: null, restAfterS: null,
    swolf: null, strokeRate: null, strokeM: null, splits: p.map((pace100S, i) => ({ distanceM: i === p.length - 1 ? last : 100, timeS: pace100S, pace100S })) });
  expect(say([100, 103, 108, 102])).toBe('The 3rd 100 m was the slowest at 1:48, and the end was 1:42.');
  expect(say([100, 90, 90, 101])).toBe('The middle was the fastest part, 1:30 at best, with 1:40 at the start and 1:41 at the end.');
  expect(say([110, 90, 90, 109])).toBe('The middle was the fastest part, 1:30 at best, with 1:50 at the start and 1:49 at the end.');
  expect(say([90, 91, 95, 99])).toBe('It got slower: 1:30 at the start, 1:39 at the end.');
  expect(say([90, 91, 92, 99, 120], 50)).toBe('It got slower: 1:30 at the start, 1:39 in the last full part.');
  expect(say([110, 95, 95, 95])).toBe('The start was the slowest part: 1:50, then 1:35 at the end.');
  expect(say([90, 90, 90])).toBe('The pace stayed even, 1:30 per 100 m.');
});
