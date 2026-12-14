import { addDays } from './time.js';

export interface Range { lo: number; hi: number; n: number; of: number }

function percentile(sorted: number[], p: number): number {
  const pos = (sorted.length - 1) * p;
  const i = Math.floor(pos);
  const f = pos - i;
  return i + 1 < sorted.length ? sorted[i]! + f * (sorted[i + 1]! - sorted[i]!) : sorted[i]!;
}

/** Coach judgement: 20th to 80th percentile of the 28 days before today (today excluded). */
export function normalRange(series: { day: string; v: number | null }[], today: string, minCount = 14): Range | null {
  const from = addDays(today, -28);
  const to = addDays(today, -1);
  const vals = series.filter((s) => s.v !== null && s.day >= from && s.day <= to).map((s) => s.v as number).sort((a, b) => a - b);
  if (vals.length < minCount) return null;
  return { lo: percentile(vals, 0.2), hi: percentile(vals, 0.8), n: vals.length, of: 28 };
}

export function position(v: number, r: Range): 'below' | 'within' | 'above' {
  return v < r.lo ? 'below' : v > r.hi ? 'above' : 'within';
}
