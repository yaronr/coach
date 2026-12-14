import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from 'vitest';
import { ACTIVITY_NOTES, activities, activityType } from '../src/activities.js';
import { buildTools, INPUT_SCHEMAS } from '../src/index.js';
import { paths } from '../src/paths.js';
import { openAnalyzed } from '../src/store/analyzed.js';
import { openRecords } from '../src/store/records.js';
import { CALC_VERSION, type Activity, type Sport } from '../src/types.js';

const NOW = new Date('2027-04-14T07:00:00Z'); // Wednesday
let n = 0;
function setup(rows: { day: string; time?: string; sport: Sport; raw?: string; timerS: number; load?: number | null; avgHr?: number | null; km?: number; deleted?: boolean }[]) {
  const root = mkdtempSync(join(tmpdir(), 'coach-act-'));
  const p = paths(root), a = openAnalyzed(p.analyzedDb), r = openRecords(p.recordsDb);
  r.setSetting('timezone', 'UTC');
  for (const x of rows) {
    const act: Activity = { id: `a${n++}`, source: 'garmin_export', startUtc: `${x.day}T${x.time ?? '08:30'}:00.000Z`, utcOffsetMin: 0, sport: x.sport, rawSport: x.raw ?? x.sport,
      deviceKey: 't', timerS: x.timerS, elapsedS: x.timerS, distanceM: x.km === undefined ? null : x.km * 1000, poolLengthM: null, avgHr: x.avgHr ?? null, hrCoverage: 0,
      load: x.load ?? null, rawPath: '/r.fit', calcVersion: CALC_VERSION, deletedAt: x.deleted ? '2027-01-01T00:00:00.000Z' : null };
    a.insertActivity(act, []);
  }
  return { root, a, r, out: (days?: number, sport?: string) => activities(a, r, NOW, days, sport) as any };
}

test('activityType maps our sport and the raw type to a label', () => {
  expect(activityType('swim_pool', 'swimming/lapSwimming')).toBe('pool swim');
  expect(activityType('swim_open', 'swimming/openWater')).toBe('open-water swim');
  expect(activityType('strength', 'training/strengthTraining')).toBe('strength');
  expect(activityType('run', 'running/generic')).toBe('run');
  expect(activityType('ride', 'cycling/road')).toBe('ride');
  expect(activityType('other', 'fitnessEquipment/pilates')).toBe('pilates');
  expect(activityType('other', 'training/cardioTraining')).toBe('cardio');
  expect(activityType('other', 'walking/generic')).toBe('walk');
  expect(activityType('other', 'hiking/generic')).toBe('hike');
  expect(activityType('other', 'kayaking/generic')).toBe('kayak');
  expect(activityType('other', 'swimming/generic')).toBe('swim');
  expect(activityType('other', 'generic/generic')).toBe('other');
  expect(activityType('other', 'training/yoga')).toBe('other');
});

test('list: newest first, local start, no deleted rows, all sports', () => {
  const { out } = setup([
    { day: '2027-04-12', time: '06:15', sport: 'swim_pool', timerS: 3000, km: 2.5, avgHr: 130, load: 90 },
    { day: '2027-04-13', time: '18:00', sport: 'strength', raw: 'training/strengthTraining', timerS: 2400 },
    { day: '2027-04-13', time: '07:00', sport: 'other', raw: 'fitnessEquipment/pilates', timerS: 1800, deleted: true },
  ]);
  const r = out();
  expect(r.today).toBe('2027-04-14');
  expect(r.from).toBe('2027-03-18');
  expect(r.list.map((x: any) => [x.day, x.start, x.type])).toEqual([['2027-04-13', '18:00', 'strength'], ['2027-04-12', '06:15', 'pool swim']]);
  expect(r.list[1]).toMatchObject({ sport: 'swim_pool', timerS: 3000, timerSText: '50:00', distanceKm: 2.5, avgHr: 130, load: 90 });
  expect(r.list[0]).toMatchObject({ distanceKm: null, avgHr: null, load: null });
  expect(r.list_total).toBe(2);
  expect(r.notes).toEqual([ACTIVITY_NOTES.load, ACTIVITY_NOTES.strength, ACTIVITY_NOTES.check, ACTIVITY_NOTES.detail]);
});

test('weeks and byType cover all rows, also the rows beyond the 200-row cap', () => {
  const rows = Array.from({ length: 210 }, (_, i) => ({ day: '2027-04-13', time: `${String(i % 24).padStart(2, '0')}:00`, sport: 'run' as Sport, timerS: 60, load: 5 }));
  rows.push({ day: '2027-04-05', time: '09:00', sport: 'strength' as Sport, timerS: 600, load: null as any });
  const r = setup(rows).out(14);
  expect(r.list).toHaveLength(200);
  expect(r.list_total).toBe(211);
  expect(r.weeks.map((w: any) => w.weekStart)).toEqual(['2027-03-29', '2027-04-05', '2027-04-12']);
  expect(r.weeks[2]).toMatchObject({ totalS: 12600, load: 1050, withLoad: 210, byType: [{ type: 'run', sessions: 210, timerS: 12600 }] });
  expect(r.weeks[1]).toMatchObject({ totalS: 600, load: 0, withLoad: 0 });
  expect(r.weeks[0]).toMatchObject({ totalS: 0, byType: [] });
  expect(r.byType.map((t: any) => [t.type, t.sessions, t.lastDay, t.daysSince])).toEqual([['run', 210, '2027-04-13', 1], ['strength', 1, '2027-04-05', 9]]);
  expect(r.byType[0].timerSText).toBeDefined();
  expect(r.weeks[1].totalSText).toBe('10:00');
});

test('the window is days back, and sport filters by our sport or by the type label', () => {
  const { out } = setup([
    { day: '2027-04-10', sport: 'swim_pool', timerS: 1000 },
    { day: '2027-03-01', sport: 'swim_pool', timerS: 1000 },
    { day: '2027-04-11', sport: 'other', raw: 'fitnessEquipment/pilates', timerS: 1000 },
  ]);
  expect(out(7).list_total).toBe(2);
  expect(out(60).list_total).toBe(3);
  expect(out(7, 'Pilates').list.map((x: any) => x.type)).toEqual(['pilates']);
  expect(out(7, 'SWIM_POOL').list.map((x: any) => x.type)).toEqual(['pool swim']);
  expect(out(7, 'pool swim').list_total).toBe(1);
  expect(out(7, 'other').list_total).toBe(1); // the sport value 'other'
});

test('an open-water swim without the watch on the athlete has no heart rate and no load', () => {
  const { a, r, out } = setup([{ day: '2027-04-12', sport: 'swim_open', timerS: 3000, avgHr: 120, load: 70 }, { day: '2027-04-11', sport: 'swim_open', timerS: 3000, avgHr: 125, load: 60 }]);
  const id = a.activities({}).find((x) => x.startUtc.startsWith('2027-04-12'))!.id;
  r.saveSwimFact({ activityId: id, watchWorn: false });
  const res = out();
  expect(res.list[0]).toMatchObject({ day: '2027-04-12', avgHr: null, load: null });
  expect(res.list[1]).toMatchObject({ avgHr: 125, load: 60 });
  expect(res.weeks.map((w: any) => w.load)).toEqual([0, 0, 0, 60, 0]);
});

test('the tool validates days and is registered with a schema', async () => {
  const { root } = setup([]);
  const tools = buildTools(root);
  await expect(tools.activities!({ days: 5 })).rejects.toThrow('between 7 and 365');
  expect(((await tools.activities!({})) as any).list).toEqual([]);
  expect(INPUT_SCHEMAS.activities!.safeParse({ days: 400 }).success).toBe(false);
  expect(INPUT_SCHEMAS.activities!.safeParse({ days: 28, sport: 'run' }).success).toBe(true);
});
