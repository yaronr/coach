import type { AnalyzedStore } from './store/analyzed.js';
import type { RecordsStore } from './store/records.js';
import type { WellnessDay } from './types.js';
import { zoneOf } from './profile.js';
import { addDays, localDay, weekStart } from './metrics/time.js';
import { round } from './swimreview.js';

export const BODY_NOTES = {
  hrv: 'HRV is the average of the night in ms, measured by Garmin at rest. Compare it only with the athlete\'s own range, never with a norm.',
  oneNight: 'One night is noise. Look at avg7, the mean of the last 7 days.',
  change: 'A change in HRV or resting heart rate is a reason to ask the athlete how they feel. It is never a diagnosis.',
  activity: 'Steps, intensity minutes and average stress grow during the day. Their avg7 covers the 7 days that end yesterday, and last is the newest day before today. Today\'s value is partial and only listed in days.',
  activityGuide: 'The position of steps, intensity minutes and stress is a guide only. The 1 SD rule that guards HRV and resting heart rate is not applied to them.',
  swims: 'Steps and intensity minutes include a swim only when the watch counted them. A low step day after a long swim is normal.',
  ask: 'HRV is below the athlete\'s range, or resting heart rate is above it. Ask about sleep, illness, stress and load before any advice. Load coach-safety.',
};

/** Coach judgement: avg7 needs 4 of the last 7 days. */
const MIN_AVG7 = 4;
/** Coach judgement: the baseline is the 28 days that end 7 days before today (no overlap with avg7) and needs 14 of them. */
const BASELINE_FROM = 34, BASELINE_TO = 7, MIN_BASELINE = 14;
/** Coach judgement: "last" is the newest value of the last 3 days. */
const LAST_DAYS = 3;
/** Coach judgement: a week average needs 3 days. */
const MIN_WEEK = 3, TREND_WEEKS = 8;

type Key = 'hrvMs' | 'restingHr' | 'sleepH' | 'steps' | 'intensityMin' | 'stressAvg';
type Pos = 'below' | 'within' | 'above';

/** "7 h 24 min" from hours, rounded to 0.1 h first so the text agrees with the rounded number next to it. */
export const fmtHours = (h: number) => {
  const t = Math.round(Math.round(h * 10) * 6);
  return `${Math.floor(t / 60)} h ${String(t % 60)} min`;
};

const mean = (v: number[]) => v.reduce((s, x) => s + x, 0) / v.length;

function signal(rows: WellnessDay[], key: Key, today: string, text?: (n: number) => string) {
  const val = (from: string, to: string) => rows.filter((r) => r.day >= from && r.day <= to && r[key] !== null).map((r) => r[key] as number);
  const t = (n: number | null) => (text && n !== null ? text(n) : null);
  const tx = (name: string, n: number | null) => (text && n !== null ? { [name]: text(n) } : {});
  const lastRow = rows.filter((r) => r.day >= addDays(today, -(LAST_DAYS - 1)) && r.day <= today && r[key] !== null).sort((x, y) => y.day.localeCompare(x.day))[0];
  const week = val(addDays(today, -6), today);
  const avg7 = week.length >= MIN_AVG7 ? mean(week) : null;
  const base = val(addDays(today, -BASELINE_FROM), addDays(today, -BASELINE_TO));
  let baseline: { mean: number; sd: number; lo: number; hi: number; n: number } | null = null;
  if (base.length >= MIN_BASELINE) {
    const m = mean(base), sd = Math.sqrt(base.reduce((s, x) => s + (x - m) ** 2, 0) / (base.length - 1));
    baseline = { mean: m, sd, lo: m - sd, hi: m + sd, n: base.length };
  }
  const position: Pos | null = avg7 === null || baseline === null ? null : avg7 < baseline.lo ? 'below' : avg7 > baseline.hi ? 'above' : 'within';
  const trend = Array.from({ length: TREND_WEEKS }, (_, i) => {
    const ws = addDays(weekStart(today), -7 * (TREND_WEEKS - 1 - i)), e = addDays(ws, 6), v = val(ws, e < today ? e : today);
    const avg = v.length >= MIN_WEEK ? mean(v) : null;
    return { weekStart: ws, avg, ...tx('avgText', avg), n: v.length };
  });
  return { last: lastRow ? { day: lastRow.day, value: lastRow[key] as number, ...tx('valueText', lastRow[key]) } : null,
    avg7, ...tx('avg7Text', avg7), n7: week.length,
    baseline: baseline && { ...baseline, ...(text ? { meanText: t(baseline.mean), sdText: t(baseline.sd), loText: t(baseline.lo), hiText: t(baseline.hi) } : {}) },
    position, trend };
}

/** HRV, resting heart rate and sleep of the last days, each compared with the athlete's own earlier weeks. */
export function bodySignals(a: AnalyzedStore, r: RecordsStore, now: Date, days = 28, range?: { from: string; to: string }): object {
  const today = localDay(now.toISOString(), null, zoneOf(r));
  const from = [addDays(today, -BASELINE_FROM - 1), addDays(weekStart(addDays(today, -1)), -7 * (TREND_WEEKS - 1)), addDays(weekStart(today), -7 * (TREND_WEEKS - 1)), addDays(today, -(days - 1))].sort()[0]!;
  const rows = a.wellness(from, today);
  // An older range changes the list only. The signals always describe today.
  const list = (range ? a.wellness(range.from, range.to) : rows.filter((x) => x.day >= addDays(today, -(days - 1)))).sort((x, y) => y.day.localeCompare(x.day))
    .map((x) => ({ day: x.day, hrvMs: x.hrvMs, restingHr: x.restingHr, sleepH: x.sleepH, ...(x.sleepH !== null ? { sleepHText: fmtHours(x.sleepH) } : {}), bodyBattery: x.bodyBattery,
      steps: x.steps, intensityMin: x.intensityMin, stressAvg: x.stressAvg, ...(x.day === today ? { partial: true } : {}) }));
  // Steps, intensity minutes and stress grow during the day: every window of these signals ends yesterday, so today's partial value is not in them.
  const yesterday = addDays(today, -1);
  const signals = { hrv: signal(rows, 'hrvMs', today), restingHr: signal(rows, 'restingHr', today), sleepH: signal(rows, 'sleepH', today, fmtHours),
    steps: signal(rows, 'steps', yesterday), intensityMin: signal(rows, 'intensityMin', yesterday), stressAvg: signal(rows, 'stressAvg', yesterday) };
  const notes = [BODY_NOTES.hrv, BODY_NOTES.oneNight, BODY_NOTES.change, BODY_NOTES.activity, BODY_NOTES.activityGuide, BODY_NOTES.swims,
    ...(signals.hrv.position === 'below' || signals.restingHr.position === 'above' ? [BODY_NOTES.ask] : [])];
  return round({ today, days: list, signals, notes });
}
