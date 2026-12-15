import type { AnalyzedStore } from '../store/analyzed.js';
import type { RecordsStore } from '../store/records.js';
import type { HealthFinding, HealthReport, HealthReportData, HealthResult, HealthStage, ReportKind } from '../types.js';
import { activityType } from '../activities.js';
import { addDays, localDay } from '../metrics/time.js';
import { newestDataDay } from '../metrics/newest.js';
import { fmtDuration } from '../swimreview.js';
import { zoneOf } from '../profile.js';
import { findMarker, fromBase, MARKERS, normUnit, toBase, type Marker } from './markers.js';

export const HEALTH_NOTE = 'Health reports: this is not a diagnosis. Quote the doctor\'s words and never overrule, explain away or clear them. '
  + 'A value outside the printed range, or a finding that worries the athlete, goes to their doctor. Never advise a medicine, a supplement dose or a change of either. '
  + 'A heart, breathing or fainting finding with status "open" blocks every hard, cold or long open-water session: the athlete asks their doctor first. With "discussed", stay inside the limits in doctorSaid. '
  + 'Treadmill and bike numbers do not transfer to swimming.';

export const HEALTH_NOTES = {
  range: 'position compares a value with the range printed on that report. The coach has no norms of its own. "Within" does not mean healthy.',
  trend: 'A change between two reports also holds the normal variation of the body and of the lab. Another lab, another time of day, food, illness or hard training can explain it.',
  training: 'trainingBefore lists the sessions of the 7 days before the blood test and of the day itself. For a sameDay session, ask if it was before or after the blood draw. Hard training can raise muscle and liver enzymes, creatinine and inflammation values for days; the muscle enzyme CK can peak 2 to 6 days after the session. Tell the doctor about the training; never use it to explain a result away.',
  noTraining: 'The activity history does not cover the days before this blood test, so the training before it is unknown. Ask the athlete.',
  test: 'Exercise tests are compared only when the mode and the protocol are the same. Medicine and effort must be the same too: ask the athlete.',
  recovery: 'hrRecovery depends on how the athlete recovered (walking, sitting or lying). Compare it only with tests that ended in the same way.',
  noMethod: 'This test has no mode or no protocol, so its exercise values are in no trend. Ask the athlete and save both.',
  otherMethod: 'An earlier test of the same mode has another protocol name, so the two are not compared. When it is the same protocol, ask the athlete, then write method in the same way with update_health_report.',
  noStepMatch: 'The earlier test of this protocol has no step with the same time and the same speed, grade or watts, so the steps are not compared.',
  noRecoveryRow: 'No recovery row is at 1 or 2 minutes after the end of the exercise, so hrRecovery is empty. Never work it out from another row.',
  needsDoctor: 'needs_doctor lists the rows that are outside the printed range or that the report marks. Name each one to the athlete and point to their doctor.',
  draft: 'This is a draft. Show every value to the athlete next to the report. Correct it with update_health_report. Confirm only after the athlete says that the values are right.',
};

const KINDS: ReportKind[] = ['bloodwork', 'exercise_test', 'medical_exam', 'other'];
const MODE_KINDS = new Set<ReportKind>(['exercise_test', 'medical_exam']);

export interface ResultInput { label: string; marker?: string; value?: number; text?: string; comparator?: '<' | '>'; unit?: string; ref_low?: number; ref_high?: number; flag?: string }
export interface StageInput { phase: HealthStage['phase']; at?: string; at_s?: number; hr?: number; sbp?: number; dbp?: number; speed_kmh?: number; speed_mph?: number; grade_pct?: number; watts?: number; mets?: number; lactate?: number; vo2?: number }
export interface FindingInput { text: string; area: HealthFinding['area'] }
export interface ReportInput { kind: ReportKind; day: string; place?: string; mode?: string; method?: string; conditions?: string; conclusion?: string; results?: ResultInput[]; stages?: StageInput[]; findings?: FindingInput[] }

/** Identity data has no use here and must not be stored by accident. */
export function refuseIdentity(text: string | null | undefined, what: string): void {
  if (text && (/\d{7,}/.test(text) || /\S+@\S+\.\S+/.test(text))) throw new Error(`${what} holds a long number or an email address. Leave out names, ID numbers, phone numbers and addresses`);
}
export function checkDay(day: string, today: string): void {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day) || Number.isNaN(Date.parse(`${day}T00:00:00Z`)) || addDays(day, 0) !== day) throw new Error(`Bad day "${day}": write a real date as YYYY-MM-DD`);
  if (day > today) throw new Error(`Bad day "${day}": it is in the future (today is ${today})`);
}
const clean = (s: string | undefined | null): string | null => s?.trim() || null;
const decimals = (x: number) => String(x).split('.')[1]?.length ?? 0;
const today = (r: RecordsStore, now: Date) => localDay(now.toISOString(), null, zoneOf(r));

function toResult(x: ResultInput): HealthResult {
  const label = x.label.trim();
  if (!label) throw new Error('A result needs the label that is printed on the report');
  for (const t of [label, x.text, x.flag]) refuseIdentity(t, `The result "${label}"`);
  if ((x.value === undefined) === (clean(x.text) === null)) throw new Error(`The result "${label}" needs exactly one of value (a number) or text`);
  if (x.value !== undefined && !Number.isFinite(x.value)) throw new Error(`The result "${label}" has a bad number`);
  if (x.comparator && x.value === undefined) throw new Error(`The result "${label}" has a comparator and no value`);
  if (x.ref_low !== undefined && x.ref_high !== undefined && x.ref_low > x.ref_high) throw new Error(`The range of "${label}" is reversed`);
  if (x.marker && !findMarker(x.marker)) throw new Error(`Unknown marker "${x.marker}" for "${label}". Leave marker out, or use one of: ${MARKERS.map((k) => k.key).join(', ')}`);
  const known = findMarker(x.marker ?? label);
  return { label, key: known?.key ?? `other:${label.toLowerCase().replace(/\s+/g, ' ')}`, value: x.value ?? null, text: clean(x.text), comparator: x.comparator ?? null,
    unit: clean(x.unit), refLow: x.ref_low ?? null, refHigh: x.ref_high ?? null, flag: clean(x.flag) };
}
/** Every bad row in one answer, so the AI app corrects them in one call. */
function toResults(xs: ResultInput[]): HealthResult[] {
  const bad: string[] = [], out: HealthResult[] = [];
  for (const x of xs) try { out.push(toResult(x)); } catch (e) { bad.push((e as Error).message); }
  if (bad.length) throw new Error(bad.join('. '));
  return out;
}
/** "1:30" or "12:05" to seconds. The server converts, never the AI app. */
function atOf(x: StageInput): number | null {
  if (x.at === undefined) return x.at_s ?? null;
  const t = /^(\d{1,3}):([0-5]\d)$/.exec(x.at.trim());
  if (!t) throw new Error(`Bad step time "${x.at}": write it as m:ss`);
  return Number(t[1]) * 60 + Number(t[2]);
}
const toStage = (x: StageInput): HealthStage => ({ phase: x.phase, atS: atOf(x), hr: x.hr ?? null, sbp: x.sbp ?? null, dbp: x.dbp ?? null, speedKmh: x.speed_kmh ?? (x.speed_mph === undefined ? null : Math.round(x.speed_mph * 160.934) / 100),
  gradePct: x.grade_pct ?? null, watts: x.watts ?? null, mets: x.mets ?? null, lactate: x.lactate ?? null, vo2: x.vo2 ?? null });
function toFindings(xs: FindingInput[], firstId: number): HealthFinding[] {
  return xs.map((x) => ({ text: x.text.trim(), area: x.area })).filter((x) => x.text).map(({ text, area }, i) => {
    refuseIdentity(text, 'A finding');
    return { id: firstId + i, text, area, status: 'open', doctorSaid: null, statusDay: null };
  });
}
const markerOf = (x: HealthResult): Marker | null => (x.key.startsWith('other:') ? null : findMarker(x.key));

/** Where the value lies against the range printed on the report. Null when the report gives no range or "<5" leaves it open. */
export function position(x: HealthResult): 'below' | 'within' | 'above' | null {
  const { value: v, refLow: lo, refHigh: hi, comparator: c } = x;
  if (v === null || (lo === null && hi === null)) return null;
  if (c === '<') return lo !== null ? (v <= lo ? 'below' : null) : v <= hi! ? 'within' : null;
  if (c === '>') return hi !== null ? (v >= hi ? 'above' : null) : v >= lo! ? 'within' : null;
  return lo !== null && v < lo ? 'below' : hi !== null && v > hi ? 'above' : 'within';
}
const printedPosition = (flag: string | null): 'below' | 'above' | null => {
  const f = flag?.replace(/[*!\s]/g, '') ?? '';
  return /^(h+|high|↑+)$/i.test(f) ? 'above' : /^(l+|low|↓+)$/i.test(f) ? 'below' : null;
};
/** A mark that says "normal". Every other mark counts, also one that the server does not know. */
const isMarked = (flag: string | null) => flag !== null && !/^(n|normal|ok|negative|neg|within|-)$/i.test(flag.trim());
const needsDoctor = (x: HealthResult) => isMarked(x.flag) || position(x) === 'below' || position(x) === 'above';

const num = (v: number, unit: string | null, c: '<' | '>' | null = null) => `${c ?? ''}${v}${unit ? ` ${unit}` : ''}`;
const valueText = (x: HealthResult) => (x.value === null ? x.text! : num(x.value, x.unit, x.comparator));
const rangeText = (x: HealthResult) => (x.refLow !== null && x.refHigh !== null ? `${x.refLow} to ${x.refHigh}` : x.refLow !== null ? `${x.refLow} or more` : x.refHigh !== null ? `${x.refHigh} or less` : null);

/** What a reader of the report must look at again: the AI app reads a photo or a scan, and it can misread. */
export function readingChecks(d: HealthReportData): string[] {
  const out: string[] = [];
  d.results.forEach((x, i) => {
    const at = `row ${i + 1} (${x.label})`, k = markerOf(x);
    if (x.value !== null && !x.unit && k && !['bmi'].includes(k.key)) out.push(`${at}: no unit. Read the unit on the report.`);
    if (x.value !== null && x.unit && k) {
      const base = toBase(k, x.value, x.unit);
      if (base !== null && k.plausible && (base < k.plausible[0] || base > k.plausible[1])) out.push(`${at}: ${valueText(x)} is an unusual number. Read the value, the decimal point and the unit again.`);
    }
    const pos = position(x), printed = printedPosition(x.flag);
    if (printed && pos && printed !== pos) out.push(`${at}: the report marks "${x.flag}", but the value and the range do not agree with that. Read them again.`);
    if (d.results.findIndex((y) => y.key === x.key && normUnit(y.unit ?? '') === normUnit(x.unit ?? '')) !== i) out.push(`${at}: this measurement is in the list twice. Keep one, or give them different labels.`);
  });
  const last: Partial<Record<HealthStage['phase'], number>> = {};
  d.stages.forEach((s, i) => {
    const at = `step ${i + 1} (${s.phase})`;
    if (s.hr !== null && (s.hr < 25 || s.hr > 240)) out.push(`${at}: heart rate ${s.hr} is an unusual number. Read it again.`);
    if (s.sbp !== null && s.dbp !== null && s.sbp <= s.dbp) out.push(`${at}: the upper blood pressure is not above the lower one. Read them again.`);
    if (s.atS !== null) {
      if (last[s.phase] !== undefined && s.atS <= last[s.phase]!) out.push(`${at}: the time does not go up. Read it again.`);
      last[s.phase] = s.atS;
    }
  });
  const peak = d.results.find((x) => x.key === 'max_hr')?.value ?? null;
  const top = Math.max(0, ...d.stages.filter((s) => s.phase === 'exercise').map((s) => s.hr ?? 0));
  if (peak !== null && top > peak) out.push(`The step table has a heart rate of ${top}, above the maximum of ${peak}. Read both again.`);
  if (MODE_KINDS.has(d.kind) && hasExercise(d) && !(d.mode && d.method)) out.push('The test mode (treadmill, bike) or the protocol (for example Bruce) is missing. Ask the athlete.');
  return out;
}
const hasExercise = (d: HealthReportData) => d.stages.some((s) => s.phase === 'exercise') || d.results.some((x) => markerOf(x)?.perProtocol);

/** The two tests may be compared: same mode and same protocol. */
const plainName = (s: string) => s.toLowerCase().replace(/\b(the|protocol|test|treadmill|bike)\b/g, ' ').replace(/[^\p{L}\p{N}.%]+/gu, ' ').trim();
const protocolOf = (d: HealthReportData): string | null => (d.mode && d.method ? `${d.mode.trim().toLowerCase()}|${plainName(d.method) || d.method.trim().toLowerCase()}` : null);

interface Point { reportId: number; day: string; place: string | null; x: HealthResult }
interface Series { key: string; name: string; group: string; protocol: string | null; points: Point[] }

/** One series for each measurement of the confirmed reports, oldest first. Values in units that cannot be joined are in separate series. */
export function seriesOf(reports: HealthReport[]): Series[] {
  const all = new Map<string, Series>();
  for (const d of [...reports].filter((x) => x.status === 'confirmed').sort((p, q) => p.day.localeCompare(q.day) || p.id - q.id)) {
    for (const x of d.results) {
      if (x.value === null) continue;
      const k = markerOf(x);
      const bound = k ? !!k.perProtocol : d.kind === 'exercise_test';
      const protocol = bound ? protocolOf(d) : null;
      const unit = k && x.unit && toBase(k, 1, x.unit) !== null ? 'base' : normUnit(x.unit ?? '');
      // A test with no mode or protocol stands alone: it must not join any other test.
      const id = [x.key, unit, k?.alone || (bound && protocol === null) ? `report ${d.id}` : protocol ?? ''].join('|');
      const s = all.get(id) ?? { key: x.key, name: k?.name ?? x.label, group: k?.group ?? 'other', protocol, points: [] };
      // The same measurement printed in two units is one point.
      if (s.points.at(-1)?.reportId === d.id) continue;
      s.points.push({ reportId: d.id, day: d.day, place: d.place, x });
      all.set(id, s);
    }
  }
  return [...all.values()];
}

/** The change from one point to the next, in the unit of the newer point. No change when a value is only "<" or ">". */
function changeOf(from: Point, to: Point): { change: number; changePct: number | null; changeText: string } | null {
  if (from.x.comparator || to.x.comparator) return null;
  let before = from.x.value!;
  const unit = to.x.unit;
  if (normUnit(from.x.unit ?? '') !== normUnit(unit ?? '')) {
    const k = markerOf(to.x);
    const base = k && from.x.unit ? toBase(k, before, from.x.unit) : null;
    const conv = k && base !== null && unit ? fromBase(k, base, unit) : null;
    if (conv === null) return null;
    before = conv;
  }
  // Never more decimals than the reports print: a converted value is not more exact than its source.
  const same = before === from.x.value, raw = to.x.value! - before;
  const change = Number(raw.toFixed(Math.max(decimals(to.x.value!), same ? decimals(before) : 0)));
  return { change, changePct: before > 0 ? Math.round((raw / before) * 100) : null, changeText: `${change > 0 ? '+' : ''}${num(change, unit)} since ${from.day}` };
}
const pointOut = (p: Point) => ({ reportId: p.reportId, day: p.day, place: p.place, value: p.x.value, unit: p.x.unit, valueText: valueText(p.x), rangeText: rangeText(p.x), position: position(p.x) });
function latestOut(s: Series): object {
  const to = s.points.at(-1)!, from = s.points.at(-2);
  return { key: s.key, name: s.name, group: s.group, ...(s.protocol ? { protocol: s.protocol } : {}), ...pointOut(to), ...(needsDoctor(to.x) ? { needsDoctor: true } : {}), points: s.points.length,
    ...(from ? { previous: valueText(from.x), ...(changeOf(from, to) ?? {}), ...(from.place !== to.place ? { otherLab: true } : {}) } : {}) };
}

/** How far the heart rate falls 1 and 2 minutes after the end of the exercise. Only from a printed row at that time. */
function hrRecovery(d: HealthReportData): { afterS: number; from: number; to: number; drop: number }[] {
  const hrs = d.stages.filter((s) => s.phase === 'exercise' && s.hr !== null).map((s) => s.hr!);
  const printed = d.results.find((x) => x.key === 'max_hr' && x.value !== null && !x.comparator)?.value;
  if (printed) hrs.push(printed);
  if (hrs.length === 0) return [];
  const from = Math.max(...hrs);
  return [60, 120].flatMap((afterS) => {
    const s = d.stages.find((y) => y.phase === 'recovery' && y.hr !== null && y.atS !== null && Math.abs(y.atS - afterS) <= 5);
    return s ? [{ afterS, from, to: s.hr!, drop: from - s.hr! }] : [];
  });
}

/** Equal inside the rounding of two reports. */
const near = (a: number | null, b: number | null, by: number) => (a === null || b === null ? a === b : Math.abs(a - b) <= by + 1e-9);

/** The same step in the previous test of the same mode and protocol: the cleanest sign of a change in endurance. */
function stepCompare(d: HealthReport, reports: HealthReport[]): { reportId: number; day: string; steps: object[] } | null {
  const key = protocolOf(d);
  if (key === null) return null;
  const old = reports.filter((x) => x.status === 'confirmed' && x.id !== d.id && x.day < d.day && protocolOf(x) === key && x.stages.some((s) => s.phase === 'exercise' && s.hr !== null))
    .sort((p, q) => q.day.localeCompare(p.day) || q.id - p.id)[0];
  if (!old) return null;
  const steps = d.stages.filter((s) => s.phase === 'exercise' && s.hr !== null && s.atS !== null).flatMap((s) => {
    const o = old.stages.find((y) => y.phase === 'exercise' && y.hr !== null && near(y.atS, s.atS, 5) && near(y.speedKmh, s.speedKmh, 0.1) && near(y.gradePct, s.gradePct, 0.5) && near(y.watts, s.watts, 2));
    return o && (s.speedKmh !== null || s.watts !== null) ? [{ atS: s.atS, atSText: fmtDuration(s.atS!), speedKmh: s.speedKmh, gradePct: s.gradePct, watts: s.watts, hr: s.hr, hrBefore: o.hr, change: s.hr! - o.hr! }] : [];
  });
  return { reportId: old.id, day: old.day, steps };
}

/** CK can peak 2 to 6 days after hard exercise, so the window is 7 days. The sessions before a blood test and of the day itself. Null when the history does not cover those days. */
function trainingBefore(day: string, a: AnalyzedStore, r: RecordsStore): object[] | null {
  const zone = zoneOf(r), from = addDays(day, -7);
  const acts = a.activities({}).filter((x) => !x.deletedAt).map((x) => ({ x, day: localDay(x.startUtc, x.utcOffsetMin, zone) }));
  const first = acts.reduce<string | null>((m, y) => (m === null || y.day < m ? y.day : m), null);
  const newest = newestDataDay(acts.map((y) => y.x), a.wellness('0000-01-01', '9999-12-31'), zone);
  if (first === null || newest === null || first > from || newest < day) return null;
  return acts.filter((y) => y.day >= from && y.day <= day).sort((p, q) => p.x.startUtc.localeCompare(q.x.startUtc))
    .map((y) => ({ day: y.day, ...(y.day === day ? { sameDay: true } : {}), type: activityType(y.x.sport, y.x.rawSport), timerSText: fmtDuration(y.x.timerS), load: y.x.load === null ? null : Math.round(y.x.load) }));
}

/** One report in full, with the row numbers that a correction uses. */
export function reportView(d: HealthReport, a: AnalyzedStore, r: RecordsStore): object {
  const { results, stages, everConfirmed: _e, ...head } = d;
  const checks = readingChecks(d);
  const same = r.reports().filter((x) => x.id !== d.id && x.day === d.day && x.kind === d.kind).map((x) => x.id);
  const before = d.kind === 'bloodwork' ? trainingBefore(d.day, a, r) : undefined;
  const recovery = hrRecovery(d);
  const compare = stepCompare(d, r.reports());
  const exercise = hasExercise(d);
  const doctor = results.flatMap((x, i) => (needsDoctor(x) ? [{ row: i + 1, label: x.label, valueText: valueText(x), rangeText: rangeText(x), ...(x.flag ? { flag: x.flag } : {}) }] : []));
  const unknown = results.flatMap((x, i) => (markerOf(x) ? [] : [{ row: i + 1, label: x.label }]));
  const otherMethod = exercise && d.mode && d.method && !compare && r.reports().some((x) => x.id !== d.id && x.day < d.day && hasExercise(x) && x.method && x.mode?.trim().toLowerCase() === d.mode!.trim().toLowerCase() && protocolOf(x) !== protocolOf(d));
  return { ...head,
    results: results.map((x, i) => ({ row: i + 1, label: x.label, key: x.key, known: markerOf(x) !== null, valueText: valueText(x), rangeText: rangeText(x), position: position(x), ...(x.flag ? { flag: x.flag } : {}) })),
    ...(stages.length ? { stages: stages.map((s, i) => ({ row: i + 1, ...Object.fromEntries(Object.entries(s).filter(([, v]) => v !== null)), ...(s.atS !== null ? { atSText: fmtDuration(s.atS) } : {}) })) } : {}),
    ...(recovery.length ? { hrRecovery: recovery } : {}), ...(compare?.steps.length ? { sameStepsBefore: compare } : {}),
    ...(before !== undefined ? { trainingBefore: before } : {}),
    ...(doctor.length ? { needs_doctor: doctor } : {}),
    ...(checks.length ? { read_again: checks } : {}),
    // Without a known marker a row has no unit conversion and joins only rows with the same label.
    ...(unknown.length && d.status === 'draft' ? { unknown_rows: { rows: unknown, next: 'When a row is one of known_markers under another name, set it with markers in update_health_report. Else leave it. Never force a match, for example free testosterone to testosterone_total.', known_markers: MARKERS.map((k) => k.key).join(', ') } } : {}), ...(same.length ? { possible_duplicate_of: same } : {}),
    notes: [...(d.status === 'draft' ? [HEALTH_NOTES.draft] : []), HEALTH_NOTES.range, ...(doctor.length ? [HEALTH_NOTES.needsDoctor] : []), ...(d.kind === 'bloodwork' ? [before === null ? HEALTH_NOTES.noTraining : HEALTH_NOTES.training] : []),
      ...(exercise ? [HEALTH_NOTES.test] : []), ...(exercise && protocolOf(d) === null ? [HEALTH_NOTES.noMethod] : []), ...(recovery.length ? [HEALTH_NOTES.recovery] : stages.some((s) => s.phase === 'recovery') ? [HEALTH_NOTES.noRecoveryRow] : []),
      ...(otherMethod ? [HEALTH_NOTES.otherMethod] : []), ...(compare && !compare.steps.length ? [HEALTH_NOTES.noStepMatch] : [])] };
}

export function recordReport(x: ReportInput, a: AnalyzedStore, r: RecordsStore, now: Date): object {
  if (!KINDS.includes(x.kind)) throw new Error(`Unknown kind "${x.kind}"`);
  checkDay(x.day, today(r, now));
  for (const [k, v] of Object.entries({ place: x.place, mode: x.mode, method: x.method, conditions: x.conditions, conclusion: x.conclusion })) refuseIdentity(v, k);
  // The gate on hard training reads findings only, so a remark must not hide in the conclusion.
  if (clean(x.conclusion) && x.findings === undefined) throw new Error('The report has a conclusion. Give findings too: every sentence that is not normal, that asks for a follow-up or that you are not sure about. Give [] only when every sentence is normal');
  const d: HealthReportData = { kind: x.kind, day: x.day, place: clean(x.place), mode: clean(x.mode), method: clean(x.method), conditions: clean(x.conditions), conclusion: clean(x.conclusion),
    results: toResults(x.results ?? []), stages: (x.stages ?? []).map(toStage), findings: toFindings(x.findings ?? [], 1) };
  if (d.results.length + d.stages.length + d.findings.length === 0 && !d.conclusion) throw new Error('The report is empty: give results, stages, findings or a conclusion');
  return { saved: 'draft', report: reportView(r.addReport(d), a, r) };
}

export interface ReportUpdate { id: number; confirm?: boolean; day?: string; kind?: ReportKind; place?: string; mode?: string; method?: string; conditions?: string; conclusion?: string;
  results?: (ResultInput & { row?: number })[]; remove_rows?: number[]; stages?: StageInput[]; markers?: { row: number; marker: string }[]; add_findings?: FindingInput[]; remove_findings?: number[];
  finding?: { id: number; status: HealthFinding['status']; doctor_said?: string; day?: string } }

/**
 * Corrects, confirms, or stores what a doctor said about a finding. A changed value, day or kind turns a confirmed report into a draft again and
 * ends the insights that rest on it. The conditions, the place, the mode, the protocol and the marker of a row are no printed values, so they do not.
 */
export function updateReport(x: ReportUpdate, a: AnalyzedStore, r: RecordsStore, now: Date): object {
  const old = r.report(x.id);
  if (!old) throw new Error(`No health report with id ${x.id}`);
  const { id, status, createdAt: _c, ...rest } = old;
  const d: HealthReportData = structuredClone(rest);
  let changed = false;
  if (x.day !== undefined) { checkDay(x.day, today(r, now)); d.day = x.day; changed = true; }
  if (x.kind !== undefined) { if (!KINDS.includes(x.kind)) throw new Error(`Unknown kind "${x.kind}"`); d.kind = x.kind; changed = true; }
  for (const k of ['place', 'mode', 'method', 'conditions', 'conclusion'] as const) if (x[k] !== undefined) { refuseIdentity(x[k], k); d[k] = clean(x[k]); if (k === 'conclusion') changed = true; }
  const added: HealthResult[] = [];
  for (const { row, ...res } of x.results ?? []) {
    changed = true;
    if (row === undefined) { added.push(toResult(res)); continue; }
    if (!d.results[row - 1]) throw new Error(`No result row ${row}`);
    d.results[row - 1] = toResult(res);
  }
  for (const { row, marker } of x.markers ?? []) {
    const k = findMarker(marker), res = d.results[row - 1];
    if (!res) throw new Error(`No result row ${row}`);
    if (!k) throw new Error(`Unknown marker "${marker}"`);
    res.key = k.key;
  }
  if (x.remove_rows?.length) {
    for (const n of x.remove_rows) if (!d.results[n - 1]) throw new Error(`No result row ${n}`);
    d.results = d.results.filter((_, i) => !x.remove_rows!.includes(i + 1)); changed = true;
  }
  d.results.push(...added);
  if (x.stages !== undefined) { d.stages = x.stages.map(toStage); changed = true; }
  if (x.remove_findings?.length) {
    // Only to undo a reading error before the first yes. Later a finding stays; a doctor's answer changes its status.
    if (status !== 'draft' || d.everConfirmed) throw new Error('A finding that the athlete confirmed cannot be removed. Save what the doctor said with finding');
    for (const n of x.remove_findings) if (!d.findings.some((f) => f.id === n)) throw new Error(`No finding ${n}`);
    d.findings = d.findings.filter((f) => !x.remove_findings!.includes(f.id)); changed = true;
  }
  if (x.add_findings?.length) { d.findings.push(...toFindings(x.add_findings, Math.max(0, ...d.findings.map((f) => f.id)) + 1)); changed = true; }
  if (x.finding) {
    const f = d.findings.find((y) => y.id === x.finding!.id);
    if (!f) throw new Error(`No finding ${x.finding.id}`);
    const said = clean(x.finding.doctor_said);
    refuseIdentity(said, 'doctor_said');
    if (x.finding.status !== 'open' && !said) throw new Error('Give doctor_said: what the doctor told the athlete, in the athlete\'s words. Only a doctor clears a finding');
    const day = x.finding.day ?? today(r, now);
    checkDay(day, today(r, now));
    Object.assign(f, { status: x.finding.status, doctorSaid: said, statusDay: day });
  }
  // The athlete must see the corrected values before they count, so one call cannot change values and confirm them.
  if (x.confirm && changed) throw new Error('Show the corrected values to the athlete first. Then call update_health_report again with only id and confirm');
  const next = x.confirm ? 'confirmed' : changed ? 'draft' : status;
  if (next === 'confirmed') d.everConfirmed = true;
  return r.tx(() => {
    const saved = r.saveReport(id, d, next);
    const ended = changed && status === 'confirmed' ? r.insights().filter((i) => i.reportIds.includes(id)) : [];
    for (const i of ended) r.closeInsight(i.id, `Health report ${id} was corrected`);
    return { saved: next, report: reportView(saved, a, r),
      ...(ended.length ? { ended_insights: ended.map((i) => ({ id: i.id, role: i.role, topic: i.topic })), next: 'These insights used the old values. After the athlete confirms the report, write the ones that are still true again.' } : {}) };
  });
}

/** Findings of the confirmed reports and of drafts that no doctor cleared yet, with what each one means for training. */
export function openFindings(r: RecordsStore): object[] {
  return r.reports().flatMap((d) => d.findings.filter((f) => f.status !== 'cleared').map((f) => ({ reportId: d.id, day: d.day, findingId: f.id, text: f.text, area: f.area, status: f.status, doctorSaid: f.doctorSaid,
    training: f.status === 'discussed' ? 'stay inside the limits in doctorSaid' : f.area === 'other' ? 'ask the doctor; no block' : 'blocked: no hard, cold or long open-water session' })));
}

export function healthReports(x: { id?: number; marker?: string }, a: AnalyzedStore, r: RecordsStore): object {
  const all = r.reports();
  if (x.id !== undefined) {
    const d = r.report(x.id);
    if (!d) throw new Error(`No health report with id ${x.id}`);
    return { report: reportView(d, a, r) };
  }
  const series = seriesOf(all);
  if (x.marker !== undefined) {
    const want = findMarker(x.marker)?.key ?? `other:${x.marker.trim().toLowerCase().replace(/^other:/, '').replace(/\s+/g, ' ')}`;
    const found = series.filter((s) => s.key === want);
    return { marker: want, series: found.map((s) => ({ name: s.name, group: s.group, ...(s.protocol ? { protocol: s.protocol } : {}),
      points: s.points.map((p, i) => ({ ...pointOut(p), ...(i > 0 ? changeOf(s.points[i - 1]!, p) ?? {} : {}) })) })), notes: [HEALTH_NOTES.range, HEALTH_NOTES.trend] };
  }
  return {
    reports: all.map((d) => ({ id: d.id, kind: d.kind, day: d.day, status: d.status, place: d.place, mode: d.mode, method: d.method, results: d.results.length, steps: d.stages.length })),
    open_findings: openFindings(r),
    latest: series.map(latestOut),
    // A marked result in words has no trend, so it is listed here.
    marked_texts: all.filter((d) => d.status === 'confirmed').flatMap((d) => d.results.filter((x) => x.value === null && isMarked(x.flag)).map((x) => ({ reportId: d.id, day: d.day, label: x.label, text: x.text, flag: x.flag }))),
    notes: [HEALTH_NOTES.range, HEALTH_NOTES.trend, ...(all.some((d) => d.status === 'draft') ? ['Drafts are not in latest. The athlete must check them first.'] : [])],
  };
}
