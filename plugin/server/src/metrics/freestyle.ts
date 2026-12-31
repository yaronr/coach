import type { Activity, Length } from '../types.js';
import { median, mostCommon } from './swim.js';
import { addDays, localDay, weekStart } from './time.js';

/** Coach judgement: a week needs this many freestyle lengths (500 m in a 25 m pool) for a point. */
export const MIN_WEEK_LENGTHS = 20;
/** Coach judgement: the first and the last 4 weeks are compared when each holds at least this many lengths. */
export const MIN_BLOCK_LENGTHS = 40;
const BLOCK_WEEKS = 4;
/** Coach judgement: a length outside these shares of the athlete's own median is a watch error, a drill or a kick, not normal freestyle. */
const STROKE_SHARE: [number, number] = [0.7, 1.4], TIME_SHARE: [number, number] = [0.6, 1.5];

/** SWOLF, strokes per length and pace are medians. strokeRate and strokeM (metres per stroke) are means, so a weekly line does not jump in whole strokes. */
export interface FreestyleNumbers { lengths: number; swolf: number; strokeRate: number; strokesPerLength: number; strokeM: number; pace100S: number }
export interface FreestyleTrend {
  poolLengthM: number;
  weeks: { week: string; partial: boolean; lengths: number; n: FreestyleNumbers | null }[];
  first: FreestyleNumbers | null; last: FreestyleNumbers | null;
  /** Lengths that the watch calls freestyle, in this pool, but that do not look like it. */
  leftOut: number;
}

type Clean = Length & { strokes: number; cadence: number };
const within = (v: number, mid: number, [lo, hi]: [number, number]) => v >= mid * lo && v <= mid * hi;

function numbers(ls: Clean[], pool: number, min: number): FreestyleNumbers | null {
  if (ls.length < min) return null;
  return { lengths: ls.length, swolf: median(ls.map((l) => l.timerS + l.strokes))!, strokeRate: ls.reduce((s, l) => s + l.cadence, 0) / ls.length,
    strokesPerLength: median(ls.map((l) => l.strokes))!, strokeM: (pool * ls.length) / ls.reduce((s, l) => s + l.strokes, 0), pace100S: (median(ls.map((l) => l.timerS))! / pool) * 100 };
}

export type CleanLength = Clean;
export interface CleanFreestyle { pool: number; swims: Map<string, { day: string; week: string; pool: number }>; clean: Clean[]; inPool: number }

/** The freestyle lengths that look like normal freestyle: pool only, one pool length (the one with the most freestyle lengths), swims from `from` to `today`. */
export function cleanFreestyle(acts: Activity[], lengthsOf: (ids: string[]) => Length[], from: string, today: string, zone: string): CleanFreestyle | null {
  const swims = new Map<string, { day: string; week: string; pool: number }>();
  for (const a of acts) {
    if (a.deletedAt || a.sport !== 'swim_pool' || !a.poolLengthM) continue;
    const day = localDay(a.startUtc, a.utcOffsetMin, zone);
    if (day >= from && day <= today) swims.set(a.id, { day, week: weekStart(day), pool: a.poolLengthM });
  }
  if (swims.size === 0) return null;
  const free = lengthsOf([...swims.keys()]).filter((l) => l.active && l.stroke === 'freestyle' && swims.has(l.activityId));
  const pool = mostCommon(free.map((l) => swims.get(l.activityId)!.pool));
  if (pool === null) return null;
  const inPool = free.filter((l) => swims.get(l.activityId)!.pool === pool);
  const counted = inPool.filter((l): l is Clean => (l.strokes ?? 0) > 0 && (l.cadence ?? 0) > 0 && l.timerS > 0);
  if (counted.length === 0) return null;
  const mid = { strokes: median(counted.map((l) => l.strokes))!, rate: median(counted.map((l) => l.cadence))!, time: median(counted.map((l) => l.timerS))! };
  const clean = counted.filter((l) => within(l.strokes, mid.strokes, STROKE_SHARE) && within(l.cadence, mid.rate, STROKE_SHARE) && within(l.timerS, mid.time, TIME_SHARE));
  return { pool, swims, clean, inPool: inPool.length };
}

/** Freestyle only, pool only, one pool length: the one with the most freestyle lengths. Null with fewer than two weeks of data. */
export function freestyleTrend(acts: Activity[], lengthsOf: (ids: string[]) => Length[], today: string, zone: string, weeks = 12): FreestyleTrend | null {
  const cur = weekStart(today), from = addDays(cur, -7 * (weeks - 1));
  const cf = cleanFreestyle(acts, lengthsOf, from, today, zone);
  if (!cf) return null;
  const { pool, swims, clean } = cf;
  const byWeek = Array.from({ length: weeks }, (_, i) => {
    const week = addDays(from, 7 * i);
    return { week, ls: clean.filter((l) => swims.get(l.activityId)!.week === week) };
  });
  const rows = byWeek.map(({ week, ls }) => ({ week, partial: week === cur, lengths: ls.length, n: numbers(ls, pool, MIN_WEEK_LENGTHS) }));
  if (rows.filter((w) => w.n).length < 2) return null;
  const block = (b: typeof byWeek) => numbers(b.flatMap((w) => w.ls), pool, MIN_BLOCK_LENGTHS);
  return { poolLengthM: pool, weeks: rows, first: block(byWeek.slice(0, BLOCK_WEEKS)), last: block(byWeek.slice(-BLOCK_WEEKS)), leftOut: cf.inPool - clean.length };
}
