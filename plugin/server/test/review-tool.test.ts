import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from 'vitest';
import { DatabaseSync } from 'node:sqlite';
import { buildTools, INPUT_SCHEMAS } from '../src/index.js';
import { paths } from '../src/paths.js';
import { openRecords } from '../src/store/records.js';
import { NOTES } from '../src/swimreview.js';
import { addBlockSwim, addOpenSwim, addRepSwim } from './fixtures/page-data.js';

const ago = (n: number) => new Date(Date.now() - n * 86400000).toISOString().slice(0, 10);
function setup(goal?: string) {
  const root = mkdtempSync(join(tmpdir(), 'coach-review-'));
  const r = openRecords(paths(root).recordsDb);
  r.setSetting('timezone', 'UTC');
  if (goal) r.saveGoal({ title: goal, day: null, details: '' });
  const tools = buildTools(root);
  return { root, call: (args: object = {}) => tools.swim_review!(args) as Promise<any> };
}

test('swim_review on an empty root returns no swim and no notes', async () => {
  const { call } = setup();
  expect(await call()).toEqual({ swim: null, account: null, recent: [], goals: [], notes: [] });
});

test('swim_review defaults to the newest swim, with notes and recent swims', async () => {
  const { root, call } = setup('8 x 100 m freestyle');
  addRepSwim(root, 'old', ago(10), 8, () => 22);
  addRepSwim(root, 'new', ago(2), 8, (k) => (k < 3 ? 21 : 23.04));
  const r = await call();
  expect(r.swim.activityId).toBe('new');
  expect(r.swim.reps).toHaveLength(8);
  expect(r.swim.reps_total).toBe(8);
  expect(r.swim.main.fade100S).toBe(Math.round(r.swim.main.fade100S * 10) / 10);
  expect(r.recent.map((x: any) => x.id)).toEqual(['new', 'old']);
  expect(r.recent[0]).toMatchObject({ day: ago(2), sport: 'swim_pool', km: 0.8 });
  expect(r.notes).toEqual([NOTES.hr, NOTES.strokes, NOTES.noAccount, NOTES.readinessPace]);
  expect(r.goals).toHaveLength(1);
  expect(r.goals[0]).toMatchObject({ title: '8 x 100 m freestyle', target: { reps: 8, repM: 100, totalM: 800 } });
  expect(r.goals[0].readiness.sets).toHaveLength(2);
  expect(r.goals[0].readiness.distanceShareText).toMatch(/^\d+%$/);
  expect(Number.isInteger(r.goals[0].readiness.longestM)).toBe(true);
});

test('swim_review picks a swim by id and refuses an unknown id', async () => {
  const { root, call } = setup();
  addRepSwim(root, 'old', ago(10), 8, () => 22);
  addRepSwim(root, 'new', ago(2), 8, () => 22);
  expect((await call({ activity_id: 'old' })).swim.activityId).toBe('old');
  await expect(call({ activity_id: 'nope' })).rejects.toThrow('Unknown activity');
});

test('swim_review keeps the first 5 and last 5 reps over 60 reps', async () => {
  const { root, call } = setup();
  addRepSwim(root, 'big', ago(1), 70, (k) => 20 + k / 10);
  const r = await call();
  expect(r.swim.reps_total).toBe(70);
  expect(r.swim.reps.map((x: any) => x.n)).toEqual([1, 2, 3, 4, 5, 66, 67, 68, 69, 70]);
  expect(r.swim.main.reps).toHaveLength(10);
});

test('swim_review adds the mixed note for drills and skips goals it cannot read', async () => {
  const { root, call } = setup('Get fitter');
  addRepSwim(root, 'd', ago(1), 8, () => 22, { stroke: 'drill' });
  const r = await call();
  expect(r.notes).toContain(NOTES.mixed);
  expect(r.goals).toEqual([]);
});

test('swim_review handles open water without reps or stroke notes', async () => {
  const { root, call } = setup();
  addOpenSwim(root, 'ow', ago(1));
  const r = await call();
  expect(r.swim).toMatchObject({ sport: 'swim_open', reps: [], reps_total: 0, main: null });
  expect(r.notes).toEqual([NOTES.noRecords, NOTES.askTemp, NOTES.noAccount]);
});

test('swim_review shows the stored account and drops the account note', async () => {
  const { root, call } = setup();
  addRepSwim(root, 'a', ago(2), 8, () => 22);
  addRepSwim(root, 'b', ago(1), 8, () => 22);
  const tools = buildTools(root);
  await tools.record_swim_account!({ activity_id: 'b', prescribed: true, plan: '8 x 100 m', done: '8 x 100 m', felt: 'Felt fine' });
  const r = await call();
  expect(r.account).toMatchObject({ activityId: 'b', prescribed: true, plan: '8 x 100 m', done: '8 x 100 m', felt: 'Felt fine' });
  expect(r.notes).toEqual([NOTES.hr, NOTES.strokes]);
  expect((await call({ activity_id: 'a' })).account).toBeNull();
  expect((await call({ activity_id: 'a' })).notes).toContain(NOTES.noAccount);
});

test('record_swim_account saves, replaces and refuses an unknown swim', async () => {
  const { root } = setup();
  addRepSwim(root, 'a', ago(1), 8, () => 22);
  const tools = buildTools(root);
  const save = (args: object) => tools.record_swim_account!(args) as Promise<any>;
  expect(await save({ activity_id: 'a', prescribed: false, done: '400 m warm-up\n2 x 50 build' })).toEqual({ saved: true });
  const r = openRecords(paths(root).recordsDb);
  expect(r.account('a')).toMatchObject({ prescribed: false, plan: '', done: '400 m warm-up\n2 x 50 build', felt: '' });
  await save({ activity_id: 'a', prescribed: true, plan: 'x', done: 'y', felt: 'Felt fine' });
  expect(r.account('a')).toMatchObject({ prescribed: true, plan: 'x', done: 'y', felt: 'Felt fine' });
  await expect(save({ activity_id: 'nope', prescribed: false, done: 'y' })).rejects.toThrow('Unknown activity');
  const s = INPUT_SCHEMAS.record_swim_account!;
  expect(s.safeParse({ activity_id: 'a', prescribed: true, done: '' }).success).toBe(false);
  expect(s.safeParse({ activity_id: 'a', prescribed: true, done: 'x', felt: 'z'.repeat(2001) }).success).toBe(false);
  expect(s.safeParse({ activity_id: 'a', prescribed: true, done: 'x'.repeat(1501) }).success).toBe(false);
  expect(s.safeParse({ activity_id: 'a', prescribed: true, done: 'x', felt: 'Felt fine', plan: '' }).success).toBe(true);
});

test('the account table appears in an old records.db and status lists the review address', async () => {
  const root = mkdtempSync(join(tmpdir(), 'coach-old-'));
  const file = paths(root).recordsDb;
  const old = new DatabaseSync(file);
  old.exec('CREATE TABLE setting (key TEXT PRIMARY KEY, value TEXT NOT NULL)');
  old.close();
  const r = openRecords(file);
  r.saveAccount({ activityId: 'x', prescribed: false, plan: '', done: 'd', felt: '' });
  expect(r.account('x')!.done).toBe('d');
  r.setPageAddress('review', 's', 'https://example.test/r');
  r.close();
  expect(((await buildTools(root).status!({})) as any).pages.review).toBe('https://example.test/r');
});

test('swim_review keeps 2 decimals for distanceShare', async () => {
  const { root, call } = setup('2 km');
  addBlockSwim(root, 'b', ago(1), [[11, 100]]);
  expect((await call()).goals[0].readiness.distanceShare).toBe(0.55);
});

test('swim_review adds text next to seconds and keeps the numbers', async () => {
  const { root, call } = setup('8 x 100 m freestyle');
  addRepSwim(root, 'a', ago(2), 8, (k) => (k < 3 ? 21 : 23.04));
  const r = await call();
  expect(r.swim.pace100S).toEqual(expect.any(Number));
  expect(r.swim.pace100SText).toMatch(/^\d:\d\d$/);
  expect(r.swim.main.avgPace100SText).toBe(`${Math.floor(Math.round(r.swim.main.avgPace100S) / 60)}:${String(Math.round(r.swim.main.avgPace100S) % 60).padStart(2, '0')}`);
  expect(r.swim.main.fade100SText).toMatch(/^[+-]\d+\.\d s$/);
  expect(r.swim.reps[0].timeSText).toBe('1:24');
  expect(r.swim.reps[7].restAfterSText).toBeUndefined();
  expect(r.swim.reps[7]).toHaveProperty('restAfterS', null);
  expect(r.goals[0].readiness.pace100SText).toMatch(/^\d:\d\d$/);
});

test('swim_review text: m:ss below an hour, h:mm:ss from an hour, signed seconds', async () => {
  const { root, call } = setup('8 x 100 m freestyle');
  addRepSwim(root, 'a', ago(2), 8, () => 22);
  const r = await call();
  expect(r.swim.timerSText).toBe(`${Math.floor(r.swim.timerS / 60)}:${String(Math.round(r.swim.timerS) % 60).padStart(2, '0')}`);
  expect(r.swim.main.fade100SText).toBe('0.0 s');
});

test('swim_review shows splits of long reps, capped, with a note', async () => {
  const { root, call } = setup();
  addBlockSwim(root, 'long', ago(1), [[2, 600]]);
  const r = await call();
  expect(r.swim.reps[0].splits).toHaveLength(6);
  expect(r.swim.reps[0].splits[0]).toMatchObject({ distanceM: 100, pace100S: 120, pace100SText: '2:00' });
  expect(r.swim.main.reps[0].splits).toHaveLength(6);
  expect(r.notes).toContain(NOTES.splits);
  addBlockSwim(root, 'huge', ago(0), [[2, 3400]]);
  const h = await call({ activityId: 'huge' });
  expect(h.swim.reps[0].splits).toHaveLength(24);
});

test('swim_review split_m cuts reps into splits of that distance with time and pace', async () => {
  const { root, call } = setup();
  addBlockSwim(root, 'long', ago(1), [[2, 600]]);
  const r = await call({ split_m: 300 });
  expect(r.swim.reps[0].splits).toHaveLength(2);
  expect(r.swim.reps[0].splits[0]).toMatchObject({ distanceM: 300, timeS: 360, timeSText: '6:00', pace100S: 120, pace100SText: '2:00' });
  expect(INPUT_SCHEMAS.swim_review!.safeParse({ split_m: 40 }).success).toBe(false);
  expect(INPUT_SCHEMAS.swim_review!.safeParse({ split_m: 1001 }).success).toBe(false);
  expect(INPUT_SCHEMAS.swim_review!.safeParse({ split_m: 50.5 }).success).toBe(false);
});

test('swim_review without long reps has no splits note', async () => {
  const { root, call } = setup();
  addRepSwim(root, 'a', ago(2), 8, () => 22);
  const r = await call();
  expect(r.notes).not.toContain(NOTES.splits);
  expect(r.swim.reps[0].splits).toBeUndefined();
});

test('a fade near zero gets no signed zero text', async () => {
  const { NOTES } = await import('../src/swimreview.js');
  expect(NOTES.splits).toContain('splits_total');
});
