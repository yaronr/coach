import { readFileSync } from 'node:fs';
import { Decoder, Stream } from '@garmin/fitsdk';
import { num } from './watch.js';
import { readBeatIntervals } from './rr.js';

/** Heart rate for each second after the session start, and the length messages on the same clock. */
export interface HrTrack { hr: (number | null)[]; lengths: { startS: number; endS: number; active: boolean }[] }
export interface HrFile { track: HrTrack | null; rrMs: number[] }

/** A swim is under a day: a time stamp further out is a broken file. */
const MAX_SECONDS = 86400;
const ms = (v: unknown): number | null => (v instanceof Date ? v.getTime() : null);

export function trackOf(m: any): HrTrack | null {
  const start = ms(m?.sessionMesgs?.[0]?.startTime);
  if (start === null) return null;
  const hr: (number | null)[] = [];
  let any = false;
  for (const r of m.recordMesgs ?? []) {
    const t = ms(r.timestamp), h = num(r.heartRate);
    if (t === null || h === null) continue;
    const i = Math.round((t - start) / 1000);
    if (i < 0 || i > MAX_SECONDS) continue;
    while (hr.length <= i) hr.push(null);
    hr[i] = h;
    any = true;
  }
  if (!any) return null;
  const lengths: HrTrack['lengths'] = [];
  for (const l of m.lengthMesgs ?? []) {
    const t = ms(l.startTime), e = num(l.totalElapsedTime);
    if (t === null || e === null) { lengths.length = 0; break; }
    const startS = (t - start) / 1000;
    lengths.push({ startS, endS: startS + e, active: l.lengthType === 'active' });
  }
  return { hr, lengths };
}

/** The heart rate track and the beat intervals of the raw FIT file, from one decode. Null when the file is missing or unreadable. */
export function readHrFile(rawPath: string): HrFile | null {
  try {
    const stream = Stream.fromBuffer(readFileSync(rawPath));
    if (!Decoder.isFIT(stream)) return null;
    const m = new Decoder(stream).read().messages as any;
    return { track: trackOf(m), rrMs: readBeatIntervals(m) };
  } catch { return null; }
}

/** Heart rate for each second of a pool swim. Null when the file is missing or unreadable, or has no records with heart rate. */
export const readHrTrack = (rawPath: string): HrTrack | null => readHrFile(rawPath)?.track ?? null;
