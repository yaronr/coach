import { readFileSync } from 'node:fs';
import { Decoder, Stream } from '@garmin/fitsdk';
import { num, watchOfSession, type WatchSummary } from './watch.js';
import { readBeatIntervals } from './rr.js';

export interface OwSample { tS: number; distanceM: number; cadence: number | null; hr: number | null; tempC: number | null }
export interface OwFile { watch: WatchSummary | null; samples: OwSample[]; rrMs: number[] }

const seconds = (v: unknown): number | null => (v instanceof Date ? v.getTime() / 1000 : num(v));

/** The watch summary and the per-second samples of an open-water FIT file, from one decode. Null when the file is missing or unreadable. */
export function readOpenWaterFile(rawPath: string): OwFile | null {
  try {
    const stream = Stream.fromBuffer(readFileSync(rawPath));
    if (!Decoder.isFIT(stream)) return null;
    const m = new Decoder(stream).read().messages as any;
    const records: any[] = m.recordMesgs ?? [];
    const first = records.map((r) => seconds(r.timestamp)).find((t) => t !== null) ?? null;
    const samples: OwSample[] = [];
    for (const r of records) {
      const t = seconds(r.timestamp), d = num(r.distance);
      if (t === null || first === null || d === null) continue;
      samples.push({ tS: t - first, distanceM: d, cadence: num(r.cadence), hr: num(r.heartRate), tempC: num(r.temperature) });
    }
    return { watch: watchOfSession(m.sessionMesgs?.[0]), samples, rrMs: readBeatIntervals(m) };
  } catch { return null; }
}
