import { readFileSync } from 'node:fs';
import { basename } from 'node:path';
import { Decoder, Profile, Stream } from '@garmin/fitsdk';
import type { AnalyzedStore } from './store/analyzed.js';
import type { RecordsStore } from './store/records.js';
import type { Activity } from './types.js';
import { activityType, startOf } from './activities.js';
import { num } from './fit/watch.js';
import { zoneOf } from './profile.js';
import { localDay } from './metrics/time.js';
import { round } from './swimreview.js';

/** Decoded FIT messages (the SDK gives plain objects). */
type Msgs = any;

/** Coach judgement: at most 120 sets and 60 laps are listed. */
const MAX_SETS = 120;
const MAX_LAPS = 60;
/** Coach judgement: heart rate rise for the same speed needs at least 20 minutes and records with speed and heart rate for 80% of the time. */
const MIN_DECOUPLING_S = 1200;
const MIN_DECOUPLING_COVERAGE = 0.8;
/** 1000 m / 600 s: slower than 10:00 per km. */
const MIN_DECOUPLING_SPEED = 1000 / 600;

export const NOTES = {
  none: 'The raw file of this activity is missing or unreadable. Only the summary is available.',
  swim: 'For a swim, call swim_review.',
  namesFile: 'Exercise names come from the watch file. A name changed in Garmin Connect arrives with the next sync only for a session of the last 7 days.',
  namesDiffer: 'Garmin Connect has other exercise names for this session (`garminConnect`). Its names win; the per-set list uses the watch\'s names.',
  noWeight: 'A set with no weight is body weight or a weight that was not entered.',
  treadmill: 'On a treadmill the watch estimates pace and distance from the wrist. Treat pace as approximate.',
  setsCut: `Only the first ${MAX_SETS} sets are listed.`,
  lapsCut: `Only the first ${MAX_LAPS} laps are listed.`,
};

// ---- reading -----------------------------------------------------------------------------------

/** The decoded messages of a raw FIT file, from one decode. Null when the file is missing or unreadable. */
export function readActivityFile(rawPath: string): Msgs | null {
  try {
    const stream = Stream.fromBuffer(readFileSync(rawPath));
    if (!Decoder.isFIT(stream)) return null;
    return new Decoder(stream).read().messages;
  } catch { return null; }
}

const mean = (v: number[]): number | null => (v.length === 0 ? null : v.reduce((s, x) => s + x, 0) / v.length);
const sum = (v: number[]): number => v.reduce((s, x) => s + x, 0);
const positive = (v: unknown): number | null => { const n = num(v); return n !== null && n > 0 ? n : null; };
const times = (v: unknown): number | null => (v instanceof Date && Number.isFinite(v.getTime()) ? v.getTime() : null);
const first = (...v: unknown[]): number | null => { for (const x of v) { const n = num(x); if (n !== null) return n; } return null; };
const scale = (v: number | null, f: number): number | null => (v === null ? null : v * f);
const paceOf = (speedMs: number | null): number | null => (speedMs !== null && speedMs > 0 ? 1000 / speedMs : null);
/** Speed in m/s of a session or lap message: the enhanced field, else the plain one, else distance over time. */
const speedOf = (x: any): number | null => positive(x?.enhancedAvgSpeed) ?? positive(x?.avgSpeed)
  ?? (positive(x?.totalDistance) !== null && positive(x?.totalTimerTime) !== null ? x.totalDistance / x.totalTimerTime : null);

// ---- zones, training effect, laps ----------------------------------------------------------------

/**
 * Time in zones from the `session` time-in-zone message (the file also holds set, lap and split messages).
 * The arrays are index-aligned: time[i] is the time in zone i, and boundary[i] is the high boundary of zone i.
 * The file may hold a zone 0 (below zone 1) and a last zone with no boundary above it (upToBpm null).
 * VERIFIED on a real run file: one more time than boundaries, and the longest time sits in the zone that holds the average heart rate.
 */
export function zonesOf(m: Msgs): { hr: { zone: number; timeS: number; upToBpm: number | null }[] | null; power: { zone: number; timeS: number; upToW: number | null }[] | null } {
  const z = (m?.timeInZoneMesgs ?? []).find((x: any) => x?.referenceMesg === 'session');
  const list = (t: unknown, b: unknown) => {
    if (!Array.isArray(t) || t.length === 0) return null;
    return t.map((x, i) => ({ zone: i, timeS: num(x) ?? 0, bound: Array.isArray(b) ? num(b[i]) : null }));
  };
  const hr = list(z?.timeInHrZone, z?.hrZoneHighBoundary), power = list(z?.timeInPowerZone, z?.powerZoneHighBoundary);
  return { hr: hr && hr.map((x) => ({ zone: x.zone, timeS: x.timeS, upToBpm: x.bound })), power: power && power.map((x) => ({ zone: x.zone, timeS: x.timeS, upToW: x.bound })) };
}

export function trainingEffectOf(s: any): { aerobic: number | null; anaerobic: number | null } | null {
  const aerobic = num(s?.totalTrainingEffect), anaerobic = num(s?.totalAnaerobicTrainingEffect);
  return aerobic === null && anaerobic === null ? null : { aerobic, anaerobic };
}

/** Laps of any sport: number, time, distance and average heart rate. */
export function plainLaps(m: Msgs): { n: number; timerS: number | null; distanceKm: number | null; avgHr: number | null }[] {
  return (m?.lapMesgs ?? []).slice(0, MAX_LAPS).map((l: any, i: number) => ({ n: i + 1, timerS: num(l.totalTimerTime), distanceKm: scale(num(l.totalDistance), 0.001), avgHr: num(l.avgHeartRate) }));
}

// ---- strength ------------------------------------------------------------------------------------

type Group = 'chest' | 'back' | 'shoulders' | 'biceps' | 'triceps' | 'forearms' | 'core' | 'glutes' | 'quads' | 'hamstrings' | 'calves' | 'hips' | 'full body' | 'cardio';
const g = (primary: Group[], secondary: Group[] = []) => ({ primary, secondary });

/**
 * Coach judgement (standard anatomy, not Garmin data): the muscle groups of each Garmin exercise category.
 * "back" holds the lats and the upper back, including the trapezius. A group is primary when the exercise mainly trains it.
 * Every value of Profile.types.exerciseCategory has an entry (a test checks this).
 */
export const MUSCLES: Record<string, { primary: Group[]; secondary: Group[] }> = {
  benchPress: g(['chest'], ['shoulders', 'triceps']),
  calfRaise: g(['calves']),
  cardio: g(['cardio']),
  carry: g(['forearms', 'core'], ['back', 'shoulders', 'glutes']),
  chop: g(['core'], ['shoulders']),
  core: g(['core']),
  crunch: g(['core']),
  curl: g(['biceps'], ['forearms']),
  deadlift: g(['hamstrings', 'glutes', 'back'], ['quads', 'forearms', 'core']),
  flye: g(['chest'], ['shoulders']),
  hipRaise: g(['glutes'], ['hamstrings', 'core']),
  hipStability: g(['hips', 'glutes']),
  hipSwing: g(['glutes', 'hamstrings'], ['core', 'back', 'shoulders']),
  hyperextension: g(['back', 'glutes'], ['hamstrings']),
  lateralRaise: g(['shoulders']),
  legCurl: g(['hamstrings'], ['calves']),
  legRaise: g(['core'], ['hips']),
  lunge: g(['quads', 'glutes'], ['hamstrings', 'calves']),
  olympicLift: g(['full body']),
  plank: g(['core'], ['shoulders', 'glutes']),
  plyo: g(['quads', 'glutes', 'calves'], ['hamstrings', 'core']),
  pullUp: g(['back'], ['biceps', 'forearms']),
  pushUp: g(['chest', 'triceps'], ['shoulders', 'core']),
  row: g(['back'], ['biceps', 'shoulders']),
  shoulderPress: g(['shoulders'], ['triceps']),
  shoulderStability: g(['shoulders'], ['back']),
  shrug: g(['back'], ['shoulders', 'forearms']),
  sitUp: g(['core'], ['hips']),
  squat: g(['quads', 'glutes'], ['hamstrings', 'core']),
  totalBody: g(['full body']),
  tricepsExtension: g(['triceps']),
  warmUp: g(['full body']),
  run: g(['cardio'], ['quads', 'hamstrings', 'calves']),
  bike: g(['cardio'], ['quads', 'glutes']),
  cardioSensors: g(['cardio']),
  move: g(['full body']),
  pose: g(['full body']),
  bandedExercises: g(['full body']),
  battleRope: g(['shoulders', 'cardio'], ['core', 'back']),
  elliptical: g(['cardio'], ['quads', 'glutes']),
  floorClimb: g(['cardio'], ['quads', 'glutes', 'calves']),
  indoorBike: g(['cardio'], ['quads', 'glutes']),
  indoorRow: g(['back', 'cardio'], ['quads', 'hamstrings', 'biceps']),
  ladder: g(['cardio'], ['calves']),
  sandbag: g(['full body']),
  sled: g(['quads', 'glutes'], ['hamstrings', 'calves']),
  sledgeHammer: g(['core', 'shoulders'], ['back', 'forearms']),
  stairStepper: g(['cardio'], ['quads', 'glutes']),
  suspension: g(['full body']),
  tire: g(['full body']),
  runIndoor: g(['cardio'], ['quads', 'hamstrings', 'calves']),
  bikeOutdoor: g(['cardio'], ['quads', 'glutes']),
  unknown: g([]),
};

/** Plain words from a Garmin name: "benchPress" and "BENCH_PRESS" give "bench press". */
export const plainWords = (name: string): string => name.replace(/([a-z0-9])([A-Z])/g, '$1 $2').replace(/[_\s]+/g, ' ').trim().toLowerCase();
/** A key to compare names from the file with names from Garmin Connect. */
const nameKey = (name: string): string => name.toLowerCase().replace(/[^a-z0-9]/g, '');

const TYPES = (Profile as any).types as Record<string, Record<string, string>>;

/** Name of one set from the file. The label is index 0 of `category` and `categorySubtype`. Null when there is no usable label. */
export function exerciseOf(set: any): { exercise: string; category: string } | null {
  const category = Array.isArray(set?.category) ? set.category[0] : undefined;
  if (typeof category !== 'string' || category === '' || category === 'unknown') return null;
  const sub = Array.isArray(set.categorySubtype) ? set.categorySubtype[0] : undefined;
  const named = typeof sub === 'number' ? TYPES[`${category}ExerciseName`]?.[sub] : undefined;
  return { exercise: plainWords(typeof named === 'string' && named ? named : category), category };
}

export interface ConnectSet { exercise: string; sets: number; reps: number; volumeKg: number | null }

/** The stored Garmin Connect summary (meta `exsum:<remoteId>`) with plain names. The subcategory wins when present. Null when missing or malformed. */
export function connectOf(json: string | null): ConnectSet[] | null {
  if (!json) return null;
  try {
    const v = JSON.parse(json) as unknown;
    if (!Array.isArray(v) || v.length === 0) return null;
    const out: ConnectSet[] = [];
    for (const e of v) {
      if (!e || typeof e.category !== 'string') return null;
      const sets = num(e.sets), reps = num(e.reps);
      if (sets === null || reps === null) return null;
      out.push({ exercise: plainWords(typeof e.subCategory === 'string' && e.subCategory ? e.subCategory : e.category), sets, reps, volumeKg: num(e.volumeKg) });
    }
    return out;
  } catch { return null; }
}

/** True when the sets per exercise of the file equal the sets per exercise of Garmin Connect. A set with no name counts as "unknown". */
function sameCounts(fit: Map<string, number>, connect: ConnectSet[]): boolean {
  const c = new Map<string, number>();
  for (const e of connect) c.set(nameKey(e.exercise), (c.get(nameKey(e.exercise)) ?? 0) + e.sets);
  const a = [...fit].filter(([, n]) => n > 0).sort(), b = [...c].filter(([, n]) => n > 0).sort();
  return a.length === b.length && a.every(([k, n], i) => k === b[i]![0] && n === b[i]![1]);
}

/** The strength block from the set messages, or null when the file has no active set. */
export function strengthOf(m: Msgs, connect: ConnectSet[] | null): { block: object; notes: string[] } | null {
  const all = [...(m?.setMesgs ?? [])].sort((p: any, q: any) => (times(p.startTime) ?? 0) - (times(q.startTime) ?? 0) || (num(p.messageIndex) ?? 0) - (num(q.messageIndex) ?? 0));
  const rests = all.filter((s: any) => s.setType === 'rest').map((s: any) => num(s.duration)).filter((x): x is number => x !== null);
  const rows: { n: number; exercise: string | null; category: string | null; reps: number | null; kg: number | null; workS: number | null; restAfterS: number | null }[] = [];
  all.forEach((s: any, i: number) => {
    if (s.setType !== 'active') return;
    const name = exerciseOf(s), next = all[i + 1];
    rows.push({ n: rows.length + 1, exercise: name?.exercise ?? null, category: name?.category ?? null, reps: num(s.repetitions), kg: positive(s.weight),
      workS: num(s.duration), restAfterS: next?.setType === 'rest' ? num(next.duration) : null });
  });
  if (rows.length === 0) return null;
  const ex = new Map<string, { exercise: string; category: string; sets: number; reps: number; topKg: number | null; vol: number[]; firstSet: number }>();
  const muscles = new Map<Group, { sets: number; primarySets: number }>();
  for (const r of rows) {
    if (r.exercise === null || r.category === null) continue;
    const e = ex.get(r.exercise) ?? { exercise: r.exercise, category: r.category, sets: 0, reps: 0, topKg: null, vol: [], firstSet: r.n };
    e.sets++; e.reps += r.reps ?? 0;
    if (r.kg !== null) { e.topKg = Math.max(e.topKg ?? 0, r.kg); if (r.reps !== null) e.vol.push(r.reps * r.kg); }
    ex.set(r.exercise, e);
    const map = MUSCLES[r.category];
    for (const [list, isPrimary] of [[map?.primary ?? [], true], [map?.secondary ?? [], false]] as const) {
      for (const grp of new Set(list)) {
        const c = muscles.get(grp) ?? { sets: 0, primarySets: 0 };
        c.sets++; if (isPrimary) c.primarySets++;
        muscles.set(grp, c);
      }
    }
  }
  const unnamedSets = rows.filter((r) => r.exercise === null).length;
  const vol = rows.filter((r) => r.kg !== null && r.reps !== null).map((r) => r.reps! * r.kg!);
  const work = all.filter((s: any) => s.setType === 'active').map((s: any) => num(s.duration)).filter((x): x is number => x !== null);
  const notes: string[] = [];
  const fit = new Map<string, number>(); // sets per name key; unnamed sets count as Garmin's "unknown"
  for (const e of ex.values()) fit.set(nameKey(e.exercise), e.sets);
  if (unnamedSets > 0) fit.set('unknown', unnamedSets);
  const namesMatchConnect = connect ? sameCounts(fit, connect) : null;
  notes.push(connect === null ? NOTES.namesFile : namesMatchConnect ? '' : NOTES.namesDiffer);
  if (rows.some((r) => r.kg === null)) notes.push(NOTES.noWeight);
  if (rows.length > MAX_SETS) notes.push(NOTES.setsCut);
  const block = {
    activeSets: rows.length, totalReps: sum(rows.map((r) => r.reps ?? 0)), volumeKg: vol.length > 0 ? sum(vol) : null,
    workS: sum(work), restS: sum(rests), avgRestS: mean(rests),
    exercises: [...ex.values()].map((e) => ({ exercise: e.exercise, category: e.category, sets: e.sets, reps: e.reps, topKg: e.topKg, volumeKg: e.vol.length > 0 ? sum(e.vol) : null, firstSet: e.firstSet })),
    muscles: [...muscles].map(([group, c]) => ({ group, ...c })).sort((p, q) => q.sets - p.sets || q.primarySets - p.primarySets || p.group.localeCompare(q.group)),
    unnamedSets, garminConnect: connect, namesMatchConnect,
    sets: rows.slice(0, MAX_SETS).map((r) => ({ n: r.n, exercise: r.exercise, reps: r.reps, kg: r.kg, workS: r.workS, restAfterS: r.restAfterS })),
  };
  return { block, notes: notes.filter(Boolean) };
}

// ---- run and ride --------------------------------------------------------------------------------

/**
 * Running cadence. The FIT file counts cycles of one leg per minute: `cadence` plus `fractionalCadence`, and the session and lap
 * fields `avgRunningCadence` / `avgCadence` (equal in the file). Steps per minute = 2 x (cadence + fraction).
 * VERIFIED on a real treadmill run: the session value, the mean of the records and totalStrides per minute x 2 agree within 2 steps per minute.
 */
const stepsPerMin = (cadence: unknown, fraction: unknown): number | null => { const c = positive(cadence); return c === null ? null : 2 * (c + (num(fraction) ?? 0)); };

const runForm = (x: any) => ({
  cadenceSpm: stepsPerMin(x?.avgRunningCadence ?? x?.avgCadence, x?.avgFractionalCadence),
  powerW: positive(x?.avgPower),
  // Units VERIFIED on a real run: stepLength in mm (speed / steps per second gives the same length in m), stanceTime in ms, verticalOscillation in mm, verticalRatio in %.
  stepLengthM: scale(positive(x?.avgStepLength), 0.001),
  stanceMs: positive(x?.avgStanceTime),
  verticalOscillationMm: positive(x?.avgVerticalOscillation),
  verticalRatioPct: positive(x?.avgVerticalRatio),
});

const recordMean = (recs: any[], f: (r: any) => number | null): number | null => mean(recs.map(f).filter((x): x is number => x !== null));

/** Heart rate rise for the same speed, in percent: (speed per heart rate in the first half / in the second half - 1) x 100. Null when the data is too thin. */
export function hrRiseForSamePacePct(m: Msgs, timerS: number): number | null {
  if (timerS < MIN_DECOUPLING_S) return null;
  const recs = (m?.recordMesgs ?? []).map((r: any) => ({ t: times(r.timestamp), hr: positive(r.heartRate), v: first(r.enhancedSpeed, r.speed) }));
  const stamped = recs.filter((r: any) => r.t !== null);
  if (stamped.length < 2) return null;
  const good = stamped.filter((r: any) => r.hr !== null && r.v !== null);
  if (good.length / recs.length < MIN_DECOUPLING_COVERAGE) return null;
  const t0 = stamped[0].t, mid = t0 + (stamped[stamped.length - 1].t - t0) / 2;
  const eff = (part: any[]): number | null => { const v = mean(part.map((r) => r.v)), h = mean(part.map((r) => r.hr)); return v !== null && h !== null && v > 0 ? v / h : null; };
  const h1 = good.filter((r: any) => r.t < mid), h2 = good.filter((r: any) => r.t >= mid);
  // Coach judgement: a half slower than 10:00 per km is walking or stops, and the ratio means nothing (such files gave implausible values).
  if ([h1, h2].some((p) => (mean(p.map((r: any) => r.v)) ?? 0) < MIN_DECOUPLING_SPEED)) return null;
  const a = eff(h1), b = eff(h2);
  return a === null || b === null ? null : (a / b - 1) * 100;
}

export function runOf(m: Msgs, s: any, treadmill: boolean, timerS: number): { block: object; notes: string[] } {
  const recs: any[] = m?.recordMesgs ?? [];
  const whole = runForm(s);
  const rec = {
    cadenceSpm: whole.cadenceSpm ?? recordMean(recs, (r) => stepsPerMin(r.cadence, r.fractionalCadence)),
    powerW: whole.powerW ?? recordMean(recs, (r) => positive(r.power)),
    stepLengthM: whole.stepLengthM ?? scale(recordMean(recs, (r) => positive(r.stepLength)), 0.001),
    stanceMs: whole.stanceMs ?? recordMean(recs, (r) => positive(r.stanceTime)),
    verticalOscillationMm: whole.verticalOscillationMm ?? recordMean(recs, (r) => positive(r.verticalOscillation)),
    verticalRatioPct: whole.verticalRatioPct ?? recordMean(recs, (r) => positive(r.verticalRatio)),
  };
  const laps = (m?.lapMesgs ?? []).slice(0, MAX_LAPS).map((l: any, i: number) => {
    const f = runForm(l);
    return { n: i + 1, distanceKm: scale(num(l.totalDistance), 0.001), timerS: num(l.totalTimerTime), paceSPerKm: paceOf(speedOf(l)), avgHr: num(l.avgHeartRate), maxHr: num(l.maxHeartRate),
      cadenceSpm: f.cadenceSpm, powerW: f.powerW, stepLengthM: f.stepLengthM, stanceMs: f.stanceMs, verticalOscillationMm: f.verticalOscillationMm };
  });
  const block = { treadmill, paceSPerKm: paceOf(speedOf(s)), ...rec, laps, hrRiseForSamePacePct: treadmill ? null : hrRiseForSamePacePct(m, timerS) };
  return { block, notes: treadmill ? [NOTES.treadmill] : [] };
}

export function rideOf(m: Msgs, s: any): { block: object; notes: string[] } {
  const ride = (x: any) => ({ speedKmh: scale(speedOf(x), 3.6), avgHr: num(x?.avgHeartRate), cadenceRpm: positive(x?.avgCadence), powerW: positive(x?.avgPower) });
  const whole = ride(s);
  const laps = (m?.lapMesgs ?? []).slice(0, MAX_LAPS).map((l: any, i: number) => {
    const r = ride(l);
    return { n: i + 1, distanceKm: scale(num(l.totalDistance), 0.001), timerS: num(l.totalTimerTime), speedKmh: r.speedKmh, avgHr: r.avgHr, cadenceRpm: r.cadenceRpm, powerW: r.powerW };
  });
  return { block: { speedKmh: whole.speedKmh, cadenceRpm: whole.cadenceRpm, powerW: whole.powerW, laps }, notes: [] };
}

// ---- the tool ------------------------------------------------------------------------------------

/** The Garmin remote id of an activity: the stored mapping (also an export activity that sync matched as a duplicate), else the raw file name `<remoteId>.fit` of a synced file. */
function remoteIdOf(a: AnalyzedStore, x: Activity): string | null {
  const stored = a.meta(`remote_of:${x.id}`) ?? a.metaWithPrefix('remote:').find(([, id]) => id === x.id)?.[0].slice('remote:'.length);
  if (stored) return stored;
  const m = x.source === 'garmin_api' ? /^(\d+)\.fit$/.exec(basename(x.rawPath)) : null;
  return m ? m[1]! : null;
}

export function activityDetail(a: AnalyzedStore, r: RecordsStore, id: string): object {
  const x = a.activities({}).find((y) => y.id === id && !y.deletedAt);
  if (!x) throw new Error('Unknown activity');
  const zone = zoneOf(r);
  const swim = x.sport === 'swim_pool' || x.sport === 'swim_open';
  // A swim without the watch on the athlete has no heart rate, training effect or zones of its own, as in swim_review.
  const off = x.sport === 'swim_open' && r.swimFact(x.id)?.watchWorn === false;
  const m = readActivityFile(x.rawPath);
  const s = m?.sessionMesgs?.[0];
  const notes: string[] = [];
  const out: Record<string, unknown> = {
    id: x.id, day: localDay(x.startUtc, x.utcOffsetMin, zone), start: startOf(x.startUtc, x.utcOffsetMin, zone), type: activityType(x.sport, x.rawSport), sport: x.sport, rawSport: x.rawSport,
    timerS: x.timerS, elapsedS: x.elapsedS, distanceKm: x.distanceM === null ? null : x.distanceM / 1000, load: off ? null : x.load, avgHr: off ? null : x.avgHr,
    maxHr: off ? null : num(s?.maxHeartRate), trainingEffect: off ? null : trainingEffectOf(s), zones: off ? { hr: null, power: null } : zonesOf(m),
  };
  if (m === null) { notes.push(NOTES.none); if (swim) notes.push(NOTES.swim); return round({ ...out, detail: 'none', notes }); }
  if (swim) { notes.push(NOTES.swim); return round({ ...out, detail: 'ok', notes }); }
  const remote = remoteIdOf(a, x);
  const strength = strengthOf(m, connectOf(remote ? a.meta(`exsum:${remote}`) : null));
  if (strength) { out.strength = strength.block; notes.push(...strength.notes); }
  else if (x.sport === 'run') {
    const run = runOf(m, s, /treadmill|indoor/i.test(x.rawSport), x.timerS);
    out.run = run.block; notes.push(...run.notes);
  } else if (x.sport === 'ride') {
    const ride = rideOf(m, s);
    out.ride = ride.block; notes.push(...ride.notes);
  } else if ((m.lapMesgs ?? []).length > 0) {
    out.laps = plainLaps(m);
    if (m.lapMesgs.length > MAX_LAPS) notes.push(NOTES.lapsCut);
  }
  return round({ ...out, detail: 'ok', notes });
}
