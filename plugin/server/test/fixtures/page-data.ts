import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { paths } from '../../src/paths.js';
import { openAnalyzed } from '../../src/store/analyzed.js';
import { openRecords } from '../../src/store/records.js';
import { openSwimFit } from './make-fit.js';
import { CALC_VERSION, type Activity, type Length, type Sport } from '../../src/types.js';

export const NOW = new Date('2027-04-14T07:00:00Z');
export const NEWEST = '2027-04-13';

const addDays = (day: string, n: number) => new Date(Date.parse(`${day}T00:00:00Z`) + n * 86400000).toISOString().slice(0, 10);

function act(id: string, day: string, sport: Sport, km: number, hours: number, load: number | null): [Activity, Length[]] {
  const pool = sport === 'swim_pool';
  const a: Activity = { id, source: 'garmin_export', startUtc: `${day}T06:00:00.000Z`, utcOffsetMin: 0, sport, rawSport: sport,
    deviceKey: 'test', timerS: hours * 3600, elapsedS: hours * 3600, distanceM: km * 1000, poolLengthM: pool ? 25 : null,
    avgHr: load === null ? null : 130, hrCoverage: load === null ? 0 : 1, load, rawPath: `raw/${id}.fit`, calcVersion: CALC_VERSION, deletedAt: null };
  const lengths: Length[] = pool ? Array.from({ length: 20 }, (_, i) => ({ activityId: id, idx: i, timerS: 30, strokes: 18 + (i % 3),
    stroke: 'freestyle', cadence: 28 + (i % 4), active: true })) : [];
  return [a, lengths];
}

/** kind: swimmer = 12 weeks of swims, runs and wellness; runner = runs and wellness; empty = new data root. */
export function makeRoot(kind: 'swimmer' | 'empty' | 'runner'): string {
  const root = mkdtempSync(join(tmpdir(), 'coach-pages-'));
  const p = paths(root);
  const a = openAnalyzed(p.analyzedDb);
  openRecords(p.recordsDb).setSetting('timezone', 'UTC');
  if (kind === 'empty') return root;
  const weekMonday = '2027-04-05'; // Monday of the last full week; the current week starts 2027-04-12
  for (let w = 0; w < 12; w++) {
    const mon = addDays(weekMonday, -7 * (11 - w));
    if (kind === 'swimmer') {
      for (const [d, km, h, hr] of [[0, 2.0 + w * 0.2, 0.9, true], [2, 2.5 + w * 0.2, 1.1, true], [5, 3 + w * 0.3, 1.5 + w * 0.2, w % 4 !== 3]] as const) {
        const [x, ls] = act(`s${w}-${d}`, addDays(mon, d), 'swim_pool', km, h, hr ? 40 + w * 2 + d : null);
        a.insertActivity(x, ls);
      }
    }
    const [r, rl] = act(`r${w}`, addDays(mon, 3), 'run', 8, 0.8, 50);
    a.insertActivity(r, rl);
  }
  // current week: one swim on Monday 12 Apr (swimmer only)
  if (kind === 'swimmer') { const [x, ls] = act('s-now', '2027-04-12', 'swim_pool', 2.4, 1, 45); a.insertActivity(x, ls); }
  for (let k = 0; k < 120; k++) {
    const day = addDays(NEWEST, -k);
    const miss = k % 9 === 5;
    a.upsertWellness({ day, restingHr: miss ? null : 48 + (k % 4) + (k < 3 ? 3 : 0), hrvMs: miss ? null : 60 - (k % 5) - (k < 3 ? 8 : 0),
      sleepH: miss ? null : 6.8 + (k % 5) * 0.1, bodyBattery: null, steps: null, intensityMin: null, stressAvg: null });
  }
  return root;
}

/** A pool swim of 100 m reps with rests. `lenS(k)` is the time of each length of rep k. */
export function addRepSwim(root: string, id: string, day: string, reps: number, lenS: (k: number) => number, opts: { stroke?: string; restS?: number } = {}): void {
  const lengths: Length[] = [];
  let timer = 0, idx = 0;
  for (let k = 0; k < reps; k++) {
    for (let j = 0; j < 4; j++) { lengths.push({ activityId: id, idx: idx++, timerS: lenS(k), strokes: 16 + (k > reps / 2 ? 1 : 0), stroke: opts.stroke ?? 'freestyle', cadence: 30, active: true }); timer += lenS(k); }
    if (k < reps - 1) { lengths.push({ activityId: id, idx: idx++, timerS: opts.restS ?? 20, strokes: null, stroke: null, cadence: null, active: false }); timer += opts.restS ?? 20; }
  }
  const a: Activity = { id, source: 'garmin_export', startUtc: `${day}T08:00:00.000Z`, utcOffsetMin: 0, sport: 'swim_pool', rawSport: 'swim_pool',
    deviceKey: 'test', timerS: timer, elapsedS: timer, distanceM: reps * 100, poolLengthM: 25, avgHr: 135, hrCoverage: 1, load: 50,
    rawPath: `raw/${id}.fit`, calcVersion: CALC_VERSION, deletedAt: null };
  openAnalyzed(paths(root).analyzedDb).insertActivity(a, lengths);
}

/** A pool swim of long reps: one list per rep, with the seconds for each 100 m. */
export function addPacedSwim(root: string, id: string, day: string, reps: number[][]): void {
  const lengths: Length[] = [];
  let timer = 0, idx = 0;
  reps.forEach((parts, k) => {
    for (const p of parts) for (let j = 0; j < 4; j++) { lengths.push({ activityId: id, idx: idx++, timerS: p / 4, strokes: 16 + k, stroke: 'freestyle', cadence: 30, active: true }); timer += p / 4; }
    if (k < reps.length - 1) { lengths.push({ activityId: id, idx: idx++, timerS: 60, strokes: null, stroke: null, cadence: null, active: false }); timer += 60; }
  });
  const a: Activity = { id, source: 'garmin_export', startUtc: `${day}T08:00:00.000Z`, utcOffsetMin: 0, sport: 'swim_pool', rawSport: 'swim_pool',
    deviceKey: 'test', timerS: timer, elapsedS: timer, distanceM: reps.flat().length * 100, poolLengthM: 25, avgHr: 135, hrCoverage: 1, load: 50,
    rawPath: `raw/${id}.fit`, calcVersion: CALC_VERSION, deletedAt: null };
  openAnalyzed(paths(root).analyzedDb).insertActivity(a, lengths);
}

/** A pool swim of several blocks, [reps, metres] each, with a 20 s rest after every rep. Lengths take 30 s per 25 m. */
export function addBlockSwim(root: string, id: string, day: string, blocks: [number, number, string?][]): void {
  const lengths: Length[] = [];
  let timer = 0, idx = 0;
  const rep = blocks.flatMap(([n, m, s]) => Array<[number, string]>(n).fill([m, s ?? 'freestyle']));
  rep.forEach(([m, s], k) => {
    for (let j = 0; j < m / 25; j++) { lengths.push({ activityId: id, idx: idx++, timerS: 30, strokes: 18, stroke: s === 'alt' ? (j % 2 ? 'breaststroke' : 'freestyle') : s, cadence: 30, active: true }); timer += 30; }
    if (k < rep.length - 1) { lengths.push({ activityId: id, idx: idx++, timerS: 20, strokes: null, stroke: null, cadence: null, active: false }); timer += 20; }
  });
  const a: Activity = { id, source: 'garmin_export', startUtc: `${day}T08:00:00.000Z`, utcOffsetMin: 0, sport: 'swim_pool', rawSport: 'swim_pool',
    deviceKey: 'test', timerS: timer, elapsedS: timer, distanceM: rep.reduce((s, [m]) => s + m, 0), poolLengthM: 25, avgHr: 135, hrCoverage: 1, load: 50,
    rawPath: `raw/${id}.fit`, calcVersion: CALC_VERSION, deletedAt: null };
  openAnalyzed(paths(root).analyzedDb).insertActivity(a, lengths);
}

/** An open swim; with samples a synthetic FIT file is written into the root, else the raw file is missing. */
export function addOpenSwim(root: string, id: string, day: string, samples?: Parameters<typeof openSwimFit>[0]['samples']): void {
  const rawPath = samples ? join(root, `${id}.fit`) : `raw/${id}.fit`;
  if (samples) writeFileSync(rawPath, openSwimFit({ start: new Date(`${day}T09:00:00Z`), utcOffsetMin: 0, samples, temperatureC: 17 }));
  const a: Activity = { id, source: 'garmin_export', startUtc: `${day}T09:00:00.000Z`, utcOffsetMin: 0, sport: 'swim_open', rawSport: 'swim_open',
    deviceKey: 'test', timerS: 2400, elapsedS: 2400, distanceM: 1500, poolLengthM: null, avgHr: null, hrCoverage: 0, load: null,
    rawPath, calcVersion: CALC_VERSION, deletedAt: null };
  openAnalyzed(paths(root).analyzedDb).insertActivity(a, []);
}

/** The swimmer fixture, a goal of 90 x 100 m, three rep swims (the newest fades) and an older swim of several blocks with the athlete's account. */
export function makeRepRoot(sendoffs?: { reps: number; sendoffS: number }[]): string {
  const root = makeRoot('swimmer');
  openRecords(paths(root).recordsDb).saveGoal({ title: '90 x 100 m freestyle', day: '2027-09-01', details: '', sendoffs });
  addRepSwim(root, 'rep1', '2027-03-20', 6, () => 22);
  addRepSwim(root, 'rep2', '2027-04-03', 8, () => 21.5);
  addRepSwim(root, 'rep3', '2027-04-13', 8, (k) => (k < 3 ? 21 : k < 5 ? 22 : 23));
  addBlockSwim(root, 'blocks', '2027-04-08', [[1, 400], [4, 50], [3, 600], [4, 100], [1, 200, 'alt']]);
  openRecords(paths(root).recordsDb).saveAccount({ activityId: 'blocks', prescribed: true, plan: '400 m warm-up, 3 x 500 m, 4 x 100 m',
    done: '400 m warm-up\n4 x 50 build\n3 x 500 m steady\n4 x 100 m fast\n200 m cool-down', felt: 'Felt fine' });
  return root;
}

/** 1600 m at 1 s steps: 800 m at 1.0 m/s and 30 strokes a minute, a 30 s stop, then 800 m at 0.9 m/s and 26 strokes a minute. */
export function openSwimSamples(): { distanceM: number; cadence: number; hr: number; tempC: number }[] {
  const out = [];
  let d = 0;
  for (let t = 0; d < 1600; t++) {
    const stopped = t >= 400 && t < 430, late = d >= 800;
    if (!stopped) d += late ? 0.9 : 1;
    out.push({ distanceM: d, cadence: stopped ? 0 : late ? 26 : 30, hr: 130, tempC: 17 });
  }
  return out;
}

/** The swimmer fixture and six open swims without files. Five have a water temperature from the athlete, one has none. A target of 12 °C is stored. */
export function makeColdRoot(): string {
  const root = makeRoot('swimmer');
  const r = openRecords(paths(root).recordsDb);
  const swims: [string, string, number | null][] = [['c1', '2027-04-11', 11.5], ['c2', '2027-04-02', 13], ['c3', '2027-03-14', 16], ['c4', '2027-02-20', 17.5], ['c5', '2027-01-30', 21], ['c6', '2027-01-10', null]];
  for (const [id, day, t] of swims) {
    addOpenSwim(root, id, day);
    r.saveSwimFact({ activityId: id, ...(t === null ? {} : { waterTempC: t, tempSource: id === 'c1' ? 'thermometer' : 'official' }) });
  }
  r.setSetting('cold_target_c', '12');
  return root;
}

/** The swimmer fixture and one open swim of the last day. The watch counted no strokes and the athlete says it was not on the wrist. */
export function makeWatchOffRoot(): string {
  const root = makeRoot('swimmer');
  addOpenSwim(root, 'boat1', '2027-04-13', Array.from({ length: 200 }, (_, i) => ({ distanceM: i * 3, cadence: 0 })));
  openRecords(paths(root).recordsDb).saveSwimFact({ activityId: 'boat1', watchWorn: false, waterTempC: 14.5, tempSource: 'official' });
  return root;
}
