import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { beforeEach, expect, test } from 'vitest';
import { deleteAll, exportAll, rebuild } from '../src/admin.js';
import { importExport } from '../src/ingest/import-export.js';
import { renderPage } from '../src/pages/render.js';
import { paths } from '../src/paths.js';
import { openAnalyzed } from '../src/store/analyzed.js';
import { openRecords } from '../src/store/records.js';
import { monitoringFit, poolSwimFit, runFit } from './fixtures/make-fit.js';

let root: string;
const ZONE = 'Europe/Athens';

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'coach-adm-root-'));
  const src = mkdtempSync(join(tmpdir(), 'coach-adm-src-'));
  writeFileSync(join(src, 's1.fit'), poolSwimFit({ start: new Date('2027-04-11T21:30:00Z'), utcOffsetMin: 180, poolLengthM: 25,
    lengths: [{ timerS: 28, strokes: 14, stroke: 'freestyle' }] }));
  writeFileSync(join(src, 'r1.fit'), runFit({ start: new Date('2027-04-14T05:30:00Z'), utcOffsetMin: 180 }));
  openRecords(paths(root).recordsDb).setSetting('timezone', ZONE);
  importExport(root, src, { zone: ZONE });
  renderPage(root, 'dashboard', {}, new Date('2027-04-15T08:00:00Z'));
});

test('export copies raw, both databases and pages', () => {
  const dest = join(mkdtempSync(join(tmpdir(), 'coach-adm-dest-')), 'backup');
  const r = exportAll(root, dest);
  expect(r.files).toBeGreaterThanOrEqual(5);
  expect(r.bytes).toBeGreaterThan(0);
  for (const f of ['analyzed.db', 'records.db', 'pages/dashboard.html', 'raw/garmin/garmin_export/s1.fit']) {
    expect(existsSync(join(dest, f))).toBe(true);
  }
});
test('export refuses a destination inside a git repository', () => {
  const repo = mkdtempSync(join(tmpdir(), 'coach-adm-repo-'));
  mkdirSync(join(repo, '.git'));
  expect(() => exportAll(root, join(repo, 'out'))).toThrow(/git/);
  expect(() => exportAll(root, join(root, 'out'))).toThrow(/data folder/);
});
test('delete needs the exact word', () => {
  expect(() => deleteAll(root, 'yes')).toThrow();
  expect(existsSync(root)).toBe(true);
  deleteAll(root, 'DELETE');
  expect(existsSync(root)).toBe(false);
});
test('rebuild gives the same activities and keeps notes', () => {
  const rec = openRecords(paths(root).recordsDb);
  rec.addNote({ kind: 'life', day: '2027-04-10', text: 'sample note' });
  const before = openAnalyzed(paths(root).analyzedDb).activities({}).map((a) => a.id).sort();
  const r = rebuild(root);
  const after = openAnalyzed(paths(root).analyzedDb).activities({}).map((a) => a.id).sort();
  expect(r.activities).toBe(2);
  expect(after).toEqual(before);
  expect(openRecords(paths(root).recordsDb).notes().map((n) => n.text)).toEqual(['sample note']);
});
test('rebuild keeps activities that sync marked as deleted', () => {
  const s = openAnalyzed(paths(root).analyzedDb);
  const ids = s.activities({}).map((a) => a.id);
  s.markDeleted(ids[0]!, '2027-04-15T00:00:00.000Z');
  s.close();
  rebuild(root);
  const after = openAnalyzed(paths(root).analyzedDb).activities({});
  expect(after).toHaveLength(2);
  expect(after.find((a) => a.id === ids[0])!.deletedAt).toBe('2027-04-15T00:00:00.000Z');
  expect(after.filter((a) => a.deletedAt)).toHaveLength(1);
});

// Body signals from the Garmin API exist only in analyzed.db: rebuild must carry them over.
const API_FULL = { day: '2027-03-01', restingHr: 48, hrvMs: 71, sleepH: 7.5, bodyBattery: 82, steps: 9100, intensityMin: 34, stressAvg: 27 };
const API_BACK = { day: '2025-06-02', restingHr: null, hrvMs: null, sleepH: null, bodyBattery: null, steps: 12000, intensityMin: 50, stressAvg: 31 };
const API_META = { wellness_sync: '2027-04-15', wellness_pending: '2027-03-01..2027-03-05', summary_back: '2025-06-01', last_sync: '2027-04-15T08:00:00.000Z' };
function seedApiSignals(): void {
  const s = openAnalyzed(paths(root).analyzedDb);
  s.upsertWellness(API_FULL);
  s.upsertWellness(API_BACK);
  for (const [k, v] of Object.entries(API_META)) s.setMeta(k, v);
  s.close();
}
function expectApiSignals(): void {
  const s = openAnalyzed(paths(root).analyzedDb);
  expect(s.wellness('2027-03-01', '2027-03-01')).toEqual([API_FULL]);
  expect(s.wellness('2025-06-02', '2025-06-02')).toEqual([API_BACK]);
  for (const [k, v] of Object.entries(API_META)) expect(s.meta(k)).toBe(v);
  s.close();
}
test('rebuild keeps body signals and sync progress that came from the Garmin API', () => {
  seedApiSignals();
  const r = rebuild(root);
  expect(r.activities).toBe(2);
  expectApiSignals();
  expect(openAnalyzed(paths(root).analyzedDb).activities({})).toHaveLength(2);
});
test('rebuild keeps API body signals when there is no raw folder', () => {
  seedApiSignals();
  rmSync(paths(root).raw, { recursive: true, force: true });
  const r = rebuild(root);
  expect(r.activities).toBe(0);
  expectApiSignals();
});
test('rebuild lets a re-decoded file value win and keeps API values where the file has none', () => {
  const s = openAnalyzed(paths(root).analyzedDb);
  s.upsertWellness({ day: '2027-04-12', restingHr: 99, hrvMs: 60, sleepH: null, bodyBattery: null, steps: null, intensityMin: null, stressAvg: null });
  s.close();
  mkdirSync(join(paths(root).raw, 'garmin', 'garmin_export'), { recursive: true });
  writeFileSync(join(paths(root).raw, 'garmin', 'garmin_export', 'mon.fit'), monitoringFit({ day: new Date('2027-04-12T10:00:00Z'), restingHr: 52 }));
  rebuild(root);
  const after = openAnalyzed(paths(root).analyzedDb).wellness('2027-04-12', '2027-04-12');
  expect(after[0]?.restingHr).toBe(52);
  expect(after[0]?.hrvMs).toBe(60);
});

test('rebuild keeps the Garmin Connect set summaries and the remote id mapping, and nothing else of the old meta', () => {
  const s = openAnalyzed(paths(root).analyzedDb);
  const id = s.activities({})[0]!.id;
  s.setMeta('exsum:12345', '[{"category":"BENCH_PRESS","subCategory":null,"sets":3,"reps":30,"volumeKg":null}]');
  s.setMeta('exsum:99', '[]');
  s.setMeta('remote:12345', id);
  s.setMeta('remote_of:' + id, '12345');
  s.setMeta('other_key', 'x');
  s.close();
  rebuild(root);
  const n = openAnalyzed(paths(root).analyzedDb);
  expect(n.metaWithPrefix('exsum:')).toEqual([['exsum:12345', '[{"category":"BENCH_PRESS","subCategory":null,"sets":3,"reps":30,"volumeKg":null}]'], ['exsum:99', '[]']]);
  expect(n.meta('remote:12345')).toBe(id);
  expect(n.meta('remote_of:' + id)).toBe('12345');
  expect(n.meta('other_key')).toBeNull();
});

test('rebuild drops the remote id mapping of an activity that has no raw file any more, so sync downloads it again', () => {
  const s = openAnalyzed(paths(root).analyzedDb);
  const [keep, lose] = s.activities({}).map((a) => a.id);
  s.setMeta('remote:111', keep!); s.setMeta('remote_of:' + keep, '111');
  s.setMeta('remote:222', lose!); s.setMeta('remote_of:' + lose, '222');
  s.setMeta('remote:333', 'gone-id'); s.setMeta('exsum:222', '[]');
  const lostPath = s.activities({}).find((a) => a.id === lose)!.rawPath;
  s.close();
  rmSync(lostPath);
  rebuild(root);
  const n = openAnalyzed(paths(root).analyzedDb);
  expect(n.meta('remote:111')).toBe(keep);
  expect(n.meta('remote_of:' + keep)).toBe('111');
  expect(n.meta('remote:222')).toBeNull();
  expect(n.meta('remote_of:' + lose)).toBeNull();
  expect(n.meta('remote:333')).toBeNull();
  expect(n.meta('exsum:222')).toBe('[]');
});
