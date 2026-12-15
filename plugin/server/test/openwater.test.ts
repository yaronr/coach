import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from 'vitest';
import { buildTools, INPUT_SCHEMAS } from '../src/index.js';
import { paths } from '../src/paths.js';
import { openAnalyzed } from '../src/store/analyzed.js';
import { openRecords } from '../src/store/records.js';
import { readOpenWaterFile } from '../src/fit/openwater.js';
import { MIN_THIRDS_M, openWaterReview, OW_SPLIT_M, type OpenWater } from '../src/metrics/openwater.js';
import type { OwSample } from '../src/fit/openwater.js';
import { NOTES } from '../src/swimreview.js';
import { COLD_NOTES } from '../src/cold.js';
import { OW_SUMMARY_VERSION } from '../src/openwater.js';
import { CALC_VERSION, type Activity } from '../src/types.js';
import { openSwimFit } from './fixtures/make-fit.js';
import { rmSync } from 'node:fs';

const ago = (n: number) => new Date(Date.now() - n * 86400000).toISOString().slice(0, 10);

/** One sample at t=0, then per part s samples one second apart, each v metres further, with the given cadence. */
function swim(parts: { s: number; v?: number; cad?: number | null; hr?: number; tempC?: number }[]): OwSample[] {
  const out: OwSample[] = [{ tS: 0, distanceM: 0, cadence: 30, hr: null, tempC: null }];
  for (const p of parts) for (let i = 0; i < p.s; i++) {
    const l = out[out.length - 1]!;
    out.push({ tS: l.tS + 1, distanceM: l.distanceM + (p.v ?? 1), cadence: p.cad === undefined ? 30 : p.cad, hr: p.hr ?? null, tempC: p.tempC ?? null });
  }
  return out;
}
/** Samples 100 m apart: pace and cadence per 100 m piece. Pace in whole seconds keeps the arithmetic exact. */
function pieces(paces: number[], cads: number[]): OwSample[] {
  const out: OwSample[] = [{ tS: 0, distanceM: 0, cadence: cads[0]!, hr: null, tempC: null }];
  paces.forEach((p, i) => out.push({ tS: out[i]!.tS + p, distanceM: (i + 1) * 100, cadence: cads[i + 1] ?? cads[cads.length - 1]!, hr: null, tempC: null }));
  return out;
}
/** 18 pieces of 100 m; the first third ends at 600 m and the last third starts after 1200 m. */
const thirds = (first: number, last: number, c1 = 30, c2 = 30): OpenWater => openWaterReview(pieces(
  [...Array(6).fill(first), ...Array(6).fill(100), ...Array(6).fill(last)], [...Array(7).fill(c1), ...Array(11).fill(c2)]));

test('splits: full splits, a partial last split of at least half, none below half', () => {
  const a = openWaterReview(swim([{ s: 1300 }]));
  expect(a.quality).toBe('ok');
  expect(a.splitM).toBe(OW_SPLIT_M);
  expect(a.splits.map((x) => x.distanceM)).toEqual([500, 500, 300]);
  expect(a.splits[0]).toMatchObject({ n: 1, timeS: 500, stopS: 0, movingPace100S: 100, strokeRate: 30 });
  expect(a.splits[0]!.strokeM).toBeCloseTo(2, 5);
  expect(a.splits[2]).toMatchObject({ n: 3, timeS: 300 });
  expect(openWaterReview(swim([{ s: 1249 }])).splits.map((x) => x.distanceM)).toEqual([500, 500]);
  expect(openWaterReview(swim([{ s: 1250 }])).splits).toHaveLength(3);
  expect(openWaterReview(swim([{ s: 1000 }]), 250).splits).toHaveLength(4);
});

test('a stop inside a split: stop time is taken out of the moving pace', () => {
  const a = openWaterReview(swim([{ s: 100 }, { s: 40, v: 0, cad: 0 }, { s: 400 }]));
  expect(a.stops).toMatchObject({ count: 1, totalS: 40, longestS: 40, medianGapS: null, list: [{ atS: 101, atDistanceM: 100, durationS: 40 }] });
  expect(a.splits[0]).toMatchObject({ distanceM: 500, timeS: 540, stopS: 40, movingPace100S: 100 });
  expect(a.movingS).toBe(500);
  expect(a.movingPace100S).toBe(100);
});

test('two stops with at most 5 s of strokes between them are one stop', () => {
  const close = openWaterReview(swim([{ s: 100 }, { s: 25, v: 0, cad: 0 }, { s: 5 }, { s: 25, v: 0, cad: null }, { s: 100 }]));
  expect(close.stops).toMatchObject({ count: 1, totalS: 55, longestS: 55 });
  const far = openWaterReview(swim([{ s: 100 }, { s: 25, v: 0, cad: 0 }, { s: 6 }, { s: 25, v: 0, cad: 0 }, { s: 100 }]));
  expect(far.stops).toMatchObject({ count: 2, totalS: 50, medianGapS: 6 });
});

test('a pause of 19 s is not a stop, 20 s is', () => {
  expect(openWaterReview(swim([{ s: 100 }, { s: 19, v: 0, cad: 0 }, { s: 100 }])).stops).toMatchObject({ count: 0, totalS: 0 });
  expect(openWaterReview(swim([{ s: 100 }, { s: 20, v: 0, cad: 0 }, { s: 100 }])).stops).toMatchObject({ count: 1, totalS: 20 });
});

test('thirds: pace status on both sides of the band', () => {
  expect(thirds(100, 103).thirds).toMatchObject({ firstPace100S: 100, lastPace100S: 103, fade100S: 3, paceStatus: 'holds' });
  expect(thirds(100, 104).thirds).toMatchObject({ fade100S: 4, paceStatus: 'fades' });
  expect(thirds(103, 100).thirds).toMatchObject({ fade100S: -3, paceStatus: 'holds' });
  expect(thirds(104, 100).thirds).toMatchObject({ paceStatus: 'faster' });
});

test('thirds: stroke rate status on both sides of the band, and no data without strokes in a third', () => {
  expect(thirds(100, 100, 30, 31.5).thirds!.rateStatus).toBe('steady');
  expect(thirds(100, 100, 30, 31.6).thirds).toMatchObject({ rateStatus: 'rises', rateFirst: 30, rateLast: 31.6 });
  expect(thirds(100, 100, 30, 28.5).thirds!.rateStatus).toBe('steady');
  expect(thirds(100, 100, 30, 28.4).thirds!.rateStatus).toBe('drops');
  const s = pieces(Array(18).fill(100), Array(18).fill(30));
  for (const x of s.slice(13)) x.cadence = 0;
  expect(openWaterReview(s).thirds!.rateStatus).toBe('no_data');
});

test('no thirds under MIN_THIRDS_M', () => {
  expect(MIN_THIRDS_M).toBe(1500);
  expect(openWaterReview(swim([{ s: 1499 }])).thirds).toBeNull();
  expect(openWaterReview(swim([{ s: 1500 }])).thirds).not.toBeNull();
});

test('water temperature ignores the first 10 min', () => {
  const a = openWaterReview(swim([{ s: 599, tempC: 10 }, { s: 301, tempC: 15 }, { s: 100, tempC: 14 }]));
  expect(a.water).toEqual({ tempC: 15, minTempC: 14 });
  expect(openWaterReview(swim([{ s: 599, tempC: 10 }])).water).toBeNull();
  expect(openWaterReview(swim([{ s: 900 }])).water).toBeNull();
});

test('no_records and no_strokes: every other field is empty', () => {
  const empty = { splits: [], stops: null, movingS: null, movingPace100S: null, thirds: null, water: null };
  expect(openWaterReview([])).toMatchObject({ quality: 'no_records', ...empty });
  expect(openWaterReview(swim([{ s: 100, cad: 0 }, { s: 100, cad: null }, { s: 10 }]))).toMatchObject({ quality: 'no_strokes', ...empty });
  expect(openWaterReview(swim([{ s: 50 }, { s: 50, cad: 0 }])).quality).toBe('ok');
});

test('irregular sample spacing: time, pace and strokes use the real time difference', () => {
  const s: OwSample[] = [0, 4, 6, 20, 40].map((t) => ({ tS: t, distanceM: t * 25, cadence: 60, hr: null, tempC: null }));
  // 1000 m in 40 s; cadence 60 is one stroke per second; the 14 s and 20 s gaps count as 10 s each.
  const a = openWaterReview(s, 500);
  expect(a.splits.map((x) => x.timeS)).toEqual([20, 20]);
  expect(a.movingPace100S).toBe(4);
  expect(a.splits[0]!.strokeM).toBeCloseTo(500 / (4 + 2 + 10), 5);
  expect(a.splits[1]!.strokeM).toBeCloseTo(500 / 10, 5);
});

test('readOpenWaterFile: reads samples and summary, skips records without distance, never throws', () => {
  const dir = mkdtempSync(join(tmpdir(), 'coach-ow-')), file = join(dir, 'a.fit');
  writeFileSync(file, openSwimFit({ start: new Date('2027-04-01T08:00:00Z'), utcOffsetMin: 0, temperatureC: 14,
    samples: [{ distanceM: 0, cadence: 30, hr: 120, tempC: 10 }, { distanceM: 2, cadence: 0 }, { distanceM: 4, cadence: 31, hr: 125, tempC: 11 }] }));
  const f = readOpenWaterFile(file)!;
  expect(f.watch?.waterTempC).toBe(14);
  expect(f.samples).toEqual([{ tS: 0, distanceM: 0, cadence: 30, hr: 120, tempC: 10 }, { tS: 1, distanceM: 2, cadence: 0, hr: null, tempC: null },
    { tS: 2, distanceM: 4, cadence: 31, hr: 125, tempC: 11 }]);
  expect(readOpenWaterFile(join(dir, 'missing.fit'))).toBeNull();
  writeFileSync(join(dir, 'junk.fit'), 'not a fit file');
  expect(readOpenWaterFile(join(dir, 'junk.fit'))).toBeNull();
});

// ---- tools ----

function setup() {
  const root = mkdtempSync(join(tmpdir(), 'coach-ow-tool-'));
  openRecords(paths(root).recordsDb).setSetting('timezone', 'UTC');
  const tools = buildTools(root);
  return { root, call: (name: string, args: object = {}) => tools[name]!(args) as Promise<any> };
}
function addOpen(root: string, id: string, day: string, o: { samples?: Parameters<typeof openSwimFit>[0]['samples']; tempC?: number; timerS?: number; distanceM?: number; deleted?: boolean }) {
  const file = join(root, `${id}.fit`);
  writeFileSync(file, openSwimFit({ start: new Date(`${day}T09:00:00Z`), utcOffsetMin: 0, samples: o.samples, ...(o.tempC !== undefined ? { temperatureC: o.tempC } : {}) }));
  const a: Activity = { id, source: 'garmin_export', startUtc: `${day}T09:00:00.000Z`, utcOffsetMin: 0, sport: 'swim_open', rawSport: 'swim_open', deviceKey: 'test',
    timerS: o.timerS ?? 1800, elapsedS: o.timerS ?? 1800, distanceM: o.distanceM ?? 1000, poolLengthM: null, avgHr: null, hrCoverage: 0, load: null,
    rawPath: file, calcVersion: CALC_VERSION, deletedAt: o.deleted ? '2027-01-01T00:00:00.000Z' : null };
  openAnalyzed(paths(root).analyzedDb).insertActivity(a, []);
}
/** 1 m/s swim with a 40 s stop after 100 s; the first 600 s read 10 degrees, then 15. */
const fileSamples = (): NonNullable<Parameters<typeof openSwimFit>[0]['samples']> => {
  const out = [];
  let d = 0;
  for (let t = 0; t < 1300; t++) {
    const stopped = t >= 100 && t < 140;
    if (!stopped) d++;
    out.push({ distanceM: d, cadence: stopped ? 0 : 30, hr: 130, tempC: t < 600 ? 10 : 15 });
  }
  return out;
};

test('swim_review on an open-water swim returns openWater with Text siblings, water temperature and notes', async () => {
  const { root, call } = setup();
  addOpen(root, 'ow1', ago(2), { samples: fileSamples(), tempC: 12, timerS: 1300, distanceM: 1260 });
  const r = await call('swim_review');
  const ow = r.swim.openWater;
  expect(ow.quality).toBe('ok');
  expect(ow.splitM).toBe(500);
  expect(ow.splits).toHaveLength(3);
  expect(ow.splits_total).toBe(3);
  expect(ow.movingPace100S).toBe(99.9);
  expect(ow.movingPace100SText).toBe('1:40');
  expect(ow.stops).toMatchObject({ count: 1, totalS: 40, list_total: 1 });
  expect(ow.stops.totalSText).toBe('0:40');
  expect(ow.stops.list[0]).toMatchObject({ atS: 100, atSText: '1:40', durationS: 40, durationSText: '0:40' });
  expect(ow.splits[0]).toMatchObject({ stopS: 40, stopSText: '0:40', movingPace100SText: '1:40' });
  expect(ow.movingSText).toBe('20:59');
  expect(r.swim.watch.waterTempC).toBe(15);
  expect(r.notes).toEqual(expect.arrayContaining([NOTES.openWaterPace, NOTES.stops, NOTES.waterTemp]));
  expect(r.notes).not.toContain(NOTES.noRecords);
  const big = await call('swim_review', { split_m: 250 });
  expect(big.swim.openWater.splitM).toBe(250);
  expect(big.swim.openWater.splits).toHaveLength(5);
});

test('swim_review: thirds carry fade100SText', async () => {
  const { root, call } = setup();
  const s = [];
  let d = 0;
  for (let t = 0; t < 1800; t++) { d += t < 900 ? 1 : 0.8; s.push({ distanceM: Math.round(d), cadence: 30 }); }
  addOpen(root, 'fade', ago(1), { samples: s, distanceM: 1500, timerS: 1800 });
  const t = (await call('swim_review')).swim.openWater.thirds;
  expect(t.paceStatus).toBe('fades');
  expect(t.fade100S).toBeGreaterThan(3);
  expect(t.fade100SText).toMatch(/^\+\d+\.\d s$/);
  expect(t.firstPace100SText).toMatch(/^\d:\d\d$/);
});

test('swim_review: a file without records gives quality no_records and the note', async () => {
  const { root, call } = setup();
  addOpen(root, 'none', ago(1), { samples: [], tempC: 13 });
  const r = await call('swim_review');
  expect(r.swim.openWater).toMatchObject({ quality: 'no_records', splits: [], stops: null, movingS: null });
  expect(r.notes).toContain(NOTES.noRecords);
  expect(r.notes).not.toContain(NOTES.openWaterPace);
  expect(r.swim.watch.waterTempC).toBe(13);
});

test('swim_review: a file with almost no strokes gives quality no_strokes and the note', async () => {
  const { root, call } = setup();
  addOpen(root, 'boat', ago(1), { samples: Array.from({ length: 200 }, (_, i) => ({ distanceM: i * 3, cadence: 0 })) });
  const r = await call('swim_review');
  expect(r.swim.openWater.quality).toBe('no_strokes');
  expect(r.notes).toContain(NOTES.noStrokes);
});

test('open_water: window, newest first, summary and per-swim numbers', async () => {
  const { root, call } = setup();
  addOpen(root, 'new', ago(3), { samples: fileSamples(), timerS: 1300, distanceM: 1260 });
  addOpen(root, 'mid', ago(60), { samples: fileSamples().slice(0, 100), tempC: 17, timerS: 100, distanceM: 100 });
  addOpen(root, 'old', ago(400), { samples: fileSamples().slice(0, 100), tempC: 17, timerS: 100, distanceM: 100 });
  addOpen(root, 'gone', ago(4), { samples: fileSamples().slice(0, 100), tempC: 17, deleted: true });
  const r = await call('open_water');
  expect(r.weeks).toBe(26);
  expect(r.swims.map((x: any) => x.id)).toEqual(['new', 'mid']);
  expect(r.swims[0]).toMatchObject({ day: ago(3), km: 1.3, timerS: 1300, timerSText: '21:40', movingPace100S: 99.9, movingPace100SText: '1:40',
    strokeRate: 30, waterTempC: 15, stops: 1, stopS: 40, stopSText: '0:40', quality: 'ok' });
  expect(r.swims[1]).toMatchObject({ waterTempC: 17, stops: 0 });
  expect(r.summary).toMatchObject({ swims: 2, totalKm: 1.4, longestS: 1300, longestSText: '21:40', longestKm: 1.3, coldestC: 15, coldestDay: ago(3) });
  expect(r.notes).toEqual([NOTES.waterTemp, NOTES.openWaterPace]);
  const wide = await call('open_water', { weeks: 104 });
  expect(wide.swims.map((x: any) => x.id)).toEqual(['new', 'mid', 'old']);
  expect((await call('open_water', { weeks: 4 })).swims.map((x: any) => x.id)).toEqual(['new']);
});

test('open_water: temperature bands and their edges, unknown, and swims without data stay listed', async () => {
  const { root, call } = setup();
  const short = Array.from({ length: 100 }, (_, i) => ({ distanceM: i + 1, cadence: 30 }));
  [['t15', 15], ['t16', 16], ['t17', 17], ['t18', 18], ['t20', 20], ['t21', 21]].forEach(([id, t], i) =>
    addOpen(root, id as string, ago(i + 1), { samples: short, tempC: t as number, timerS: 600 + i }));
  addOpen(root, 'unknown', ago(8), { samples: short, timerS: 700 });
  addOpen(root, 'norec', ago(9), { samples: [], tempC: 19, timerS: 900, distanceM: 2000 });
  const r = await call('open_water');
  expect(r.byTemp).toEqual([
    { band: 'below 16', swims: 1, totalS: 600, totalSText: '10:00', longestS: 600, longestSText: '10:00' },
    { band: '16 to 18', swims: 2, totalS: 1203, totalSText: '20:03', longestS: 602, longestSText: '10:02' },
    { band: '18 to 20', swims: 2, totalS: 1503, totalSText: '25:03', longestS: 900, longestSText: '15:00' },
    { band: 'above 20', swims: 2, totalS: 1209, totalSText: '20:09', longestS: 605, longestSText: '10:05' },
    { band: 'unknown', swims: 1, totalS: 700, totalSText: '11:40', longestS: 700, longestSText: '11:40' },
  ]);
  const norec = r.swims.find((x: any) => x.id === 'norec');
  expect(norec).toMatchObject({ quality: 'no_records', movingPace100S: null, strokeRate: null, stops: null, stopS: null, waterTempC: 19, km: 2 });
  expect(r.summary.swims).toBe(8);
  expect(r.summary.coldestC).toBe(15);
});

test('open_water: empty root, default weeks and bad weeks rejected', async () => {
  const { call } = setup();
  const r = await call('open_water');
  expect(r).toMatchObject({ weeks: 26, swims: [], byTemp: [], summary: { swims: 0, totalKm: 0, longestS: null, coldestC: null, coldestDay: null } });
  const schema = INPUT_SCHEMAS.open_water!;
  expect(schema.safeParse({}).success).toBe(true);
  expect(schema.safeParse({ weeks: 104 }).success).toBe(true);
  expect(schema.safeParse({ weeks: 400 }).success).toBe(true);
  for (const bad of [0, 1.5, '26']) expect(schema.safeParse({ weeks: bad }).success).toBe(false);
});

test('open_water: a file with almost no strokes gives no temperature, and a short swim still has a stroke rate', async () => {
  const { root, call } = setup();
  addOpen(root, 'boat', ago(2), { samples: Array.from({ length: 100 }, (_, i) => ({ distanceM: i * 3, cadence: 0 })), tempC: 12, timerS: 600 });
  addOpen(root, 'short', ago(1), { samples: Array.from({ length: 100 }, (_, i) => ({ distanceM: i + 1, cadence: 28 })), tempC: 17, timerS: 600 });
  const r = await call('open_water');
  expect(r.swims.find((x: any) => x.id === 'boat')).toMatchObject({ quality: 'no_strokes', waterTempC: null });
  expect(r.swims.find((x: any) => x.id === 'short')).toMatchObject({ quality: 'ok', strokeRate: 28 });
  expect(r.summary).toMatchObject({ coldestC: 17, swims: 1, unconfirmed: 1, longestKm: 1 });
  expect(r.notes).toContain(NOTES.unconfirmed);
  expect(r.byTemp.map((b: any) => [b.band, b.swims])).toEqual([['16 to 18', 1]]);
});

// ---- swim facts, boat swims, cache, cold exposure ----

const boat = (n = 200) => Array.from({ length: n }, (_, i) => ({ distanceM: i * 3, cadence: 0 }));
const strokes = (n = 100) => Array.from({ length: n }, (_, i) => ({ distanceM: i + 1, cadence: 30 }));

test('fact store: merge keeps, null clears, source defaults to reported', () => {
  const r = openRecords(paths(mkdtempSync(join(tmpdir(), 'coach-fact-'))).recordsDb);
  expect(r.swimFact('x')).toBeNull();
  const f1 = r.saveSwimFact({ activityId: 'x', watchWorn: false });
  expect(f1).toMatchObject({ watchWorn: false, waterTempC: null, tempSource: null });
  expect(r.saveSwimFact({ activityId: 'x', waterTempC: 14 })).toMatchObject({ watchWorn: false, waterTempC: 14, tempSource: 'reported' });
  expect(r.saveSwimFact({ activityId: 'x', waterTempC: 13, tempSource: 'official' })).toMatchObject({ waterTempC: 13, tempSource: 'official' });
  expect(r.saveSwimFact({ activityId: 'x', watchWorn: true })).toMatchObject({ watchWorn: true, waterTempC: 13, tempSource: 'official' });
  expect(r.saveSwimFact({ activityId: 'x', waterTempC: null })).toMatchObject({ watchWorn: true, waterTempC: null, tempSource: null });
  expect(r.saveSwimFact({ activityId: 'x', watchWorn: null })).toMatchObject({ watchWorn: null });
  expect(r.swimFacts().get('x')?.activityId).toBe('x');
});

test('record_swim_facts: errors and the saved fact', async () => {
  const { root, call } = setup();
  addOpen(root, 'ow', ago(1), { samples: strokes() });
  openAnalyzed(paths(root).analyzedDb).insertActivity({ id: 'pool', source: 'garmin_export', startUtc: `${ago(1)}T08:00:00.000Z`, utcOffsetMin: 0, sport: 'swim_pool', rawSport: 'swim_pool',
    deviceKey: 'test', timerS: 600, elapsedS: 600, distanceM: 500, poolLengthM: 25, avgHr: null, hrCoverage: 0, load: null, rawPath: '/none', calcVersion: CALC_VERSION, deletedAt: null }, []);
  await expect(call('record_swim_facts', { activity_id: 'nope', watch_worn: false })).rejects.toThrow('Unknown activity');
  await expect(call('record_swim_facts', { activity_id: 'pool', watch_worn: false })).rejects.toThrow('Swim facts are for open-water swims');
  await expect(call('record_swim_facts', { activity_id: 'ow' })).rejects.toThrow('Give watch_worn or water_temp_c');
  const r = await call('record_swim_facts', { activity_id: 'ow', water_temp_c: 14.5 });
  expect(r.fact).toMatchObject({ activityId: 'ow', watchWorn: null, waterTempC: 14.5, tempSource: 'reported' });
  const schema = INPUT_SCHEMAS.record_swim_facts!;
  expect(schema.safeParse({ activity_id: 'a', water_temp_c: null }).success).toBe(true);
  for (const bad of [{ water_temp_c: 36 }, { water_temp_c: -3 }, { temp_source: 'guess' }]) expect(schema.safeParse({ activity_id: 'a', ...bad }).success).toBe(false);
});

test('a file with almost no strokes is not counted until the athlete says the watch was worn', async () => {
  const { root, call } = setup();
  addOpen(root, 'boat', ago(2), { samples: boat(), tempC: 12, timerS: 7200, distanceM: 5000 });
  addOpen(root, 'ok', ago(1), { samples: strokes(), timerS: 600, distanceM: 1000 });
  let r = await call('open_water');
  expect(r.summary).toMatchObject({ swims: 1, unconfirmed: 1, longestS: 600 });
  expect(r.swims.find((x: any) => x.id === 'boat')).toMatchObject({ quality: 'no_strokes', watch: 'unconfirmed', counted: false, waterTempC: null, tempSource: null });
  await call('record_swim_facts', { activity_id: 'boat', watch_worn: true });
  r = await call('open_water');
  expect(r.swims.find((x: any) => x.id === 'boat')).toMatchObject({ quality: 'no_strokes', watch: 'worn', counted: true, waterTempC: 12, tempSource: 'watch' });
  expect(r.summary).toMatchObject({ swims: 2, unconfirmed: 0, longestS: 7200, coldestC: 12, coldestSource: 'watch' });
  expect(r.notes).not.toContain(NOTES.unconfirmed);
});

test('watch off: the swim counts, has no stroke numbers and no wrist temperature', async () => {
  const { root, call } = setup();
  addOpen(root, 'ok', ago(1), { samples: strokes(), timerS: 600, distanceM: 1000, tempC: 15 });
  addOpen(root, 'marathon', ago(3), { samples: boat(), tempC: 25, timerS: 21600, distanceM: 20000 });
  await call('record_swim_facts', { activity_id: 'marathon', watch_worn: false });
  const r = await call('open_water');
  expect(r.swims.find((x: any) => x.id === 'marathon')).toMatchObject({ quality: 'watch_off', watch: 'not_worn', counted: true, movingPace100S: null, strokeRate: null, stops: null, stopS: null,
    waterTempC: null, tempSource: null, km: 20, timerS: 21600 });
  expect(r.summary).toMatchObject({ swims: 2, unconfirmed: 0, longestS: 21600, longestKm: 20 });
  expect(r.byTemp.find((b: any) => b.band === 'unknown')).toMatchObject({ swims: 1, totalS: 21600 });
  const s = await call('swim_review', { activity_id: 'marathon' });
  expect(s.swim.openWater).toMatchObject({ quality: 'watch_off', watch: 'not_worn', splits: [], stops: null, thirds: null, movingS: null, movingPace100S: null, strokeRate: null,
    water: { tempC: null, minTempC: null, source: null } });
  expect(s.swim.watch).toBeNull();
  expect(s.notes).toEqual(expect.arrayContaining([NOTES.watchOff, NOTES.askTemp]));
  expect(s.notes).not.toContain(NOTES.noStrokes);
});

test('the temperature of the athlete wins over the wrist and carries its source', async () => {
  const { root, call } = setup();
  addOpen(root, 'a', ago(2), { samples: fileSamples(), tempC: 12, timerS: 1300, distanceM: 1260 });
  await call('record_swim_facts', { activity_id: 'a', water_temp_c: 9, temp_source: 'thermometer' });
  const r = await call('open_water');
  expect(r.swims[0]).toMatchObject({ waterTempC: 9, tempSource: 'thermometer', watch: 'worn' });
  expect(r.summary).toMatchObject({ coldestC: 9, coldestSource: 'thermometer' });
  expect(r.notes).not.toContain(NOTES.waterTemp);
  const s = await call('swim_review');
  expect(s.swim.openWater.water).toEqual({ tempC: 9, minTempC: null, source: 'thermometer' });
  expect(s.swim.watch.waterTempC).toBe(9);
  expect(s.notes).toContain(NOTES.athleteTemp);
  expect(s.notes).not.toContain(NOTES.waterTemp);
});

test('swim_review: a settled watch temperature has source watch and a minimum; an unconfirmed boat file asks', async () => {
  const { root, call } = setup();
  addOpen(root, 'a', ago(2), { samples: fileSamples(), timerS: 1300, distanceM: 1260 });
  expect((await call('swim_review')).swim.openWater).toMatchObject({ watch: 'worn', water: { tempC: 15, minTempC: 15, source: 'watch' } });
  addOpen(root, 'boat', ago(1), { samples: boat(), tempC: 12 });
  const s = await call('swim_review', { activity_id: 'boat' });
  expect(s.swim.openWater).toMatchObject({ quality: 'no_strokes', watch: 'unconfirmed', water: { tempC: null, source: null } });
  expect(s.notes).toEqual(expect.arrayContaining([NOTES.noStrokes, NOTES.askTemp]));
});

test('the summary is cached: a second call does not read the file', async () => {
  const { root, call } = setup();
  addOpen(root, 'a', ago(2), { samples: fileSamples(), timerS: 1300, distanceM: 1260 });
  const first = await call('open_water');
  rmSync(join(root, 'a.fit'));
  const second = await call('open_water');
  expect(second.swims[0]).toMatchObject({ quality: 'ok', strokeRate: 30, waterTempC: 15, stops: 1 });
  expect(second).toEqual(first);
  expect(openAnalyzed(paths(root).analyzedDb).owSummary('a', OW_SUMMARY_VERSION)).toMatchObject({ quality: 'ok', wristTempC: 15 });
  expect(openAnalyzed(paths(root).analyzedDb).owSummary('a', OW_SUMMARY_VERSION + 1)).toBeNull();
});

test('a missing file gives no_records and is not cached', async () => {
  const { root, call } = setup();
  addOpen(root, 'a', ago(2), { samples: strokes() });
  rmSync(join(root, 'a.fit'));
  const r = await call('open_water');
  expect(r.swims[0]).toMatchObject({ quality: 'no_records', watch: 'unconfirmed', counted: true });
  expect(openAnalyzed(paths(root).analyzedDb).owSummary('a', OW_SUMMARY_VERSION)).toBeNull();
});

test('cold_exposure: windows, bands, daysSince, sources, weeks and notes', async () => {
  const { root, call } = setup();
  addOpen(root, 'w1', ago(2), { samples: strokes(), tempC: 15, timerS: 3600 });
  addOpen(root, 'w2', ago(40), { samples: strokes(), tempC: 19, timerS: 5400 });
  addOpen(root, 'w3', ago(200), { samples: strokes(), timerS: 1000 });
  addOpen(root, 'w4', ago(10), { samples: strokes(), tempC: 16, timerS: 1200 });
  await call('record_swim_facts', { activity_id: 'w4', water_temp_c: 16, temp_source: 'official' });
  const r = await call('cold_exposure');
  expect(r.windows.map((w: any) => w.days)).toEqual([30, 90, 365, 'all']);
  expect(r.windows[0].bands.map((b: any) => [b.band, b.swims, b.totalS])).toEqual([['below 16', 1, 3600], ['16 to 18', 1, 1200]]);
  expect(r.windows[1].bands.map((b: any) => b.band)).toEqual(['below 16', '16 to 18', '18 to 20']);
  expect(r.windows[3].bands.map((b: any) => b.band)).toEqual(['below 16', '16 to 18', '18 to 20', 'unknown']);
  expect(r.windows[0].bands[0]).toMatchObject({ totalSText: '1:00:00', longestSText: '1:00:00' });
  expect(r.bands[0]).toMatchObject({ band: 'below 16', swims: 1, lastDay: ago(2), daysSince: 2, longestS: 3600, longestDay: ago(2), longestSource: 'watch' });
  expect(r.bands[1]).toMatchObject({ band: '16 to 18', daysSince: 10, longestSource: 'official' });
  expect(r.bands.at(-1)).toMatchObject({ band: 'unknown', swims: 1, longestSource: null });
  expect(r.sources).toEqual({ thermometer: 0, official: 1, reported: 0, watch: 2, unknown: 1 });
  expect(r.target).toBeNull();
  expect(r.weeks).toHaveLength(26);
  expect(r.weeks[0].start < r.weeks[25].start).toBe(true);
  const hours = (r.weeks as any[]).reduce((s, w) => s + Object.values<number>(w.hours).reduce((x, y) => x + y, 0), 0);
  expect(hours).toBeCloseTo((3600 + 5400 + 1200) / 3600 + 1000 / 3600, 0);
  expect(r.notes).toEqual([COLD_NOTES.record, COLD_NOTES.evidence, COLD_NOTES.comfort, COLD_NOTES.limits, NOTES.waterTemp]);
  expect(JSON.stringify({ ...r, notes: [] })).not.toMatch(/score|ready|status|percent/i);
});

test('cold_exposure: the target is saved, counts a temperature on the edge, and is read again', async () => {
  const { root, call } = setup();
  addOpen(root, 'e16', ago(5), { samples: strokes(), timerS: 1800 });
  await call('record_swim_facts', { activity_id: 'e16', water_temp_c: 16, temp_source: 'thermometer' });
  addOpen(root, 'e17', ago(50), { samples: strokes(), timerS: 2400 });
  await call('record_swim_facts', { activity_id: 'e17', water_temp_c: 17 });
  const r = await call('cold_exposure', { at_or_below_c: 16 });
  expect(r.bands.map((b: any) => b.band)).toEqual(['16 to 18']);
  expect(r.target).toMatchObject({ atOrBelowC: 16, swims30: 1, swims90: 1, swims365: 1, totalS365: 1800, totalS365Text: '30:00', longestS: 1800, longestDay: ago(5), longestSource: 'thermometer', lastDay: ago(5), daysSince: 5 });
  expect(openRecords(paths(root).recordsDb).setting('cold_target_c')).toBe('16');
  expect((await call('cold_exposure')).target).toMatchObject({ atOrBelowC: 16, swims365: 1 });
  expect((await call('cold_exposure', { at_or_below_c: 18 })).target).toMatchObject({ atOrBelowC: 18, swims30: 1, swims90: 2, swims365: 2, totalS365: 4200 });
  expect((await call('cold_exposure', { at_or_below_c: 10 })).target).toMatchObject({ swims365: 0, longestS: null, lastDay: null, daysSince: null });
  expect(INPUT_SCHEMAS.cold_exposure!.safeParse({ at_or_below_c: 31 }).success).toBe(false);
  await expect(call('cold_exposure', { at_or_below_c: 31 })).rejects.toThrow();
});

test('cold_exposure: the ask list holds unconfirmed and unknown-temperature swims, longest first', async () => {
  const { root, call } = setup();
  addOpen(root, 'boat', ago(3), { samples: boat(), timerS: 600 });
  addOpen(root, 'norec', ago(4), { samples: [], timerS: 7200 });
  addOpen(root, 'short', ago(5), { samples: strokes(), timerS: 900 });
  addOpen(root, 'noTemp', ago(6), { samples: strokes(), timerS: 3600 });
  addOpen(root, 'known', ago(7), { samples: strokes(), timerS: 3600, tempC: 15 });
  const r = await call('cold_exposure');
  expect(r.ask.map((x: any) => [x.id, x.why])).toEqual([['norec', 'watch_unconfirmed'], ['noTemp', 'temperature_unknown'], ['boat', 'watch_unconfirmed']]);
  expect(r.ask[0]).toMatchObject({ day: ago(4), timerS: 7200, timerSText: '2:00:00' });
  expect(r.sources.unknown).toBe(3);
});

test('cold_exposure: the ask list puts the swims of the last year first and keeps an old swim only when it is long', async () => {
  const { root, call } = setup();
  addOpen(root, 'oldLong', ago(900), { samples: [], timerS: 5 * 3600 });
  addOpen(root, 'oldShort', ago(800), { samples: [], timerS: 3600 });
  addOpen(root, 'oldNoTemp', ago(700), { samples: strokes(), timerS: 5 * 3600 });
  addOpen(root, 'dip', ago(20), { samples: boat(), timerS: 600 });
  const r = await call('cold_exposure');
  expect(r.ask.map((x: any) => x.id)).toEqual(['dip', 'oldLong']);
});

test('swim_review: a swim with the watch off the athlete has no heart rate and no training effect', async () => {
  const { root, call } = setup();
  addOpen(root, 'b', ago(3), { samples: boat(), timerS: 7200 });
  await call('record_swim_facts', { activity_id: 'b', watch_worn: false, water_temp_c: 17 });
  const r = await call('swim_review', { activity_id: 'b' });
  expect(r.swim.avgHr).toBeNull();
  expect(r.swim.watch).toEqual({ aerobicEffect: null, anaerobicEffect: null, waterTempC: 17 });
  expect(r.notes.some((n: string) => n.startsWith('Heart rate'))).toBe(false);
});

test('cold_exposure: an empty root gives an empty record', async () => {
  const { call } = setup();
  const r = await call('cold_exposure');
  expect(r).toMatchObject({ windows: expect.any(Array), bands: [], target: null, ask: [], sources: { watch: 0, unknown: 0 } });
  expect(r.weeks).toHaveLength(26);
  expect(r.notes).toEqual([COLD_NOTES.record, COLD_NOTES.evidence, COLD_NOTES.comfort, COLD_NOTES.limits]);
});
