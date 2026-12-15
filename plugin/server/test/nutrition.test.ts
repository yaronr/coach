import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from 'vitest';
import { buildTools, INPUT_SCHEMAS, withSafety } from '../src/index.js';
import { dayRange, duringRange, FUEL_NOTE, fuelGuide } from '../src/nutrition.js';
import { paths } from '../src/paths.js';
import { openAnalyzed } from '../src/store/analyzed.js';
import { openRecords } from '../src/store/records.js';
import { CALC_VERSION } from '../src/types.js';

// All values in this file are invented.
const NOW = new Date('2027-04-14T07:00:00Z');
function setup() {
  const root = mkdtempSync(join(tmpdir(), 'coach-food-')), tools = buildTools(root);
  const call = async (name: string, args: object = {}) => tools[name]!(INPUT_SCHEMAS[name] ? (INPUT_SCHEMAS[name]!.parse(args) as object) : args) as Promise<any>;
  const a = openAnalyzed(paths(root).analyzedDb), r = openRecords(paths(root).recordsDb);
  r.setSetting('timezone', 'UTC');
  const add = (id: string, day: string, min: number, sport: 'swim_open' | 'other' = 'swim_open', raw = 'x') => a.insertActivity({ id, source: 'garmin_export', startUtc: `${day}T08:00:00.000Z`, utcOffsetMin: 0, sport, rawSport: raw, deviceKey: 't',
    timerS: min * 60, elapsedS: min * 60, distanceM: 1000, poolLengthM: null, avgHr: null, hrCoverage: 0, load: null, rawPath: '/none.fit', calcVersion: CALC_VERSION, deletedAt: null }, []);
  return { call, add, r, guide: (x: object = {}) => fuelGuide(x, a, r, NOW) as any };
}

test('ranges by duration and by training time', () => {
  expect([59, 60, 150, 151, 600].map(duringRange)).toEqual([null, { low: 30, high: 60 }, { low: 30, high: 60 }, { low: 30, high: 90 }, { low: 30, high: 90 }]);
  expect([0, 45, 90, 240].map((m) => dayRange(m).load)).toEqual(['light', 'moderate', 'high', 'very high']);
});
test('no amounts before the health questions, and none with a condition that needs a clinician', async () => {
  const { call, guide } = setup();
  expect(guide({ duration_min: 240, weight_kg: 70 })).toEqual({ numbers: 'off', next: expect.stringContaining('record_food_profile') });
  await expect(call('record_food_profile', { eating: 'vegetarian' })).rejects.toThrow(/health questions first/);
  await expect(call('record_food_profile', { conditions: [] })).rejects.toThrow(/allergies/);
  expect((await call('record_food_profile', { conditions: ['diabetes_or_glucose_medicine'], allergies: 'none' })).numbers).toBe('off');
  const g = guide({ duration_min: 240, weight_kg: 70 });
  expect(g.numbers).toBe('off');
  expect(JSON.stringify(g)).not.toMatch(/\d+ g/);
  // A later change of one field keeps the others.
  expect((await call('record_food_profile', { eating: 'vegetarian' })).food_profile).toMatchObject({ conditions: ['diabetes_or_glucose_medicine'], eating: 'vegetarian' });
  // An empty list in a later chat does not switch the numbers on. A professional's answer does.
  expect((await call('record_food_profile', { conditions: [] })).numbers).toBe('off');
  await expect(call('record_food_profile', { remove_condition: 'diabetes_or_glucose_medicine' })).rejects.toThrow(/professional_said/);
  expect((await call('record_food_profile', { remove_condition: 'diabetes_or_glucose_medicine', professional_said: 'Sample answer' })).numbers).toBe('on');
});
test('the server multiplies: the session, the day, and no weight means no amounts for each kg', async () => {
  const { call, add, guide } = setup();
  await call('record_food_profile', { conditions: [], allergies: 'peanuts, serious' });
  for (let d = 7; d <= 13; d++) add(`s${d}`, `2027-04-${String(d).padStart(2, '0')}`, 60);
  add('walk', '2027-04-12', 600, 'other', 'walking/generic'); // a walk is not training time
  add('today', '2027-04-14', 600);
  const g = guide({ duration_min: 240, weight_kg: 70 });
  expect(g.session).toMatchObject({ durationText: '4:00:00', during: { perHour: { lowG: 30, highG: 90 }, wholeSession: { lowG: 120, highG: 360 }, startFrom: { perHourG: 30 } }, before: { lowG: 70, highG: 280 } });
  expect(g.day).toMatchObject({ load: 'moderate', sessions7d: 7, carbs: { lowG: 350, highG: 490 }, protein: { lowG: 84, highG: 140 }, proteinPerMeal: { text: '18 to 21 g' } });
  expect(g.food_profile.allergies).toBe('peanuts, serious');
  const n = guide({ duration_min: 240 });
  expect([n.weight, n.session.before, n.day.carbs]).toEqual([null, undefined, undefined]);
  expect(n.session.during.wholeSession.lowG).toBe(120);
  expect(guide({ duration_min: 45, weight_kg: 70 }).session.during.text).toMatch(/No fuel/);
});
test('the weight comes from the newest confirmed report', async () => {
  const { call, guide } = setup();
  await call('record_food_profile', { conditions: [], allergies: 'none' });
  const { report } = await call('record_health_report', { kind: 'medical_exam', day: '2026-01-10', results: [{ label: 'Weight', value: 154.3, unit: 'lb' }] });
  expect(guide().weight).toBeNull();
  await call('update_health_report', { id: report.id, confirm: true });
  expect(guide().weight).toEqual({ kg: 70, day: '2026-01-10', source: 'report' });
  expect(guide().notes.join(' ')).toMatch(/more than 180 days/);
});
test('the fueling log: the rate an hour, the best tolerated rate, and the swim review', async () => {
  const { call, add, guide } = setup();
  await call('record_food_profile', { conditions: [], allergies: 'none' });
  add('a', '2027-04-01', 180); add('b', '2027-04-05', 120); add('c', '2027-04-06', 240);
  await expect(call('record_fueling', { activity_id: 'x', during: 'gel' })).rejects.toThrow(/Unknown activity/);
  await expect(call('record_fueling', { activity_id: 'a' })).rejects.toThrow(/ate or drank/);
  expect((await call('record_fueling', { activity_id: 'a', during: 'maltodextrin each 30 min', carbs_during_g: 135, gut: 'good' })).fueling).toMatchObject({ carbsPerHourG: 45, durationText: '3:00:00' });
  await call('record_fueling', { activity_id: 'b', carbs_during_g: 160, gut: 'bad' });
  await call('record_fueling', { activity_id: 'c', during: 'banana' });
  await call('record_fueling', { activity_id: 'a', note: 'sweet taste got too much' }); // keeps the other fields
  const g = guide({ duration_min: 300 });
  expect(g.session.during.startFrom).toEqual({ perHourG: 45, why: expect.stringContaining('2027-04-01') });
  expect(g.log.map((f: any) => [f.activityId, f.carbsPerHourG])).toEqual([['c', null], ['b', 80], ['a', 45]]);
  expect(g.log[2]).toMatchObject({ during: 'maltodextrin each 30 min', note: 'sweet taste got too much' });
  expect((await call('swim_review', { activity_id: 'a' })).fueling).toMatchObject({ carbsDuringG: 135 });
});
test('one bad log never becomes the start rate', async () => {
  const { call, add, guide } = setup();
  await call('record_food_profile', { conditions: [], allergies: 'none' });
  add('a', '2027-04-01', 60); add('b', '2027-04-02', 60); add('c', '2027-04-03', 120);
  await expect(call('record_fueling', { activity_id: 'a', carbs_during_g: 400, gut: 'good' })).rejects.toThrow(/read the packs again/);
  await call('record_fueling', { activity_id: 'a', carbs_during_g: 0, gut: 'good' });
  expect(guide({ duration_min: 240 }).session.during.startFrom.perHourG).toBe(30);
  await call('record_fueling', { activity_id: 'b', carbs_during_g: 80, gut: 'good' });
  expect(guide({ duration_min: 120 }).session.during.startFrom.perHourG).toBe(60); // the top of the range for 2 hours
  await call('record_fueling', { activity_id: 'c', carbs_during_g: 120, gut: 'bad' });
  expect(guide({ duration_min: 240 }).session.during.startFrom.perHourG).toBe(30);
});
test('food answers carry the nutrition rules, and no answer names calories or a weight goal', async () => {
  const { call, guide } = setup();
  for (const n of ['record_food_profile', 'record_fueling', 'fuel_guide']) expect((withSafety(n, {}) as any).safety).toContain(FUEL_NOTE);
  await call('record_food_profile', { conditions: [], allergies: 'none' });
  expect(JSON.stringify(guide({ duration_min: 600, weight_kg: 80 }))).not.toMatch(/calorie|kcal|deficit|\blose\b|target/i);
  expect((await call('delete_all')).will_delete).toMatchObject({ fueling_logs: 0, food_profile: true });
});
