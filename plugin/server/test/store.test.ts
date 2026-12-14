import { afterEach, beforeEach, expect, test } from 'vitest';
import fs from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import os from 'node:os';
import path from 'node:path';
import { paths } from '../src/paths.js';
import { openAnalyzed, type AnalyzedStore } from '../src/store/analyzed.js';
import { openRecords } from '../src/store/records.js';
import { storeRaw } from '../src/store/raw.js';
import { CALC_VERSION, type Activity } from '../src/types.js';

let root: string;
let p: ReturnType<typeof paths>;
let s: AnalyzedStore;

const a1: Activity = {
  id: 'a1', source: 'garmin_export', startUtc: '2027-04-11T21:30:00Z', utcOffsetMin: 120,
  sport: 'swim_pool', rawSport: 'swimming/lapSwimming', deviceKey: 'garmin:1', timerS: 1800,
  elapsedS: 1900, distanceM: 1000, poolLengthM: 25, avgHr: 130, hrCoverage: 1, load: 80,
  rawPath: '/r/a1.fit', calcVersion: CALC_VERSION, deletedAt: null,
};

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'coach-store-'));
  p = paths(root);
  s = openAnalyzed(p.analyzedDb);
});
afterEach(() => fs.rmSync(root, { recursive: true, force: true }));

test('a failed transaction leaves no rows', () => {
  expect(() => s.tx(() => { s.insertActivity(a1, []); throw new Error('x'); })).toThrow();
  expect(s.activities({})).toEqual([]);
});

test('insert, query and filter activities and lengths', () => {
  s.insertActivity(a1, [{ activityId: 'a1', idx: 0, timerS: 28, strokes: 14, stroke: 'freestyle', cadence: 30, active: true }]);
  expect(s.hasActivity('a1')).toBe(true);
  expect(s.hasActivity('zz')).toBe(false);
  expect(s.activities({ sports: ['swim_pool'] })).toEqual([a1]);
  expect(s.activities({ sports: ['run'] })).toEqual([]);
  expect(s.activities({ fromUtc: '2027-04-12T00:00:00Z' })).toEqual([]);
  expect(s.activities({ toUtc: '2027-04-12T00:00:00Z' })).toHaveLength(1);
  expect(s.lengths(['a1'])).toHaveLength(1);
  expect(s.lengths(['a1'])[0]).toMatchObject({ active: true, strokes: 14 });
  expect(s.lengths([])).toEqual([]);
});

test('upsertWellness keeps existing values when the new one is null', () => {
  s.upsertWellness({ day: '2027-04-13', restingHr: 52, hrvMs: null, sleepH: null, bodyBattery: null, steps: null, intensityMin: null, stressAvg: null });
  s.upsertWellness({ day: '2027-04-13', restingHr: null, hrvMs: 49, sleepH: null, bodyBattery: null, steps: null, intensityMin: null, stressAvg: null });
  expect(s.wellness('2027-04-13', '2027-04-13')[0]).toMatchObject({ restingHr: 52, hrvMs: 49 });
});

test('meta round trip', () => {
  expect(s.meta('k')).toBeNull();
  s.setMeta('k', 'v');
  s.setMeta('k', 'w');
  expect(s.meta('k')).toBe('w');
});

test('deleting analyzed.db does not touch athlete records', () => {
  const r = openRecords(p.recordsDb);
  r.addNote({ kind: 'health', day: '2027-04-13', text: 'sample note' });
  fs.rmSync(p.analyzedDb); openAnalyzed(p.analyzedDb);
  expect(openRecords(p.recordsDb).notes('health')).toHaveLength(1);
});

test('records: settings and page addresses', () => {
  const r = openRecords(p.recordsDb);
  expect(r.setting('timezone')).toBeNull();
  r.setSetting('timezone', 'Europe/Athens');
  expect(r.setting('timezone')).toBe('Europe/Athens');
  r.setPageAddress('dashboard', 'abc', 'https://x/abc');
  expect(r.pageAddress('dashboard')).toEqual({ slug: 'abc', url: 'https://x/abc' });
  expect(r.pageAddress('nope')).toBeNull();
  const n = r.addNote({ kind: 'life', day: '2027-04-13', text: 'sample' });
  expect(n.id).toBeGreaterThan(0);
  expect(r.notes()).toHaveLength(1);
  expect(r.notes('health')).toHaveLength(0);
});

test('storeRaw copies, is idempotent, and refuses different bytes', () => {
  const src = path.join(root, 'in', 'f.fit');
  fs.mkdirSync(path.dirname(src), { recursive: true });
  fs.writeFileSync(src, Buffer.from([1, 2, 3]));
  const dest = storeRaw(root, 'export', src);
  expect(dest).toBe(path.join(root, 'raw', 'garmin', 'export', 'f.fit'));
  expect(fs.readFileSync(dest)).toEqual(Buffer.from([1, 2, 3]));
  expect(storeRaw(root, 'export', src)).toBe(dest);
  fs.writeFileSync(src, Buffer.from([9, 9]));
  expect(() => storeRaw(root, 'export', src)).toThrow();
  expect(fs.readFileSync(dest)).toEqual(Buffer.from([1, 2, 3]));
});
test('openRecords adds the felt column to an old session_account table', () => {
  const f = path.join(path.dirname(p.recordsDb), 'old-account.db');
  const old = new DatabaseSync(f);
  old.exec('CREATE TABLE session_account (activity_id TEXT PRIMARY KEY, prescribed INTEGER NOT NULL, plan TEXT NOT NULL, done TEXT NOT NULL, effort INTEGER, created_at TEXT NOT NULL)');
  old.prepare('INSERT INTO session_account VALUES (?,?,?,?,?,?)').run('a1', 1, 'plan', 'done', null, '2027-01-01T00:00:00Z');
  old.close();
  const r = openRecords(f);
  expect(r.account('a1')).toMatchObject({ done: 'done', felt: '' });
  r.close();
});
test('openRecords adds the sendoffs column to an old goal table', () => {
  const f = path.join(path.dirname(p.recordsDb), 'old-goal.db');
  const old = new DatabaseSync(f);
  old.exec('CREATE TABLE goal (id INTEGER PRIMARY KEY AUTOINCREMENT, title TEXT NOT NULL, day TEXT, details TEXT NOT NULL, created_at TEXT NOT NULL, removed_at TEXT)');
  old.prepare('INSERT INTO goal (title, day, details, created_at) VALUES (?,?,?,?)').run('Old goal', null, '', '2027-01-01T00:00:00Z');
  old.close();
  const r = openRecords(f);
  expect(r.goals()).toMatchObject([{ title: 'Old goal', sendoffs: [] }]);
  r.close();
});

test('an analyzed file with the older wellness table gets the new columns; its rows stay', () => {
  const file = path.join(root, 'old.db');
  const old = new DatabaseSync(file);
  old.exec('CREATE TABLE wellness_day (day TEXT PRIMARY KEY, resting_hr REAL, hrv_ms REAL, sleep_h REAL, body_battery REAL)');
  old.prepare('INSERT INTO wellness_day VALUES (?,?,?,?,?)').run('2027-04-01', 50, 60, 7, 80);
  old.close();
  const n = openAnalyzed(file);
  expect(n.wellness('2027-04-01', '2027-04-01')).toEqual([{ day: '2027-04-01', restingHr: 50, hrvMs: 60, sleepH: 7, bodyBattery: 80, steps: null, intensityMin: null, stressAvg: null }]);
  n.upsertWellness({ day: '2027-04-01', restingHr: null, hrvMs: null, sleepH: null, bodyBattery: null, steps: 4000, intensityMin: 20, stressAvg: 30 });
  n.upsertWellness({ day: '2027-04-01', restingHr: null, hrvMs: null, sleepH: null, bodyBattery: null, steps: null, intensityMin: null, stressAvg: null });
  expect(n.wellness('2027-04-01', '2027-04-01')[0]).toMatchObject({ restingHr: 50, steps: 4000, intensityMin: 20, stressAvg: 30 });
  n.close();
  openAnalyzed(file).close(); // opening again does not add the columns twice
});
