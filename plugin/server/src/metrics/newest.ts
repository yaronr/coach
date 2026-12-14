import type { Activity, WellnessDay } from '../types.js';
import { localDay } from './time.js';

/** Newest local day with any data: a live activity, or a wellness row with at least one value. */
export function newestDataDay(acts: Activity[], wellness: WellnessDay[], zone: string): string | null {
  let newest: string | null = null;
  for (const x of acts) { const d = localDay(x.startUtc, x.utcOffsetMin, zone); if (newest === null || d > newest) newest = d; }
  for (const w of wellness) {
    if (w.restingHr === null && w.hrvMs === null && w.sleepH === null && w.bodyBattery === null) continue;
    if (newest === null || w.day > newest) newest = w.day;
  }
  return newest;
}
