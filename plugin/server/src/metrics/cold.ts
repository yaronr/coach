import { BANDS, bandOf, type OwRow, type OwTempSource } from './openwater.js';
import { addDays, daysBetween, weekStart } from './time.js';

/** Coach judgement: the windows of the record in days. A window of 30 days holds today and the 29 days before. */
export const COLD_WINDOWS = [30, 90, 365];
/** Coach judgement: the weekly chart shows the last 26 weeks (half a year). */
export const COLD_WEEKS = 26;
/** Coach judgement: the coach asks about at most 8 swims at a time. */
export const MAX_ASK = 8;
/** Coach judgement: a swim under 30 min with an unknown temperature is too short to ask about. */
export const ASK_MIN_S = 1800;
/** Coach judgement: the coach asks about a swim of more than a year ago only when it is 4 hours or longer (a key swim). */
export const ASK_OLD_MIN_S = 4 * 3600;
const ASK_RECENT_DAYS = 365;

const NAMES = [...BANDS.map((b) => b.band), 'unknown'];
const SOURCES: (OwTempSource | 'unknown')[] = ['thermometer', 'official', 'reported', 'watch', 'unknown'];

/** The longest swim of a group. The newest swim wins a tie, so the rows must be newest first. */
const longest = (g: OwRow[]): OwRow | null => g.reduce<OwRow | null>((m, x) => (m === null || x.timerS > m.timerS ? x : m), null);

/**
 * A record of the logged swims by water temperature: counts, time, recency, longest swim. It has no score and no status.
 * Rows are newest first. Only counted rows are in the numbers.
 */
export function coldRecord(rows: OwRow[], today: string, targetC: number | null) {
  const swum = rows.filter((x) => x.counted), since = (x: OwRow) => Math.max(0, daysBetween(x.day, today));
  const inWindow = (g: OwRow[], days: number | 'all') => (days === 'all' ? g : g.filter((x) => since(x) < days));
  const windows = [...COLD_WINDOWS, 'all' as const].map((days) => {
    const w = inWindow(swum, days);
    return { days, bands: NAMES.flatMap((band) => {
      const g = w.filter((x) => bandOf(x.waterTempC) === band);
      return g.length === 0 ? [] : [{ band, swims: g.length, totalS: g.reduce((s, x) => s + x.timerS, 0), longestS: longest(g)!.timerS }];
    }) };
  });
  const bands = NAMES.flatMap((band) => {
    const g = swum.filter((x) => bandOf(x.waterTempC) === band);
    if (g.length === 0) return [];
    const last = g[0]!, top = longest(g)!;
    return [{ band, swims: g.length, lastDay: last.day, daysSince: since(last), longestS: top.timerS, longestDay: top.day, longestSource: top.tempSource }];
  });
  const cold = targetC === null ? null : swum.filter((x) => x.waterTempC !== null && x.waterTempC <= targetC);
  const target = cold === null ? null : (() => {
    const last = cold[0] ?? null, top = longest(cold);
    return { atOrBelowC: targetC, swims30: inWindow(cold, 30).length, swims90: inWindow(cold, 90).length, swims365: inWindow(cold, 365).length,
      totalS365: inWindow(cold, 365).reduce((s, x) => s + x.timerS, 0), longestS: top?.timerS ?? null, longestDay: top?.day ?? null, longestSource: top?.tempSource ?? null,
      lastDay: last?.day ?? null, daysSince: last ? since(last) : null };
  })();
  const thisWeek = weekStart(today);
  const weeks = Array.from({ length: COLD_WEEKS }, (_, k) => addDays(thisWeek, -7 * (COLD_WEEKS - 1 - k))).map((start) => {
    const inWeek = swum.filter((x) => weekStart(x.day) === start);
    return { start, hours: Object.fromEntries(NAMES.map((band) => [band, inWeek.filter((x) => bandOf(x.waterTempC) === band).reduce((s, x) => s + x.timerS / 3600, 0)])) };
  });
  const sources = Object.fromEntries(SOURCES.map((k) => [k, swum.filter((x) => (x.tempSource ?? 'unknown') === k).length])) as Record<string, number>;
  // Swims of the last year come first, longest first. An older swim is asked about only when it is long and the watch is unconfirmed.
  const ask = rows.flatMap((x) => {
    const recent = since(x) < ASK_RECENT_DAYS;
    const unconfirmed = !x.counted || (x.quality === 'no_records' && x.watch === 'unconfirmed' && x.timerS >= ASK_MIN_S);
    const why = unconfirmed && (recent || x.timerS >= ASK_OLD_MIN_S) ? 'watch_unconfirmed' as const
      : !unconfirmed && recent && x.waterTempC === null && x.timerS >= ASK_MIN_S ? 'temperature_unknown' as const : null;
    return why ? [{ id: x.id, day: x.day, km: x.km, timerS: x.timerS, why, recent }] : [];
  }).sort((p, q) => Number(q.recent) - Number(p.recent) || q.timerS - p.timerS).slice(0, MAX_ASK).map(({ recent: _r, ...x }) => x);
  return { today, windows, bands, target, weeks, sources, ask };
}
