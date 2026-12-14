import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, test } from 'vitest';
import { buildTools } from '../src/index.js';
import { paths } from '../src/paths.js';
import { profileSummary } from '../src/profile.js';
import { openAnalyzed, type AnalyzedStore } from '../src/store/analyzed.js';
import { openRecords, type RecordsStore } from '../src/store/records.js';
import { CALC_VERSION, type Activity } from '../src/types.js';

let root: string, a: AnalyzedStore, r: RecordsStore;
const now = new Date('2027-04-14T10:00:00Z');

function act(id: string, day: string, over: Partial<Activity> = {}): Activity {
  return { id, source: 'garmin_export', startUtc: `${day}T09:00:00Z`, utcOffsetMin: 120, sport: 'run', rawSport: 'running',
    deviceKey: 'd', timerS: 3600, elapsedS: 3600, distanceM: 8000, poolLengthM: null, avgHr: 140, hrCoverage: 1,
    load: 90, rawPath: '/r', calcVersion: CALC_VERSION, deletedAt: null, ...over };
}

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'coach-profile-'));
  const p = paths(root);
  a = openAnalyzed(p.analyzedDb);
  r = openRecords(p.recordsDb);
  r.setSetting('timezone', 'Europe/Athens');
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

test('a new athlete gets an empty summary, not an error', () => {
  expect(profileSummary(a, r, now)).toMatchObject({ newestActivityDay: null, stale: false, sportsMix: [], swim: null, confirmed: false });
});

test('a runner with no swims has swim null and a sports mix', () => {
  a.insertActivity(act('r1', '2027-04-10'), []);
  a.insertActivity(act('r2', '2027-04-12'), []);
  const s = profileSummary(a, r, now);
  expect(s.swim).toBeNull();
  expect(s.sportsMix).toEqual([{ sport: 'run', sessions: 2, hours: 2 }]);
  expect(s.newestActivityDay).toBe('2027-04-12');
});

test('swim totals use pool share and longest swim', () => {
  a.insertActivity(act('s1', '2027-04-10', { sport: 'swim_pool', distanceM: 2000, timerS: 1800, poolLengthM: 25 }), []);
  a.insertActivity(act('s2', '2027-04-11', { sport: 'swim_open', distanceM: 1000, timerS: 3600 }), []);
  expect(profileSummary(a, r, now).swim).toEqual({ sessions: 2, km: 3, longestHours: 1, poolShare: 0.5 });
});

test('data older than 28 days is marked stale', () => {
  a.insertActivity(act('o1', '2027-03-10'), []);
  expect(profileSummary(a, r, now).stale).toBe(true);
  a.insertActivity(act('o2', '2027-04-01'), []);
  expect(profileSummary(a, r, now).stale).toBe(false);
});

test('a recalculation keeps notes and the confirmation', async () => {
  const tools = buildTools(root);
  await tools.record_note!({ kind: 'health', day: '2027-04-01', text: 'Sample note' });
  await tools.confirm_profile!({});
  rmSync(paths(root).analyzedDb); // rebuild of analyzed data starts from an empty file
  const s = profileSummary(openAnalyzed(paths(root).analyzedDb), openRecords(paths(root).recordsDb), now);
  expect(s.notes.map((n) => n.text)).toEqual(['Sample note']);
  expect(s.confirmed).toBe(true);
});

test('set_timezone checks the zone; status reads history and confirmation', async () => {
  const tools = buildTools(root);
  await expect(tools.set_timezone!({ zone: 'Not/AZone' })).rejects.toThrow();
  expect(await tools.set_timezone!({ zone: 'Europe/London' })).toEqual({ zone: 'Europe/London' });
  expect(openRecords(paths(root).recordsDb).setting('timezone')).toBe('Europe/London');
  a.insertActivity(act('h1', '2027-04-10'), []);
  await tools.confirm_profile!({});
  expect(((await tools.status!({})) as any).setup).toMatchObject({ history_loaded: true, profile_confirmed: true });
});

test('no tool result holds samples or positions', async () => {
  const tools = buildTools(root);
  a.insertActivity(act('h1', '2027-04-10'), []);
  for (const t of ['status', 'profile_summary']) {
    const s = JSON.stringify(await tools[t]!({}));
    expect(s).not.toMatch(/"(records|samples|positionLat|positionLong|lat|lon)"/);
    expect(s.length).toBeLessThan(20000);
  }
});

test('stale data: windowed values are computed as of the newest data day', () => {
  for (let k = 0; k < 30; k++) {
    const day = new Date(Date.parse('2027-02-20') - k * 86400000).toISOString().slice(0, 10);
    a.upsertWellness({ day, restingHr: 50 + (k % 3), hrvMs: 60, sleepH: 7, bodyBattery: null, steps: null, intensityMin: null, stressAvg: null });
  }
  a.insertActivity(act('old1', '2027-02-18'), []);
  const s = profileSummary(a, r, now);
  expect(s.stale).toBe(true);
  expect(s.windowEnd).toBe('2027-02-20');
  expect(s.wellness.restingHr).not.toBeNull();
  expect(s.sportsMix).toEqual([{ sport: 'run', sessions: 1, hours: 1 }]);
  const fresh = profileSummary(a, r, new Date('2027-02-20T10:00:00Z'));
  expect(fresh.stale).toBe(false);
  expect(fresh.windowEnd).toBe('2027-02-20');
  expect(s.wellness).toEqual(fresh.wellness);
  expect(s.sportsMix).toEqual(fresh.sportsMix);
});

test('wellness_days counts days with resting HR, HRV or sleep, over the whole history', () => {
  a.upsertWellness({ day: '2024-01-01', restingHr: 50, hrvMs: null, sleepH: null, bodyBattery: null, steps: null, intensityMin: null, stressAvg: null });
  a.upsertWellness({ day: '2024-01-02', restingHr: null, hrvMs: null, sleepH: null, bodyBattery: 70, steps: null, intensityMin: null, stressAvg: null });
  a.upsertWellness({ day: '2027-04-12', restingHr: null, hrvMs: 55, sleepH: null, bodyBattery: null, steps: null, intensityMin: null, stressAvg: null });
  const c = profileSummary(a, r, now).coverage.find((x) => x.metric === 'wellness_days')!;
  expect(c).toEqual({ metric: 'wellness_days', n: 2, first: '2024-01-01', last: '2027-04-12' });
});
