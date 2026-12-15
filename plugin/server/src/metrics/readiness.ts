import type { Activity, Length } from '../types.js';
import { NOISY } from './css.js';
import { daysBetween, localDay } from './time.js';
import { median, mostCommon } from './swim.js';
import { repGroups, repsOf, type RepSet } from './reps.js';

export interface GoalTarget { reps: number | null; repM: number | null; totalM: number; sendoffs: { reps: number; sendoffS: number }[] }
export interface Readiness { target: GoalTarget; windowDays: 56;
  sets: { day: string; activityId: string; reps: number; avgPace100S: number; fade100S: number; restS: number | null; cycleS: number | null }[];
  pace100S: number | null;
  best: { day: string; reps: number; avgPace100S: number; fade100S: number; restS: number | null; cycleS: number | null } | null;
  paceStatus: 'steady' | 'fading' | 'faster_at_end' | 'no_data'; projectedS: number | null; projectedBy: 'sendoffs' | 'cycle' | null;
  sendoffs: { reps: number; sendoffS: number; repTimeS: number | null; marginS: number | null; heldCycle: boolean | null;
    status: 'makes' | 'untested' | 'tight' | 'misses' | 'no_data' }[];
  longestM: number | null; longestDay: string | null; distanceShare: number | null;
  distanceStatus: 'proven' | 'half' | 'not_proven' | 'no_data' }

/** Coach judgement: only swims of the last 8 weeks count as proof. */
const WINDOW_DAYS = 56;
/** Coach judgement: a fade of up to 2 s per 100 m between first and last third is steady. */
export const FADE_BAND_S = 2;
/** Coach judgement: a longest swim of 75% of the goal distance proves it. */
const PROVEN_SHARE = 0.75;
/** Coach judgement: a longest swim of 50% of the goal distance is halfway. */
const HALF_SHARE = 0.5;
/** Coach judgement: a send-off with less than 5 s of rest at the median pace is tight. */
const TIGHT_MARGIN_S = 5;
/** Coach judgement: a swum cycle (swim time plus rest) up to 2 s over the send-off still counts as holding that send-off. */
export const CYCLE_TOLERANCE_S = 2;
/** Coach judgement: a set proves a send-off only with at least 10 reps (or all reps of a shorter block). */
export const HELD_MIN_REPS = 10;
const REPS_RANGE = [2, 500], REP_M_RANGE = [25, 5000], KM_RANGE = [0.4, 200];

const inRange = (n: number, [lo, hi]: number[]) => n >= lo! && n <= hi!;

export function goalTarget(g: { title: string; details: string; sendoffs?: { reps: number; sendoffS: number }[] }): GoalTarget | null {
  const t = parseTarget(g);
  return t && { ...t, sendoffs: t.reps !== null ? g.sendoffs ?? [] : [] };
}

function parseTarget(g: { title: string; details: string }): Omit<GoalTarget, 'sendoffs'> | null {
  const m = /(\d+)\s*[x×]\s*(\d+)\s*(?:m\b|meters?\b|metres?\b)?/i.exec(g.title);
  if (m) {
    const reps = Number(m[1]), repM = Number(m[2]);
    if (inRange(reps, REPS_RANGE) && inRange(repM, REP_M_RANGE)) return { reps, repM, totalM: reps * repM };
  }
  if (/\d+\s*[x×]\s*\d+(?:[.,]\d+)?\s*km\b/i.test(g.title)) return null;
  for (const text of [g.title, g.details]) {
    const k = /(\d+(?:[.,]\d+)?)\s*km\b/i.exec(text);
    if (k) {
      const km = Number(k[1]!.replace(',', '.'));
      if (inRange(km, KM_RANGE)) return { reps: null, repM: null, totalM: Math.round(km * 1000) };
    }
  }
  return null;
}

export function readiness(target: GoalTarget, acts: Activity[], lengthsOf: (ids: string[]) => Length[], today: string, zone: string): Readiness {
  const swims = acts.map((a) => ({ a, day: localDay(a.startUtc, a.utcOffsetMin, zone) }))
    .filter(({ a, day }) => (a.sport === 'swim_pool' || a.sport === 'swim_open') && !a.deletedAt
      && daysBetween(day, today) >= 0 && daysBetween(day, today) <= WINDOW_DAYS)
    .sort((x, y) => x.day.localeCompare(y.day) || x.a.startUtc.localeCompare(y.a.startUtc));
  const found: { day: string; id: string; set: RepSet }[] = [];
  if (target.reps !== null && target.repM !== null) {
    const pools = swims.filter(({ a }) => a.sport === 'swim_pool' && a.poolLengthM);
    const all = pools.length ? lengthsOf(pools.map(({ a }) => a.id)) : [];
    const stroke = mostCommon(all.filter((l) => l.active && l.stroke !== null && !NOISY.has(l.stroke)).map((l) => l.stroke as string));
    for (const { a, day } of pools) {
      const set = repGroups(repsOf(a, all)).find((s) => s.distanceM === target.repM && s.stroke === stroke);
      if (set) found.push({ day, id: a.id, set });
    }
  }
  const sets = found.map(({ day, id, set }) => ({ day, activityId: id, reps: set.reps.length, avgPace100S: set.avgPace100S,
    fade100S: set.fade100S, restS: set.restS, cycleS: set.cycleS }));
  let top: (typeof found)[number] | null = null;
  for (const f of found) if (!top || f.set.reps.length >= top.set.reps.length) top = f;
  const best = top && { day: top.day, reps: top.set.reps.length, avgPace100S: top.set.avgPace100S, fade100S: top.set.fade100S,
    restS: top.set.restS, cycleS: top.set.cycleS };
  const paceStatus = !best || sets.length < 2 ? 'no_data' : best.fade100S > FADE_BAND_S ? 'fading'
    : best.fade100S < -FADE_BAND_S ? 'faster_at_end' : 'steady';
  let longest: { m: number; day: string } | null = null;
  for (const { a, day } of swims) if (a.distanceM && (!longest || a.distanceM > longest.m)) longest = { m: a.distanceM, day };
  const share = longest && target.totalM > 0 ? Math.min(1, longest.m / target.totalM) : null;
  const pace100S = median(sets.map((s) => s.avgPace100S));
  const sendoffs = target.sendoffs.map((o) => {
    const repTimeS = pace100S === null || target.repM === null ? null : pace100S * target.repM / 100;
    const marginS = repTimeS === null ? null : o.sendoffS - repTimeS;
    const heldCycle = found.length === 0 ? null : found.some((f) => f.set.reps.length >= Math.min(o.reps, HELD_MIN_REPS)
      && f.set.cycleS !== null && f.set.cycleS <= o.sendoffS + CYCLE_TOLERANCE_S);
    const status = marginS === null ? 'no_data' as const : marginS < 0 ? 'misses' as const : marginS < TIGHT_MARGIN_S ? 'tight' as const
      : heldCycle ? 'makes' as const : 'untested' as const;
    return { ...o, repTimeS, marginS, heldCycle, status };
  });
  const bySendoffs = target.reps !== null && sendoffs.length > 0 && sendoffs.reduce((n, o) => n + o.reps, 0) === target.reps;
  const byCycle = best && best.cycleS !== null && target.reps !== null ? target.reps * best.cycleS : null;
  const projectedS = bySendoffs ? sendoffs.reduce((n, o) => n + o.reps * o.sendoffS, 0) : byCycle;
  return { target, windowDays: WINDOW_DAYS, sets, pace100S, best, paceStatus, sendoffs,
    projectedS, projectedBy: bySendoffs ? 'sendoffs' : byCycle !== null ? 'cycle' : null,
    longestM: longest?.m ?? null, longestDay: longest?.day ?? null, distanceShare: share,
    distanceStatus: share === null ? 'no_data' : share >= PROVEN_SHARE ? 'proven' : share >= HALF_SHARE ? 'half' : 'not_proven' };
}
