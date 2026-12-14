import type { Length } from '../types.js';
import { median } from './swim.js';

/** Coach judgement: a change of up to 1 stroke per length between first and last third is steady. */
export const STROKE_BAND = 1;
/** Coach judgement: a change of up to 1.5 strokes per minute between first and last third is steady. */
export const RATE_BAND = 1.5;
/** Coach judgement: a drift needs at least 3 reps; two reps are too few to compare thirds. */
export const MIN_DRIFT_REPS = 3;

export interface RepEfficiency { swolf: number | null; strokeRate: number | null; strokeM: number | null }
export type StrokeDrift = 'steady' | 'more_strokes' | 'fewer_strokes' | 'no_data';
export type RateDrift = 'steady' | 'drops' | 'rises' | 'no_data';
export interface SetEfficiency { splFirst: number | null; splLast: number | null; rateFirst: number | null; rateLast: number | null;
  strokeDrift: StrokeDrift; rateDrift: RateDrift }

/** Efficiency of the active lengths of one rep. Strokes are counted on the watch arm only. */
export function repEfficiency(ls: Length[], poolM: number): RepEfficiency {
  const counted = ls.filter((l) => l.strokes !== null);
  const strokes = median(counted.map((l) => l.strokes as number));
  return {
    swolf: median(counted.map((l) => l.timerS + (l.strokes as number))),
    strokeRate: median(ls.filter((l) => l.cadence !== null).map((l) => l.cadence as number)),
    strokeM: strokes === null || strokes <= 0 ? null : poolM / strokes,
  };
}

const diff = (a: number | null, b: number | null) => (a === null || b === null ? null : b - a);

export function strokeDrift(splFirst: number | null, splLast: number | null, reps: number): StrokeDrift {
  const d = diff(splFirst, splLast);
  return d === null || reps < MIN_DRIFT_REPS ? 'no_data' : d > STROKE_BAND ? 'more_strokes' : d < -STROKE_BAND ? 'fewer_strokes' : 'steady';
}

export function rateDrift(rateFirst: number | null, rateLast: number | null, reps: number): RateDrift {
  const d = diff(rateFirst, rateLast);
  return d === null || reps < MIN_DRIFT_REPS ? 'no_data' : d > RATE_BAND ? 'rises' : d < -RATE_BAND ? 'drops' : 'steady';
}

export function setEfficiency(first: { strokeRate: number | null }[], last: { strokeRate: number | null }[],
  splFirst: number | null, splLast: number | null, reps: number): SetEfficiency {
  const rate = (rs: { strokeRate: number | null }[]) => median(rs.filter((r) => r.strokeRate !== null).map((r) => r.strokeRate as number));
  const rateFirst = rate(first), rateLast = rate(last);
  return { splFirst, splLast, rateFirst, rateLast, strokeDrift: strokeDrift(splFirst, splLast, reps), rateDrift: rateDrift(rateFirst, rateLast, reps) };
}
