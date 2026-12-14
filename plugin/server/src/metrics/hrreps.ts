import type { HrTrack } from '../fit/hrtrack.js';
import type { Rep } from './reps.js';

/** Heart rate of one rep. peak, endRest and dropInRest are absent when the rest is short or the seconds have no heart rate. */
export interface RepHr { avg: number | null; max: number | null; peak?: number; endRest?: number; dropInRest?: number }
export interface SetHr { firstAvg: number; lastAvg: number; change: number; maxRep: { n: number; max: number }; repsWithHr: number }

/** Coach judgement: the wrist sensor lags several seconds, so a recovery needs a rest of at least 30 s. */
export const MIN_RECOVERY_REST_S = 30;
/** Coach judgement: the peak is the highest value in the last 10 s of the rep and the first 10 s of the rest, because the sensor lags. */
const PEAK_WINDOW_S = 10;
/** Coach judgement: a rep average or maximum needs heart rate in at least half of its seconds. */
const MIN_HR_SHARE = 0.5;
/** Coach judgement: a set summary needs 4 reps with heart rate, as the main set needs 4 reps for thirds to mean something. */
const MIN_SET_HR_REPS = 4;

const mean = (v: number[]) => v.reduce((s, x) => s + x, 0) / v.length;
const seconds = (hr: (number | null)[], lo: number, hi: number) => hr.slice(Math.max(0, lo), Math.max(0, hi)).filter((x): x is number => x !== null);

/** Heart rate of every rep, in the order of the reps. Null when the lengths of the file do not match the reps: then no number is safe. */
export function hrOfReps(track: HrTrack, reps: Rep[]): RepHr[] | null {
  const runs: HrTrack['lengths'][] = [];
  let open = false;
  for (const l of track.lengths) {
    if (!l.active) { open = false; continue; }
    if (!open) runs.push([]);
    runs[runs.length - 1]!.push(l);
    open = true;
  }
  if (runs.length !== reps.length || runs.some((run, i) => run.length !== reps[i]!.lengths)) return null;
  return runs.map((run, i) => {
    const lo = Math.round(run[0]!.startS), hi = Math.round(run[run.length - 1]!.endS);
    const v = seconds(track.hr, lo, hi), enough = hi > lo && v.length / (hi - lo) >= MIN_HR_SHARE;
    const out: RepHr = { avg: enough ? mean(v) : null, max: enough ? Math.max(...v) : null };
    const next = runs[i + 1];
    if (!next || next[0]!.startS - run[run.length - 1]!.endS < MIN_RECOVERY_REST_S) return out;
    const restEnd = Math.round(next[0]!.startS);
    const peaks = seconds(track.hr, hi - PEAK_WINDOW_S, hi).concat(seconds(track.hr, hi, Math.min(hi + PEAK_WINDOW_S, restEnd)));
    const endRest = track.hr[restEnd - 1];
    if (peaks.length === 0 || endRest === null || endRest === undefined) return out;
    const peak = Math.max(...peaks);
    return { ...out, peak, endRest, dropInRest: peak - endRest };
  });
}

/** First third against last third of the set, by the average heart rate of the reps. Null with fewer than 4 reps with heart rate. */
export function setHr(reps: Rep[]): SetHr | null {
  const withHr = reps.filter((r) => r.hr?.avg != null);
  if (withHr.length < MIN_SET_HR_REPS) return null;
  const k = Math.max(1, Math.floor(reps.length / 3));
  const avg = (rs: Rep[]) => { const v = rs.flatMap((r) => (r.hr?.avg != null ? [r.hr.avg] : [])); return v.length ? mean(v) : null; };
  const firstAvg = avg(reps.slice(0, k)), lastAvg = avg(reps.slice(-k));
  if (firstAvg === null || lastAvg === null) return null;
  const top = withHr.reduce((m, r) => (r.hr!.max! > m.hr!.max! ? r : m));
  return { firstAvg, lastAvg, change: lastAvg - firstAvg, maxRep: { n: top.n, max: top.hr!.max! }, repsWithHr: withHr.length };
}
