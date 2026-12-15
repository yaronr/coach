import type { AnalyzedStore } from './store/analyzed.js';
import type { RecordsStore } from './store/records.js';
import { zoneOf } from './profile.js';
import { localDay } from './metrics/time.js';
import { goalTarget, readiness } from './metrics/readiness.js';
import { fmtPace, sessionReview, SPLIT_M, type Rep } from './metrics/reps.js';
import { readWatch } from './fit/watch.js';
import { readHrFile } from './fit/hrtrack.js';
import { hrOfReps, setHr, type RepHr } from './metrics/hrreps.js';
import { cleanRr, rmssd } from './metrics/hrv.js';
import { readOpenWaterFile } from './fit/openwater.js';
import { openWaterReview, OW_SPLIT_M, owTemp, owWatch } from './metrics/openwater.js';
import { swimsNewestFirst } from './pages/review.js';

/** Coach judgement: above this many reps the answer holds only the first and last few. */
const MAX_REPS = 60;
const EDGE_REPS = 5;
/** Coach judgement: above this many splits in one rep the answer holds only the first ones. */
const MAX_SPLITS = 24;
const RECENT_SWIMS = 10;
/** Coach judgement: an open-water answer holds at most 60 splits and 30 stops. */
const MAX_OW_SPLITS = 60;
const MAX_OW_STOPS = 30;
const DURATION_KEYS = new Set(['timerS', 'swimS', 'restS', 'timeS', 'restAfterS', 'cycleS', 'projectedS', 'sendoffS', 'repTimeS', 't400S', 't200S',
  'stopS', 'totalS', 'totalS365', 'longestS', 'medianGapS', 'movingS', 'atS', 'durationS', 'elapsedS', 'workS', 'avgRestS', 'paceSPerKm']);
const SIGNED_KEYS = new Set(['fade100S', 'marginS', 'vsCssS', 'paceChangeS']);
const NOISY = new Set(['drill', 'unknown', 'mixed']);

export const NOTES = {
  hr: 'Heart rate is from the wrist in water. It lags by several seconds and has noise. Compare it only with the athlete\'s own swims, never with a norm. One value is not a verdict.',
  hrRest: 'peak is the highest heart rate in the last 10 s of a rep and the first 10 s of the rest after it. dropInRest is peak minus the heart rate at the end of the rest. These fields exist only after a rest of 30 s or more.',
  beats: 'Beat intervals come from a chest strap. rmssdMs during exercise is small and is a guide only. Compare it only with the athlete\'s own swims.',
  mixed: 'Mixed strokes or drills: the watch data is a guide only. Ask the athlete to confirm the set.',
  strokes: 'Strokes are counted on the watch arm only.',
  splits: 'Splits inside a rep are per split_m metres (default 100), from the watch lengths. Each split has distanceM, timeS and pace100S. When splits_total is set, only the first splits are listed.',
  readinessPace: 'The readiness pace is the median of the sets in readiness.sets (same rep distance, last 56 days). It is not the pace of this swim.',
  waterTemp: 'Water temperature is from the watch on the wrist, a guide only.',
  openWaterPace: 'Open-water pace and distance come from GPS on the wrist. A current changes them. Trust the stroke rate more than the pace.',
  stops: 'A stop is at least 20 s without strokes. The watch does not know why. Ask the athlete what each stop was.',
  noStrokes: 'The watch counted almost no strokes. Ask the athlete: was the watch on the wrist? In a marathon swim the rules forbid a watch, and it stays on the boat. Save the answer with record_swim_facts.',
  watchOff: 'The watch was not on the athlete. Time and distance are from the boat. There is no stroke data. The watch temperature is air, not water.',
  athleteTemp: 'The water temperature is the value that the athlete gave.',
  askTemp: 'The water temperature of this swim is unknown. Ask the athlete for it and save it with record_swim_facts.',
  unconfirmed: 'A swim with the status unconfirmed has almost no strokes. The coach does not know if the watch was on the wrist. Ask the athlete and save the answer with record_swim_facts. The swim is not in the totals until then.',
  noRecords: 'This swim has no per-second data. Only the totals are known. Ask the athlete if the watch was on the wrist.',
  noAccount: 'The athlete has not described this swim yet. Ask if the coach prescribed it, and what was swum.',
};

export const fmtDuration = (s: number) => {
  const t = Math.round(s), h = Math.floor(t / 3600);
  return h === 0 ? fmtPace(t) : `${h}:${String(Math.floor((t % 3600) / 60)).padStart(2, '0')}:${String(t % 60).padStart(2, '0')}`;
};
/** Time text "m:ss" as seconds, or null when the text is not m:ss or is outside lo..hi seconds. */
export function parseMinSec(text: string, lo: number, hi: number): number | null {
  const m = /^(\d{1,2}):([0-5]\d)$/.exec(text.trim());
  const t = m ? Number(m[1]) * 60 + Number(m[2]) : NaN;
  return t >= lo && t <= hi ? t : null;
}
/** A send-off as seconds: either sendoff_s (seconds) or sendoff ("m:ss"), exactly one. */
export function parseSendoff(s: { sendoff_s?: number; sendoff?: string }): number {
  if ((s.sendoff_s === undefined) === (s.sendoff === undefined)) throw new Error('Give exactly one of sendoff_s or sendoff for each send-off');
  if (s.sendoff_s !== undefined) return s.sendoff_s;
  if (!/^\d{1,2}:[0-5]\d$/.test(s.sendoff!.trim())) throw new Error(`Bad send-off "${s.sendoff}": write it as m:ss, for example 2:00`);
  const t = parseMinSec(s.sendoff!, 20, 3600);
  if (t === null) throw new Error(`Bad send-off "${s.sendoff}": it must be between 0:20 and 60:00`);
  return t;
}
const signed = (v: number) => (v === 0 ? '0.0 s' : `${v < 0 ? '-' : '+'}${Math.abs(v).toFixed(1)} s`);
const textOf = (key: string, n: number): string | null => key === 'pace100S' || key.endsWith('Pace100S') ? fmtPace(n)
  : DURATION_KEYS.has(key) ? fmtDuration(n) : SIGNED_KEYS.has(key) ? signed(Math.round(n * 10) / 10) : null;
const roundTo = (key: string) => (key === 'distanceShare' || key === 'artifactShare' || key === 'stepLengthM' || key === 'kg' || key === 'topKg' ? 100 : key === 'longestM' ? 1 : 10);
export const round = <T>(v: T, key = ''): T => (typeof v === 'number' ? (Math.round(v * roundTo(key)) / roundTo(key)) as T
  : Array.isArray(v) ? v.map((x) => round(x)) as T
  : v && typeof v === 'object' ? Object.fromEntries(Object.entries(v).flatMap(([k, x]) => {
    const t = typeof x === 'number' ? textOf(k, x) : null;
    return t === null ? [[k, round(x, k)]] : [[k, round(x, k)], [`${k}Text`, t]];
  })) as T : v);
const capSplits = (r: Rep): Rep => (r.splits && r.splits.length > MAX_SPLITS ? { ...r, splits: r.splits.slice(0, MAX_SPLITS), splits_total: r.splits.length } as Rep : r);
/** The beat intervals of a file: how many were kept, the share dropped as artifacts, and the RMSSD of the rest. Null when the file has none. */
const beatsOf = (rrMs: number[]) => {
  if (rrMs.length === 0) return null;
  const { rr, artifactShare } = cleanRr(rrMs);
  return { count: rr.length, artifactShare, rmssdMs: rmssd(rr) };
};
const edges = (reps: Rep[]) => (reps.length > MAX_REPS ? [...reps.slice(0, EDGE_REPS), ...reps.slice(-EDGE_REPS)] : reps).map(capSplits);

export function swimReview(a: AnalyzedStore, r: RecordsStore, now: Date, activityId?: string, splitM?: number): object {
  const zone = zoneOf(r), today = localDay(now.toISOString(), null, zone);
  const acts = a.activities({}).filter((x) => !x.deletedAt), swims = swimsNewestFirst(acts);
  const pick = activityId === undefined ? swims[0] ?? null : swims.find((x) => x.id === activityId) ?? null;
  if (activityId !== undefined && !pick) throw new Error('Unknown activity');
  let swim: object | null = null;
  const notes: string[] = [];
  const account = pick ? r.account(pick.id) : null;
  if (pick) {
    const rv = sessionReview(pick, a.lengths([pick.id]), zone, splitM ?? SPLIT_M);
    const total = rv.reps.length;
    let watch = pick.sport === 'swim_open' ? null : readWatch(pick.rawPath);
    let openWater: object | undefined, offBody = false, beats: ReturnType<typeof beatsOf> = null;
    let hrByRep: RepHr[] | null = null, hrTrack: 'ok' | 'none' | 'mismatch' = 'none';
    if (pick.sport === 'swim_pool') {
      // Heart rate per rep is computed on all reps, before edges() trims the list.
      const file = readHrFile(pick.rawPath);
      hrByRep = file?.track ? hrOfReps(file.track, rv.reps) : null;
      hrTrack = !file?.track ? 'none' : hrByRep ? 'ok' : 'mismatch';
      beats = beatsOf(file?.rrMs ?? []);
    }
    if (pick.sport === 'swim_open') {
      const file = readOpenWaterFile(pick.rawPath), raw = openWaterReview(file?.samples ?? [], splitM ?? OW_SPLIT_M), fact = r.swimFact(pick.id);
      const state = owWatch(fact, raw.quality), off = state === 'not_worn';
      const temp = owTemp(state, raw.quality, raw.water?.tempC ?? file?.watch?.waterTempC ?? null, fact);
      // With the watch off the athlete, the file describes the boat: no strokes, parts or stops.
      const ow = off ? { ...raw, quality: 'watch_off' as const, splits: [], stops: null, thirds: null, movingS: null, movingPace100S: null, strokeRate: null } : raw;
      offBody = off;
      beats = off ? null : beatsOf(file?.rrMs ?? []);
      // With the watch off the athlete, the heart rate and the training effect are not the athlete's.
      watch = (file?.watch && !off) || temp.tempC !== null ? { aerobicEffect: null, anaerobicEffect: null, ...(off ? {} : file?.watch), waterTempC: temp.tempC } : null;
      const { water: _w, ...rest } = ow;
      openWater = { ...rest, watch: state, water: { tempC: temp.tempC, minTempC: temp.source === 'watch' ? raw.water?.minTempC ?? null : null, source: temp.source },
        splits: ow.splits.slice(0, MAX_OW_SPLITS), splits_total: ow.splits.length,
        stops: ow.stops && { ...ow.stops, list: ow.stops.list.slice(0, MAX_OW_STOPS), list_total: ow.stops.list.length } };
      if (ow.quality === 'ok') notes.push(NOTES.openWaterPace);
      if (ow.stops && ow.stops.count > 0) notes.push(NOTES.stops);
      if (ow.quality === 'no_strokes' && state === 'unconfirmed') notes.push(NOTES.noStrokes);
      if (off) notes.push(NOTES.watchOff);
      if (ow.quality === 'no_records') notes.push(NOTES.noRecords);
      notes.push(temp.source === 'watch' ? NOTES.waterTemp : temp.source === null ? NOTES.askTemp : NOTES.athleteTemp);
    }
    const withHr = (x: Rep): Rep => (hrByRep ? { ...x, hr: hrByRep[x.n - 1]! } : x);
    const main = rv.main && (hrByRep ? { ...rv.main, reps: rv.main.reps.map(withHr) } : rv.main);
    swim = round({ ...rv, ...(offBody ? { avgHr: null } : {}), watch, ...(openWater ? { openWater } : {}), hrTrack, beats, blocks: rv.blocks.slice(0, MAX_REPS), reps: edges(rv.reps.map(withHr)), reps_total: total,
      main: main && { ...main, ...(hrByRep ? { hr: setHr(main.reps) } : {}), reps: edges(main.reps) } });
    if (rv.avgHr !== null && !offBody) notes.push(NOTES.hr);
    if (hrByRep?.some((x) => x.dropInRest !== undefined)) notes.push(NOTES.hrRest);
    if (beats) notes.push(NOTES.beats);
    if (pick.sport !== 'swim_open' && watch?.waterTempC != null) notes.push(NOTES.waterTemp);
    if (rv.confidence === 'low' || rv.strokeMix.length > 1 || rv.strokeMix.some((m) => NOISY.has(m.stroke))) notes.push(NOTES.mixed);
    if (rv.reps.some((x) => x.strokesPerLength !== null)) notes.push(NOTES.strokes);
    if (rv.reps.some((x) => x.splits?.length)) notes.push(NOTES.splits);
    if (!account) notes.push(NOTES.noAccount);
  }
  const goals = r.goals().filter((g) => g.day === null || g.day >= today).flatMap((g) => {
    const target = goalTarget(g);
    if (!target) return [];
    const rd = readiness(target, acts, (ids) => a.lengths(ids), today, zone);
    if (rd.pace100S !== null && !notes.includes(NOTES.readinessPace)) notes.push(NOTES.readinessPace);
    const out = round({ title: g.title, day: g.day, target, readiness: rd }) as { readiness: Record<string, any> };
    if (rd.distanceShare !== null) out.readiness.distanceShareText = `${Math.round(rd.distanceShare * 100)}%`;
    return [out];
  });
  const recent = swims.slice(0, RECENT_SWIMS).map((x) => ({ id: x.id, day: localDay(x.startUtc, x.utcOffsetMin, zone), sport: x.sport,
    km: x.distanceM === null ? null : round(x.distanceM / 1000) }));
  const fueling = pick ? r.fueling(pick.id) : null;
  return { swim, account, ...(fueling ? { fueling } : {}), recent, goals, notes };
}
