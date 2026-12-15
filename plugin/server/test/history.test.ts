import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from 'vitest';
import { history, periodOf, rangeOf, type HistoryInput } from '../src/history.js';
import { activities } from '../src/activities.js';
import { openWaterHistory } from '../src/openwater.js';
import { bodySignals } from '../src/bodysignals.js';
import { sync, wantFullHistory } from '../src/sync.js';
import { paths } from '../src/paths.js';
import type { Provider } from '../src/providers/provider.js';
import { openAnalyzed } from '../src/store/analyzed.js';
import { openRecords } from '../src/store/records.js';
import { CALC_VERSION, type Activity } from '../src/types.js';

// All values in this file are invented.
const NOW = new Date('2027-04-14T07:00:00Z');
function setup() {
  const root = mkdtempSync(join(tmpdir(), 'coach-history-'));
  const p = paths(root), a = openAnalyzed(p.analyzedDb), r = openRecords(p.recordsDb);
  r.setSetting('timezone', 'UTC');
  let n = 0;
  const add = (day: string, o: Partial<Activity> = {}, len?: { n: number; timerS: number; strokes: number; stroke?: string }) => {
    const id = `h${n++}`;
    a.insertActivity({ id, source: 'garmin_export', startUtc: `${day}T08:00:00.000Z`, utcOffsetMin: 0, sport: 'swim_pool', rawSport: 'x', deviceKey: 't', timerS: 3600, elapsedS: 3600,
      distanceM: 2000, poolLengthM: 25, avgHr: null, hrCoverage: 0, load: null, rawPath: '/none.fit', calcVersion: CALC_VERSION, deletedAt: null, ...o },
      len ? Array.from({ length: len.n }, (_, idx) => ({ activityId: id, idx, timerS: len.timerS, strokes: len.strokes, stroke: len.stroke ?? 'freestyle', cadence: 25, active: true })) : []);
    return id;
  };
  return { root, a, r, add, run: (x: HistoryInput = {}) => history(x, a, r, NOW) as any };
}

test('periods', () => {
  expect([periodOf('2026-05-09', 'year'), periodOf('2026-05-09', 'quarter'), periodOf('2026-12-31', 'quarter'), periodOf('2026-05-09', 'month')]).toEqual(['2026', '2026-Q2', '2026-Q4', '2026-05']);
});
test('history goes back to the first stored day, and compares years on one stroke and one pool', () => {
  const { add, run } = setup();
  add('2020-09-10', {}, { n: 220, timerS: 30, strokes: 12 });
  add('2022-03-10', {}, { n: 220, timerS: 28, strokes: 11 });
  add('2022-03-11', { poolLengthM: 50 }, { n: 100, timerS: 70, strokes: 25 }); // another pool: counted, but not in the pace
  add('2022-03-12', {}, { n: 50, timerS: 40, strokes: 9, stroke: 'breaststroke' });
  add('2023-03-10', {}, { n: 210, timerS: 27, strokes: 11 });
  add('2027-01-10', {}, { n: 30, timerS: 20, strokes: 8 });
  const h = run();
  expect(h).toMatchObject({ from: '2020-09-10', by: 'year', stored_from: '2020-09-10', basis: { stroke: 'freestyle', poolLengthM: 25 } });
  expect(h.periods.map((p: any) => p.period)).toEqual(['2020', '2021', '2022', '2023', '2024', '2025', '2026', '2027']);
  expect(h.periods[0]).toMatchObject({ partial: true, pool: { swims: 1, km: 2, lengths: 220, pace100S: 120, pace100SText: '2:00' } });
  expect(h.periods[1]).toMatchObject({ pool: null, openWater: null, body: null });
  expect(h.periods[2].pool).toMatchObject({ swims: 3, lengths: 220, pace100S: 112, strokesPerLength: 11, swolf: 39 });
  // No jump over an empty year, and no change from too few lengths.
  expect(h.periods[2].poolChange).toBeUndefined();
  expect(h.periods[3].poolChange).toMatchObject({ paceChangeS: -4, paceChangeSText: '-4.0 s', strokesPerLengthChange: 0 });
  expect(h.periods[7].poolChange).toBeUndefined();
  expect(h.firstToLast).toMatchObject({ from: '2022', to: '2023', paceChangeS: -4 });
  expect(run({ stroke: 'Breaststroke' }).periods[2].pool).toMatchObject({ lengths: 50, pace100S: 160 });
  expect(run({ pool_length_m: 50 }).periods[2].pool).toMatchObject({ lengths: 100, pace100S: 140 });
  expect(() => run({ stroke: 'butterfly' })).toThrow(/Stored strokes: freestyle, breaststroke/);
});
test('a range and a period can be chosen; the default period follows the range', () => {
  const { add, run } = setup();
  add('2020-09-10'); add('2021-02-10'); add('2021-03-10');
  expect(run({ from: '2021-01-01', to: '2021-03-31' }).periods.map((p: any) => [p.period, p.pool?.swims ?? 0, p.partial])).toEqual([['2021-01', 0, undefined], ['2021-02', 1, undefined], ['2021-03', 1, undefined]]);
  expect(run({ from: '2021-01-01', to: '2022-12-31' }).by).toBe('quarter');
  expect(run({ by: 'quarter', to: '2021-03-31' }).periods.map((p: any) => p.period)).toEqual(['2020-Q3', '2020-Q4', '2021-Q1']);
  expect(() => run({ to: '2019-01-01' })).toThrow(/starts on 2020-09-10/);
  expect((setup().run()).periods).toEqual([]);
});
test('body means need 10 nights, and missing sleep is explained', () => {
  const { a, add, run } = setup();
  add('2025-01-10');
  for (let d = 1; d <= 12; d++) a.upsertWellness({ day: `2025-01-${String(d).padStart(2, '0')}`, restingHr: 50, hrvMs: d <= 5 ? 60 : null, sleepH: null, bodyBattery: null, steps: null, intensityMin: null, stressAvg: null });
  const h = run({ from: '2025-01-01', to: '2025-01-31' });
  expect(h.periods[0].body).toMatchObject({ restingHr: { mean: 50, days: 12 }, hrvMs: { mean: null, days: 5 }, sleepH: { mean: null, days: 0 } });
  const b = setup(); b.add('2025-01-10');
  expect(b.run().notes.join(' ')).toMatch(/full_history/);
});
test('the list tools reach any year, page by page', () => {
  const { a, r, add } = setup();
  for (let i = 0; i < 205; i++) add(`2020-${String(1 + (i % 12)).padStart(2, '0')}-${String(1 + (i % 28)).padStart(2, '0')}`);
  for (let i = 0; i < 125; i++) add('2021-07-01', { sport: 'swim_open', poolLengthM: null });
  const range = { from: '2020-01-01', to: '2020-12-31' };
  const one = activities(a, r, NOW, 28, undefined, range) as any, two = activities(a, r, NOW, 28, undefined, range, one.next_offset) as any;
  expect([one.list.length, one.list_total, one.next_offset, two.list.length, two.next_offset]).toEqual([200, 205, 200, 5, undefined]);
  expect(new Set([...one.list, ...two.list].map((x: any) => x.id)).size).toBe(205);
  expect((activities(a, r, NOW, 4000) as any)).toMatchObject({ weeks: null, list_total: 330 });
  const ow = openWaterHistory(a, r, NOW, 26, { from: '2021-01-01', to: '2021-12-31' }) as any;
  expect([ow.swims.length, ow.swims_total, ow.next_offset, ow.summary.swims]).toEqual([120, 125, 120, 125]);
});
test('body_signals lists an old range and still describes today', () => {
  const { a, r } = setup();
  a.upsertWellness({ day: '2021-05-05', restingHr: 48, hrvMs: null, sleepH: null, bodyBattery: null, steps: null, intensityMin: null, stressAvg: null });
  const b = bodySignals(a, r, NOW, 28, { from: '2021-05-01', to: '2021-05-31' }) as any;
  expect(b.days.map((x: any) => [x.day, x.restingHr])).toEqual([['2021-05-05', 48]]);
  expect(b.today).toBe('2027-04-14');
});
test('rangeOf refuses bad days', () => {
  expect(rangeOf({ from: '2020-01-01' }, '2027-04-14', 28)).toEqual({ from: '2020-01-01', to: '2027-04-14' });
  for (const bad of [{ from: '2021-02-30' }, { to: 'x' }, { from: '2022-01-01', to: '2021-01-01' }]) expect(() => rangeOf(bad, '2027-04-14', 28)).toThrow();
});
test('full history: the sync asks once for every old night, and the daily numbers go back to the first activity', async () => {
  const { root, a, r, add } = setup();
  add('2024-01-10', { source: 'garmin_export' }); add('2027-04-10');
  a.setMeta('wellness_sync', '2027-04-14');
  a.upsertWellness({ day: '2024-01-15', restingHr: 50, hrvMs: 55, sleepH: 7, bodyBattery: null, steps: null, intensityMin: null, stressAvg: null });
  expect(wantFullHistory(a, '2027-04-14')).toBe(5);
  const asked: string[] = [], summaries: string[] = [];
  const prov = { name: 'garmin_api', list: async () => [], fit: async () => { throw new Error('none'); }, wellness: async (d: string) => { asked.push(d); return { sleepH: 6 }; },
    daySummaries: async (f: string) => { summaries.push(f); return []; } } as unknown as Provider;
  let last = await sync(root, prov, NOW, { a, r });
  expect(asked).toEqual(['2027-04-14', '2024-01-14', '2024-01-13', '2024-01-12', '2024-01-11', '2024-01-10']);
  expect(a.wellness('2024-01-10', '2024-01-10')[0]!.sleepH).toBe(6);
  for (let i = 0; i < 12 && last.summary_days_left; i++) last = await sync(root, prov, NOW, { a, r });
  expect(summaries.at(-1)).toBe('2024-01-10');
  // Garmin already answered: a second request asks for nothing.
  expect(wantFullHistory(a, '2027-04-14')).toBe(0);
});
