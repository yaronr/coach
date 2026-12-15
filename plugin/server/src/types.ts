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

/** One line of a health report, as printed. */
export interface HealthResult { label: string; key: string; value: number | null; text: string | null; comparator: '<' | '>' | null;
  unit: string | null; refLow: number | null; refHigh: number | null; flag: string | null }
/** One row of the step table of an exercise test. atS counts from the start of the phase. */
export interface HealthStage { phase: 'rest' | 'exercise' | 'recovery'; atS: number | null; hr: number | null; sbp: number | null; dbp: number | null;
  speedKmh: number | null; gradePct: number | null; watts: number | null; mets: number | null; lactate: number | null; vo2: number | null }
/** A sentence of the doctor in the report. The status changes only on what a doctor told the athlete. */
export interface HealthFinding { id: number; text: string; area: 'heart' | 'breathing' | 'fainting' | 'other'; status: 'open' | 'discussed' | 'cleared'; doctorSaid: string | null; statusDay: string | null }
export type ReportKind = 'bloodwork' | 'exercise_test' | 'medical_exam' | 'other';
export interface HealthReportData { kind: ReportKind; day: string; place: string | null; mode: string | null; method: string | null; conditions: string | null;
  conclusion: string | null; results: HealthResult[]; stages: HealthStage[]; findings: HealthFinding[];
  /** True after the first yes of the athlete, also when a correction makes the report a draft again. */
  everConfirmed?: boolean }
/** A draft is not checked by the athlete yet: it is in no trend and no insight. */
export interface HealthReport extends HealthReportData { id: number; status: 'draft' | 'confirmed'; createdAt: string }

export interface PlannedItem { reps: number; distanceM: number; stroke: string; effort: 'easy' | 'steady' | 'threshold' | 'hard' | 'max' | 'drill'; targetPace100S: number | null; sendoffS: number | null; restS: number | null; focus: string | null }
export interface PlannedPart { name: 'warm_up' | 'prepare' | 'main' | 'skill' | 'cool_down'; rounds: number; roundRestS?: number | null; items: PlannedItem[] }
/** A session that the coach wrote for a day. activityId links it to the swim that was done. */
export interface PlannedSession { id: number; day: string; title: string; goalId: number | null; purpose: string; whyNow: string; poolLengthM: number | null; openWater: boolean; parts: PlannedPart[]; easier: string; harder: string; stopRule: string;
  distanceM: number; timeS: number; hardM: number; activityId: string | null; createdAt: string }

/** What the athlete ate and drank around one session, in their own words. carbsDuringG is the total of the session. */
export interface Fueling { activityId: string; before: string | null; during: string | null; after: string | null; carbsDuringG: number | null; gut: 'good' | 'some_trouble' | 'bad' | null; note: string | null }

/** What one professional of the team wrote for the others. */
export interface Insight { id: number; role: string; kind: 'insight' | 'advice' | 'question_for_athlete' | 'question_for_doctor'; day: string; topic: string; text: string;
  basis: string; confidence: 'measured' | 'likely' | 'guess'; reportIds: number[]; forRoles: string[]; closedAt: string | null; closedReason: string | null; createdAt: string }

export const CALC_VERSION = 1;
