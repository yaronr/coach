import { chmodSync, mkdtempSync, readdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { beforeEach, expect, test, vi } from 'vitest';
import { readKey } from '../src/key.js';
import { paths } from '../src/paths.js';
import { ProviderHttpError, type Provider, type RemoteActivity } from '../src/providers/provider.js';
import { openAnalyzed } from '../src/store/analyzed.js';
import { openRecords } from '../src/store/records.js';
import { sync } from '../src/sync.js';
import { buildTools } from '../src/index.js';
import { junkFile, poolSwimFit } from './fixtures/make-fit.js';

const NOW = new Date('2027-05-01T10:00:00Z');
const lengths = [{ timerS: 28, strokes: 14, stroke: 'freestyle' }];
const swim = (d: string, serial = 1) =>
  poolSwimFit({ start: new Date(d), utcOffsetMin: 0, poolLengthM: 25, lengths, serial });
let root: string;

beforeEach(() => { root = mkdtempSync(join(tmpdir(), 'coach-sync-')); });

function fake(items: { id: string; start: string; buf: Buffer }[], over: Partial<Provider> = {}) {
  const fit = vi.fn(async (id: string) => items.find((i) => i.id === id)!.buf);
  const prov: Provider = {
    name: 'garmin_api',
    list: async () => items.map((i): RemoteActivity => ({ remoteId: i.id, startUtc: i.start, sport: 'swimming' })),
    fit,
    ...over,
  };
  return { prov, fit };
}
const A = { id: 'a', start: '2027-04-01T06:00:00Z', buf: swim('2027-04-01T06:00:00Z') };
const B = { id: 'b', start: '2027-04-02T06:00:00Z', buf: swim('2027-04-02T06:00:00Z') };
const C = { id: 'c', start: '2027-04-03T06:00:00Z', buf: swim('2027-04-03T06:00:00Z') };

test('without a provider sync says export only and changes nothing', async () => {
  expect(await sync(root, null, NOW)).toMatchObject({ mode: 'export_only', problem: 'no_key', added: 0 });
  expect(openAnalyzed(paths(root).analyzedDb).meta('last_sync')).toBeNull();
});

test('only unknown activities are downloaded', async () => {
  const first = fake([A, B]);
  expect(await sync(root, first.prov, NOW)).toMatchObject({ added: 2, problem: null });
  const second = fake([A, B, C]);
  const r = await sync(root, second.prov, new Date('2027-05-02T10:00:00Z'));
  expect(r.added).toBe(1);
  expect(second.fit).toHaveBeenCalledTimes(1);
  expect(second.fit).toHaveBeenCalledWith('c');
});

test('an activity already imported from the export is a duplicate', async () => {
  const store = openAnalyzed(paths(root).analyzedDb);
  const { importExport } = await import('../src/ingest/import-export.js');
  const dir = mkdtempSync(join(tmpdir(), 'coach-sync-src-'));
  writeFileSync(join(dir, 'a.fit'), A.buf);
  importExport(root, dir, { zone: 'UTC' });
  const r = await sync(root, fake([A]).prov, NOW);
  expect(r).toMatchObject({ added: 0, duplicates: 1, problem: null });
  expect(store.activities({}).length).toBe(1);
});

test('a download error rolls back and keeps last_sync', async () => {
  await sync(root, fake([A]).prov, NOW);
  const store = openAnalyzed(paths(root).analyzedDb);
  const before = store.meta('last_sync');
  const bad = fake([A, B, C], { fit: async (id) => { if (id === 'c') throw new Error('boom'); return B.buf; } });
  const r = await sync(root, bad.prov, new Date('2027-05-03T10:00:00Z'));
  expect(r.problem).toBe('network');
  expect(store.meta('last_sync')).toBe(before);
  expect(store.activities({}).length).toBe(1);
  const rawFiles = readdirSync(join(paths(root).raw, 'garmin', 'garmin_api'));
  expect(rawFiles).toEqual(['a.fit']);
});

test('a file that is not an activity is skipped and the others import', async () => {
  const bad = fake([A, { id: 'x', start: '2027-04-04T06:00:00Z', buf: junkFile() }, B]);
  // junk is not a FIT file: decode skips it, so the other activities import.
  const r = await sync(root, bad.prov, NOW);
  expect(r.added).toBe(2);
});

test('an activity removed at Garmin inside 7 days is marked deleted and leaves the metrics', async () => {
  const recent = { id: 'r', start: '2027-04-29T06:00:00Z', buf: swim('2027-04-29T06:00:00Z', 2) };
  await sync(root, fake([A, recent]).prov, NOW);
  const r = await sync(root, fake([A]).prov, new Date('2027-05-02T10:00:00Z'));
  expect(r.removed).toBe(1);
  const store = openAnalyzed(paths(root).analyzedDb);
  const live = store.activities({}).filter((a) => !a.deletedAt);
  expect(live.length).toBe(1);
  const status = await buildTools(root).status({}) as any;
  expect(status.counts).toMatchObject({ activities: 1, swims: 1 });
});

test('a rejected key reports key_rejected and the stored data stays usable', async () => {
  await sync(root, fake([A]).prov, NOW);
  const rejected = fake([A], { list: async () => { throw new ProviderHttpError(401); } });
  const r = await sync(root, rejected.prov, new Date('2027-05-03T10:00:00Z'));
  expect(r.problem).toBe('key_rejected');
  const status = await buildTools(root).status({}) as any;
  expect(status.counts.activities).toBe(1);
  expect(status.problem).toBe('key_rejected');
});

test('a key file readable by others reports key_permissions and is not used', () => {
  const dir = mkdtempSync(join(tmpdir(), 'coach-key-'));
  const f = join(dir, 'key');
  writeFileSync(f, 'FAKE-KEY-123');
  chmodSync(f, 0o644);
  expect(readKey(f)).toEqual({ state: 'open_permissions' });
  chmodSync(f, 0o600);
  expect(readKey(f)).toEqual({ state: 'ok', key: 'FAKE-KEY-123' });
  expect(readKey(join(dir, 'none'))).toEqual({ state: 'missing' });
});

test('no result or log line contains the key', async () => {
  const key = 'FAKE-KEY-123';
  const err = vi.spyOn(process.stderr, 'write');
  const out = vi.spyOn(process.stdout, 'write');
  const rejected = fake([A], { list: async () => { throw new ProviderHttpError(403, `bad ${key.length}`); } });
  const results = [await sync(root, rejected.prov, NOW), await sync(root, null, NOW),
    await buildTools(root).status({}), await buildTools(root).sync({})];
  expect(JSON.stringify(results)).not.toContain(key);
  const logged = [...err.mock.calls, ...out.mock.calls].map((c) => String(c[0])).join('');
  expect(logged).not.toContain(key);
  err.mockRestore(); out.mockRestore();
});

test('the first API sync after an export import starts at the newest stored activity, not at today', async () => {
  await sync(root, fake([A]).prov, new Date('2027-04-02T00:00:00Z'));
  const store = openAnalyzed(paths(root).analyzedDb);
  store.setMeta('api_sync', ''); // as after an export import: data, but no API sync yet
  store.setMeta('last_sync', '2027-12-13T00:00:00.000Z');
  store.close();
  const list = vi.fn(async () => [] as RemoteActivity[]);
  await sync(root, fake([], { list }).prov, new Date('2027-12-13T08:00:00Z'));
  expect(list).toHaveBeenCalledWith('2027-03-25', '2027-12-13');
});
test('connect_garmin opens the panel, the pasted key connects Garmin, disconnect removes the key', async () => {
  const keyFile = join(mkdtempSync(join(tmpdir(), 'coach-k-')), 'garmin', 'key');
  let opened = '';
  const tools = buildTools(root, { keyFile, openBrowser: (u) => { opened = u; }, provider: () => fake([]).prov });
  expect(((await tools.status!({})) as any).setup.garmin_connected).toBe(false);
  const r = (await tools.connect_garmin!({})) as any;
  expect(r.address).toBe(opened);
  expect(JSON.stringify(r)).not.toContain('FAKE');
  const res = await fetch(opened, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: 'key=FAKE-KEY-123456' });
  expect(res.status).toBe(200);
  expect(((await tools.status!({})) as any).setup.garmin_connected).toBe(true);
  expect(((await tools.sync!({})) as any).mode).toBe('api');
  expect(((await tools.disconnect_garmin!({})) as any).removed).toBe(true);
  expect(((await tools.status!({})) as any).setup.garmin_connected).toBe(false);
});

test('a Garmin 5xx or 429 answer is reported as garmin_busy, not as network', async () => {
  const busy = fake([A], { list: async () => { throw new ProviderHttpError(504); } });
  expect(await sync(root, busy.prov, NOW)).toMatchObject({ problem: 'garmin_busy', added: 0 });
  const down = fake([A], { list: async () => { throw new Error('network error'); } });
  expect(await sync(root, down.prov, NOW)).toMatchObject({ problem: 'network', added: 0 });
});

const limit = (s: number) => Object.assign(new ProviderHttpError(429), { retryAfterS: s });

test('the request limit stops a sync part way; what was fetched is kept and the next sync continues', async () => {
  let budget = 2;
  const spend = () => { if (budget-- <= 0) throw limit(300); };
  const waits: number[] = [];
  const prov = () => fake([A, B, C], { fit: async (id) => { spend(); return [A, B, C].find((x) => x.id === id)!.buf; } }).prov;
  const r1 = await sync(root, prov(), NOW, undefined, { sleep: async (ms) => { waits.push(ms); } });
  expect(r1).toMatchObject({ added: 2, problem: null, left: { activities: 1, body_days: 0 }, retry_in_seconds: 300 });
  expect(waits).toEqual([]); // a wait of 300 s is too long: the sync stops
  const store = openAnalyzed(paths(root).analyzedDb);
  expect(store.activities({}).map((x) => x.startUtc.slice(0, 10)).sort()).toEqual(['2027-04-02', '2027-04-03']); // newest first
  expect(store.meta('api_sync')).toBeNull();
  budget = 5;
  // The next sync lists the same window again, also when the newest stored swim is recent.
  const list = vi.fn(async () => [A, B, C].map((i): RemoteActivity => ({ remoteId: i.id, startUtc: i.start, sport: 'swimming' })));
  const later = new Date('2027-06-20T10:00:00Z');
  const r2 = await sync(root, fake([A, B, C], { list, fit: async (id) => { spend(); return [A, B, C].find((x) => x.id === id)!.buf; } }).prov, later);
  expect(list).toHaveBeenCalledWith('2000-01-01', '2027-06-20');
  expect(r2).toMatchObject({ added: 1, problem: null });
  expect(r2.left).toBeUndefined();
  expect(store.meta('api_sync')).not.toBeNull();
  store.close();
});

test('a short wait for the request limit happens once inside the sync', async () => {
  let n = 0;
  const waits: number[] = [];
  const prov = fake([A, B], { fit: async (id) => { if (++n === 2) throw limit(27); return (id === 'a' ? A : B).buf; } }).prov;
  const r = await sync(root, prov, NOW, undefined, { sleep: async (ms) => { waits.push(ms); } });
  expect(r).toMatchObject({ added: 2, problem: null });
  expect(waits).toEqual([28000]);
});

test('body signals are fetched newest day first; a stopped sync leaves the older days for the next sync', async () => {
  await sync(root, fake([A]).prov, new Date('2027-04-02T00:00:00Z'));
  const days: string[] = [];
  const failing = fake([A, B], { wellness: async (d) => { if (d === '2027-04-05') throw new ProviderHttpError(504); days.push(d); return { restingHr: 50 }; } });
  const r = await sync(root, failing.prov, new Date('2027-04-08T10:00:00Z'));
  expect(r).toMatchObject({ added: 1, problem: 'garmin_busy' });
  expect(days).toEqual(['2027-04-08', '2027-04-07', '2027-04-06']);
  expect(r.left!.body_days).toBeGreaterThan(0);
  const store = openAnalyzed(paths(root).analyzedDb);
  expect(store.meta('wellness_sync')).toBe('2027-04-08');
  expect(store.meta('wellness_pending')!.endsWith('..2027-04-05')).toBe(true);
  expect(store.wellness('2027-04-08', '2027-04-08')[0]!.restingHr).toBe(50);
  store.close();
  const next: string[] = [];
  const ok = fake([A, B], { wellness: async (d) => { next.push(d); return {}; } });
  const r2 = await sync(root, ok.prov, new Date('2027-04-08T11:00:00Z'));
  expect(r2).toMatchObject({ added: 0, problem: null });
  expect(r2.left).toBeUndefined();
  expect(next.slice(0, 2)).toEqual(['2027-04-08', '2027-04-05']);
  const s2 = openAnalyzed(paths(root).analyzedDb);
  expect(s2.meta('wellness_pending')).toBe('');
  s2.close();
});

test('body days that a stopped sync did not reach are kept for the next sync', async () => {
  await sync(root, fake([A]).prov, new Date('2027-04-02T00:00:00Z'));
  const stopped = fake([A, B], { fit: async () => { throw limit(300); }, wellness: async () => ({}) });
  const r = await sync(root, stopped.prov, new Date('2027-04-08T10:00:00Z'));
  expect(r).toMatchObject({ added: 0, problem: null, left: { activities: 1 } }); // nothing fetched yet, all of it is left
  let n = 0;
  const part = fake([A, B, C], { fit: async (id) => { if (++n === 2) throw limit(300); return (id === 'c' ? C : B).buf; }, wellness: async () => ({}) });
  const r1 = await sync(root, part.prov, new Date('2027-04-08T10:00:00Z'));
  expect(r1.left).toMatchObject({ activities: 1 });
  expect(r1.left!.body_days).toBeGreaterThan(5);
  const seen: string[] = [];
  const ok = fake([A, B, C], { wellness: async (d) => { seen.push(d); return {}; } });
  const r2 = await sync(root, ok.prov, new Date('2027-04-09T10:00:00Z'));
  expect(r2.left).toBeUndefined();
  expect(seen.length).toBe(r1.left!.body_days + 1);
  expect(seen[0]).toBe('2027-04-09');
});

// Backfill of steps, intensity minutes and stress for older days.
const back = (over: Partial<Provider> = {}) => {
  const calls: string[] = [];
  const daySummaries: NonNullable<Provider['daySummaries']> = async (from, to) => {
    calls.push(`${from}..${to}`);
    const out = [];
    for (let t = Date.parse(`${from}T00:00:00Z`); t <= Date.parse(`${to}T00:00:00Z`); t += 86400000) out.push({ day: new Date(t).toISOString().slice(0, 10), steps: 5000, intensityMin: 30, stressAvg: 25 });
    return out;
  };
  return { prov: fake([], { daySummaries, ...over }).prov, calls };
};
const DAY = 86400000, isoDay = (t: number) => new Date(t).toISOString().slice(0, 10);

test('the backfill resumes across syncs, at most 6 requests of 28 days each', async () => {
  const { prov, calls } = back();
  const r1 = await sync(root, prov, NOW);
  expect(calls).toHaveLength(6);
  expect(calls[0]).toBe('2027-04-03..2027-04-30'); // NOW is 2027-05-01: today is left to the forward part
  const b1 = isoDay(Date.parse('2027-05-01T00:00:00Z') - 6 * 28 * DAY);
  expect(calls[5]!.startsWith(isoDay(Date.parse(b1 + 'T00:00:00Z')))).toBe(true);
  const store = openAnalyzed(paths(root).analyzedDb);
  expect(store.meta('summary_back')).toBe(b1);
  expect(r1).toMatchObject({ problem: null, summary_days_left: 730 - 168 });
  expect(r1.left).toBeUndefined();
  expect(store.wellness('2027-04-30', '2027-04-30')[0]).toMatchObject({ steps: 5000, intensityMin: 30, stressAvg: 25, restingHr: null });
  calls.length = 0;
  await sync(root, prov, NOW);
  expect(calls[0]).toBe(`${isoDay(Date.parse(b1 + 'T00:00:00Z') - 28 * DAY)}..${isoDay(Date.parse(b1 + 'T00:00:00Z') - DAY)}`);
  store.close();
});

test('the backfill stops 730 days before today and then asks for nothing more', async () => {
  const { prov, calls } = back();
  let last = await sync(root, prov, NOW);
  for (let i = 0; i < 6 && last.summary_days_left; i++) last = await sync(root, prov, NOW);
  expect(last.summary_days_left).toBeUndefined();
  const floor = isoDay(Date.parse('2027-05-01T00:00:00Z') - 730 * DAY);
  expect(calls).toHaveLength(27); // 26 x 28 days + 2 days
  expect(calls.map((c) => c.split('..')[0]!).sort()[0]).toBe(floor);
  expect(openAnalyzed(paths(root).analyzedDb).meta('summary_back')).toBe(floor);
  const n = calls.length;
  await sync(root, prov, NOW);
  expect(calls).toHaveLength(n);
});

test('a 429 in the backfill only stops the backfill', async () => {
  let n = 0;
  const { prov, calls } = back();
  const slow: Provider = { ...prov, daySummaries: async (f, t) => { if (++n === 3) throw limit(300); return prov.daySummaries!(f, t); } };
  const r = await sync(root, slow, NOW);
  expect(calls).toHaveLength(2);
  expect(r.problem).toBeNull();
  expect(r.left).toBeUndefined();
  expect(r.retry_in_seconds).toBeUndefined();
  const store = openAnalyzed(paths(root).analyzedDb);
  expect(store.meta('summary_back')).toBe(isoDay(Date.parse('2027-05-01T00:00:00Z') - 56 * DAY));
  expect(store.meta('sync_problem')).toBe('');
  expect(store.wellness('2027-03-07', '2027-03-07')[0]).toMatchObject({ steps: 5000 });
  expect(r.summary_days_left).toBe(730 - 56);
});

test('a stop in the forward part skips the backfill', async () => {
  await sync(root, fake([A]).prov, new Date('2027-04-02T00:00:00Z'));
  const { prov, calls } = back({ wellness: async () => { throw limit(300); } });
  const r = await sync(root, prov, new Date('2027-04-08T10:00:00Z'));
  expect(r.left).toBeDefined();
  expect(calls).toEqual([]);
  expect(openAnalyzed(paths(root).analyzedDb).meta('summary_back')).toBeNull();
});

test('the backfill leaves stored resting heart rate and body battery as they are', async () => {
  const s = openAnalyzed(paths(root).analyzedDb);
  s.upsertWellness({ day: '2027-04-20', restingHr: 51, hrvMs: 60, sleepH: 7, bodyBattery: 80, steps: null, intensityMin: null, stressAvg: null });
  s.close();
  const { prov } = back();
  await sync(root, prov, NOW);
  const w = openAnalyzed(paths(root).analyzedDb).wellness('2027-04-20', '2027-04-20')[0];
  expect(w).toEqual({ day: '2027-04-20', restingHr: 51, hrvMs: 60, sleepH: 7, bodyBattery: 80, steps: 5000, intensityMin: 30, stressAvg: 25 });
});

const SUMMARY = [{ category: 'BENCH_PRESS', subCategory: null, sets: 3, reps: 30, volumeKg: null }];
test('the Garmin Connect set summary is stored as exsum:<remoteId>, also for a downloaded activity, and overwritten', async () => {
  const withSummary = (summary: object[]) => fake([A, B], { list: async () => [{ remoteId: 'a', startUtc: A.start, sport: 'x', exerciseSummary: summary as any }, { remoteId: 'b', startUtc: B.start, sport: 'x' }] });
  expect(await sync(root, withSummary(SUMMARY).prov, NOW)).toMatchObject({ added: 2, problem: null });
  const s = openAnalyzed(paths(root).analyzedDb);
  expect(JSON.parse(s.meta('exsum:a')!)).toEqual(SUMMARY);
  expect(s.meta('exsum:b')).toBeNull();
  s.close();
  const renamed = [{ ...SUMMARY[0]!, category: 'FLYE', subCategory: 'CABLE_CROSSOVER' }];
  const second = withSummary(renamed);
  expect(await sync(root, second.prov, new Date('2027-05-02T10:00:00Z'))).toMatchObject({ added: 0, problem: null });
  expect(second.fit).not.toHaveBeenCalled();
  expect(JSON.parse(openAnalyzed(paths(root).analyzedDb).meta('exsum:a')!)).toEqual(renamed);
});

test('a set summary over 8 KB is skipped and a store error does not change the sync result', async () => {
  const big = Array.from({ length: 400 }, (_, i) => ({ category: `CATEGORY_${i}`, subCategory: null, sets: 1, reps: 1, volumeKg: null }));
  const r = await sync(root, fake([A], { list: async () => [{ remoteId: 'a', startUtc: A.start, sport: 'x', exerciseSummary: big as any }] }).prov, NOW);
  expect(r).toMatchObject({ added: 1, problem: null });
  expect(openAnalyzed(paths(root).analyzedDb).meta('exsum:a')).toBeNull();
  const a = openAnalyzed(paths(root).analyzedDb), r2 = openRecords(paths(root).recordsDb);
  const real = a.setMeta.bind(a);
  a.setMeta = (k: string, v: string) => { if (k.startsWith('exsum:')) throw new Error('disk full'); real(k, v); };
  const out = await sync(root, fake([B], { list: async () => [{ remoteId: 'b', startUtc: B.start, sport: 'x', exerciseSummary: SUMMARY as any }] }).prov, new Date('2027-05-02T10:00:00Z'), { a, r: r2 });
  expect(out).toMatchObject({ added: 1, problem: null });
});
