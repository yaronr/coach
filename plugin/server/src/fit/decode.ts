import { createHash } from 'node:crypto';
import { Decoder, Stream } from '@garmin/fitsdk';
import type { Activity, Length, Sport, WellnessDay } from '../types.js';
import { CALC_VERSION } from '../types.js';

export type Decoded =
  | { kind: 'activity'; activity: Omit<Activity, 'source' | 'rawPath' | 'deletedAt'>; lengths: Length[] }
  | { kind: 'wellness'; days: WellnessDay[] }
  | { kind: 'skipped'; reason: 'not_fit' | 'no_session' | 'other_file_type' };

const FIT_EPOCH_OFFSET_S = 631065600;
const ZONE_WEIGHTS = [0, 1, 2, 3, 4, 5, 5];

/** Local calendar day (YYYY-MM-DD) of an instant in an IANA zone. */
export function localDay(at: Date, zone: string): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone: zone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(at);
}

function sportOf(sport: unknown, sub: unknown): Sport {
  if (sport === 'swimming' && sub === 'lapSwimming') return 'swim_pool';
  if (sport === 'swimming' && sub === 'openWater') return 'swim_open';
  if (sport === 'training' && sub === 'strengthTraining') return 'strength';
  if (sport === 'running') return 'run';
  if (sport === 'cycling') return 'ride';
  return 'other';
}

const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null);

export function decodeFit(buf: Buffer, zone: string): Decoded {
  const stream = Stream.fromBuffer(buf);
  if (!Decoder.isFIT(stream)) return { kind: 'skipped', reason: 'not_fit' };
  const { messages: m } = new Decoder(stream).read();
  const type = m.fileIdMesgs?.[0]?.type;
  if (type === 'activity') return decodeActivity(m, zone);
  if (type === 'monitoringB' || type === 49 || type === 68) return decodeWellness(m, zone);
  return { kind: 'skipped', reason: 'other_file_type' };
}

function decodeActivity(m: any, zone: string): Decoded {
  const s = m.sessionMesgs?.[0];
  if (!s) return { kind: 'skipped', reason: 'no_session' };
  const start: Date = s.startTime ?? s.timestamp;
  const startUtc = new Date(Math.floor(start.getTime() / 1000) * 1000).toISOString().replace('.000Z', 'Z');
  const creator = (m.deviceInfoMesgs ?? []).find((d: any) => d.deviceIndex === 'creator');
  const deviceKey = creator ? `${creator.manufacturer}:${creator.serialNumber}` : 'unknown';
  const sport = sportOf(s.sport, s.subSport);
  const id = createHash('sha256').update(`${startUtc}|${deviceKey}|${sport}`).digest('hex').slice(0, 16);
  const act = m.activityMesgs?.[0];
  let utcOffsetMin: number | null = null;
  if (act && typeof act.localTimestamp === 'number' && act.timestamp instanceof Date) {
    const sec = act.localTimestamp + FIT_EPOCH_OFFSET_S - act.timestamp.getTime() / 1000;
    utcOffsetMin = Math.round(sec / 60 / 15) * 15;
  }
  const records: any[] = m.recordMesgs ?? [];
  const hrCoverage = records.length ? records.filter((r) => typeof r.heartRate === 'number').length / records.length : 0;
  const tiz = (m.timeInZoneMesgs ?? []).find((t: any) => t.referenceMesg === 'session');
  let load: number | null = null;
  // Edwards-style zone load from Garmin zones; the 0.8 limit is coach judgement.
  if (tiz && Array.isArray(tiz.timeInHrZone) && hrCoverage >= 0.8) {
    load = Math.round(tiz.timeInHrZone.reduce((sum: number, sec: number, k: number) => sum + (sec / 60) * (ZONE_WEIGHTS[k] ?? 0), 0));
  }
  const lengths: Length[] = (m.lengthMesgs ?? []).map((l: any, idx: number) => ({
    activityId: id, idx, timerS: num(l.totalTimerTime) ?? 0, strokes: num(l.totalStrokes),
    stroke: typeof l.swimStroke === 'string' ? l.swimStroke : null, cadence: num(l.avgSwimmingCadence),
    active: l.lengthType === 'active',
  }));
  const hrs = records.map((r) => r.heartRate).filter((h) => typeof h === 'number') as number[];
  const avgHr = num(s.avgHeartRate) ?? (hrs.length ? hrs.reduce((a, b) => a + b, 0) / hrs.length : null);
  return {
    kind: 'activity',
    activity: {
      id, startUtc, utcOffsetMin, sport, rawSport: `${s.sport}/${s.subSport}`, deviceKey,
      timerS: num(s.totalTimerTime) ?? 0, elapsedS: num(s.totalElapsedTime) ?? num(s.totalTimerTime) ?? 0,
      distanceM: num(s.totalDistance), poolLengthM: num(s.poolLength), avgHr, hrCoverage, load,
      calcVersion: CALC_VERSION,
    },
    lengths,
  };
}

function decodeWellness(m: any, zone: string): Decoded {
  const act = m.activityMesgs?.[0];
  let offsetS: number | null = null;
  if (act && typeof act.localTimestamp === 'number' && act.timestamp instanceof Date) {
    offsetS = act.localTimestamp + FIT_EPOCH_OFFSET_S - act.timestamp.getTime() / 1000;
  }
  const dayOf = (d: Date) => (offsetS !== null
    ? new Date(d.getTime() + offsetS * 1000).toISOString().slice(0, 10) : localDay(d, zone));
  const days = new Map<string, WellnessDay>();
  const get = (day: string) => {
    let d = days.get(day);
    if (!d) days.set(day, (d = { day, restingHr: null, hrvMs: null, sleepH: null, bodyBattery: null, steps: null, intensityMin: null, stressAvg: null }));
    return d;
  };
  for (const r of m.monitoringHrDataMesgs ?? []) {
    if (typeof r.restingHeartRate === 'number' && r.timestamp instanceof Date) get(dayOf(r.timestamp)).restingHr = r.restingHeartRate;
  }
  const h = m.hrvStatusSummaryMesgs?.[0];
  if (h && typeof h.lastNightAverage === 'number' && h.timestamp instanceof Date) get(dayOf(h.timestamp)).hrvMs = h.lastNightAverage;
  const lv: any[] = m.sleepLevelMesgs ?? [];
  let secs = 0;
  let lastEnd: Date | null = null;
  for (let i = 0; i + 1 < lv.length; i++) {
    if (['light', 'deep', 'rem'].includes(lv[i].sleepLevel)) {
      secs += (lv[i + 1].timestamp.getTime() - lv[i].timestamp.getTime()) / 1000;
      lastEnd = lv[i + 1].timestamp;
    }
  }
  if (lastEnd) get(dayOf(lastEnd)).sleepH = Math.round(secs / 360) / 10;
  return { kind: 'wellness', days: [...days.values()] };
}
