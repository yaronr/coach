import { Encoder, Profile } from '@garmin/fitsdk';

const M = Profile.MesgNum;
const FIT_EPOCH_OFFSET_S = 631065600;
const secs = (d: Date) => d.getTime() / 1000;
const buf = (e: Encoder) => Buffer.from(e.close());
// The SDK types for onMesg are stricter than its runtime; a thin wrapper keeps fixtures readable.
const send = (e: Encoder, n: number, m: Record<string, unknown>) => (e as any).onMesg(n, m);

/** startS and elapsedS (seconds after the session start) write startTime and totalElapsedTime of the length message. */
interface SwimLength { timerS: number; strokes: number; stroke: string; active?: boolean; startS?: number; elapsedS?: number }
interface SwimOpts { start: Date; utcOffsetMin: number; poolLengthM?: number; lengths?: SwimLength[];
  hrZoneS?: number[]; hr?: boolean; serial?: number; durationS?: number; sport?: string; subSport?: string;
  trainingEffect?: number; anaerobicEffect?: number; temperatureC?: number;
  /** Per-second RECORD messages (an empty list writes none). Absent: the five default records. */
  samples?: { distanceM: number; cadence?: number; hr?: number; tempC?: number }[];
  /** HRV messages (beat intervals) in seconds, one message for each inner list. */
  rr?: number[][];
  /** Per-second RECORD messages with heart rate only (index = second after start; null = no heart rate). Used when samples is absent. */
  hrPerSecond?: (number | null)[] }

function activityFit(o: SwimOpts, sport: string, subSport: string): Buffer {
  const e = new Encoder();
  const dur = o.durationS ?? 1800;
  const end = new Date(o.start.getTime() + dur * 1000);
  send(e, M.FILE_ID, { type: 'activity', manufacturer: 'garmin', product: 1, serialNumber: o.serial ?? 1, timeCreated: o.start });
  send(e, M.DEVICE_INFO, { deviceIndex: 'creator', manufacturer: 'garmin', serialNumber: o.serial ?? 1 });
  send(e, M.ACTIVITY, { timestamp: end, localTimestamp: secs(end) + o.utcOffsetMin * 60 - FIT_EPOCH_OFFSET_S, type: 'manual' });
  send(e, M.SESSION, { timestamp: end, startTime: o.start, sport, subSport, totalTimerTime: dur, totalElapsedTime: dur,
    totalDistance: (o.lengths?.length ?? 0) * (o.poolLengthM ?? 0) || 1000, ...(o.poolLengthM ? { poolLength: o.poolLengthM } : {}),
    ...(o.trainingEffect !== undefined ? { totalTrainingEffect: o.trainingEffect } : {}),
    ...(o.anaerobicEffect !== undefined ? { totalAnaerobicTrainingEffect: o.anaerobicEffect } : {}),
    ...(o.temperatureC !== undefined ? { avgTemperature: o.temperatureC } : {}) });
  for (const [i, l] of (o.lengths ?? []).entries()) {
    send(e, M.LENGTH, { timestamp: new Date(o.start.getTime() + (i + 1) * 30000), lengthType: l.active === false ? 'idle' : 'active',
      totalStrokes: l.strokes, swimStroke: l.stroke, totalTimerTime: l.timerS,
      ...(l.startS !== undefined ? { startTime: new Date(o.start.getTime() + l.startS * 1000) } : {}), ...(l.elapsedS !== undefined ? { totalElapsedTime: l.elapsedS } : {}) });
  }
  if (o.hrZoneS) send(e, M.TIME_IN_ZONE, { timestamp: end, referenceMesg: 'session', timeInHrZone: o.hrZoneS });
  for (const [i, x] of (o.samples ?? []).entries()) {
    send(e, M.RECORD, { timestamp: new Date(o.start.getTime() + i * 1000), distance: x.distanceM,
      ...(x.cadence !== undefined ? { cadence: x.cadence } : {}), ...(x.hr !== undefined ? { heartRate: x.hr } : {}),
      ...(x.tempC !== undefined ? { temperature: x.tempC } : {}) });
  }
  for (const t of o.rr ?? []) send(e, M.HRV, { time: t });
  for (const [i, h] of (o.hrPerSecond ?? []).entries()) if (h !== null) send(e, M.RECORD, { timestamp: new Date(o.start.getTime() + i * 1000), heartRate: h });
  if (!o.samples && !o.hrPerSecond) for (let i = 0; i < 5; i++) {
    send(e, M.RECORD, { timestamp: new Date(o.start.getTime() + i * 60000), ...(o.hr === false ? {} : { heartRate: 130 }) });
  }
  return buf(e);
}

export const poolSwimFit = (o: SwimOpts) => activityFit(o, 'swimming', 'lapSwimming');
export const openSwimFit = (o: SwimOpts) => activityFit(o, 'swimming', 'openWater');
export const runFit = (o: SwimOpts) => activityFit(o, 'running', 'generic');

export function monitoringFit(o: { day: Date; restingHr: number }): Buffer {
  const e = new Encoder();
  send(e, M.FILE_ID, { type: 'monitoringB', manufacturer: 'garmin', serialNumber: 1, timeCreated: o.day });
  send(e, M.MONITORING_HR_DATA, { timestamp: o.day, restingHeartRate: o.restingHr });
  return buf(e);
}

export function sleepFit(o: { levels: { at: Date; level: 'awake' | 'light' | 'deep' | 'rem' }[] }): Buffer {
  const e = new Encoder();
  send(e, M.FILE_ID, { type: 49, manufacturer: 'garmin', serialNumber: 1, timeCreated: o.levels[0].at });
  for (const l of o.levels) send(e, M.SLEEP_LEVEL, { timestamp: l.at, sleepLevel: l.level });
  return buf(e);
}

export function hrvFit(o: { at: Date; lastNightAverage: number }): Buffer {
  const e = new Encoder();
  send(e, M.FILE_ID, { type: 68, manufacturer: 'garmin', serialNumber: 1, timeCreated: o.at });
  send(e, M.HRV_STATUS_SUMMARY, { timestamp: o.at, lastNightAverage: o.lastNightAverage });
  return buf(e);
}

export function settingsFit(): Buffer {
  const e = new Encoder();
  send(e, M.FILE_ID, { type: 'settings', manufacturer: 'garmin', serialNumber: 1, timeCreated: new Date('2027-01-01T00:00:00Z') });
  return buf(e);
}

export const junkFile = (): Buffer => Buffer.from('this is not a fit file\n');
