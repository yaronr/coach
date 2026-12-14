import type { Activity } from '../types.js';
import { addDays, daysBetween, localDay } from './time.js';

export interface LoadTrend { last7: number; avg4w: number; pct: number; excluded: number }

function live(acts: Activity[]) { return acts.filter((a) => !a.deletedAt); }

function trendAt(acts: Activity[], days: { a: Activity; day: string }[], today: string): LoadTrend | null {
  if (days.length === 0) return null;
  const first = days.reduce((m, x) => (x.day < m ? x.day : m), days[0]!.day);
  if (daysBetween(first, today) < 28) return null;
  const from28 = addDays(today, -27);
  const from7 = addDays(today, -6);
  let last7 = 0, sum28 = 0, excluded = 0;
  for (const { a, day } of days) {
    if (day > today || day < from28) continue;
    if (a.load === null) { excluded++; continue; }
    sum28 += a.load;
    if (day >= from7) last7 += a.load;
  }
  const avg = sum28 / 4;
  if (avg === 0) return null;
  return { last7: Math.round(last7), avg4w: Math.round(avg), pct: Math.round((last7 / avg - 1) * 100), excluded };
}

/** Coach judgement: last 7 days of load against the 4-week average. */
export function loadTrend(acts: Activity[], today: string, zone: string): LoadTrend | null {
  const days = live(acts).map((a) => ({ a, day: localDay(a.startUtc, a.utcOffsetMin, zone) }));
  return trendAt(acts, days, today);
}

export function loadSeries(acts: Activity[], today: string, zone: string, days: number): { day: string; last7: number; avg4w: number | null }[] {
  const all = live(acts).map((a) => ({ a, day: localDay(a.startUtc, a.utcOffsetMin, zone) }));
  const out: { day: string; last7: number; avg4w: number | null }[] = [];
  for (let k = days - 1; k >= 0; k--) {
    const d = addDays(today, -k);
    let last7 = 0, sum28 = 0;
    const from7 = addDays(d, -6), from28 = addDays(d, -27);
    for (const { a, day } of all) {
      if (a.load === null || day > d || day < from28) continue;
      sum28 += a.load;
      if (day >= from7) last7 += a.load;
    }
    const first = all.length ? all.reduce((m, x) => (x.day < m ? x.day : m), all[0]!.day) : null;
    const ok = first !== null && daysBetween(first, d) >= 28;
    out.push({ day: d, last7: Math.round(last7), avg4w: ok ? Math.round(sum28 / 4) : null });
  }
  return out;
}
