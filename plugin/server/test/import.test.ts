import { mkdirSync, mkdtempSync, readdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { beforeEach, expect, test } from 'vitest';
import { importExport } from '../src/ingest/import-export.js';
import { buildTools } from '../src/index.js';
import { paths } from '../src/paths.js';
import { openAnalyzed } from '../src/store/analyzed.js';
import { hrvFit, junkFile, monitoringFit, poolSwimFit, runFit, settingsFit, sleepFit } from './fixtures/make-fit.js';

const ZONE = 'Europe/Athens';
let root: string;
let dir: string;
const lengths = [{ timerS: 28, strokes: 14, stroke: 'freestyle' }];

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'coach-imp-root-'));
  dir = mkdtempSync(join(tmpdir(), 'coach-imp-src-'));
  const sub = join(dir, 'DI_CONNECT', 'files');
  mkdirSync(sub, { recursive: true });
  const put = (n: string, b: Buffer) => writeFileSync(join(sub, n), b);
  put('swim1.fit', poolSwimFit({ start: new Date('2027-04-11T21:30:00Z'), utcOffsetMin: 180, poolLengthM: 25, lengths }));
  put('swim2.fit', poolSwimFit({ start: new Date('2027-04-13T05:30:00Z'), utcOffsetMin: 180, poolLengthM: 25, lengths }));
  put('run1.fit', runFit({ start: new Date('2027-04-14T05:30:00Z'), utcOffsetMin: 180 }));
  put('mon.fit', monitoringFit({ day: new Date('2027-04-12T10:00:00Z'), restingHr: 52 }));
  put('sleep.fit', sleepFit({ levels: [
    { at: new Date('2027-04-12T20:40:00Z'), level: 'light' }, { at: new Date('2027-04-13T03:20:00Z'), level: 'awake' }] }));
  put('notes.txt', junkFile());
  put('settings.fit', settingsFit());
});

test('imports activities and wellness, skips and counts other files', () => {
  expect(importExport(root, dir, { zone: ZONE })).toMatchObject({ files: 7, activities: 3, wellnessFiles: 2,
    duplicates: 0, skipped: { not_fit: 1, other_file_type: 1 }, failed: [] });
});
test('a second import adds nothing', () => {
  importExport(root, dir, { zone: ZONE });
  expect(importExport(root, dir, { zone: ZONE })).toMatchObject({ activities: 0, duplicates: 3 });
});
test('a failure inside the transaction leaves the analyzed store unchanged, and the next run completes', () => {
  const real = openAnalyzed(paths(root).analyzedDb);
  let calls = 0;
  const bad = Object.create(real);
  bad.insertActivity = (...a: Parameters<typeof real.insertActivity>) => {
    if (++calls === 2) throw new Error('boom');
    return real.insertActivity(...a);
  };
  expect(() => importExport(root, dir, { zone: ZONE, store: bad })).toThrow('boom');
  expect(openAnalyzed(paths(root).analyzedDb).activities({})).toEqual([]);
  expect(readdirSync(join(paths(root).raw, 'garmin', 'garmin_export'))).toEqual([]);
  expect(importExport(root, dir, { zone: ZONE })).toMatchObject({ activities: 3 });
  expect(openAnalyzed(paths(root).analyzedDb).activities({})).toHaveLength(3);
});
test('a file that fails to decode is listed and aborts nothing', () => {
  writeFileSync(join(dir, 'broken.fit'), Buffer.concat([poolSwimFit({ start: new Date('2027-05-01T05:30:00Z'), utcOffsetMin: 0, lengths }).subarray(0, 40)]));
  const r = importExport(root, dir, { zone: ZONE });
  expect(r.activities).toBe(3);
  expect(r.files).toBe(8);
  expect(r.failed.length + Object.values(r.skipped).reduce((a, b) => a + b, 0)).toBe(3);
});
test('wellness days land in the store, sleep on the wake-up day', () => {
  importExport(root, dir, { zone: ZONE });
  const days = openAnalyzed(paths(root).analyzedDb).wellness('2027-04-01', '2027-04-30');
  expect(days.find((d) => d.day === '2027-04-12')?.restingHr).toBe(52);
  expect(days.find((d) => d.day === '2027-04-13')?.sleepH).toBe(6.7);
});
test('the tool result holds counts only', async () => {
  const r = await buildTools(root).import_export!({ path: dir });
  expect(JSON.stringify(r)).not.toMatch(/\.fit/);
  expect(r).toMatchObject({ activities: 3 });
});
