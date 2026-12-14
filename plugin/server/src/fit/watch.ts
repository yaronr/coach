import { readFileSync } from 'node:fs';
import { Decoder, Stream } from '@garmin/fitsdk';

export interface WatchSummary { aerobicEffect: number | null; anaerobicEffect: number | null; waterTempC: number | null }

export const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null);

/** Training effect and water temperature from the session message of a decoded FIT file. Null when it has none of them. */
export function watchOfSession(s: any): WatchSummary | null {
  if (!s) return null;
  const w = { aerobicEffect: num(s.totalTrainingEffect), anaerobicEffect: num(s.totalAnaerobicTrainingEffect), waterTempC: num(s.avgTemperature) };
  return w.aerobicEffect === null && w.anaerobicEffect === null && w.waterTempC === null ? null : w;
}

/** Training effect and water temperature from the raw FIT file of an activity. Null when the file is missing or unreadable. */
export function readWatch(rawPath: string): WatchSummary | null {
  try {
    const stream = Stream.fromBuffer(readFileSync(rawPath));
    if (!Decoder.isFIT(stream)) return null;
    return watchOfSession((new Decoder(stream).read().messages as any).sessionMesgs?.[0]);
  } catch { return null; }
}
