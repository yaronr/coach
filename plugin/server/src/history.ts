import type { AnalyzedStore } from './store/analyzed.js';
import type { RecordsStore } from './store/records.js';
import type { Activity, Length, WellnessDay } from './types.js';
import { zoneOf } from './profile.js';
import { activityType } from './activities.js';
import { addDays, daysBetween, localDay } from './metrics/time.js';
import { median, mostCommon } from './metrics/swim.js';
import { NOISY } from './metrics/css.js';
import { NOTES, round } from './swimreview.js';
import { owRows } from './openwater.js';

export const HISTORY_NOTES = {
  mix: 'The pool pace is the median of all lengths of one stroke in one pool length (basis). More hard sets or more easy swims change it, not only fitness. Compare it with the strokes per length and with CSS tests.',
  partial: 'A period with partial: true is not complete. Do not compare its totals with a full period.',
  few: 'A pool period with fewer than 200 lengths has no pace change: too little data.',
  change: 'change fields compare a period with the one before it in the list. firstToLast compares the first and the last full period.',
  body: 'Resting heart rate, HRV and sleep are means of the nights that have data (days counts them). Another watch can measure differently. A period with null has no data on this computer.',
  missingSleep: 'Older periods have no sleep or HRV on this computer. Garmin may have them: offer sync with full_history true. It can run for an hour or more in the background.',
};

export type Period = 'month' | 'quarter' | 'year';
const MIN_LENGTHS = 200;
/** Coach judgement: a mean of the night values needs 10 nights in the period. */
const MIN_NIGHTS = 10;

export const periodOf = (day: string, by: Period): string => by === 'year' ? day.slice(0, 4) : by === 'month' ? day.slice(0, 7) : `${day.slice(0, 4)}-Q${Math.ceil(Number(day.slice(5, 7)) / 3)}`;
/** First and last day of a period. */
function edges(p: string, by: Period): [string, string] {
  const y = Number(p.slice(0, 4)), m0 = by === 'year' ? 1 : by === 'month' ? Number(p.slice(5, 7)) : (Number(p.slice(6)) - 1) * 3 + 1, n = by === 'year' ? 12 : by === 'month' ? 1 : 3;
  const first = (yy: number, mm: number) => `${mm > 12 ? yy + 1 : yy}-${String(mm > 12 ? mm - 12 : mm).padStart(2, '0')}-01`;
  return [first(y, m0), addDays(first(y, m0 + n), -1)];
}
function periods(from: string, to: string, by: Period): string[] {
  const out: string[] = [];
  for (let d = from; d <= to;) { const p = periodOf(d, by); out.push(p); d = addDays(edges(p, by)[1], 1); }
  return out;
}
const sum = (v: number[]) => v.reduce((s, x) => s + x, 0);
const mean = (v: number[], min = 1) => (v.length < min ? null : sum(v) / v.length);
const nums = (v: (number | null)[]) => v.filter((x): x is number => x !== null);
const minus = (a: number | null | undefined, b: number | null | undefined) => (a == null || b == null ? null : a - b);
const group = <T>(items: T[], key: (x: T) => string) => { const m = new Map<string, T[]>(); for (const i of items) { const k = key(i); const g = m.get(k); if (g) g.push(i); else m.set(k, [i]); } return m; };

interface PoolNumbers { lengths: number; pace100S: number | null; strokesPerLength: number | null; strokeRate: number | null; swolf: number | null }
function poolNumbers(ls: Length[], pool: number): PoolNumbers {
  return { lengths: ls.length, pace100S: median(ls.map((l) => (l.timerS / pool) * 100)), strokesPerLength: median(nums(ls.map((l) => l.strokes))),
    strokeRate: median(nums(ls.map((l) => l.cadence))), swolf: median(nums(ls.map((l) => (l.strokes === null ? null : l.timerS + l.strokes)))) };
}
const poolChange = (from: PoolNumbers | undefined, to: PoolNumbers | undefined) => (!from || !to || from.lengths < MIN_LENGTHS || to.lengths < MIN_LENGTHS ? null
  : { paceChangeS: minus(to.pace100S, from.pace100S), strokesPerLengthChange: minus(to.strokesPerLength, from.strokesPerLength), strokeRateChange: minus(to.strokeRate, from.strokeRate), swolfChange: minus(to.swolf, from.swolf) });

export interface HistoryInput { from?: string; to?: string; by?: Period; stroke?: string; pool_length_m?: number }

/** The trends over the whole stored history, or a part of it, for each month, quarter or year. There is no limit on the age of the data. */
export function history(x: HistoryInput, a: AnalyzedStore, r: RecordsStore, now: Date): object {
  const zone = zoneOf(r), today = localDay(now.toISOString(), null, zone);
  const all = a.activities({}).filter((y) => !y.deletedAt).map((y) => ({ x: y, day: localDay(y.startUtc, y.utcOffsetMin, zone) })).filter((y) => y.day <= today);
  const nights = a.wellness('0000-01-01', today);
  const first = [...all.map((y) => y.day), ...nights.slice(0, 1).map((w) => w.day)].sort()[0];
  if (first === undefined) return { from: null, to: null, periods: [], notes: ['No data is stored yet. Call sync.'] };
  const from = x.from !== undefined && x.from > first ? x.from : first, to = x.to !== undefined && x.to < today ? x.to : today;
  if (from > to) throw new Error(`No data in that range: the stored history starts on ${first}`);
  const span = daysBetween(from, to), by = x.by ?? (span <= 550 ? 'month' : span <= 1100 ? 'quarter' : 'year');
  const inRange = (d: string) => d >= from && d <= to;
  const acts = all.filter((y) => inRange(y.day));

  // One stroke and one pool length over the whole range: else a change of pool looks like a change of pace.
  const pools = new Map(acts.filter((y) => y.x.sport === 'swim_pool' && y.x.poolLengthM).map((y) => [y.x.id, y] as const));
  const clean = a.lengths([...pools.keys()]).filter((l) => l.active && l.stroke !== null && !NOISY.has(l.stroke));
  const stroke = x.stroke?.trim().toLowerCase() ?? mostCommon(clean.map((l) => l.stroke as string));
  const ofStroke = clean.filter((l) => l.stroke === stroke);
  const pool = x.pool_length_m ?? mostCommon(ofStroke.map((l) => pools.get(l.activityId)!.x.poolLengthM as number));
  const used = ofStroke.filter((l) => pools.get(l.activityId)!.x.poolLengthM === pool);
  if ((x.stroke !== undefined || x.pool_length_m !== undefined) && used.length === 0) {
    throw new Error(`No ${x.stroke ?? ''} lengths in that pool. Stored strokes: ${[...new Set(clean.map((l) => l.stroke))].join(', ') || 'none'}. Stored pool lengths: ${[...new Set([...pools.values()].map((y) => y.x.poolLengthM))].join(', ') || 'none'} m`);
  }
  const key = (d: string) => periodOf(d, by);
  const actsBy = group(acts, (y) => key(y.day)), lengthsBy = group(used, (l) => key(pools.get(l.activityId)!.day));
  const owBy = group(owRows(a, r).filter((y) => inRange(y.day)), (y) => key(y.day)), nightsBy = group(nights.filter((w) => inRange(w.day)), (w) => key(w.day));

  const rows = periods(from, to, by).map((p) => {
    const here = actsBy.get(p) ?? [], poolActs = here.filter((y) => y.x.sport === 'swim_pool').map((y) => y.x);
    const ow = owBy.get(p) ?? [], counted = ow.filter((y) => y.counted), ws = nightsBy.get(p) ?? [];
    const [start, end] = edges(p, by);
    const km = (v: Activity[]) => sum(v.map((y) => y.distanceM ?? 0)) / 1000;
    const byType = group(here.filter((y) => y.x.sport !== 'swim_pool' && y.x.sport !== 'swim_open'), (y) => activityType(y.x.sport, y.x.rawSport));
    const night = (pick: (w: WellnessDay) => number | null) => { const v = nums(ws.map(pick)); return { mean: mean(v, MIN_NIGHTS), days: v.length }; };
    const n = pool === null ? null : poolNumbers(lengthsBy.get(p) ?? [], pool);
    const kms = nums(counted.map((y) => y.km)), temps = nums(counted.map((y) => y.waterTempC));
    return { period: p, ...(start < from || end > to || end >= today ? { partial: true } : {}),
      pool: poolActs.length === 0 ? null : { swims: poolActs.length, km: km(poolActs), totalS: sum(poolActs.map((y) => y.timerS)), longestKm: Math.max(...poolActs.map((y) => y.distanceM ?? 0)) / 1000, ...(n && n.lengths > 0 ? n : { lengths: 0 }) },
      openWater: ow.length === 0 ? null : { swims: counted.length, unconfirmed: ow.length - counted.length, km: sum(kms), totalS: sum(counted.map((y) => y.timerS)), longestKm: kms.length ? Math.max(...kms) : null,
        movingPace100S: median(nums(counted.map((y) => y.movingPace100S))), strokeRate: median(nums(counted.map((y) => y.strokeRate))), coldestC: temps.length ? Math.min(...temps) : null },
      otherSports: [...byType].map(([type, v]) => ({ type, sessions: v.length, totalS: sum(v.map((y) => y.x.timerS)) })).sort((m, o) => o.totalS - m.totalS),
      body: ws.length === 0 ? null : { restingHr: night((w) => w.restingHr), hrvMs: night((w) => w.hrvMs), sleepH: night((w) => w.sleepH) },
      n };
  });
  const full = rows.filter((y) => !('partial' in y) && y.n && y.n.lengths >= MIN_LENGTHS);
  const total = poolChange(full[0]?.n ?? undefined, full.length > 1 ? full.at(-1)!.n! : undefined);
  const firstNight = nights.find((w) => w.sleepH !== null || w.hrvMs !== null)?.day ?? null;
  return round({ from, to, by, stored_from: first, basis: stroke === null || pool === null ? null : { stroke, poolLengthM: pool },
    periods: rows.map(({ n, ...y }, i) => { const c = poolChange(rows[i - 1]?.n ?? undefined, n ?? undefined); return { ...y, ...(c ? { poolChange: c } : {}) }; }),
    firstToLast: total && { from: full[0]!.period, to: full.at(-1)!.period, ...total },
    sleep_and_hrv_from: firstNight,
    notes: [HISTORY_NOTES.mix, HISTORY_NOTES.partial, HISTORY_NOTES.few, HISTORY_NOTES.change, HISTORY_NOTES.body, NOTES.openWaterPace,
      ...(firstNight === null || daysBetween(from, firstNight) > 31 ? [HISTORY_NOTES.missingSleep] : [])] });
}

/** A day range for a list tool: from/to when given, else the last <days> days. No limit on the age. */
export function rangeOf(x: { from?: string; to?: string }, today: string, days: number): { from: string; to: string } {
  for (const d of [x.from, x.to]) if (d !== undefined && (!/^\d{4}-\d{2}-\d{2}$/.test(d) || Number.isNaN(Date.parse(`${d}T00:00:00Z`)) || addDays(d, 0) !== d)) throw new Error(`Bad day "${d}": write a real date as YYYY-MM-DD`);
  const to = x.to !== undefined && x.to < today ? x.to : today, from = x.from ?? addDays(to, -(days - 1));
  if (from > to) throw new Error('from must not be after to');
  return { from, to };
}
