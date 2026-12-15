import type { Activity, Length } from './types.js';
import type { AnalyzedStore } from './store/analyzed.js';
import type { RecordsStore } from './store/records.js';
import { zoneOf } from './profile.js';
import { addDays, daysBetween, localDay, weekStart } from './metrics/time.js';
import { median, mostCommon } from './metrics/swim.js';
import { NOISY, cssPace100 } from './metrics/css.js';
import { STROKE_BAND } from './metrics/efficiency.js';
import { goalTarget, readiness } from './metrics/readiness.js';
import { round } from './swimreview.js';

/** Coach judgement: the weekly table covers the last 8 calendar weeks. */
const WEEKS = 8;
/** Coach judgement: a trend needs at least 4 weeks with data. */
const MIN_TREND_WEEKS = 4;
/** Coach judgement: a pace change of up to 1 s per 100 m between the two halves is steady. */
const PACE_BAND_S = 1;
const STROKE_TREND_BAND = STROKE_BAND / 2;

export const PHYSIOLOGY_NOTES = [
  'Strokes are counted on the watch arm only.',
  'CSS comes only from a real 400 m + 200 m test. Without a test, css is null. Never estimate it from training reps.',
  'Open-water swims are not in these numbers.',
  'VO2 max, lactate threshold, beat-to-beat heart data and raw motion data are not available from the watch for swimming. A lab test can hold some of them: see health_reports.',
];

export interface Week { week: string; lengths: number; pace100S: number | null; strokesPerLength: number | null; strokeRate: number | null; swolf: number | null }
type Basis = { stroke: string; poolLengthM: number };

const med = (v: (number | null)[]) => median(v.filter((x): x is number => x !== null));
const mean = (v: number[]) => v.reduce((s, x) => s + x, 0) / v.length;

function weekRow(week: string, ls: Length[], pool: number): Week {
  return { week, lengths: ls.length, pace100S: med(ls.map((l) => (l.timerS / pool) * 100)),
    strokesPerLength: med(ls.map((l) => l.strokes)), strokeRate: med(ls.map((l) => l.cadence)),
    swolf: med(ls.map((l) => (l.strokes === null ? null : l.timerS + l.strokes))) };
}

/** Pool swims of the last 8 calendar weeks; the dominant stroke and the most used pool length only. */
export function weeklyTable(acts: Activity[], lengths: Length[], today: string, zone: string): { basis: Basis | null; weeks: Week[] } {
  const from = addDays(weekStart(today), -7 * (WEEKS - 1));
  const day = new Map<string, { pool: number; day: string }>();
  for (const a of acts) {
    if (a.deletedAt || a.sport !== 'swim_pool' || !a.poolLengthM) continue;
    const d = localDay(a.startUtc, a.utcOffsetMin, zone);
    if (d >= from && d <= today) day.set(a.id, { pool: a.poolLengthM, day: d });
  }
  const cand = lengths.filter((l) => l.active && l.stroke !== null && !NOISY.has(l.stroke) && day.has(l.activityId));
  const stroke = mostCommon(cand.map((l) => l.stroke as string));
  if (stroke === null) return { basis: null, weeks: [] };
  const ofStroke = cand.filter((l) => l.stroke === stroke);
  const pool = mostCommon(ofStroke.map((l) => day.get(l.activityId)!.pool))!;
  const used = ofStroke.filter((l) => day.get(l.activityId)!.pool === pool);
  const weeks: Week[] = [];
  for (let k = WEEKS - 1; k >= 0; k--) {
    const w = addDays(weekStart(today), -7 * k);
    const ls = used.filter((l) => weekStart(day.get(l.activityId)!.day) === w);
    if (ls.length > 0) weeks.push(weekRow(w, ls, pool));
  }
  return { basis: { stroke, poolLengthM: pool }, weeks };
}

type Pick = (w: Week) => number | null;
function halves(weeks: Week[], pick: Pick): [number, number] | null {
  const n = Math.floor(weeks.length / 2);
  const vals = (ws: Week[]) => ws.map(pick).filter((x): x is number => x !== null);
  const a = vals(weeks.slice(0, n)), b = vals(weeks.slice(weeks.length - n));
  return weeks.length < MIN_TREND_WEEKS || a.length === 0 || b.length === 0 ? null : [mean(a), mean(b)];
}

export function weeklyTrend(weeks: Week[]): { strokesPerLength: 'up' | 'down' | 'steady' | 'no_data'; pace: 'faster' | 'slower' | 'steady' | 'no_data' } {
  const s = halves(weeks, (w) => w.strokesPerLength), p = halves(weeks, (w) => w.pace100S);
  return {
    strokesPerLength: !s ? 'no_data' : s[1] - s[0] > STROKE_TREND_BAND ? 'up' : s[1] - s[0] < -STROKE_TREND_BAND ? 'down' : 'steady',
    pace: !p ? 'no_data' : p[1] - p[0] > PACE_BAND_S ? 'slower' : p[1] - p[0] < -PACE_BAND_S ? 'faster' : 'steady',
  };
}

export function physiology(a: AnalyzedStore, r: RecordsStore, now: Date): object {
  const zone = zoneOf(r), today = localDay(now.toISOString(), null, zone);
  const acts = a.activities({}).filter((x) => !x.deletedAt);
  const pools = acts.filter((x) => x.sport === 'swim_pool');
  const lengths = pools.length ? a.lengths(pools.map((x) => x.id)) : [];
  const test = r.latestCssTest();
  const pace = test && cssPace100(test.t400S, test.t200S);
  const css = test && pace !== null ? { kind: 'test', day: test.day, ageDays: daysBetween(test.day, today), pace100S: pace, t400S: test.t400S, t200S: test.t200S } : null;
  const goals = r.goals().filter((g) => g.day === null || g.day >= today).flatMap((g) => {
    const t = goalTarget(g);
    if (!t || t.reps === null) return [];
    const p = readiness(t, acts, (ids) => a.lengths(ids), today, zone).pace100S;
    return [{ title: g.title, pace100S: p, ...(p !== null && css ? { vsCssS: p - css.pace100S } : {}) }];
  });
  const { basis, weeks } = weeklyTable(acts, lengths, today, zone);
  return round({ css, goals, weeks, basis, trend: weeklyTrend(weeks), notes: PHYSIOLOGY_NOTES });
}
