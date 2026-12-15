import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from 'vitest';
import { buildTools, INPUT_SCHEMAS, withSafety } from '../src/index.js';
import { findMarker, fromBase, MARKERS, normUnit, toBase } from '../src/health/markers.js';
import { HEALTH_NOTE, position } from '../src/health/health.js';
import { paths } from '../src/paths.js';
import { openAnalyzed } from '../src/store/analyzed.js';
import { openRecords } from '../src/store/records.js';
import { importExport } from '../src/ingest/import-export.js';
import { rebuild } from '../src/admin.js';
import { runFit } from './fixtures/make-fit.js';

// All values in this file are invented.
function setup() {
  const root = mkdtempSync(join(tmpdir(), 'coach-health-'));
  const tools = buildTools(root);
  // The same path as a real call: the schema first, then the tool.
  const call = async (name: string, args: object = {}) => tools[name]!(INPUT_SCHEMAS[name] ? (INPUT_SCHEMAS[name]!.parse(args) as object) : args) as Promise<any>;
  const confirmed = async (args: object) => { const { report } = await call('record_health_report', args); await call('update_health_report', { id: report.id, confirm: true }); return report.id as number; };
  return { root, call, confirmed };
}
const blood = (day: string, results: object[], more: object = {}) => ({ kind: 'bloodwork', day, results, ...more });
const ferritin = (value: number, more: object = {}) => ({ label: 'Ferritin', value, unit: 'ng/mL', ref_low: 20, ref_high: 300, ...more });

test('marker names are unique and exact: hemoglobin is never hemoglobin A1c', () => {
  expect(findMarker('Hemoglobin A1c')!.key).toBe('hba1c');
  expect(findMarker(' HGB ')!.key).toBe('hemoglobin');
  expect(findMarker('Hemoglobin variant')).toBeNull();
  expect(findMarker('Urea')!.key).not.toBe(findMarker('BUN')!.key);
  for (const k of MARKERS) expect(findMarker(k.key)).toBe(k);
});
test('units: one spelling, and conversions that agree with published factors', () => {
  for (const u of ['x10^3/µL', 'K/micl', '10^9/L', '10*3/uL', 'K/μl', 'x10³/µL']) expect([u, normUnit(u)]).toEqual([u, 'k/ul']);
  const to = (key: string, v: number, u: string) => toBase(findMarker(key)!, v, u);
  expect(to('glucose', 5, 'mmol/L')).toBeCloseTo(90.1, 1);
  expect(to('cholesterol_total', 5, 'mmol/L')).toBeCloseTo(193.4, 1);
  expect(to('triglycerides', 1, 'mmol/L')).toBeCloseTo(88.6, 1);
  expect(to('creatinine', 88.4, 'µmol/L')).toBeCloseTo(1, 3);
  expect(to('urea', 5, 'mmol/L')).toBeCloseTo(30.03, 2);
  expect(to('bun', 5, 'mmol/L')).toBeCloseTo(14.0, 1);
  expect(to('vitamin_d', 75, 'nmol/L')).toBeCloseTo(30.05, 2);
  expect(to('hba1c', 48, 'mmol/mol')).toBeCloseTo(6.54, 2);
  expect(to('lpa', 30, 'mg/dL')).toBeNull();
  expect(to('insulin', 60, 'pmol/L')).toBeNull();
  for (const k of MARKERS) for (const u of Object.keys(k.conv ?? {})) {
    expect(normUnit(u)).toBe(u); // a unit that normUnit rewrites would never be found
    expect(fromBase(k, toBase(k, 7, u)!, u)).toBeCloseTo(7, 6);
  }
});
test('position uses only the printed range, and "<" or ">" stay open when they do not decide', () => {
  const x = (value: number, refLow: number | null, refHigh: number | null, comparator: '<' | '>' | null = null) =>
    position({ label: 'a', key: 'other:a', value, text: null, comparator, unit: 'u', refLow, refHigh, flag: null });
  expect([x(1, 2, 3), x(2, 2, 3), x(3, 2, 3), x(4, 2, 3)]).toEqual(['below', 'within', 'within', 'above']);
  expect(x(4, null, null)).toBeNull();
  expect([x(5, null, 10, '<'), x(5, 6, 10, '<'), x(8, 6, 10, '<'), x(20, null, 10, '<')]).toEqual(['within', 'below', null, null]);
  expect([x(60, 60, null, '>'), x(60, null, 50, '>'), x(40, 30, 50, '>')]).toEqual(['within', 'above', null]);
});

test('a report is a draft until the athlete checked it; a correction makes it a draft again', async () => {
  const { call } = setup();
  const { saved, report } = await call('record_health_report', blood('2026-03-01', [ferritin(40), { label: 'Hemoglobin', value: 14.2, unit: 'g/dL' }]));
  expect(saved).toBe('draft');
  expect(report.results[0]).toMatchObject({ row: 1, key: 'ferritin', known: true, valueText: '40 ng/mL', rangeText: '20 to 300', position: 'within' });
  expect(report.results[1]).toMatchObject({ rangeText: null, position: null });
  expect((await call('health_reports')).latest).toEqual([]);
  expect((await call('status')).health).toMatchObject({ reports: 0, drafts: [{ id: report.id, kind: 'bloodwork', day: '2026-03-01' }] });
  await expect(call('update_health_report', { id: report.id, results: [{ row: 1, ...ferritin(48) }], confirm: true })).rejects.toThrow(/Show the corrected values/);
  const fixed = await call('update_health_report', { id: report.id, results: [{ row: 1, ...ferritin(48) }, { label: 'CRP', value: 1, comparator: '<', unit: 'mg/L', ref_high: 5 }], remove_rows: [2] });
  expect(fixed.report.results.map((x: any) => x.valueText)).toEqual(['48 ng/mL', '<1 mg/L']);
  expect((await call('update_health_report', { id: report.id, confirm: true })).saved).toBe('confirmed');
  expect((await call('health_reports')).latest).toHaveLength(2);
  // The place and the conditions are no printed values: the report stays confirmed.
  expect((await call('update_health_report', { id: report.id, place: 'Lab B', conditions: 'fasting' })).saved).toBe('confirmed');
  expect((await call('update_health_report', { id: report.id, results: [{ row: 1, ...ferritin(49) }] })).saved).toBe('draft');
  expect((await call('health_reports')).latest).toEqual([]);
});
test('bad input is refused with a plain reason', async () => {
  const { call } = setup();
  const bad = async (args: object, re: RegExp) => expect(call('record_health_report', args)).rejects.toThrow(re);
  await bad(blood('2026-02-30', [ferritin(1)]), /real date/);
  await bad(blood('2999-01-01', [ferritin(1)]), /future/);
  await bad(blood('2026-01-01', [{ label: 'Ferritin' }]), /exactly one/);
  await bad(blood('2026-01-01', [{ label: 'Ferritin', value: 3, text: 'x' }]), /exactly one/);
  await bad(blood('2026-01-01', [ferritin(3, { ref_low: 9, ref_high: 2 })]), /reversed/);
  await bad(blood('2026-01-01', [ferritin(3, { marker: 'ferrittin' })]), /Unknown marker/);
  await bad(blood('2026-01-01', []), /empty/);
  await bad(blood('2026-01-01', [ferritin(3)], { conclusion: 'Patient 012345678 is fine', findings: [] }), /Leave out names/);
  await bad(blood('2026-01-01', [ferritin(3)], { place: 'a@example.invalid' }), /Leave out names/);
  await expect(call('update_health_report', { id: 9, confirm: true })).rejects.toThrow(/No health report/);
  expect((await call('health_reports')).reports).toEqual([]);
});
test('read_again names values that look like a reading error', async () => {
  const { call } = setup();
  const { report } = await call('record_health_report', blood('2026-03-01', [{ label: 'Hemoglobin', value: 142, unit: 'g/dL' }, ferritin(500, { flag: 'L' }), { label: 'Glucose', value: 90 }, ferritin(40)]));
  expect(report.read_again).toHaveLength(4);
  expect(report.read_again.join(' ')).toMatch(/row 1 .*unusual.*row 2 .*marks "L".*row 3 .*no unit.*row 4 .*twice/);
  const ok = (await call('record_health_report', blood('2026-03-02', [{ label: 'Hemoglobin', value: 142, unit: 'g/L' }]))).report;
  expect(ok.read_again).toBeUndefined();
});

test('a trend joins units that convert, and keeps apart what cannot be joined', async () => {
  const { call, confirmed } = setup();
  await confirmed(blood('2025-03-01', [{ label: 'Glucose', value: 90, unit: 'mg/dL' }, { label: 'Lp(a)', value: 30, unit: 'mg/dL' }, { label: 'Neutrophils', value: 55, unit: '%' }], { place: 'Lab A' }));
  await confirmed(blood('2026-03-01', [{ label: 'Glucose', value: 5.5, unit: 'mmol/L' }, { label: 'Lp(a)', value: 70, unit: 'nmol/L' }, { label: 'Neutrophils', value: 3, unit: 'K/uL' }], { place: 'Lab B' }));
  const { latest } = await call('health_reports');
  expect(latest.find((x: any) => x.key === 'glucose')).toMatchObject({ valueText: '5.5 mmol/L', previous: '90 mg/dL', points: 2, change: 0.5, changePct: 10, changeText: '+0.5 mmol/L since 2025-03-01', otherLab: true });
  for (const key of ['lpa', 'neutrophils']) {
    expect(latest.filter((x: any) => x.key === key)).toHaveLength(2);
    expect(latest.filter((x: any) => x.key === key).every((x: any) => x.change === undefined)).toBe(true);
  }
  const m = await call('health_reports', { marker: 'glucose' });
  expect(m.series[0].points.map((p: any) => p.day)).toEqual(['2025-03-01', '2026-03-01']);
});
test('no change is computed from a "<" value', async () => {
  const { call, confirmed } = setup();
  await confirmed(blood('2025-03-01', [{ label: 'CRP', value: 5, comparator: '<', unit: 'mg/L' }]));
  await confirmed(blood('2026-03-01', [{ label: 'CRP', value: 2, unit: 'mg/L' }]));
  const x = (await call('health_reports')).latest[0];
  expect(x).toMatchObject({ points: 2, previous: '<5 mg/L' });
  expect(x.change).toBeUndefined();
});

const step = (at_s: number, hr: number, speed_kmh: number) => ({ phase: 'exercise', at_s, hr, speed_kmh, grade_pct: 10 });
const ergo = (day: string, hrs: number[], more: object = {}) => ({ kind: 'exercise_test', day, mode: 'Treadmill', method: 'Bruce',
  results: [{ label: 'Max HR', value: hrs.at(-1)!, unit: 'bpm' }], stages: [{ phase: 'rest', at_s: 0, hr: 60 }, ...hrs.map((h, i) => step((i + 1) * 180, h, 2.7 + i)), { phase: 'recovery', at_s: 60, hr: hrs.at(-1)! - 25 }], ...more });
test('exercise tests: same steps and recovery, only inside one mode and protocol', async () => {
  const { call, confirmed } = setup();
  await confirmed(ergo('2025-03-01', [100, 130, 170]));
  await confirmed(ergo('2025-06-01', [90, 120, 160], { mode: 'bike' }));
  const id = await confirmed(ergo('2026-03-01', [95, 122, 171], { mode: 'treadmill', method: ' bruce ' }));
  const { report } = await call('health_reports', { id });
  expect(report.sameStepsBefore.day).toBe('2025-03-01');
  expect(report.sameStepsBefore.steps.map((x: any) => [x.atSText, x.change])).toEqual([['3:00', -5], ['6:00', -8], ['9:00', 1]]);
  expect(report.hrRecovery).toEqual([{ afterS: 60, from: 171, to: 146, drop: 25 }]);
  const max = (await call('health_reports')).latest.filter((x: any) => x.key === 'max_hr');
  expect(max.map((x: any) => [x.protocol, x.points]).sort()).toEqual([['bike|bruce', 1], ['treadmill|bruce', 2]]);
});
test('a test with no protocol joins no other test and asks for it', async () => {
  const { call, confirmed } = setup();
  await confirmed(ergo('2025-03-01', [100, 170], { method: undefined }));
  const id = await confirmed(ergo('2026-03-01', [95, 171], { method: undefined }));
  const { report } = await call('health_reports', { id });
  expect(report.sameStepsBefore).toBeUndefined();
  expect(report.read_again.join(' ')).toMatch(/protocol/);
  expect((await call('health_reports')).latest.map((x: any) => x.points)).toEqual([1, 1]);
});

test('a finding stays open until a doctor said something, and cannot be dropped from a confirmed report', async () => {
  const { call, confirmed } = setup();
  const id = await confirmed({ kind: 'exercise_test', day: '2026-03-01', mode: 'bike', method: 'ramp', conclusion: 'Sample conclusion.', findings: [{ text: 'Sample finding, follow-up advised', area: 'heart' }] });
  const open = async () => (await call('status')).health.open_findings;
  expect(await open()).toMatchObject([{ reportId: id, findingId: 1, status: 'open', training: 'blocked: no hard, cold or long open-water session' }]);
  await expect(call('update_health_report', { id, finding: { id: 1, status: 'cleared' } })).rejects.toThrow(/doctor_said/);
  await expect(call('update_health_report', { id, remove_findings: [1] })).rejects.toThrow(/cannot be removed/);
  // What a doctor said does not change the checked values, so the report stays confirmed.
  expect((await call('update_health_report', { id, finding: { id: 1, status: 'discussed', doctor_said: 'Easy training only', day: '2026-03-05' } })).saved).toBe('confirmed');
  expect(await open()).toMatchObject([{ status: 'discussed', doctorSaid: 'Easy training only', training: 'stay inside the limits in doctorSaid' }]);
  await call('update_health_report', { id, finding: { id: 1, status: 'cleared', doctor_said: 'No limits' } });
  expect(await open()).toEqual([]);
});
test('a finding of a draft already counts as open', async () => {
  const { call } = setup();
  await call('record_health_report', blood('2026-03-01', [], { findings: [{ text: 'Sample remark', area: 'other' }] }));
  expect((await call('status')).health.open_findings).toHaveLength(1);
});

test('a blood test shows the training of the 7 days before it, or says that it is unknown', async () => {
  const { root, call } = setup();
  const src = mkdtempSync(join(tmpdir(), 'coach-health-src-'));
  for (const [i, d] of ['2026-02-01', '2026-02-20', '2026-02-24', '2026-03-01', '2026-03-09'].entries()) writeFileSync(join(src, `${i}.fit`), runFit({ start: new Date(`${d}T09:00:00Z`), utcOffsetMin: 120 }));
  const a = openAnalyzed(paths(root).analyzedDb);
  importExport(root, src, { zone: 'Europe/Athens', store: a });
  a.close();
  const on = async (day: string) => (await call('record_health_report', blood(day, [ferritin(40)]))).report;
  expect((await on('2026-03-01')).trainingBefore).toMatchObject([{ day: '2026-02-24', type: 'run' }, { day: '2026-03-01', sameDay: true }]);
  expect((await on('2026-02-12')).trainingBefore).toEqual([]);
  const old = await on('2020-01-01');
  expect(old.trainingBefore).toBeNull();
  expect(old.notes.join(' ')).toMatch(/unknown/);
});

test('insights: the team writes, hands over, replaces and closes; a draft is no basis', async () => {
  const { call, confirmed } = setup();
  const draft = (await call('record_health_report', blood('2026-03-01', [ferritin(40)]))).report.id;
  const base = { role: 'blood_analyst', topic: 'iron', text: 'Sample view', basis: 'Ferritin 40 ng/mL on 2026-03-01', confidence: 'likely', for_roles: ['physiologist'] };
  await expect(call('record_insight', { ...base, report_ids: [draft] })).rejects.toThrow(/draft/);
  await expect(call('record_insight', { ...base, basis: undefined })).rejects.toThrow(/basis/);
  expect(INPUT_SCHEMAS.record_insight!.safeParse({ ...base, role: 'doctor' }).success).toBe(false);
  const id = await confirmed(blood('2026-03-02', [ferritin(41)]));
  const one = (await call('record_insight', { ...base, report_ids: [id] })).insight;
  expect((await call('team_notes', { role: 'physiologist' })).insights.map((x: any) => x.id)).toEqual([one.id]);
  expect((await call('team_notes', { role: 'swim_coach' })).insights).toEqual([]);
  const two = (await call('record_insight', { ...base, text: 'New view', replaces: [one.id] })).insight;
  // A bad id in replaces saves nothing.
  await expect(call('record_insight', { ...base, text: 'Third', replaces: [999] })).rejects.toThrow(/No open insight/);
  const board = await call('team_notes');
  expect(board.insights.map((x: any) => x.text)).toEqual(['New view']);
  expect(board.team.find((t: any) => t.role === 'blood_analyst').open).toBe(1);
  await expect(call('record_insight', { close: two.id })).rejects.toThrow(/reason/);
  await call('record_insight', { close: two.id, reason: 'Answered' });
  expect((await call('status')).team_insights_open).toBe(0);
  expect((await call('team_notes', { include_closed: true })).insights).toHaveLength(2);
});

test('remove_health_report needs a code, removes the insights too, and leaves no bytes behind', async () => {
  const { root, call, confirmed } = setup();
  const id = await confirmed(blood('2026-03-02', [ferritin(41)], { conclusion: 'UNIQUESAMPLETEXT', findings: [] }));
  const other = await confirmed(blood('2026-04-02', [ferritin(43)]));
  await call('record_insight', { role: 'blood_analyst', topic: 'iron', text: 'SECONDSAMPLETEXT', basis: 'x', confidence: 'guess', report_ids: [id] });
  const p = await call('remove_health_report', { id });
  expect(p).toMatchObject({ removed: false, will_remove: { id, results: 1, insights: [{ role: 'blood_analyst', topic: 'iron' }] } });
  expect((await call('remove_health_report', { id: other, confirm: p.code })).removed).toBe(false);
  const q = await call('remove_health_report', { id });
  expect(await call('remove_health_report', { id, confirm: q.code })).toEqual({ removed: true, insights: 1 });
  expect((await call('health_reports')).reports.map((x: any) => x.id)).toEqual([other]);
  expect((await call('team_notes', { include_closed: true })).insights).toEqual([]);
  const bytes = readFileSync(paths(root).recordsDb, 'latin1');
  expect(bytes).not.toContain('UNIQUESAMPLETEXT');
  expect(bytes).not.toContain('SECONDSAMPLETEXT');
});
test('health data survives rebuild, counts in delete_all, and is on no page', async () => {
  const { root, call, confirmed } = setup();
  await confirmed(blood('2026-03-02', [ferritin(41)], { findings: [{ text: 'SAMPLEFINDING', area: 'other' }] }));
  await call('record_insight', { role: 'safety', topic: 't', text: 'SAMPLEINSIGHT', basis: 'b', confidence: 'guess' });
  expect((await call('delete_all')).will_delete).toMatchObject({ health_reports: 1, team_insights: 1 });
  for (const page of ['dashboard', 'profile', 'review']) {
    const html = readFileSync((await call('render_page', { page })).path, 'utf8');
    expect(html).not.toMatch(/SAMPLEFINDING|SAMPLEINSIGHT|Ferritin/i);
  }
  rebuild(root);
  const r = openRecords(paths(root).recordsDb);
  expect([r.reports().length, r.insights().length]).toEqual([1, 1]);
  r.close();
});
test('health answers carry the health rules for apps without the skills', () => {
  for (const n of ['record_health_report', 'update_health_report', 'health_reports', 'record_insight', 'team_notes']) expect((withSafety(n, {}) as any).safety).toContain(HEALTH_NOTE);
});

// Regressions from the review round.
test('a label with an addition is known only when the addition changes nothing', () => {
  const key = (n: string) => findMarker(n)?.key ?? null;
  expect(['Leukocytes (WBC)', 'Hemoglobin (HGB)', 'Iron (serum)', 'Cholesterol, total', 'Glucose, fasting', 'eGFR (CKD-EPI)', 'Vitamin D 25-OH', 'Creatine kinase (CK)'].map(key))
    .toEqual(['wbc', 'hemoglobin', 'iron', 'cholesterol_total', 'glucose', 'egfr', 'vitamin_d', 'ck']);
  for (const n of ['Hemoglobin (A1c)', 'Glucose (urine)', 'Cholesterol (HDL)', 'Testosterone, free', 'Bilirubin, direct', 'Calcium, ionized', 'Neutrophils (%)']) expect([n, key(n)]).toEqual([n, null]);
});
test('an unknown row can be linked to a marker without a new check of the value', async () => {
  const { call, confirmed } = setup();
  const id = await confirmed(blood('2025-03-01', [{ label: 'Sugar in blood', value: 90, unit: 'mg/dL' }]));
  await confirmed(blood('2026-03-01', [{ label: 'Glucose', value: 92, unit: 'mg/dL' }]));
  const draft = (await call('record_health_report', blood('2026-04-01', [{ label: 'Sugar in blood', value: 90, unit: 'mg/dL' }]))).report;
  expect(draft.unknown_rows).toMatchObject({ rows: [{ row: 1, label: 'Sugar in blood' }], known_markers: expect.stringContaining('glucose') });
  expect((await call('update_health_report', { id, markers: [{ row: 1, marker: 'glucose' }] })).saved).toBe('confirmed');
  expect((await call('health_reports', { marker: 'glucose' })).series[0].points).toHaveLength(2);
});
test('a marked result always goes to the doctor, with or without a range', async () => {
  const { call, confirmed } = setup();
  const id = await confirmed(blood('2026-03-01', [{ label: 'Potassium', value: 5.9, unit: 'mmol/L', flag: 'HH*' }, { label: 'Urine protein', text: 'Positive', flag: 'A' }, ferritin(10), ferritin(40, { label: 'Iron', unit: 'ug/dL' }),
    { label: 'Other', text: 'Negative', flag: 'N' }]));
  expect((await call('health_reports', { id })).report.needs_doctor.map((x: any) => x.row)).toEqual([1, 2, 3]);
  const all = await call('health_reports');
  expect(all.marked_texts.map((x: any) => x.label)).toEqual(['Urine protein']);
  expect(all.latest.filter((x: any) => x.needsDoctor).map((x: any) => x.key)).toEqual(['potassium', 'ferritin']);
});
test('a conclusion needs an explicit list of findings', async () => {
  const { call } = setup();
  await expect(call('record_health_report', blood('2026-03-01', [ferritin(40)], { conclusion: 'See a cardiologist.' }))).rejects.toThrow(/Give findings too/);
});
test('a correction does not open a way to drop a finding, and it ends the insights on the old values', async () => {
  const { call, confirmed } = setup();
  const id = await confirmed(blood('2026-03-01', [ferritin(40)], { findings: [{ text: 'Sample finding', area: 'heart' }] }));
  const i = (await call('record_insight', { role: 'blood_analyst', topic: 'iron', text: 'x', basis: 'y', confidence: 'likely', report_ids: [id] })).insight;
  const u = await call('update_health_report', { id, results: [{ row: 1, ...ferritin(4) }] });
  expect(u).toMatchObject({ saved: 'draft', ended_insights: [{ id: i.id }] });
  expect((await call('team_notes')).insights).toEqual([]);
  await expect(call('update_health_report', { id, remove_findings: [1] })).rejects.toThrow(/cannot be removed/);
  expect((await call('status')).health.open_findings).toHaveLength(1);
});
test('body fat joins only the same method; one measurement in two units is one point', async () => {
  const { call, confirmed } = setup();
  for (const [day, label, value] of [['2025-01-01', 'Body fat DEXA', 12], ['2025-06-01', 'Body fat', 15], ['2026-01-01', 'Body fat scale', 17], ['2026-02-01', 'Body fat', 16]] as const)
    await confirmed({ kind: 'medical_exam', day, results: [{ label, value, unit: '%' }, { label: 'Glucose', value: 90, unit: 'mg/dL' }, { label: 'Glucose', value: 5, unit: 'mmol/L' }] });
  const { latest } = await call('health_reports');
  expect(latest.filter((x: any) => x.key.startsWith('body_fat')).map((x: any) => x.points)).toEqual([1, 1, 1, 1]);
  expect(latest.find((x: any) => x.key === 'glucose')).toMatchObject({ points: 4, valueText: '90 mg/dL', change: 0 });
});
test('tests compare over small differences in print, and say why when they do not', async () => {
  const { call, confirmed } = setup();
  const old = await confirmed(ergo('2025-03-01', [100, 130, 170]));
  const steps = (mph: number[], hrs: number[], recovery: string) => [...mph.map((speed_mph, i) => ({ phase: 'exercise', at: `${(i + 1) * 3}:00`, speed_mph, grade_pct: 10, hr: hrs[i] })), { phase: 'recovery', at: recovery, hr: 120 }];
  // 1.7, 2.3 and 2.9 mph are 2.74, 3.70 and 4.67 km/h.
  const id = await confirmed(ergo('2026-03-01', [0], { method: 'Bruce protocol', stages: steps([1.7, 2.3, 2.9], [95, 125, 168], '1:30'), results: [{ label: 'Max HR', value: 168, unit: 'bpm' }] }));
  const { report } = await call('health_reports', { id });
  expect(report.sameStepsBefore).toMatchObject({ reportId: old, steps: [{ atSText: '3:00', change: -5 }, { atSText: '6:00', change: -5 }, { atSText: '9:00', change: -2 }] });
  expect(report.hrRecovery).toBeUndefined();
  expect(report.notes.join(' ')).toMatch(/No recovery row/);
  const other = (await call('record_health_report', ergo('2026-04-01', [95, 168], { method: 'Balke' }))).report;
  expect(other.sameStepsBefore).toBeUndefined();
  expect(other.notes.join(' ')).toMatch(/another protocol name/);
});
test('questions need no basis, and only safety replaces safety', async () => {
  const { call } = setup();
  const q = (await call('record_insight', { role: 'safety', kind: 'question_for_doctor', topic: 't', text: 'Sample question?' })).insight;
  await expect(call('record_insight', { role: 'head_coach', kind: 'question_for_doctor', topic: 't', text: 'x', replaces: [q.id] })).rejects.toThrow(/Only the safety role/);
});
