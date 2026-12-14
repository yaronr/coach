import { mkdtempSync, readFileSync as readFileBuf, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from 'vitest';
import { decodeFit } from '../src/fit/decode.js';
import { readHrFile, readHrTrack, type HrTrack } from '../src/fit/hrtrack.js';
import { readBeatIntervals } from '../src/fit/rr.js';
import { buildTools } from '../src/index.js';
import { hrOfReps, setHr } from '../src/metrics/hrreps.js';
import { cleanRr, rmssd } from '../src/metrics/hrv.js';
import type { Rep } from '../src/metrics/reps.js';
import { paths } from '../src/paths.js';
import { NOTES } from '../src/swimreview.js';
import { openAnalyzed } from '../src/store/analyzed.js';
import { openRecords } from '../src/store/records.js';
import { poolSwimFit, openSwimFit } from './fixtures/make-fit.js';

/** Pool lengths of 20 s: each rep is `lens` lengths, then an idle length of `rest[i]` seconds. */
function lengthsOf(reps: { lens: number; rest: number }[]) {
  const out: { startS: number; elapsedS: number; active: boolean }[] = [];
  let t = 0;
  for (const r of reps) {
    for (let j = 0; j < r.lens; j++) { out.push({ startS: t, elapsedS: 20, active: true }); t += 20; }
    if (r.rest > 0) { out.push({ startS: t, elapsedS: r.rest, active: false }); t += r.rest; }
  }
  return { out, end: t };
}
const stubRep = (n: number, lengths: number, hr?: Rep['hr']): Rep => ({ n, lengths, distanceM: lengths * 25, timeS: lengths * 20, pace100S: 80, stroke: 'freestyle',
  strokesPerLength: 16, restAfterS: 15, swolf: null, strokeRate: null, strokeM: null, ...(hr ? { hr } : {}) });

test('hrOfReps: avg and max over the rep, recovery only for a rest of 30 s or more', () => {
  const { out } = lengthsOf([{ lens: 4, rest: 40 }, { lens: 4, rest: 15 }, { lens: 4, rest: 0 }]);
  const hr: (number | null)[] = Array(80).fill(130);
  for (let i = 70; i < 80; i++) hr[i] = 150;
  for (let i = 80; i < 120; i++) hr[i] = i < 85 ? 155 : 110 + Math.max(0, 119 - i);
  const track: HrTrack = { hr: [...hr, ...Array(160).fill(125)], lengths: out.map((l) => ({ startS: l.startS, endS: l.startS + l.elapsedS, active: l.active })) };
  // Lengths are 20 s each: rep 1 is seconds 0-79, rest 80-119, rep 2 120-199, rest 200-214, rep 3 215-294.
  const r = hrOfReps(track, [stubRep(1, 4), stubRep(2, 4), stubRep(3, 4)])!;
  expect(r[0]).toEqual({ avg: 132.5, max: 150, peak: 155, endRest: 110, dropInRest: 45 });
  expect(r[1]).toEqual({ avg: 125, max: 125 });
  expect(r[1]).not.toHaveProperty('peak');
  expect(r[2]).toEqual({ avg: 125, max: 125 });
});

test('hrOfReps: null avg and max under half coverage, null when the lengths do not match the reps', () => {
  const { out } = lengthsOf([{ lens: 2, rest: 40 }, { lens: 2, rest: 0 }]);
  const lengths = out.map((l) => ({ startS: l.startS, endS: l.startS + l.elapsedS, active: l.active }));
  const hr: (number | null)[] = Array(120).fill(null);
  for (let i = 0; i < 15; i++) hr[i] = 140; // 15 of 40 s in rep 1
  for (let i = 80; i < 120; i++) hr[i] = 120;
  const r = hrOfReps({ hr, lengths }, [stubRep(1, 2), stubRep(2, 2)])!;
  expect(r[0]).toEqual({ avg: null, max: null });
  expect(r[1]).toEqual({ avg: 120, max: 120 });
  expect(hrOfReps({ hr, lengths }, [stubRep(1, 2)])).toBeNull();
  expect(hrOfReps({ hr, lengths }, [stubRep(1, 3), stubRep(2, 2)])).toBeNull();
  expect(hrOfReps({ hr, lengths: [] }, [stubRep(1, 2), stubRep(2, 2)])).toBeNull();
});

test('setHr: first third against last third, null under 4 reps with heart rate', () => {
  const reps = [120, 121, 122, 123, 124, 125].map((avg, i) => stubRep(i + 1, 4, { avg, max: avg + (i === 3 ? 20 : 5) }));
  expect(setHr(reps)).toEqual({ firstAvg: 120.5, lastAvg: 124.5, change: 4, maxRep: { n: 4, max: 143 }, repsWithHr: 6 });
  expect(setHr(reps.slice(0, 3))).toBeNull();
  expect(setHr([...reps.slice(0, 3), stubRep(4, 4, { avg: null, max: null })])).toBeNull();
  expect(setHr([reps[0]!, stubRep(2, 4), ...reps.slice(1, 4)])!.repsWithHr).toBe(4);
});

test('cleanRr drops values out of range and jumps of more than 20%; rmssd of a known vector', () => {
  expect(cleanRr([800, 1500, 810, 100, 2500, 805])).toEqual({ rr: [800, 810, 805], artifactShare: 0.5 });
  expect(cleanRr([])).toEqual({ rr: [], artifactShare: 0 });
  expect(cleanRr([800, 960, 1150]).rr).toEqual([800, 960, 1150]); // 20% and 19.8%: kept
  expect(cleanRr([800, 961]).rr).toEqual([800]);
  expect(rmssd([800, 810, 790, 805])).toBeCloseTo(Math.sqrt((100 + 400 + 225) / 3), 10);
  expect(rmssd([800])).toBeNull();
  expect(rmssd([800, 800, 800])).toBe(0);
});

test('readBeatIntervals: seconds to ms, invalid values dropped', () => {
  expect(readBeatIntervals({ hrvMesgs: [{ time: [0.8, null, 0.82] }, { time: [70] }, { time: 0.9 }, {}] })).toEqual([800, 820, 900]);
  expect(readBeatIntervals({})).toEqual([]);
});

// ---- from a FIT file ----

const dir = mkdtempSync(join(tmpdir(), 'coach-hr-'));
const START = new Date('2027-04-10T08:00:00Z');

/** A pool swim: 8 reps of 4 lengths of 20 s, a rest of 40 s after rep 1 and of 15 s after the others. Heart rate rises 1 bpm every 10 s. */
function poolFile(name: string, o: { hrPerSecond?: (number | null)[]; rr?: number[][]; reps?: number } = {}) {
  const n = o.reps ?? 8, plan = Array.from({ length: n }, (_, k) => ({ lens: 4, rest: k === n - 1 ? 0 : k === 0 ? 40 : 15 }));
  const { out, end } = lengthsOf(plan);
  const hrPerSecond = o.hrPerSecond ?? Array.from({ length: end }, (_, i) => 100 + Math.floor(i / (n > 8 ? 100 : 10)));
  const buf = poolSwimFit({ start: START, utcOffsetMin: 0, poolLengthM: 25, durationS: end, hrPerSecond, rr: o.rr,
    lengths: out.map((l) => ({ timerS: l.elapsedS, strokes: l.active ? 16 : 0, stroke: 'freestyle', active: l.active, startS: l.startS, elapsedS: l.elapsedS })) });
  const file = join(dir, name);
  writeFileSync(file, buf);
  return { file, buf, hrPerSecond, end };
}

test('readHrTrack: one value for each second, gaps stay null, lengths on the same clock', () => {
  const { file } = poolFile('a.fit', { hrPerSecond: [100, 101, null, 103] });
  const t = readHrTrack(file)!;
  expect(t.hr).toEqual([100, 101, null, 103]);
  expect(t.lengths).toHaveLength(39);
  expect(t.lengths[0]).toEqual({ startS: 0, endS: 20, active: true });
  expect(t.lengths[4]).toEqual({ startS: 80, endS: 120, active: false });
  expect(readHrTrack(join(dir, 'missing.fit'))).toBeNull();
  writeFileSync(join(dir, 'junk.fit'), 'not a fit file');
  expect(readHrTrack(join(dir, 'junk.fit'))).toBeNull();
  expect(readHrTrack(poolFile('nohr.fit', { hrPerSecond: [null, null] }).file)).toBeNull();
});

test('the active flags of the file match the stored length table', () => {
  const { file, buf } = poolFile('flags.fit');
  const d = decodeFit(buf, 'UTC');
  if (d.kind !== 'activity') throw new Error('not an activity');
  expect(d.lengths.map((l) => l.active)).toEqual(readHrTrack(file)!.lengths.map((l) => l.active));
});

function review(name: string, o: Parameters<typeof poolFile>[1] = {}) {
  const { file, buf, hrPerSecond } = poolFile(name, o);
  const root = mkdtempSync(join(tmpdir(), 'coach-hrreview-'));
  const p = paths(root), a = openAnalyzed(p.analyzedDb);
  openRecords(p.recordsDb).setSetting('timezone', 'UTC');
  const d = decodeFit(buf, 'UTC');
  if (d.kind !== 'activity') throw new Error('not an activity');
  a.insertActivity({ ...d.activity, source: 'garmin_export', rawPath: file, deletedAt: null }, d.lengths);
  return { hrPerSecond, call: (args: object = {}) => buildTools(root).swim_review!(args) as Promise<any> };
}

test('swim_review: heart rate for each rep, recovery only after the long rest, set summary on all reps', async () => {
  const { hrPerSecond, call } = review('swim.fit');
  const r = await call();
  const avg = (lo: number, hi: number) => hrPerSecond.slice(lo, hi).reduce((s, x) => s! + x!, 0)! / (hi - lo);
  expect(r.swim.hrTrack).toBe('ok');
  expect(r.swim.reps).toHaveLength(8);
  // Rep 1: seconds 0-79. The last 10 s of the rep and the first 10 s of the rest: 107..109 then 108..109 -> peak is the highest value, 110 at second 100 is outside.
  const h0 = r.swim.reps[0].hr;
  expect(h0.avg).toBe(Math.round(avg(0, 80) * 10) / 10);
  expect(h0).toMatchObject({ max: hrPerSecond[79], peak: hrPerSecond[89], endRest: hrPerSecond[119] });
  expect(h0.dropInRest).toBe(hrPerSecond[89]! - hrPerSecond[119]!);
  expect(r.swim.reps[1].hr).not.toHaveProperty('peak');
  expect(r.swim.reps[1].hr.avg).toBe(Math.round(avg(120, 200) * 10) / 10);
  expect(r.swim.main.reps[0].hr).toEqual(r.swim.reps[0].hr);
  const s = r.swim.main.hr;
  expect(s.repsWithHr).toBe(8);
  expect(s.maxRep).toEqual({ n: 8, max: r.swim.reps[7].hr.max });
  expect(s.change).toBeCloseTo(s.lastAvg - s.firstAvg, 0);
  expect(s.firstAvg).toBeLessThan(s.lastAvg);
  expect(r.notes).toContain(NOTES.hr);
  expect(r.notes).toContain(NOTES.hrRest);
  expect(r.swim.beats).toBeNull();
  expect(r.notes).not.toContain(NOTES.beats);
});

test('swim_review: with more than 60 reps the set summary still covers all reps', async () => {
  const { call } = review('many.fit', { reps: 70 });
  const r = await call();
  expect(r.swim.reps).toHaveLength(10);
  expect(r.swim.reps_total).toBe(70);
  expect(r.swim.main.reps).toHaveLength(10);
  expect(r.swim.main.hr.repsWithHr).toBe(70);
  expect(r.swim.main.hr.maxRep.n).toBe(70);
  expect(r.swim.reps[9].hr.avg).toEqual(expect.any(Number));
});

test('swim_review: a file without heart rate gives hrTrack none and no hr', async () => {
  const { call } = review('nohr2.fit', { hrPerSecond: [null, null, null] });
  const r = await call();
  expect(r.swim.hrTrack).toBe('none');
  expect(r.swim.reps[0]).not.toHaveProperty('hr');
  expect(r.swim.main).not.toHaveProperty('hr');
});

test('swim_review: beat intervals give count, artifactShare and rmssdMs', async () => {
  const { call } = review('rr.fit', { rr: [[0.8, 0.81, 0.79], [1.5, 0.805]] });
  const r = await call();
  expect(r.swim.beats).toEqual({ count: 4, artifactShare: 0.2, rmssdMs: expect.any(Number) });
  expect(r.swim.beats.rmssdMs).toBeCloseTo(Math.round(Math.sqrt((100 + 400 + 225) / 3) * 10) / 10, 5);
  expect(r.notes).toContain(NOTES.beats);
});

test('swim_review: an open-water swim has no per-rep heart rate and reads beat intervals', async () => {
  const root = mkdtempSync(join(tmpdir(), 'coach-hrow-'));
  const p = paths(root), a = openAnalyzed(p.analyzedDb);
  openRecords(p.recordsDb).setSetting('timezone', 'UTC');
  const file = join(dir, 'ow.fit');
  writeFileSync(file, openSwimFit({ start: START, utcOffsetMin: 0, rr: [[0.8, 0.82, 0.78, 0.8]], samples: [{ distanceM: 0, hr: 120 }, { distanceM: 2, hr: 125 }] }));
  const d = decodeFit(readFileBuf(file), 'UTC');
  if (d.kind !== 'activity') throw new Error('not an activity');
  a.insertActivity({ ...d.activity, source: 'garmin_export', rawPath: file, deletedAt: null }, d.lengths);
  const r = (await buildTools(root).swim_review!({})) as any;
  expect(r.swim.hrTrack).toBe('none');
  expect(r.swim.reps).toEqual([]);
  expect(r.swim.beats).toMatchObject({ count: 4 });
});
