import type { AnalyzedStore } from './store/analyzed.js';
import type { RecordsStore } from './store/records.js';
import { zoneOf } from './profile.js';
import { localDay } from './metrics/time.js';
import { coldRecord } from './metrics/cold.js';
import { owRows } from './openwater.js';
import { NOTES, round } from './swimreview.js';

/** Fixed words of the cold exposure record. The record is descriptive: no score, no status, no advice on time or temperature. */
export const COLD_NOTES = {
  record: 'This is a record of logged swims. It is not a measure of acclimation. No validated acclimation score exists.',
  evidence: 'Evidence: the first gasp and fast breathing in cold water become smaller after about 4 or more short cold immersions (Barwood 2024). One small study found this partly kept after 7 to 14 months (Tipton 2000). No data shows how fast the tolerance for long cold swims is lost.',
  comfort: 'Less shivering and less discomfort can hide real cooling. A swim that feels easier is not a safer swim.',
  limits: 'The coach does not say that the athlete is ready or safe, and does not prescribe time or temperature.',
};

/** The cold exposure record of all open-water swims. A given temperature is saved as the target for the next calls and the dashboard. */
export function coldExposure(a: AnalyzedStore, r: RecordsStore, now: Date, atOrBelowC?: number): object {
  if (atOrBelowC !== undefined) r.setSetting('cold_target_c', String(atOrBelowC));
  const stored = r.setting('cold_target_c'), target = atOrBelowC ?? (stored === null || Number.isNaN(Number(stored)) ? null : Number(stored));
  const rec = coldRecord(owRows(a, r), localDay(now.toISOString(), null, zoneOf(r)), target);
  return round({ ...rec, notes: [COLD_NOTES.record, COLD_NOTES.evidence, COLD_NOTES.comfort, COLD_NOTES.limits, ...(rec.sources['watch']! > 0 ? [NOTES.waterTemp] : [])] });
}
