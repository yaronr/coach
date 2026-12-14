import type { OwSample } from '../fit/openwater.js';
import { RATE_BAND } from './efficiency.js';
import { median } from './swim.js';
import { localDay } from './time.js';
import type { Activity, SwimFact, TempSource } from '../types.js';

/** Coach judgement: an open-water swim is cut into splits of 500 m; a pool-style 100 m split is too noisy on GPS. */
export const OW_SPLIT_M = 500;
/** Coach judgement: a run of at least 20 s without strokes is a stop (sighting and breathing pauses are shorter). */
export const STOP_MIN_S = 20;
/** Coach judgement: two stops with at most 5 s of strokes between them are one stop (a false start). */
export const STOP_MERGE_S = 5;
/** Coach judgement: when fewer than half of the samples have strokes, the file is not a swim and is not judged. */
export const MIN_STROKE_SHARE = 0.5;
/** Coach judgement: the first 10 min of the temperature are air and wrist temperature; the water value comes after. */
export const TEMP_SETTLE_S = 600;
/** Coach judgement: a change of up to 3 s per 100 m between the first and last third holds; GPS pace is noisy. */
export const OW_FADE_BAND_S = 3;
/** Coach judgement: below 1500 m a first and last third are too short to compare. */
export const MIN_THIRDS_M = 1500;
/** Coach judgement: one gap between samples counts at most 10 s when strokes are added up (a gap is a lost signal, not strokes). */
export const MAX_STEP_S = 10;

export interface Split { n: number; distanceM: number; timeS: number; stopS: number; movingPace100S: number | null;
  strokeRate: number | null; strokeM: number | null; avgHr: number | null }
export interface Stop { atS: number; atDistanceM: number; durationS: number }
/** 'watch_off' is set from the athlete's own fact: the watch was not on the athlete. openWaterReview never returns it. */
export type OwQuality = 'ok' | 'no_records' | 'no_strokes' | 'watch_off';
export interface OpenWater {
  quality: OwQuality; splitM: number; splits: Split[];
  stops: { count: number; totalS: number; longestS: number; medianGapS: number | null; list: Stop[] } | null;
  movingS: number | null; movingPace100S: number | null; strokeRate: number | null;
  thirds: null | { firstPace100S: number; lastPace100S: number; fade100S: number; paceStatus: 'holds' | 'fades' | 'faster';
    rateFirst: number | null; rateLast: number | null; rateStatus: 'steady' | 'rises' | 'drops' | 'no_data';
    strokeMFirst: number | null; strokeMLast: number | null; hrFirst: number | null; hrLast: number | null };
  water: null | { tempC: number; minTempC: number };
}

const mean = (v: number[]) => (v.length === 0 ? null : v.reduce((s, x) => s + x, 0) / v.length);
const empty = (quality: OwQuality, splitM: number): OpenWater =>
  ({ quality, splitM, splits: [], stops: null, movingS: null, movingPace100S: null, strokeRate: null, thirds: null, water: null });

/** Runs of at least STOP_MIN_S without strokes, merged when STOP_MERGE_S or less apart. Times are seconds from the first sample. */
function findStops(s: OwSample[]): { start: number; end: number; distanceM: number }[] {
  const runs: { start: number; end: number; distanceM: number }[] = [];
  for (let i = 0; i < s.length; i++) {
    if ((s[i]!.cadence ?? 0) > 0) continue;
    let j = i;
    while (j + 1 < s.length && (s[j + 1]!.cadence ?? 0) <= 0) j++;
    const end = j + 1 < s.length ? s[j + 1]!.tS : s[j]!.tS + (j > 0 ? s[j]!.tS - s[j - 1]!.tS : 1);
    if (end - s[i]!.tS >= STOP_MIN_S) runs.push({ start: s[i]!.tS, end, distanceM: s[i]!.distanceM });
    i = j;
  }
  const out: typeof runs = [];
  for (const r of runs) {
    const last = out[out.length - 1];
    if (last && r.start - last.end <= STOP_MERGE_S) last.end = r.end; else out.push({ ...r });
  }
  return out;
}

export function openWaterReview(samples: OwSample[], splitM = OW_SPLIT_M): OpenWater {
  if (samples.length === 0) return empty('no_records', splitM);
  if (samples.filter((x) => (x.cadence ?? 0) > 0).length / samples.length < MIN_STROKE_SHARE) return empty('no_strokes', splitM);
  // Distance never goes back: a GPS jump back is not swimming backwards.
  let top = 0;
  const s = samples.map((x) => ({ ...x, distanceM: (top = Math.max(top, x.distanceM)) }));
  const total = s[s.length - 1]!.distanceM, endS = s[s.length - 1]!.tS;
  const stops = findStops(s);

  /** Time at which the cumulative distance first reaches d, by interpolation between two samples. */
  const timeAt = (d: number): number => {
    const k = s.findIndex((x) => x.distanceM >= d);
    if (k <= 0) return s[0]!.tS;
    const p = s[k - 1]!, c = s[k]!;
    return c.distanceM === p.distanceM ? c.tS : p.tS + ((d - p.distanceM) / (c.distanceM - p.distanceM)) * (c.tS - p.tS);
  };
  const stopIn = (t0: number, t1: number) => stops.reduce((sum, st) => sum + Math.max(0, Math.min(st.end, t1) - Math.max(st.start, t0)), 0);

  /** The numbers of the swim between two cumulative distances. */
  const segment = (d0: number, d1: number) => {
    const t0 = timeAt(d0), t1 = d1 >= total ? endS : timeAt(d1), distanceM = d1 - d0;
    const idx = s.map((x, i) => i).filter((i) => s[i]!.distanceM > d0 && s[i]!.distanceM <= d1);
    const strokes = idx.reduce((sum, i) => sum + (i === 0 ? 0 : ((s[i]!.cadence ?? 0) / 60) * Math.min(s[i]!.tS - s[i - 1]!.tS, MAX_STEP_S)), 0);
    const timeS = t1 - t0, stopS = stopIn(t0, t1), moving = timeS - stopS;
    return { distanceM, timeS, stopS,
      movingPace100S: moving > 0 && distanceM > 0 ? moving / (distanceM / 100) : null,
      strokeRate: median(idx.map((i) => s[i]!.cadence ?? 0).filter((c) => c > 0)),
      strokeM: strokes > 0 ? distanceM / strokes : null,
      avgHr: mean(idx.map((i) => s[i]!.hr).filter((h): h is number => h !== null)) };
  };

  const full = Math.floor(total / splitM);
  const splits: Split[] = [];
  for (let k = 0; k < full; k++) splits.push({ n: k + 1, ...segment(k * splitM, (k + 1) * splitM) });
  if (total - full * splitM >= splitM / 2) splits.push({ n: full + 1, ...segment(full * splitM, total) });

  const stopS = stops.reduce((sum, st) => sum + (st.end - st.start), 0);
  const gaps = stops.slice(1).map((st, i) => st.start - stops[i]!.end);
  const movingS = endS - stopS;

  let thirds: OpenWater['thirds'] = null;
  if (total >= MIN_THIRDS_M) {
    const a = segment(0, total / 3), b = segment((total * 2) / 3, total);
    if (a.movingPace100S !== null && b.movingPace100S !== null) {
      const fade = b.movingPace100S - a.movingPace100S, dr = a.strokeRate === null || b.strokeRate === null ? null : b.strokeRate - a.strokeRate;
      thirds = { firstPace100S: a.movingPace100S, lastPace100S: b.movingPace100S, fade100S: fade,
        paceStatus: fade > OW_FADE_BAND_S ? 'fades' : fade < -OW_FADE_BAND_S ? 'faster' : 'holds',
        rateFirst: a.strokeRate, rateLast: b.strokeRate,
        rateStatus: dr === null ? 'no_data' : dr > RATE_BAND ? 'rises' : dr < -RATE_BAND ? 'drops' : 'steady',
        strokeMFirst: a.strokeM, strokeMLast: b.strokeM, hrFirst: a.avgHr, hrLast: b.avgHr };
    }
  }

  const temps = s.filter((x) => x.tS >= TEMP_SETTLE_S && x.tempC !== null).map((x) => x.tempC as number);
  const tempC = median(temps);
  return { quality: 'ok', splitM, splits,
    stops: { count: stops.length, totalS: stopS, longestS: stops.reduce((m, st) => Math.max(m, st.end - st.start), 0), medianGapS: median(gaps),
      list: stops.map((st) => ({ atS: st.start, atDistanceM: st.distanceM, durationS: st.end - st.start })) },
    movingS, movingPace100S: total > 0 && movingS > 0 ? movingS / (total / 100) : null,
    strokeRate: median(s.map((x) => x.cadence ?? 0).filter((c) => c > 0)), thirds,
    water: tempC === null ? null : { tempC, minTempC: Math.min(...temps) } };
}

/** Coach judgement: water temperature bands in degrees C. They are display bins, not physiological thresholds. A value exactly on an edge is in the warmer band. */
export const BANDS = [{ band: 'below 16', lo: -Infinity }, { band: '16 to 18', lo: 16 }, { band: '18 to 20', lo: 18 }, { band: 'above 20', lo: 20 }];
export const bandOf = (t: number | null): string => (t === null ? 'unknown' : [...BANDS].reverse().find((b) => t >= b.lo)!.band);

/** The numbers of one open-water file that the history needs. This is what the store keeps. */
export interface OwSummary { quality: OwQuality; wristTempC: number | null; minTempC: number | null; movingPace100S: number | null; strokeRate: number | null;
  stops: number | null; stopS: number | null; rateStatus: string | null }
export type OwWatch = 'worn' | 'not_worn' | 'unconfirmed';
export type OwTempSource = TempSource | 'watch';
export interface OwRow { id: string; day: string; km: number | null; timerS: number; movingPace100S: number | null; strokeRate: number | null;
  stops: number | null; stopS: number | null; quality: OwQuality; watch: OwWatch; counted: boolean; waterTempC: number | null; tempSource: OwTempSource | null }

/** Was the watch on the athlete? The athlete's word wins. With no word, a file with strokes is worn and any other file is unconfirmed. */
export const owWatch = (fact: SwimFact | null, quality: OwQuality): OwWatch =>
  fact?.watchWorn === true ? 'worn' : fact?.watchWorn === false ? 'not_worn' : quality === 'ok' ? 'worn' : 'unconfirmed';

/** The water temperature of a swim: the athlete's value wins. The wrist value counts only when the watch was on the athlete (or the file has no records and nobody said otherwise). */
export function owTemp(watch: OwWatch, quality: OwQuality, wristC: number | null, fact: SwimFact | null): { tempC: number | null; source: OwTempSource | null } {
  if (fact?.waterTempC != null) return { tempC: fact.waterTempC, source: fact.tempSource ?? 'reported' };
  if (wristC !== null && (watch === 'worn' || (quality === 'no_records' && watch === 'unconfirmed'))) return { tempC: wristC, source: 'watch' };
  return { tempC: null, source: null };
}

/** One row of the open-water history. A swim with the watch off the athlete has no stroke numbers: they describe the boat. */
export function owRow(x: Activity, s: OwSummary, fact: SwimFact | null, zone: string): OwRow {
  const watch = owWatch(fact, s.quality), off = watch === 'not_worn', t = owTemp(watch, s.quality, s.wristTempC, fact);
  return { id: x.id, day: localDay(x.startUtc, x.utcOffsetMin, zone), km: x.distanceM === null ? null : x.distanceM / 1000, timerS: x.timerS,
    movingPace100S: off ? null : s.movingPace100S, strokeRate: off ? null : s.strokeRate, stops: off ? null : s.stops, stopS: off ? null : s.stopS,
    quality: off ? 'watch_off' : s.quality, watch,
    // Only a file with almost no strokes and no word from the athlete is left out of the totals.
    counted: !(s.quality === 'no_strokes' && watch === 'unconfirmed'), waterTempC: t.tempC, tempSource: t.source };
}
