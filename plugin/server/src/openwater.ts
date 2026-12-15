import type { AnalyzedStore } from './store/analyzed.js';
import type { RecordsStore } from './store/records.js';
import type { Activity } from './types.js';
import { zoneOf } from './profile.js';
import { addDays, localDay } from './metrics/time.js';
import { BANDS, bandOf, openWaterReview, owRow, type OwRow, type OwSummary } from './metrics/openwater.js';
import { readOpenWaterFile } from './fit/openwater.js';
import { NOTES, round } from './swimreview.js';

export { BANDS, bandOf, owRow };
export type { OwRow, OwSummary };

/** Raise this when the open-water numbers change. The stored summaries of an older version are made again. */
export const OW_SUMMARY_VERSION = 1;

const NO_FILE: OwSummary = { quality: 'no_records', wristTempC: null, minTempC: null, movingPace100S: null, strokeRate: null, stops: null, stopS: null, rateStatus: null };

/** The open-water numbers of one swim. They come from the store, or from one decode of the file that is then stored. A missing or unreadable file is not stored. */
export function owSummaryOf(a: AnalyzedStore, x: Activity): OwSummary {
  const hit = a.owSummary(x.id, OW_SUMMARY_VERSION) as OwSummary | null;
  if (hit) return hit;
  const file = readOpenWaterFile(x.rawPath);
  if (!file) return NO_FILE;
  const ow = openWaterReview(file.samples);
  const s: OwSummary = { quality: ow.quality, wristTempC: ow.water?.tempC ?? file.watch?.waterTempC ?? null, minTempC: ow.water?.minTempC ?? null,
    movingPace100S: ow.movingPace100S, strokeRate: ow.strokeRate, stops: ow.stops?.count ?? null, stopS: ow.stops?.totalS ?? null, rateStatus: ow.thirds?.rateStatus ?? null };
  a.saveOwSummary(x.id, OW_SUMMARY_VERSION, s);
  return s;
}

/** One answer lists at most 120 swims; `offset` gives the next ones. */
const MAX_LIST = 120;

/** Every open-water swim that is not deleted, newest first, with the athlete's facts merged in. */
export function owRows(a: AnalyzedStore, r: RecordsStore): OwRow[] {
  const zone = zoneOf(r), facts = r.swimFacts();
  return a.activities({}).filter((x) => !x.deletedAt && x.sport === 'swim_open').sort((p, q) => q.startUtc.localeCompare(p.startUtc))
    .map((x) => owRow(x, owSummaryOf(a, x), facts.get(x.id) ?? null, zone));
}

/** The open-water swims of the last <weeks> weeks, newest first, with the numbers that compare swims: pace, stroke rate, water temperature, stops. */
export function openWaterHistory(a: AnalyzedStore, r: RecordsStore, now: Date, weeks: number, range?: { from: string; to: string }, offset = 0): object {
  const today = localDay(now.toISOString(), null, zoneOf(r)), from = range?.from ?? addDays(today, -7 * weeks), to = range?.to ?? today;
  const rows = owRows(a, r).filter((x) => x.day >= from && x.day <= to);
  const list = rows.slice(offset, offset + MAX_LIST), next = offset + list.length < rows.length ? offset + list.length : null;
  // A file with almost no strokes and no word from the athlete stays in the list, but not in the totals or the bands.
  const counted = rows.filter((x) => x.counted);
  const kms = counted.map((x) => x.km).filter((v): v is number => v !== null);
  const cold = counted.filter((x) => x.waterTempC !== null).reduce<OwRow | null>((m, x) => (m === null || x.waterTempC! < m.waterTempC! ? x : m), null);
  const summary = { swims: counted.length, unconfirmed: rows.length - counted.length, totalKm: kms.reduce((s, v) => s + v, 0), longestS: counted.reduce((m, x) => Math.max(m, x.timerS), 0) || null,
    longestKm: kms.length ? Math.max(...kms) : null, coldestC: cold?.waterTempC ?? null, coldestDay: cold?.day ?? null, coldestSource: cold?.tempSource ?? null };
  const byTemp = [...BANDS.map((b) => b.band), 'unknown'].flatMap((band) => {
    const g = counted.filter((x) => bandOf(x.waterTempC) === band);
    return g.length === 0 ? [] : [{ band, swims: g.length, totalS: g.reduce((s, x) => s + x.timerS, 0), longestS: Math.max(...g.map((x) => x.timerS)) }];
  });
  const notes = [...(rows.some((x) => x.tempSource === 'watch') ? [NOTES.waterTemp] : []), NOTES.openWaterPace, ...(summary.unconfirmed > 0 ? [NOTES.unconfirmed] : [])];
  // The summary and the bands cover every swim of the range, also when the list has more pages.
  return round({ ...(range ? { from, to } : { weeks }), swims: list, swims_total: rows.length, ...(next !== null ? { next_offset: next } : {}), summary, byTemp, notes });
}
