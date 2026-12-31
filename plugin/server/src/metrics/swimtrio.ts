import type { Activity, Length } from '../types.js';
import { cleanFreestyle } from './freestyle.js';
import { median, weeklySwimKm } from './swim.js';
import { addDays, daysBetween, weekStart } from './time.js';

/** Coach judgement: a swim needs this many clean freestyle lengths (200 m in a 25 m pool) for a pace dot. */
export const MIN_SWIM_LENGTHS = 8;
/** Coach judgement: the trend lines are the mean of the swims of the last 4 weeks. */
export const ROLL_DAYS = 28;
/** Coach judgement: a trend point needs at least this many swims in its window, so one early swim does not make a spike. */
export const MIN_ROLL_POINTS = 3;
/** Heart rate counts only when the watch recorded it for this share of the swim (the same rule as the time in zones). */
export const MIN_HR_COVERAGE = 0.8;
export const EFFORT_M = 400;
export const SPRINT_M = 100;
/** Coach judgement: fade needs each quarter of the stretch to hold this many lengths. */
export const MIN_QUARTER_LENGTHS = 2;

export interface TrioSwim {
  /** One day of pool swims: the ids joined with '+', and how many swims. */
  id: string; day: string; swims: number; km: number;
  /** Median clean freestyle length time, per 100 m. */
  pace100S: number;
  /** The trends: null until the window holds MIN_ROLL_POINTS swims. */
  paceAvg: number | null;
  /** Fastest 400 m of freestyle without a stop, as pace per 100 m. Null when the swim has none. */
  best400S: number | null;
  best400Avg: number | null;
  /** Fastest 100 m of freestyle without a stop, as pace per 100 m. */
  best100S: number | null;
  best100Avg: number | null;
  /** Faster than every earlier 400 m on the chart. */
  gold: boolean;
  /** Average heart rate, only with good watch coverage. */
  hr: number | null;
  hrAvg: number | null;
  /** The pace trend over the same swims as the heart rate trend. */
  hrPaceAvg: number | null;
}
export interface TrioWeek {
  week: string; km: number; partial: boolean;
  /** Median fade of the week's swims, in s per 100 m: the last quarter minus the first quarter of the longest stretch without a stop. Positive = slower at the end. */
  fadeS: number | null;
  /** Swims with a stretch long enough for a fade. */
  fadeN: number;
}
export interface SwimTrio { pool: number; from: string; days: number; weeks: TrioWeek[]; swims: TrioSwim[] }

const mean = (v: number[]) => v.reduce((s, x) => s + x, 0) / v.length;

/** Mean of the values of the last ROLL_DAYS days, up to and with each point; null with fewer than MIN_ROLL_POINTS values. */
export function rolling(pts: { day: string; v: number }[]): (number | null)[] {
  return pts.map((p) => {
    const w = pts.filter((q) => q.day <= p.day && daysBetween(q.day, p.day) < ROLL_DAYS).map((q) => q.v);
    return w.length >= MIN_ROLL_POINTS ? mean(w) : null;
  });
}

/** The fastest stretch of `n` clean freestyle lengths in a row, with no rest between them. Seconds for the stretch, or null. */
export function fastestStretch(all: Length[], isClean: (l: Length) => boolean, n: number): number | null {
  const ls = [...all].sort((a, b) => a.idx - b.idx);
  let best: number | null = null, run: number[] = [];
  for (const l of ls) {
    if (!l.active || !isClean(l)) { run = []; continue; }
    run.push(l.timerS);
    if (run.length > n) run.shift();
    if (run.length === n) { const t = run.reduce((s, x) => s + x, 0); if (best === null || t < best) best = t; }
  }
  return best;
}

/** The longest stretch of clean freestyle lengths in a row, with no rest: the length times in order. */
export function longestStretch(all: Length[], isClean: (l: Length) => boolean): number[] {
  const ls = [...all].sort((a, b) => a.idx - b.idx);
  let best: number[] = [], run: number[] = [];
  for (const l of ls) {
    if (!l.active || !isClean(l)) { run = []; continue; }
    run.push(l.timerS);
    if (run.length > best.length) best = [...run];
  }
  return best;
}

/** Last quarter minus first quarter of a stretch, in s per 100 m. Null when the stretch is under `minM` metres or a quarter has fewer than MIN_QUARTER_LENGTHS lengths. */
export function fadeOf(times: number[], pool: number, minM = EFFORT_M): number | null {
  const q = Math.floor(times.length / 4);
  if (times.length * pool < minM || q < MIN_QUARTER_LENGTHS) return null;
  return ((mean(times.slice(-q)) - mean(times.slice(0, q))) / pool) * 100;
}

/** Pace, best 400 m and heart rate per day of pool swims, with weekly distance, for the last `weeks` weeks. Null without a freestyle pace. */
export function swimTrio(acts: Activity[], lengthsOf: (ids: string[]) => Length[], today: string, zone: string, weeks = 12): SwimTrio | null {
  const cur = weekStart(today), from = addDays(cur, -7 * (weeks - 1));
  const cache = new Map<string, Length[]>();
  const memo = (ids: string[]) => { const k = ids.join(','); if (!cache.has(k)) cache.set(k, lengthsOf(ids)); return cache.get(k)!; };
  // Read ROLL_DAYS more, so the trends and the "fastest so far" rule at the left edge see the swims before the window.
  const cf = cleanFreestyle(acts, memo, addDays(from, -ROLL_DAYS), today, zone);
  if (!cf) return null;
  const all = memo([...cf.swims.keys()]);
  const clean = new Set(cf.clean.map((l) => `${l.activityId}:${l.idx}`));
  const isClean = (l: Length) => clean.has(`${l.activityId}:${l.idx}`);
  const n = Math.ceil(EFFORT_M / cf.pool), n100 = Math.ceil(SPRINT_M / cf.pool);
  const byAct = new Map(acts.map((a) => [a.id, a]));
  // One point per day, so the page size stays bounded for athletes who swim twice a day.
  const byDay = new Map<string, string[]>();
  for (const [id, sw] of cf.swims) if (sw.pool === cf.pool) byDay.set(sw.day, [...(byDay.get(sw.day) ?? []), id]);
  const rows: Omit<TrioSwim, 'paceAvg' | 'best400Avg' | 'best100Avg' | 'gold' | 'hrAvg' | 'hrPaceAvg'>[] = [];
  const fades = new Map<string, number[]>();
  for (const [day, ids] of byDay) {
    const mine = cf.clean.filter((l) => ids.includes(l.activityId));
    if (mine.length < MIN_SWIM_LENGTHS) continue;
    const own = ids.map((id) => all.filter((l) => l.activityId === id));
    const stretches = own.map((ls) => fastestStretch(ls, isClean, n)).filter((v): v is number => v !== null);
    const sprints = own.map((ls) => fastestStretch(ls, isClean, n100)).filter((v): v is number => v !== null);
    for (const ls of own) {
      const f = fadeOf(longestStretch(ls, isClean), cf.pool);
      if (f !== null) fades.set(weekStart(day), [...(fades.get(weekStart(day)) ?? []), f]);
    }
    const hrs = ids.map((id) => byAct.get(id)!).filter((a) => a.avgHr !== null && a.hrCoverage >= MIN_HR_COVERAGE);
    const hrTime = hrs.reduce((t, a) => t + (a.timerS ?? 0), 0);
    rows.push({
      id: ids.join('+'), day, swims: ids.length, km: ids.reduce((t, id) => t + (byAct.get(id)!.distanceM ?? 0), 0) / 1000,
      pace100S: (median(mine.map((l) => l.timerS))! / cf.pool) * 100,
      best400S: stretches.length ? (Math.min(...stretches) / (n * cf.pool)) * 100 : null,
      best100S: sprints.length ? (Math.min(...sprints) / (n100 * cf.pool)) * 100 : null,
      hr: !hrs.length ? null : hrTime > 0 ? hrs.reduce((t, a) => t + a.avgHr! * (a.timerS ?? 0), 0) / hrTime : mean(hrs.map((a) => a.avgHr!)),
    });
  }
  if (!rows.some((r) => r.day >= from)) return null;
  rows.sort((x, y) => (x.day === y.day ? x.id.localeCompare(y.id) : x.day < y.day ? -1 : 1));
  const paceAvg = rolling(rows.map((r) => ({ day: r.day, v: r.pace100S })));
  const bests = rows.filter((r) => r.best400S !== null);
  const bestAvg = new Map(rolling(bests.map((r) => ({ day: r.day, v: r.best400S! }))).map((v, i) => [bests[i]!.id, v]));
  const sprints = rows.filter((r) => r.best100S !== null);
  const sprintAvg = new Map(rolling(sprints.map((r) => ({ day: r.day, v: r.best100S! }))).map((v, i) => [sprints[i]!.id, v]));
  const withHr = rows.filter((r) => r.hr !== null);
  const hrAvg = rolling(withHr.map((r) => ({ day: r.day, v: r.hr! })));
  const hrPace = rolling(withHr.map((r) => ({ day: r.day, v: r.pace100S })));
  const hrMap = new Map(withHr.map((r, i) => [r.id, [hrAvg[i] ?? null, hrPace[i] ?? null] as const]));
  let fastest: number | null = null;
  const swims: TrioSwim[] = rows.map((r, i) => {
    const gold = r.best400S !== null && fastest !== null && r.best400S < fastest;
    if (r.best400S !== null && (fastest === null || r.best400S < fastest)) fastest = r.best400S;
    const h = hrMap.get(r.id);
    return { ...r, paceAvg: paceAvg[i] ?? null, best400Avg: bestAvg.get(r.id) ?? null, best100Avg: sprintAvg.get(r.id) ?? null, gold, hrAvg: h ? h[0] : null, hrPaceAvg: h ? h[1] : null };
  });
  return { pool: cf.pool, from, days: 7 * weeks, weeks: weeklySwimKm(acts, today, zone, weeks, 'swim_pool').map((w) => {
    const f = fades.get(w.week) ?? [];
    return { ...w, fadeS: median(f), fadeN: f.length };
  }), swims: swims.filter((w) => w.day >= from) };
}
