import { expect, test } from 'vitest';
import { goalTarget, readiness, type GoalTarget } from '../src/metrics/readiness.js';
import { CALC_VERSION, type Activity, type Length } from '../src/types.js';

const ZONE = 'Europe/Athens';
const TODAY = '2027-04-14';
let seq = 0;
function swim(day: string, p: Partial<Activity> = {}): Activity {
  seq++;
  return { id: `r${seq}`, source: 'garmin_export', startUtc: `${day}T09:00:00Z`, utcOffsetMin: 0, sport: 'swim_pool',
    rawSport: 'lap_swimming', deviceKey: 'd', timerS: 3000, elapsedS: 3600, distanceM: 1000, poolLengthM: 50, avgHr: 130,
    hrCoverage: 1, load: 50, rawPath: '/r', calcVersion: CALC_VERSION, deletedAt: null, ...p };
}
/** n reps of 100 m (2 lengths), pace per length from t(rep), 20 s rest between reps. */
function reps(id: string, n: number, t: (r: number) => number): Length[] {
  const out: Length[] = []; let idx = 0;
  for (let r = 0; r < n; r++) {
    for (let i = 0; i < 2; i++) out.push({ activityId: id, idx: idx++, timerS: t(r), strokes: 20, stroke: 'freestyle', cadence: 30, active: true });
    out.push({ activityId: id, idx: idx++, timerS: 20, strokes: null, stroke: null, cadence: null, active: false });
  }
  return out;
}
const T60: GoalTarget = { reps: 60, repM: 100, totalM: 6000, sendoffs: [] };
const run = (target: GoalTarget, acts: Activity[], ls: Length[], today = TODAY) =>
  readiness(target, acts, (ids) => ls.filter((l) => ids.includes(l.activityId)), today, ZONE);

test('goalTarget parsing', () => {
  expect(goalTarget({ title: '40 x 100', details: '' })).toEqual({ reps: 40, repM: 100, totalM: 4000, sendoffs: [] });
  expect(goalTarget({ title: '40x100 free', details: '' })).toMatchObject({ reps: 40 });
  expect(goalTarget({ title: '20 × 400 m', details: '' })).toEqual({ reps: 20, repM: 400, totalM: 8000, sendoffs: [] });
  expect(goalTarget({ title: 'Swim 10 km', details: '' })).toEqual({ reps: null, repM: null, totalM: 10000, sendoffs: [] });
  expect(goalTarget({ title: 'Big swim', details: 'about 12.5 km across' })).toMatchObject({ totalM: 12500 });
  expect(goalTarget({ title: 'Get fitter', details: '' })).toBeNull();
  expect(goalTarget({ title: '1 x 100', details: '' })).toBeNull();
  expect(goalTarget({ title: '600 x 100', details: '' })).toBeNull();
  expect(goalTarget({ title: '300 km', details: '' })).toBeNull();
  expect(goalTarget({ title: '0.1 km', details: '' })).toBeNull();
});

test('goalTarget: a reps x km goal is not read as one distance', () => {
  for (const t of ['10 x 1 km', '4 x 1 km', '3 x 3 km', '2 × 1.5 km']) expect(goalTarget({ title: t, details: '' })).toBeNull();
  expect(goalTarget({ title: '10 x 1 km', details: 'about 5 km' })).toBeNull();
});

test('steady, best set and projection', () => {
  const a = swim('2027-04-01'), b = swim('2027-04-10');
  const ls = [...reps(a.id, 6, () => 45), ...reps(b.id, 8, () => 46)];
  const r = run(T60, [a, b], ls);
  expect(r.sets.map((s) => s.day)).toEqual(['2027-04-01', '2027-04-10']);
  expect(r.sets[1]).toMatchObject({ reps: 8, restS: 20 });
  expect(r.pace100S).toBeCloseTo(91);
  expect(r.best).toMatchObject({ day: '2027-04-10', reps: 8, cycleS: 112 });
  expect(r.paceStatus).toBe('steady');
  expect(r.projectedS).toBe(60 * 112);
});

test('fading and faster at end', () => {
  const a = swim('2027-04-01'), b = swim('2027-04-10');
  const fade = run(T60, [a, b], [...reps(a.id, 6, () => 45), ...reps(b.id, 6, (i) => 45 + i)]);
  expect(fade.paceStatus).toBe('fading');
  const neg = run(T60, [a, b], [...reps(a.id, 6, () => 45), ...reps(b.id, 6, (i) => 50 - i)]);
  expect(neg.paceStatus).toBe('faster_at_end');
});

test('no data under two sets and empty', () => {
  const a = swim('2027-04-10');
  const one = run(T60, [a], reps(a.id, 6, () => 45));
  expect(one.paceStatus).toBe('no_data');
  expect(one.best!.reps).toBe(6);
  const none = run(T60, [], []);
  expect(none).toMatchObject({ sets: [], best: null, pace100S: null, projectedS: null, longestM: null, distanceStatus: 'no_data', paceStatus: 'no_data' });
});

test('window edge and deleted swims', () => {
  const edge = swim('2027-02-17'), out = swim('2027-02-16'), gone = swim('2027-04-10', { deletedAt: '2027-04-11T00:00:00Z' });
  const r = run(T60, [edge, out, gone], [...reps(edge.id, 5, () => 45), ...reps(out.id, 5, () => 45), ...reps(gone.id, 5, () => 45)]);
  expect(r.sets.map((s) => s.activityId)).toEqual([edge.id]);
});

test('distance goal without reps', () => {
  const a = swim('2027-04-05', { sport: 'swim_open', poolLengthM: null, distanceM: 6000 });
  const b = swim('2027-04-08', { distanceM: 3000 });
  const r = run({ reps: null, repM: null, totalM: 10000, sendoffs: [] }, [a, b], []);
  expect(r).toMatchObject({ sets: [], best: null, longestM: 6000, longestDay: '2027-04-05', distanceShare: 0.6, distanceStatus: 'half' });
  expect(run({ reps: null, repM: null, totalM: 7000, sendoffs: [] }, [a], []).distanceStatus).toBe('proven');
  expect(run({ reps: null, repM: null, totalM: 20000, sendoffs: [] }, [a], []).distanceStatus).toBe('not_proven');
  expect(run({ reps: null, repM: null, totalM: 3000, sendoffs: [] }, [a], []).distanceShare).toBe(1);
});

test('goalTarget carries send-offs for a rep goal only', () => {
  const so = [{ reps: 4, sendoffS: 110 }];
  expect(goalTarget({ title: '4 x 100', details: '', sendoffs: so })!.sendoffs).toEqual(so);
  expect(goalTarget({ title: 'Swim 10 km', details: '', sendoffs: so })!.sendoffs).toEqual([]);
});

/** Two swims of 6 reps; each 100 m takes 90 s (two lengths of 45 s), so the median pace is 90 s per 100 m. */
function sendoffRun(reps_: number, sendoffs: { reps: number; sendoffS: number }[], withData = true) {
  const a = swim('2027-04-01'), b = swim('2027-04-10');
  const ls = withData ? [...reps(a.id, 6, () => 45), ...reps(b.id, 6, () => 45)] : [];
  return run({ reps: reps_, repM: 100, totalM: reps_ * 100, sendoffs }, [a, b], ls);
}

test('send-offs: makes, tight, misses and projection by send-offs', () => {
  const r = sendoffRun(10, [{ reps: 4, sendoffS: 120 }, { reps: 3, sendoffS: 94 }, { reps: 3, sendoffS: 86 }]);
  expect(r.sendoffs.map((o) => o.status)).toEqual(['makes', 'tight', 'misses']);
  expect(r.sendoffs[0]!.heldCycle).toBe(true);
  expect(r.sendoffs[0]).toMatchObject({ repTimeS: 90, marginS: 30 });
  expect(r.sendoffs[2]!.marginS).toBe(-4);
  expect(r.projectedS).toBe(4 * 120 + 3 * 94 + 3 * 86);
  expect(r.projectedBy).toBe('sendoffs');
});

test('send-offs: enough swim-time margin without a held cycle is untested', () => {
  // Swum cycle is 110 s (90 s swim + 20 s rest).
  const r = sendoffRun(4, [{ reps: 4, sendoffS: 95 }, { reps: 4, sendoffS: 108 }, { reps: 4, sendoffS: 110 }]);
  expect(r.sendoffs.map((o) => [o.status, o.heldCycle])).toEqual([['untested', false], ['makes', true], ['makes', true]]);
  expect(r.sendoffs[1]).toMatchObject({ marginS: 18 });
});

test('send-offs: a cycle 2 s over the send-off still holds it, 3 s over does not', () => {
  expect(sendoffRun(4, [{ reps: 4, sendoffS: 108 }]).sendoffs[0]!.heldCycle).toBe(true);
  expect(sendoffRun(4, [{ reps: 4, sendoffS: 107 }]).sendoffs[0]!.heldCycle).toBe(false);
});

test('send-offs: tight and misses ignore the held cycle', () => {
  const r = sendoffRun(4, [{ reps: 4, sendoffS: 93 }, { reps: 4, sendoffS: 85 }]);
  expect(r.sendoffs.map((o) => o.status)).toEqual(['tight', 'misses']);
});

test('send-offs: no data without sets', () => {
  const r = sendoffRun(4, [{ reps: 4, sendoffS: 110 }], false);
  expect(r.sendoffs[0]).toMatchObject({ repTimeS: null, marginS: null, heldCycle: null, status: 'no_data' });
  expect(r.projectedBy).toBe('sendoffs');
  expect(r.projectedS).toBe(440);
});

test('send-offs that do not sum to the reps fall back to the cycle', () => {
  const r = sendoffRun(10, [{ reps: 4, sendoffS: 110 }]);
  expect(r.projectedBy).toBe('cycle');
  expect(r.projectedS).toBe(10 * 110);
  expect(r.sendoffs).toHaveLength(1);
  expect(sendoffRun(10, [], false).projectedBy).toBeNull();
});

test('send-offs: a set shorter than 10 reps does not prove a block of 10 or more reps', () => {
  // Sets of 6 reps at a cycle of 110 s. A block of 30 reps needs a set of at least 10 reps.
  expect(sendoffRun(30, [{ reps: 30, sendoffS: 110 }]).sendoffs[0]).toMatchObject({ heldCycle: false, status: 'untested' });
  expect(sendoffRun(6, [{ reps: 6, sendoffS: 110 }]).sendoffs[0]).toMatchObject({ heldCycle: true, status: 'makes' });
});
