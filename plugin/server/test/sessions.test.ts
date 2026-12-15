import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from 'vitest';
import { buildTools, INPUT_SCHEMAS } from '../src/index.js';
import { planSession, sessionBrief, type SessionInput } from '../src/sessions.js';
import { paths } from '../src/paths.js';
import { openAnalyzed } from '../src/store/analyzed.js';
import { openRecords } from '../src/store/records.js';
import { CALC_VERSION } from '../src/types.js';

// All values in this file are invented. 2027-04-14 is a Wednesday.
const NOW = new Date('2027-04-14T07:00:00Z');
function setup() {
  const root = mkdtempSync(join(tmpdir(), 'coach-session-')), tools = buildTools(root);
  const call = async (name: string, args: object = {}) => tools[name]!(INPUT_SCHEMAS[name] ? (INPUT_SCHEMAS[name]!.parse(args) as object) : args) as Promise<any>;
  const a = openAnalyzed(paths(root).analyzedDb), r = openRecords(paths(root).recordsDb);
  r.setSetting('timezone', 'UTC');
  /** A pool swim of equal freestyle repeats in a 25 m pool. */
  const swim = (id: string, day: string, reps: number, distanceM: number, pace: number, restS: number) => {
    const per = distanceM / 25, lengths: any[] = [];
    for (let i = 0; i < reps; i++) {
      for (let k = 0; k < per; k++) lengths.push({ activityId: id, idx: lengths.length, timerS: pace / 4, strokes: 10, stroke: 'freestyle', cadence: 26, active: true });
      lengths.push({ activityId: id, idx: lengths.length, timerS: restS, strokes: null, stroke: null, cadence: null, active: false });
    }
    a.insertActivity({ id, source: 'garmin_export', startUtc: `${day}T08:00:00.000Z`, utcOffsetMin: 0, sport: 'swim_pool', rawSport: 'x', deviceKey: 't', timerS: 3600, elapsedS: 3600, distanceM: reps * distanceM,
      poolLengthM: 25, avgHr: null, hrCoverage: 0, load: null, rawPath: '/none.fit', calcVersion: CALC_VERSION, deletedAt: null }, lengths);
  };
  const base = () => { swim('w1', '2027-03-16', 30, 100, 102, 18); swim('w2', '2027-03-23', 30, 100, 101, 18); swim('w3', '2027-03-30', 12, 200, 106, 20); swim('w4', '2027-04-06', 30, 100, 100, 15); };
  return { call, a, r, swim, base, brief: () => sessionBrief(a, r, NOW) as any, plan: (x: Partial<SessionInput> = {}) => planSession({ ...SET, ...x }, a, r, NOW) as any };
}
const WARM = { name: 'warm_up' as const, items: [{ reps: 1, distance_m: 400, effort: 'easy' as const }] }, COOL = { name: 'cool_down' as const, items: [{ reps: 1, distance_m: 200, effort: 'easy' as const }] };
const MAIN = { name: 'main' as const, items: [{ reps: 20, distance_m: 100, effort: 'threshold' as const, target_pace: '1:40', sendoff: '2:00' }] };
const SET: SessionInput = { day: '2027-04-15', title: 'Hold the send-off', purpose: 'Hold 1:40 on 2:00', why_now: 'You held 30 x 100 m at 1:40 last week', pool_length_m: 25, parts: [WARM, MAIN, COOL], easier: '14 repeats', harder: 'last 5 on 1:55', stop_rule: 'two repeats over 1:43' };

test('the brief gives the proven sets, the limiter signs and what is missing', () => {
  const { base, brief, r } = setup();
  base();
  r.saveGoal({ title: '40 x 100 m', day: '2027-06-01', sendoffs: [{ reps: 40, sendoffS: 120 }] });
  const b = brief();
  expect(b.proven.map((p: any) => [p.distanceM, p.sets, p.fastest.avgPace100SText ?? p.fastest.avgPace100S, p.mostReps.reps, p.mostReps.day])).toEqual([[100, 3, expect.anything(), 30, '2027-04-06'], [200, 1, expect.anything(), 12, '2027-03-30']]);
  expect(b.proven[0].fastest.avgPace100S).toBe(100);
  expect(b.limiterSigns.lossFromShortToLongS).toBe(6);
  expect(b.goals[0]).toMatchObject({ title: '40 x 100 m', daysToGo: 48, proof: { best: { reps: 30 } } });
  expect(b.weeks.map((w: any) => w.km)).toEqual([3, 3, 2.4, 3, 0]);
  expect([b.longestM30d, b.daysSinceLastSwim, b.css]).toEqual([3000, 8, null]);
  expect(b.missing.join(' ')).toMatch(/No CSS/);
  expect(b.lastSwims[0].blocks).toMatchObject([{ count: 30, distanceM: 100 }]);
});
test('an empty athlete gets questions, not a set', () => {
  const b = setup().brief();
  expect(b.proven).toEqual([]);
  expect(b.missing.join(' ')).toMatch(/No goal.*No swim is stored.*Ask what the athlete can swim/);
});
test('the server works out totals, rest and the time', () => {
  const { base, plan, r } = setup();
  base();
  const goal = r.saveGoal({ title: '40 x 100 m' });
  const p = plan({ goal_id: goal.id, minutes: 60 });
  expect(p.problems).toEqual([]);
  expect(p.flags).toEqual([]);
  expect(p).toMatchObject({ saved: false, distanceM: 2600, hardM: 2000, hardShareText: '77%' });
  expect(p.parts[1]).toMatchObject({ distanceM: 2000, timeS: 2400, items: [{ swimTimeText: '1:40', sendoffText: '2:00', restText: '20 s', proven: { mostReps: 30, fastestPaceText: '1:40' } }] });
  expect(p.parts[0].items[0].estimate).toBe(true);
  expect(plan({ minutes: 40 }).problems.join()).toMatch(/has 40 minutes/);
  // Rounds multiply the part.
  expect(plan({ parts: [WARM, { ...MAIN, rounds: 2, round_rest_s: 60, items: [{ ...MAIN.items[0]!, reps: 10 }] }, COOL] })).toMatchObject({ distanceM: 2600, hardM: 2000 });
});
test('problems stop a session that cannot be swum', () => {
  const { base, plan } = setup();
  base();
  const main = (i: object) => plan({ parts: [WARM, { name: 'main', items: [{ ...MAIN.items[0]!, ...i }] }, COOL] }).problems.join(' ');
  expect(main({ sendoff: '1:35' })).toMatch(/shorter than the swim time/);
  expect(main({ distance_m: 110 })).toMatch(/whole number of 25 m/);
  expect(main({ sendoff: undefined })).toMatch(/send-off or a rest/);
  expect(() => plan({ parts: [{ name: 'main', items: [{ ...MAIN.items[0]!, rest_s: 10 }] }] })).toThrow(/not both/);
  expect(plan({ parts: [MAIN] }).problems).toContain('No warm-up.');
  expect(() => plan({ day: '2027-04-01' })).toThrow(/past/);
  expect(() => plan({ goal_id: 77 })).toThrow(/No goal/);
});
test('flags name what is new for this athlete, and saving needs a yes', () => {
  const { base, plan, r } = setup();
  base();
  const goal_id = r.saveGoal({ title: '40 x 100 m' }).id;
  const bold = { goal_id, parts: [WARM, { name: 'main' as const, items: [{ reps: 50, distance_m: 100, effort: 'threshold' as const, target_pace: '1:30', sendoff: '1:33' }] }, COOL] };
  const p = plan(bold);
  expect(p.flags.join(' ')).toMatch(/only 3 s of rest.*faster than the fastest set.*the most in 8 weeks is 30.*longer than the longest swim.*The week comes to/);
  expect(plan({ ...bold, save: true })).toMatchObject({ saved: false, next: expect.stringContaining('Tell the athlete') });
  expect(r.plannedSessions()).toHaveLength(0);
  expect(plan({ ...bold, save: true, accept_flags: true }).saved).toBe(true);
  // The next hard day is too near.
  expect(plan({ goal_id, day: '2027-04-16' }).flags.join(' ')).toMatch(/Another hard session is planned on 2027-04-15/);
  // A change of the saved session does not compare with itself.
  expect(plan({ goal_id, id: 1, save: true })).toMatchObject({ saved: true, id: 1, flags: [] });
  expect(r.plannedSessions()).toHaveLength(1);
  expect(plan({ goal_id, parts: [WARM, { name: 'main', items: [{ reps: 10, distance_m: 100, effort: 'hard', rest_s: 20 }] }, COOL] }).flags.join(' ')).toMatch(/no target pace/);
});
test('faults of machine-written sets are named: long hard repeats, too much hard work, breath-holding', () => {
  const { base, plan } = setup();
  base();
  const p = plan({ parts: [WARM, { name: 'main', items: [{ reps: 6, distance_m: 400, effort: 'hard', target_pace: '1:40', rest_s: 60 }] }, COOL] });
  expect(p.flags.join(' ')).toMatch(/one repeat takes 6:40.*40:00 of hard and maximum/);
  expect(plan({ parts: [WARM, { name: 'main', items: [{ reps: 8, distance_m: 25, effort: 'hard', target_pace: '1:30', rest_s: 30, focus: 'Hold your breath' }] }, COOL] }).problems.join(' ')).toMatch(/blackout/);
});
test('an open heart finding blocks a hard session and leaves an easy one', async () => {
  const { base, call, plan } = setup();
  base();
  const { report } = await call('record_health_report', { kind: 'exercise_test', day: '2027-04-01', findings: [{ text: 'Sample finding', area: 'heart' }] }).catch(() => call('record_health_report', { kind: 'exercise_test', day: '2026-04-01', findings: [{ text: 'Sample finding', area: 'heart' }] }));
  expect(plan().problems.join(' ')).toMatch(/until a doctor answered/);
  expect(plan({ parts: [WARM, COOL] }).problems).toEqual([]);
  await call('update_health_report', { id: report.id, finding: { id: 1, status: 'discussed', doctor_said: 'Sample answer', day: '2026-04-02' } });
  expect(plan().problems).toEqual([]);
});
test('a plan is linked to the swim, and the review compares them', async () => {
  const { base, plan, call, swim, r } = setup();
  base();
  expect(plan({ save: true, accept_flags: true }).saved).toBe(true);
  swim('done', '2027-04-15', 18, 100, 101, 20);
  expect((await call('swim_review', { activity_id: 'done' })).planned).toBeUndefined();
  const l = await call('planned_sessions', { id: 1, activity_id: 'done' });
  expect(l.planned).toMatchObject({ plannedM: 2600, swumM: 1800, main: [{ text: '20 x 100 m', swumReps: 18, targetPace100S: 100, pace100S: 101, paceChangeS: 1 }] });
  expect((await call('swim_review', { activity_id: 'done' })).planned.title).toBe('Hold the send-off');
  await expect(call('planned_sessions', { id: 1, activity_id: 'x' })).rejects.toThrow(/Unknown swim/);
  expect((await call('planned_sessions', { id: 1, remove: true })).removed).toBe(true);
  expect(r.plannedSessions()).toEqual([]);
});

test('an old injury in the notes must be named, and rounds need a rest', () => {
  const { base, plan, r, brief } = setup();
  base();
  r.addNote({ kind: 'profile', day: '2026-09-01', text: 'Left shoulder was sore in the summer, now fine' });
  expect(brief().injuryNotes).toHaveLength(1);
  expect(plan().flags.join(' ')).toMatch(/Left shoulder was sore/);
  expect(plan({ stop_rule: 'two repeats over 1:43, or any shoulder pain' }).flags.join(' ')).not.toMatch(/Left shoulder/);
  const two = { ...MAIN, rounds: 2, items: [{ ...MAIN.items[0]!, reps: 10 }] };
  expect(plan({ parts: [WARM, two, COOL] }).flags.join(' ')).toMatch(/round_rest_s/);
  expect(plan({ parts: [WARM, { ...two, round_rest_s: 60 }, COOL] }).parts[1]).toMatchObject({ timeS: 2460, roundRestText: '60 s' });
});
// Regressions from the review and from the test with three invented swimmers.
test('a warm-up of the same distance is not part of the proven main set', () => {
  const { a, brief, swim } = setup();
  swim('x', '2027-04-10', 12, 100, 95, 20);
  // The same swim with 4 x 100 m at 1:55 before it.
  const rows = a.lengths(['x']).map((l) => ({ ...l, activityId: 'y', idx: l.idx + 20 }));
  const warm = Array.from({ length: 20 }, (_, i) => (i % 5 < 4 ? { activityId: 'y', idx: i, timerS: 28.75, strokes: 10, stroke: 'freestyle', cadence: 26, active: true } : { activityId: 'y', idx: i, timerS: 15, strokes: null, stroke: null, cadence: null, active: false }));
  a.insertActivity({ ...a.activities({})[0]!, id: 'y', startUtc: '2027-04-12T08:00:00.000Z', distanceM: 1600 }, [...warm, ...rows]);
  const p = brief().proven[0];
  expect([p.fastest.avgPace100S, p.mostReps.reps, p.latest.day, p.latest.reps]).toEqual([95, 12, '2027-04-12', 12]);
});
test('the gap guess follows the numbers: number, margin, even pace or return', () => {
  const guess = (f: (s: ReturnType<typeof setup>) => void) => { const s = setup(); f(s); s.r.saveGoal({ title: '40 x 100 m', day: '2027-06-23', sendoffs: [{ reps: 40, sendoffS: 120 }] }); return s.brief().goals[0].gapGuess; };
  expect(guess((s) => s.swim('x', '2027-04-12', 12, 100, 94, 22))).toMatchObject({ gap: 'number', marginS: 26, weeksToGo: 10, repsNow: 12, form: expect.stringContaining('a few seconds slower') });
  expect(guess((s) => s.swim('x', '2027-04-12', 30, 100, 111, 9))).toMatchObject({ gap: 'margin', marginS: 9 });
  expect(guess(() => {})).toMatchObject({ gap: 'unknown' });
  expect(guess((s) => { s.swim('x', '2027-03-01', 30, 100, 100, 20); s.swim('y', '2027-04-10', 8, 100, 112, 20); })).toMatchObject({ gap: 'return' });
});
test('after a break the old sets do not count, and the session stays small', () => {
  const { swim, brief, plan } = setup();
  swim('x', '2027-03-01', 24, 100, 102, 20); swim('y', '2027-04-10', 8, 100, 112, 20);
  const b = brief();
  expect(b.break).toMatchObject({ days: 40, from: '2027-03-01', to: '2027-04-10', swimsSince: 1 });
  expect(b.typicalPace100S).toBe(112);
  expect([b.proven[0].fastest.beforeBreak, b.proven[0].latest.beforeBreak]).toEqual([true, undefined]);
  expect(b.missing[0]).toMatch(/pattern 7/);
  const p = plan({ parts: [WARM, { name: 'main', items: [{ reps: 12, distance_m: 100, effort: 'steady', target_pace: '1:45', sendoff: '2:00' }] }, COOL] });
  expect(p.problems.join(' ')).toMatch(/break of 40 days.*1500 m or less/);
  expect(p.flags.join(' ')).toMatch(/label is "steady".*4 more repeats and 7 s faster and 5 s less rest.*much faster than the set after the break/);
  // Still away: no swim for 37 days gives a limit too.
  const gone = setup(); gone.swim('x', '2027-03-08', 40, 100, 100, 20);
  expect(gone.plan({ parts: [WARM, { name: 'main', items: [{ reps: 40, distance_m: 100, effort: 'steady', rest_s: 20 }] }, COOL] }).problems.join(' ')).toMatch(/break of 37 days/);
});
test('the week is compared with the last complete weeks, also for a later plan', () => {
  const { base, plan, r } = setup();
  base();
  const goal_id = r.saveGoal({ title: '40 x 100 m' }).id;
  for (const day of ['2027-04-15', '2027-04-28', '2027-05-12']) expect(plan({ goal_id, day }).flags).toEqual([]);
});
test('the limits of the doctor go with every hard session', async () => {
  const { base, call, plan, brief } = setup();
  base();
  const { report } = await call('record_health_report', { kind: 'exercise_test', day: '2026-04-01', findings: [{ text: 'Sample finding', area: 'heart' }] });
  await call('update_health_report', { id: report.id, finding: { id: 1, status: 'discussed', doctor_said: 'Easy swimming only', day: '2026-04-02' } });
  expect(brief().doctor_limits).toEqual([{ finding: 'Sample finding', doctorSaid: 'Easy swimming only' }]);
  expect(plan().flags.join(' ')).toMatch(/Easy swimming only.*inside these limits/);
});
test('open water needs a measured temperature, and no session is written for cold water', () => {
  const { base, plan } = setup();
  base();
  const ow = (o: object) => plan({ pool_length_m: undefined, open_water: true, parts: [WARM, COOL], ...o }).problems.join(' ');
  expect(ow({})).toMatch(/water temperature/);
  expect(ow({ water_temp_c: 14 })).toMatch(/no session for water below 18/);
  expect(ow({ water_temp_c: 24 })).toBe('');
});
test('breath work is found in every text, and a warning against it is fine', () => {
  const { base, plan } = setup();
  base();
  const t = (focus: string) => /blackout/.test(plan({ parts: [WARM, { ...MAIN, items: [{ ...MAIN.items[0]!, focus }] }, COOL] }).problems.join());
  for (const bad of ['Hypoxia set', 'breathe every 9 strokes', 'apnea 10 s', '15 m underwater kick', 'breath control', 'no breathing']) expect([bad, t(bad)]).toEqual([bad, true]);
  for (const ok of ['Never hold your breath', 'Do not hold your breath, breathe out all the time', 'breathe every 3 strokes']) expect([ok, t(ok)]).toEqual([ok, false]);
  expect(plan({ stop_rule: 'when you cannot hold your breath for 25 m' }).problems.join()).toMatch(/blackout/);
});
test('the same set again is named, and a second check of a saved plan does not flag itself', () => {
  const { swim, plan, r } = setup();
  for (const d of ['2027-03-16', '2027-03-23', '2027-03-30', '2027-04-06']) swim(d, d, 30, 100, 104, 16);
  swim('x', '2027-04-12', 30, 100, 111, 9);
  const goal_id = r.saveGoal({ title: '40 x 100 m' }).id;
  expect(plan({ goal_id, parts: [WARM, { name: 'main', items: [{ reps: 20, distance_m: 100, effort: 'threshold', target_pace: '1:52', sendoff: '2:00' }] }, COOL] }).flags.join(' ')).toMatch(/almost the set of 2027-04-12 again/);
  expect(plan({ goal_id, save: true, accept_flags: true }).saved).toBe(true);
  expect(plan({ goal_id }).flags.join(' ')).not.toMatch(/Another hard session/);
  expect(r.plannedSessions()).toHaveLength(1);
});
test('a plan is compared in order, and other strokes get no freestyle estimate', async () => {
  const { base, plan, call, a } = setup();
  base();
  plan({ save: true, accept_flags: true, parts: [{ name: 'warm_up', items: [{ reps: 4, distance_m: 100, effort: 'easy', rest_s: 15 }] }, { ...MAIN, items: [{ ...MAIN.items[0]!, reps: 8 }] }, COOL] });
  const L: any[] = [];
  for (let i = 0; i < 12; i++) { for (let k = 0; k < 4; k++) L.push({ activityId: 'z', idx: L.length, timerS: (i < 4 ? 115 : 100) / 4, strokes: 10, stroke: 'freestyle', cadence: 26, active: true }); L.push({ activityId: 'z', idx: L.length, timerS: 15, strokes: null, stroke: null, cadence: null, active: false }); }
  a.insertActivity({ ...a.activities({})[0]!, id: 'z', startUtc: '2027-04-15T08:00:00.000Z' }, L);
  expect((await call('planned_sessions', { id: 1, activity_id: 'z' })).planned.main).toMatchObject([{ swumReps: 8, pace100S: 100, paceChangeS: 0 }]);
  const fly = plan({ parts: [WARM, { name: 'main', items: [{ reps: 8, distance_m: 50, stroke: 'fly', effort: 'hard', rest_s: 30 }] }, COOL] });
  expect(fly.parts[1].items[0]).toMatchObject({ stroke: 'butterfly' });
  expect(fly.parts[1].items[0].swimTimeText).toBeUndefined();
  expect(fly.time).toMatch(/not known/);
});
