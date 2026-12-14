export type Sport = 'swim_pool' | 'swim_open' | 'run' | 'ride' | 'strength' | 'other';
export type Source = 'garmin_export' | 'garmin_api';
export interface Activity { id: string; source: Source; startUtc: string; utcOffsetMin: number | null;
  sport: Sport; rawSport: string; deviceKey: string; timerS: number; elapsedS: number;
  distanceM: number | null; poolLengthM: number | null; avgHr: number | null;
  hrCoverage: number; load: number | null; rawPath: string; calcVersion: number; deletedAt: string | null }
export interface Length { activityId: string; idx: number; timerS: number; strokes: number | null;
  stroke: string | null; cadence: number | null; active: boolean }
export interface WellnessDay { day: string; restingHr: number | null; hrvMs: number | null;
  sleepH: number | null; bodyBattery: number | null;
  /** Daily activity from Garmin's daily summary. intensityMin = moderate + 2 x vigorous minutes (Garmin's own count). */
  steps: number | null; intensityMin: number | null; stressAvg: number | null }
export interface Note { id: number; kind: 'profile' | 'health' | 'life' | 'correction'; day: string; text: string; createdAt: string }

/** What the athlete says they swam: the plan (when there was one) and the set as done. */
export interface SessionAccount { activityId: string; prescribed: boolean; plan: string; done: string; felt: string; createdAt: string }

export interface Goal { id: number; title: string; day: string | null; details: string; sendoffs: { reps: number; sendoffS: number }[]; createdAt: string }

/** A critical swim speed test: the athlete's 400 m and 200 m times in seconds. */
export interface CssTest { id: number; day: string; t400S: number; t200S: number; createdAt: string }

/** Where a water temperature comes from. The watch value is not stored here: it is read from the file. */
export type TempSource = 'thermometer' | 'official' | 'reported';
/** What the athlete says about one open-water swim: was the watch on the wrist, and the water temperature. */
export interface SwimFact { activityId: string; watchWorn: boolean | null; waterTempC: number | null; tempSource: TempSource | null; createdAt: string }

export const CALC_VERSION = 1;
