import type { Activity, Length } from '../types.js';
import { NOISY } from './css.js';
import { addDays, localDay, weekStart } from './time.js';

export type SwimSport = 'swim_pool' | 'swim_open';
/** A swim of either type, or of one type when `only` is given. */
const isSwim = (only?: SwimSport) => (a: Activity) => !a.deletedAt && (only ? a.sport === only : a.sport === 'swim_pool' || a.sport === 'swim_open');
const round1 = (x: number) => Math.round(x * 10) / 10;

export function weeklySwimKm(acts: Activity[], today: string, zone: string, weeks: number, only?: SwimSport): { week: string; km: number; partial: boolean }[] {
  const cur = weekStart(today);
  const sums = new Map<string, number>();
  for (const a of acts.filter(isSwim(only))) {
    const w = weekStart(localDay(a.startUtc, a.utcOffsetMin, zone));
    sums.set(w, (sums.get(w) ?? 0) + (a.distanceM ?? 0) / 1000);
  }
  const out: { week: string; km: number; partial: boolean }[] = [];
  for (let k = weeks - 1; k >= 0; k--) {
    const w = addDays(cur, -7 * k);
    out.push({ week: w, km: round1(sums.get(w) ?? 0), partial: w === cur });
  }
  return out;
}

export function longestSwimByMonth(acts: Activity[], today: string, zone: string, months: number, only?: SwimSport): { month: string; hours: number | null }[] {
  const best = new Map<string, number>();
  for (const a of acts.filter(isSwim(only))) {
    const m = localDay(a.startUtc, a.utcOffsetMin, zone).slice(0, 7);
    best.set(m, Math.max(best.get(m) ?? 0, a.timerS));
  }
  let y = Number(today.slice(0, 4)), mo = Number(today.slice(5, 7));
  const out: { month: string; hours: number | null }[] = [];
  for (let k = 0; k < months; k++) {
    const key = `${y}-${String(mo).padStart(2, '0')}`;
    const s = best.get(key);
    out.unshift({ month: key, hours: s === undefined ? null : round1(s / 3600) });
    mo--; if (mo === 0) { mo = 12; y--; }
  }
  return out;
}

export interface StrokeStats { stroke: string; poolLengthM: number; strokeRate: number; strokesPerLength: number;
  weekly: { week: string; strokeRate: number | null; strokesPerLength: number | null }[]; lengths: number }

export function median(v: number[]): number | null {
  if (v.length === 0) return null;
  const s = [...v].sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length % 2 ? s[m]! : (s[m - 1]! + s[m]!) / 2;
}

export function mostCommon<T>(items: T[]): T | null {
  const c = new Map<T, number>();
  for (const i of items) c.set(i, (c.get(i) ?? 0) + 1);
  let best: T | null = null, n = 0;
  for (const [k, v] of c) if (v > n) { best = k; n = v; }
  return best;
}

/** Coach judgement: pool swims of the last 8 weeks, one stroke (never drills), one pool length; below 40 lengths gives null. */
export function strokeStats(acts: Activity[], lengths: Length[], today: string, zone: string): StrokeStats | null {
  const from = addDays(today, -56);
  const byId = new Map<string, { a: Activity; day: string }>();
  for (const a of acts) {
    if (a.deletedAt || a.sport !== 'swim_pool' || a.poolLengthM === null) continue;
    const day = localDay(a.startUtc, a.utcOffsetMin, zone);
    if (day >= from && day <= today) byId.set(a.id, { a, day });
  }
  const cand = lengths.filter((l) => l.active && l.stroke !== null && !NOISY.has(l.stroke) && byId.has(l.activityId));
  const stroke = mostCommon(cand.map((l) => l.stroke as string));
  if (stroke === null) return null;
  const ofStroke = cand.filter((l) => l.stroke === stroke);
  const pool = mostCommon(ofStroke.map((l) => byId.get(l.activityId)!.a.poolLengthM as number));
  if (pool === null) return null;
  const used = ofStroke.filter((l) => byId.get(l.activityId)!.a.poolLengthM === pool);
  if (used.length < 40) return null;
  const rate = median(used.filter((l) => l.cadence !== null).map((l) => l.cadence as number));
  const spl = median(used.filter((l) => l.strokes !== null).map((l) => l.strokes as number));
  if (rate === null || spl === null) return null;
  const cur = weekStart(today);
  const weekly: StrokeStats['weekly'] = [];
  for (let k = 7; k >= 0; k--) {
    const w = addDays(cur, -7 * k);
    const ls = used.filter((l) => weekStart(byId.get(l.activityId)!.day) === w);
    weekly.push({
      week: w,
      strokeRate: median(ls.filter((l) => l.cadence !== null).map((l) => l.cadence as number)),
      strokesPerLength: median(ls.filter((l) => l.strokes !== null).map((l) => l.strokes as number)),
    });
  }
  return { stroke, poolLengthM: pool, strokeRate: rate, strokesPerLength: spl, weekly, lengths: used.length };
}
