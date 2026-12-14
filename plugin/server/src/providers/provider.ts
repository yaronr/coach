import type { Source, WellnessDay } from '../types.js';

/** Garmin Connect's own summary of the sets of a strength session. volumeKg is null for body weight. */
export interface ExerciseSummary { category: string; subCategory: string | null; sets: number; reps: number; volumeKg: number | null }
export interface RemoteActivity { remoteId: string; startUtc: string; sport: string; exerciseSummary?: ExerciseSummary[] }

export interface Provider {
  name: Source;
  list(fromDay: string, toDay: string): Promise<RemoteActivity[]>;
  fit(remoteId: string): Promise<Buffer>;
  wellness?(day: string): Promise<Partial<WellnessDay>>;
  /** Steps, intensity minutes and stress of at most 28 days in one request. Only these fields, so stored values stay. */
  daySummaries?(fromDay: string, toDay: string): Promise<{ day: string; steps: number | null; intensityMin: number | null; stressAvg: number | null }[]>;
}

/** A provider throws this for an HTTP answer. Status 401 and 403 mean the key is rejected. */
export class ProviderHttpError extends Error {
  /** For status 429: the seconds Garmin asks the caller to wait. */
  retryAfterS: number | null = null;
  constructor(public status: number, message = `HTTP ${status}`) { super(message); }
}
