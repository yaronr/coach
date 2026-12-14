import { mkdtempSync, writeFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { expect, test } from 'vitest';
import { buildTools, INPUT_SCHEMAS } from '../src/index.js';
import { paths } from '../src/paths.js';
import { openAnalyzed } from '../src/store/analyzed.js';
import { openRecords } from '../src/store/records.js';
import { cssPace100 } from '../src/metrics/css.js';
import { RATE_BAND, repEfficiency, setEfficiency, STROKE_BAND } from '../src/metrics/efficiency.js';
import { weeklyTrend, type Week } from '../src/physiology.js';
import { readWatch } from '../src/fit/watch.js';
import { CALC_VERSION, type Activity, type Length } from '../src/types.js';
import { poolSwimFit } from './fixtures/make-fit.js';
import { addOpenSwim, addRepSwim } from './fixtures/page-data.js';

const ago = (n: number) => new Date(Date.now() - n * 86400000).toISOString().slice(0, 10);
const len = (timerS: number, strokes: number | null, cadence: number | null = 30): Length =>
  ({ activityId: 'x', idx: 0, timerS, strokes, stroke: 'freestyle', cadence, active: true });

function setup() {
  const root = mkdtempSync(join(tmpdir(), 'coach-phys-'));
  openRecords(paths(root).recordsDb).setSetting('timezone', 'UTC');
  const tools = buildTools(root);
  return { root, tools, call: (name: string, args: object = {}) => tools[name]!(args) as Promise<any> };
}

/** A pool swim of reps [metres, secondsPerLength, strokesPerLength, cadence], 20 s rest after each rep. */
function addSwim(root: string, id: string, day: string, reps: [number, number, number | null, number | null][], opts: { stroke?: string; poolM?: number; rawPath?: string } = {}) {
  const pool = opts.poolM ?? 25, lengths: Length[] = [];
  let idx = 0, timer = 0;
  for (const [m, t, spl, cad] of reps) {
    for (let j = 0; j < m / pool; j++) { lengths.push({ activityId: id, idx: idx++, timerS: t, strokes: spl, stroke: opts.stroke ?? 'freestyle', cadence: cad, active: true }); timer += t; }
    lengths.push({ activityId: id, idx: idx++, timerS: 20, strokes: null, stroke: null, cadence: null, active: false });
  }
  const a: Activity = { id, source: 'garmin_export', startUtc: `${day}T08:00:00.000Z`, utcOffsetMin: 0, sport: 'swim_pool', rawSport: 'swim_pool', deviceKey: 'test',
    timerS: timer, elapsedS: timer, distanceM: reps.reduce((s, r) => s + r[0], 0), poolLengthM: pool, avgHr: 130, hrCoverage: 1, load: 50,
    rawPath: opts.rawPath ?? `raw/${id}.fit`, calcVersion: CALC_VERSION, deletedAt: null };
  openAnalyzed(paths(root).analyzedDb).insertActivity(a, lengths);
}

test('repEfficiency: swolf, rate and metres per stroke are medians; no strokes gives null', () => {
  const e = repEfficiency([len(20, 16), len(22, 18), len(21, 17)], 25);
  expect(e).toEqual({ swolf: 38, strokeRate: 30, strokeM: 25 / 17 });
  expect(repEfficiency([len(20, null, null)], 25)).toEqual({ swolf: null, strokeRate: null, strokeM: null });
  expect(repEfficiency([len(20, 0)], 25).strokeM).toBeNull();
});

test('setEfficiency: drift bands, and no drift for a set under 3 reps', () => {
  const r = (x: number | null) => [{ strokeRate: x }];
  expect(STROKE_BAND).toBe(1);
  expect(RATE_BAND).toBe(1.5);
  expect(setEfficiency(r(30), r(30), 16, 17, 6)).toMatchObject({ strokeDrift: 'steady', rateDrift: 'steady' });
  expect(setEfficiency(r(30), r(28), 16, 17.5, 6)).toMatchObject({ strokeDrift: 'more_strokes', rateDrift: 'drops' });
  expect(setEfficiency(r(30), r(31.6), 16, 14.5, 6)).toMatchObject({ strokeDrift: 'fewer_strokes', rateDrift: 'rises' });
  expect(setEfficiency(r(null), r(30), null, 16, 6)).toMatchObject({ strokeDrift: 'no_data', rateDrift: 'no_data', rateLast: 30 });
  expect(setEfficiency(r(30), r(25), 16, 20, 2)).toMatchObject({ strokeDrift: 'no_data', rateDrift: 'no_data' });
});

test('swim_review: reps and main set carry the efficiency fields', async () => {
  const { root, call } = setup();
  addRepSwim(root, 'new', ago(2), 8, () => 22);
  const r = await call('swim_review');
  expect(r.swim.reps[0]).toMatchObject({ swolf: 38, strokeRate: 30, strokeM: 1.6 });
  expect(r.swim.main.efficiency).toEqual({ splFirst: 16, splLast: 17, rateFirst: 30, rateLast: 30, strokeDrift: 'steady', rateDrift: 'steady' });
});

test('swim_review: a rep without strokes and a mixed-stroke rep', async () => {
  const { root, call } = setup();
  addSwim(root, 'ns', ago(1), [[100, 22, null, null], [100, 22, null, null], [100, 22, null, null]]);
  const r = await call('swim_review');
  expect(r.swim.reps[0]).toMatchObject({ swolf: null, strokeRate: null, strokeM: null });
  expect(r.swim.main.efficiency).toMatchObject({ strokeDrift: 'no_data', rateDrift: 'no_data' });
  expect(r.swim.watch).toBeNull();
});

test('swim_review: open water has no efficiency and no watch for a missing file', async () => {
  const { root, call } = setup();
  addOpenSwim(root, 'ow', ago(1));
  const r = await call('swim_review');
  expect(r.swim).toMatchObject({ sport: 'swim_open', reps: [], main: null, watch: null });
});

test('readWatch: reads effects and water temperature, never throws', () => {
  const dir = mkdtempSync(join(tmpdir(), 'coach-watch-'));
  const file = join(dir, 'a.fit');
  writeFileSync(file, poolSwimFit({ start: new Date('2027-04-01T08:00:00Z'), utcOffsetMin: 0, poolLengthM: 25, trainingEffect: 3.2, anaerobicEffect: 1.1, temperatureC: 27 }));
  expect(readWatch(file)).toEqual({ aerobicEffect: 3.2, anaerobicEffect: 1.1, waterTempC: 27 });
  const none = join(dir, 'b.fit');
  writeFileSync(none, poolSwimFit({ start: new Date('2027-04-01T08:00:00Z'), utcOffsetMin: 0, poolLengthM: 25 }));
  expect(readWatch(none)).toBeNull();
  const junk = join(dir, 'c.fit');
  writeFileSync(junk, 'not a fit file');
  expect(readWatch(junk)).toBeNull();
  expect(readWatch(join(dir, 'missing.fit'))).toBeNull();
});

test('swim_review: watch data and the water temperature note', async () => {
  const { root, call } = setup();
  const dir = mkdtempSync(join(tmpdir(), 'coach-watch-'));
  const file = join(dir, 'a.fit');
  writeFileSync(file, poolSwimFit({ start: new Date('2027-04-01T08:00:00Z'), utcOffsetMin: 0, poolLengthM: 25, trainingEffect: 3.2, anaerobicEffect: 1.1, temperatureC: 27 }));
  addSwim(root, 'w', ago(1), [[100, 22, 16, 30], [100, 22, 16, 30]], { rawPath: file });
  const r = await call('swim_review');
  expect(r.swim.watch).toEqual({ aerobicEffect: 3.2, anaerobicEffect: 1.1, waterTempC: 27 });
  expect(r.notes).toContain('Water temperature is from the watch on the wrist, a guide only.');
});

test('record_css_test: stores a test with pace and text, default day is today', async () => {
  const { call } = setup();
  const r = await call('record_css_test', { t400: '6:40', t200: '3:00' });
  expect(r.test).toEqual({ day: ago(0), t400S: 400, t400SText: '6:40', t200S: 180, t200SText: '3:00', pace100S: 110, pace100SText: '1:50' });
  expect((await call('record_css_test', { t400: '6:40', t200: '3:00', day: ago(3) })).test.day).toBe(ago(3));
});

test('record_css_test: refuses bad text, out of range times and a 400 that is not slower than the 200', async () => {
  const { call } = setup();
  await expect(call('record_css_test', { t400: 'fast', t200: '3:00' })).rejects.toThrow(/Bad 400 m time/);
  await expect(call('record_css_test', { t400: '6:40', t200: '3:5' })).rejects.toThrow(/Bad 200 m time/);
  await expect(call('record_css_test', { t400: '0:59', t200: '1:00' })).rejects.toThrow(/Bad 400 m time/);
  await expect(call('record_css_test', { t400: '30:01', t200: '3:00' })).rejects.toThrow(/Bad 400 m time/);
  await expect(call('record_css_test', { t400: '6:00', t200: '3:00' })).rejects.toThrow(/more than twice/);
  await expect(call('record_css_test', { t400: '5:00', t200: '3:00' })).rejects.toThrow(/slower than the 200 m pace/);
  await expect(call('record_css_test', { t400: '6:40', t200: '3:00', day: 'today' })).rejects.toThrow(/Bad day/);
  for (const day of ['2026-02-31', '2026-13-45', '2099-01-01']) await expect(call('record_css_test', { t400: '6:40', t200: '3:00', day })).rejects.toThrow(/Bad day/);
  expect((await call('physiology')).css).toBeNull();
  expect(cssPace100(400, 200)).toBeNull();
  expect(INPUT_SCHEMAS.record_css_test!.safeParse({ t400: '6:40', t200: '3:00', day: '2027-1-2' }).success).toBe(false);
});

test('physiology on an empty root', async () => {
  const { call } = setup();
  const r = await call('physiology');
  expect(r).toMatchObject({ css: null, goals: [], weeks: [], basis: null, trend: { strokesPerLength: 'no_data', pace: 'no_data' } });
  expect(r.notes).toHaveLength(4);
});

test('physiology: the latest test, its age and the goal pace against it', async () => {
  const { root, call } = setup();
  openRecords(paths(root).recordsDb).saveGoal({ title: '8 x 100 m freestyle', day: null, details: '' });
  addRepSwim(root, 'a', ago(3), 8, () => 28);
  await call('record_css_test', { t400: '7:00', t200: '3:20', day: ago(30) });
  await call('record_css_test', { t400: '6:40', t200: '3:00', day: ago(10) });
  const r = await call('physiology');
  expect(r.css).toEqual({ kind: 'test', day: ago(10), ageDays: 10, pace100S: 110, pace100SText: '1:50', t400S: 400, t400SText: '6:40', t200S: 180, t200SText: '3:00' });
  expect(r.goals).toEqual([{ title: '8 x 100 m freestyle', pace100S: 112, pace100SText: '1:52', vsCssS: 2, vsCssSText: '+2.0 s' }]);
});

test('physiology: a goal has no vsCssS without a test, and no estimate exists', async () => {
  const { root, call } = setup();
  openRecords(paths(root).recordsDb).saveGoal({ title: '8 x 100 m freestyle', day: null, details: '' });
  addRepSwim(root, 'a', ago(3), 8, () => 28);
  const r = await call('physiology');
  expect(r.goals[0].vsCssS).toBeUndefined();
  expect(r.goals[0].pace100S).toBe(112);
  expect(r.css).toBeNull();
  expect('cssEstimate' in r).toBe(false);
});

test('physiology: weeks hold medians of the dominant stroke and most used pool length, open water is left out', async () => {
  const { root, call } = setup();
  addSwim(root, 'a', ago(1), [[100, 25, 17, 31], [100, 25, 19, 31], [100, 25, 18, 31]]);
  addSwim(root, 'b', ago(1), [[100, 20, 10, 40]], { poolM: 50 });
  addSwim(root, 'c', ago(1), [[100, 20, 10, 40]], { stroke: 'breaststroke' });
  addOpenSwim(root, 'ow', ago(1));
  const r = await call('physiology');
  expect(r.basis).toEqual({ stroke: 'freestyle', poolLengthM: 25 });
  expect(r.weeks).toHaveLength(1);
  expect(r.weeks[0]).toMatchObject({ lengths: 12, pace100S: 100, pace100SText: '1:40', strokesPerLength: 18, strokeRate: 31, swolf: 43 });
  expect(r.trend).toEqual({ strokesPerLength: 'no_data', pace: 'no_data' });
});

test('weeklyTrend: first half against second half, bands and no_data under 4 weeks', () => {
  const wk = (spl: number, pace: number): Week => ({ week: 'w', lengths: 10, pace100S: pace, strokesPerLength: spl, strokeRate: 30, swolf: 40 });
  expect(weeklyTrend([wk(18, 100), wk(18, 100), wk(18.4, 100.5), wk(18.4, 100.5)])).toEqual({ strokesPerLength: 'steady', pace: 'steady' });
  expect(weeklyTrend([wk(18, 100), wk(18, 100), wk(19, 98), wk(19, 98)])).toEqual({ strokesPerLength: 'up', pace: 'faster' });
  expect(weeklyTrend([wk(19, 98), wk(19, 98), wk(18, 100), wk(18, 100)])).toEqual({ strokesPerLength: 'down', pace: 'slower' });
  expect(weeklyTrend([wk(18, 100), wk(19, 98), wk(19, 98)])).toEqual({ strokesPerLength: 'no_data', pace: 'no_data' });
});

test('an old records.db without css_test gets the table, export_all copies it, delete_all clears it', async () => {
  const root = mkdtempSync(join(tmpdir(), 'coach-old-'));
  const db = new DatabaseSync(paths(root).recordsDb);
  db.exec("CREATE TABLE note (id INTEGER PRIMARY KEY AUTOINCREMENT, kind TEXT NOT NULL, day TEXT NOT NULL, text TEXT NOT NULL, created_at TEXT NOT NULL); CREATE TABLE setting (key TEXT PRIMARY KEY, value TEXT NOT NULL);");
  db.close();
  const tools = buildTools(root);
  expect((await tools.physiology!({}) as any).css).toBeNull();
  await tools.record_css_test!({ t400: '6:40', t200: '3:00' });
  const dest = join(mkdtempSync(join(tmpdir(), 'coach-dest-')), 'out');
  await tools.export_all!({ destination: dest });
  const copy = new DatabaseSync(join(dest, 'records.db'));
  expect(copy.prepare('SELECT t400_s, t200_s FROM css_test').all()).toEqual([{ t400_s: 400, t200_s: 180 }]);
  copy.close();
  await tools.delete_all!({ confirm: ((await tools.delete_all!({})) as any).code });
  expect(existsSync(root)).toBe(false);
  expect(((await tools.physiology!({})) as any).css).toBeNull();
});
