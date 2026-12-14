import type { Activity, WellnessDay } from '../types.js';

function row(metric: string, days: string[]) {
  const s = [...days].sort();
  return { metric, n: s.length, first: s[0] ?? null, last: s[s.length - 1] ?? null };
}

/** A wellness day counts when at least one of resting HR, HRV or sleep has a value. Body Battery alone does not count. */
export function hasWellnessData(w: WellnessDay): boolean {
  return w.restingHr !== null || w.hrvMs !== null || w.sleepH !== null;
}

/** How much data is behind each metric. Activity days are UTC dates of the start. */
export function coverage(acts: Activity[], wellness: WellnessDay[]): { metric: string; n: number; first: string | null; last: string | null }[] {
  const live = acts.filter((a) => !a.deletedAt);
  const d = (a: Activity) => a.startUtc.slice(0, 10);
  return [
    row('activities', live.map(d)),
    row('swims', live.filter((a) => a.sport === 'swim_pool' || a.sport === 'swim_open').map(d)),
    row('heart_rate_load', live.filter((a) => a.load !== null).map(d)),
    row('wellness_days', wellness.filter(hasWellnessData).map((w) => w.day)),
    row('resting_hr', wellness.filter((w) => w.restingHr !== null).map((w) => w.day)),
    row('hrv', wellness.filter((w) => w.hrvMs !== null).map((w) => w.day)),
    row('sleep', wellness.filter((w) => w.sleepH !== null).map((w) => w.day)),
    row('body_battery', wellness.filter((w) => w.bodyBattery !== null).map((w) => w.day)),
  ];
}
