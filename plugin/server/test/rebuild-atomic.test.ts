import { existsSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { beforeEach, expect, test, vi } from 'vitest';

// The store that rebuild writes into (path ends in .rebuild) fails on its first activity.
const fail = vi.hoisted(() => ({ on: false }));
vi.mock('../src/store/analyzed.js', async (orig) => {
  const real = await orig<typeof import('../src/store/analyzed.js')>();
  return {
    ...real,
    openAnalyzed: (file: string) => {
      const s = real.openAnalyzed(file);
      if (fail.on && file.endsWith('.rebuild')) s.insertActivity = () => { throw new Error('disk full'); };
      return s;
    },
  };
});

const { rebuild } = await import('../src/admin.js');
const { importExport } = await import('../src/ingest/import-export.js');
const { paths } = await import('../src/paths.js');
const { openAnalyzed } = await import('../src/store/analyzed.js');
const { openRecords } = await import('../src/store/records.js');
const { poolSwimFit } = await import('./fixtures/make-fit.js');

let root: string;
const ZONE = 'Europe/Athens';
const API_DAY = { day: '2027-03-01', restingHr: 48, hrvMs: 71, sleepH: 7.5, bodyBattery: 82, steps: 9100, intensityMin: 34, stressAvg: 27 };

beforeEach(() => {
  fail.on = false;
  root = mkdtempSync(join(tmpdir(), 'coach-atomic-root-'));
  const src = mkdtempSync(join(tmpdir(), 'coach-atomic-src-'));
  writeFileSync(join(src, 's1.fit'), poolSwimFit({ start: new Date('2027-04-11T21:30:00Z'), utcOffsetMin: 180, poolLengthM: 25,
    lengths: [{ timerS: 28, strokes: 14, stroke: 'freestyle' }] }));
  openRecords(paths(root).recordsDb).setSetting('timezone', ZONE);
  importExport(root, src, { zone: ZONE });
  const s = openAnalyzed(paths(root).analyzedDb);
  s.upsertWellness(API_DAY);
  s.setMeta('summary_back', '2025-06-01');
  s.close();
});

test('a failed rebuild leaves the old analyzed.db as it was and no temp file', () => {
  fail.on = true;
  expect(() => rebuild(root)).toThrow('disk full');
  fail.on = false;
  const s = openAnalyzed(paths(root).analyzedDb);
  expect(s.activities({})).toHaveLength(1);
  expect(s.wellness('2027-03-01', '2027-03-01')).toEqual([API_DAY]);
  expect(s.meta('summary_back')).toBe('2025-06-01');
  s.close();
  for (const suffix of ['', '-journal', '-wal', '-shm']) expect(existsSync(paths(root).analyzedDb + '.rebuild' + suffix)).toBe(false);
});

test('rebuild ignores a temp file that an earlier crash left', () => {
  writeFileSync(paths(root).analyzedDb + '.rebuild', 'not a database');
  const r = rebuild(root);
  expect(r.activities).toBe(1);
  expect(existsSync(paths(root).analyzedDb + '.rebuild')).toBe(false);
  expect(openAnalyzed(paths(root).analyzedDb).wellness('2027-03-01', '2027-03-01')).toEqual([API_DAY]);
});
