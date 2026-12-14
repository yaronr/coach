import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from 'vitest';
import { BODY_NOTES, bodySignals, fmtHours } from '../src/bodysignals.js';
import { buildTools, INPUT_SCHEMAS } from '../src/index.js';
import { paths } from '../src/paths.js';
import { openAnalyzed } from '../src/store/analyzed.js';
import { openRecords } from '../src/store/records.js';
import { addDays } from '../src/metrics/time.js';

const NOW = new Date('2027-04-14T07:00:00Z'), TODAY = '2027-04-14';
type V = { hrv?: number | null; rhr?: number | null; sleep?: number | null };

/** A store with one wellness row for each day back from today; `f(k)` gives the values k days before today. */
function setup(from: number, f: (k: number) => V | null) {
  const root = mkdtempSync(join(tmpdir(), 'coach-body-'));
  const p = paths(root), a = openAnalyzed(p.analyzedDb), r = openRecords(p.recordsDb);
  r.setSetting('timezone', 'UTC');
  for (let k = 0; k < from; k++) {
    const v = f(k);
    if (v) a.upsertWellness({ day: addDays(TODAY, -k), hrvMs: v.hrv ?? null, restingHr: v.rhr ?? null, sleepH: v.sleep ?? null, bodyBattery: null, steps: null, intensityMin: null, stressAvg: null });
  }
  return { root, a, r, out: (days?: number) => bodySignals(a, r, NOW, days) as any };
}

// Baseline nights (7..34 days back) alternate 58/62: mean 60, sd about 2.03. The last 7 days are set by the test.
const flat = (recent: number) => (k: number): V => ({ hrv: k < 7 ? recent : k % 2 ? 58 : 62, rhr: k < 7 ? 50 : 50 + (k % 2 ? -1 : 1), sleep: 7.5 });

test('avg7 is the mean of the last 7 days and needs 4 of them', () => {
  const { out } = setup(7, (k) => ({ hrv: 50 + k }));
  expect(out().signals.hrv).toMatchObject({ avg7: 53, n7: 7 });
  const few = setup(7, (k) => (k < 3 ? { hrv: 50 } : { hrv: null, rhr: 50 }));
  expect(few.out().signals.hrv).toMatchObject({ avg7: null, n7: 3 });
  const four = setup(7, (k) => ({ hrv: k < 4 ? 50 : null }));
  expect(four.out().signals.hrv).toMatchObject({ avg7: 50, n7: 4 });
});

test('the baseline ends 7 days before today and needs 14 nights', () => {
  const { out } = setup(35, flat(60));
  const b = out().signals.hrv.baseline;
  expect(b).toMatchObject({ mean: 60, n: 28 });
  expect(b.sd).toBeCloseTo(2.0, 1);
  expect(b.lo).toBeCloseTo(60 - b.sd, 1);
  expect(b.hi).toBeCloseTo(60 + b.sd, 1);
  // Only 13 baseline nights: no baseline, no position.
  const s = setup(35, (k) => (k < 7 || (k >= 7 && k < 20) ? { hrv: 60 } : null));
  expect(s.out().signals.hrv.baseline).toBeNull();
  expect(s.out().signals.hrv.position).toBeNull();
  // A night in the last 7 days is not in the baseline: the count stays 28.
  expect(setup(35, flat(100)).out().signals.hrv.baseline).toMatchObject({ mean: 60, n: 28 });
});

test('position compares avg7 with the baseline range', () => {
  expect(setup(35, flat(50)).out().signals.hrv.position).toBe('below');
  expect(setup(35, flat(60)).out().signals.hrv.position).toBe('within');
  expect(setup(35, flat(70)).out().signals.hrv.position).toBe('above');
});

test('last is the newest value within 3 days, else null', () => {
  const a = setup(35, (k) => ({ hrv: k === 2 ? 55 : k === 3 ? 99 : null }));
  expect(a.out().signals.hrv.last).toEqual({ day: addDays(TODAY, -2), value: 55 });
  const b = setup(35, (k) => ({ hrv: k === 3 ? 99 : null, rhr: 50 }));
  expect(b.out().signals.hrv.last).toBeNull();
});

test('the trend has 8 Monday weeks, oldest first, average null under 3 days', () => {
  const { out } = setup(60, (k) => ({ hrv: 60 }));
  const t = out().signals.hrv.trend;
  expect(t).toHaveLength(8);
  expect(t[7]).toEqual({ weekStart: '2027-04-12', avg: 60, n: 3 });
  expect(t[0].weekStart).toBe('2027-02-22');
  expect(t.map((w: any) => w.weekStart)).toEqual([...t.map((w: any) => w.weekStart)].sort());
  expect(t[6]).toEqual({ weekStart: '2027-04-05', avg: 60, n: 7 });
  const short = setup(60, (k) => (k < 2 ? { hrv: 60 } : null));
  expect(short.out().signals.hrv.trend[7]).toEqual({ weekStart: '2027-04-12', avg: null, n: 2 });
});

test('the days list holds only days in the window, newest first, with nulls and sleep text', () => {
  const { out } = setup(40, (k) => (k === 1 ? { hrv: null, rhr: 48, sleep: null } : { hrv: 60, rhr: 50, sleep: 7 + 25 / 60 }));
  const r = out(7);
  expect(r.today).toBe(TODAY);
  expect(r.days).toHaveLength(7);
  expect(r.days[0].day).toBe(TODAY);
  expect(r.days[6].day).toBe(addDays(TODAY, -6));
  expect(r.days[0].sleepHText).toBe('7 h 24 min');
  expect(r.days[1]).toEqual({ day: addDays(TODAY, -1), hrvMs: null, restingHr: 48, sleepH: null, bodyBattery: null, steps: null, intensityMin: null, stressAvg: null });
  expect(out(28).days).toHaveLength(28);
  // The window does not cut the baseline or the trend.
  expect(out(7).signals.hrv.baseline).not.toBeNull();
});

test('sleep has text for avg7 and the baseline; hours format', () => {
  expect(fmtHours(7 + 25 / 60)).toBe('7 h 24 min');
  expect(fmtHours(8)).toBe('8 h 0 min');
  const s = setup(35, flat(60)).out().signals.sleepH;
  expect(s.avg7Text).toBe('7 h 30 min');
  expect(s.baseline.meanText).toBe('7 h 30 min');
  expect(s.last.valueText).toBe('7 h 30 min');
  expect(setup(35, flat(60)).out().signals.hrv.avg7Text).toBeUndefined();
});

test('notes: fixed notes, plus the ask note for low HRV or high resting HR', () => {
  expect(setup(35, flat(60)).out().notes).toEqual([BODY_NOTES.hrv, BODY_NOTES.oneNight, BODY_NOTES.change, BODY_NOTES.activity, BODY_NOTES.activityGuide, BODY_NOTES.swims]);
  expect(setup(35, flat(50)).out().notes).toContain(BODY_NOTES.ask);
  const high = setup(35, (k) => ({ hrv: 60, rhr: k < 7 ? 70 : 50 + (k % 2 ? -1 : 1) }));
  expect(high.out().signals.restingHr.position).toBe('above');
  expect(high.out().notes).toContain(BODY_NOTES.ask);
  // HRV above and resting HR below are not a reason to ask.
  expect(setup(35, flat(70)).out().notes).not.toContain(BODY_NOTES.ask);
});

test('body_signals tool: empty root, schema bounds', async () => {
  const root = mkdtempSync(join(tmpdir(), 'coach-body-'));
  const tools = buildTools(root);
  const r = (await tools.body_signals!({})) as any;
  expect(r.days).toEqual([]);
  expect(r.signals.hrv).toMatchObject({ last: null, avg7: null, n7: 0, baseline: null, position: null });
  await expect(tools.body_signals!({ days: 6 })).rejects.toThrow('between 7 and 90');
  const s = INPUT_SCHEMAS.body_signals!;
  expect(s.safeParse({}).success).toBe(true);
  expect(s.safeParse({ days: 7 }).success).toBe(true);
  expect(s.safeParse({ days: 90 }).success).toBe(true);
  expect(s.safeParse({ days: 6 }).success).toBe(false);
  expect(s.safeParse({ days: 91 }).success).toBe(false);
  expect(s.safeParse({ days: 10.5 }).success).toBe(false);
});

test('steps, intensity minutes and stress: windows end yesterday, today is partial, position never asks', () => {
  const { a, r } = setup(0, () => null);
  for (let k = 0; k < 36; k++) a.upsertWellness({ day: addDays(TODAY, -k), hrvMs: null, restingHr: null, sleepH: null, bodyBattery: null,
    steps: k === 0 ? 500 : k < 8 ? 3000 : 10000 + (k % 2 ? -100 : 100), intensityMin: 60, stressAvg: 30 });
  const out = bodySignals(a, r, NOW) as any;
  expect(out.signals.steps).toMatchObject({ avg7: 3000, n7: 7, last: { day: addDays(TODAY, -1), value: 3000 }, position: 'below' });
  expect(out.signals.steps.baseline.n).toBe(28);
  expect(out.signals.intensityMin).toMatchObject({ avg7: 60, position: 'within' });
  expect(out.days[0]).toMatchObject({ day: TODAY, steps: 500, partial: true });
  expect(out.days[1].partial).toBeUndefined();
  expect(out.notes).not.toContain(BODY_NOTES.ask);
  expect(out.notes).toContain(BODY_NOTES.swims);
});
