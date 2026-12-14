import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Encoder, Profile } from '@garmin/fitsdk';
import { expect, test } from 'vitest';
import { ACTIVITY_NOTES } from '../src/activities.js';
import { activityDetail, connectOf, exerciseOf, hrRiseForSamePacePct, MUSCLES, NOTES, plainWords, readActivityFile, runOf, strengthOf, zonesOf } from '../src/activitydetail.js';
import { buildTools, INPUT_SCHEMAS, TOOL_DESCRIPTIONS } from '../src/index.js';
import { paths } from '../src/paths.js';
import { openAnalyzed } from '../src/store/analyzed.js';
import { openRecords } from '../src/store/records.js';
import { CALC_VERSION, type Activity, type Sport } from '../src/types.js';

const T0 = new Date('2027-04-14T06:00:00Z');
const at = (s: number) => new Date(T0.getTime() + s * 1000);

// ---- synthetic decoded messages ----------------------------------------------------------------
interface S { type?: 'active' | 'rest'; cat?: (string | undefined)[]; sub?: (number | null)[]; reps?: number; kg?: number; dur?: number }
/** Sets in time order. Each active set is followed by a rest set. */
function sets(list: S[], restS = 60): any[] {
  const out: any[] = [];
  let t = 0, i = 0;
  for (const s of list) {
    out.push({ setType: s.type ?? 'active', startTime: at(t), duration: s.dur ?? 20, repetitions: s.reps ?? 10, weight: s.kg ?? 0, category: s.cat, categorySubtype: s.sub, messageIndex: i++ });
    t += s.dur ?? 20;
    out.push({ setType: 'rest', startTime: at(t), duration: restS, messageIndex: i++ });
    t += restS;
  }
  return out;
}
const bench: S = { cat: ['benchPress', 'pushUp', 'flye'], sub: [null, 0, 0] };
const latPull: S = { cat: ['pullUp', 'pullUp'], sub: [13, 0] };
const pull: S = { cat: ['pullUp'], sub: [null] };
const cross: S = { cat: ['flye'], sub: [0] };

test('strength: names, grouping order, unnamed sets, weights, rest and muscles', () => {
  const m = { setMesgs: sets([{ ...bench, kg: 40, reps: 8 }, latPull, { ...bench, kg: 50, reps: 5 }, pull, { cat: undefined }, { cat: ['unknown'], sub: [null] }, cross, latPull]) };
  const r = strengthOf(m, null)!;
  const b = r.block as any;
  expect(b.activeSets).toBe(8);
  expect(b.totalReps).toBe(8 + 10 + 5 + 10 + 10 + 10 + 10 + 10);
  expect(b.unnamedSets).toBe(2);
  expect(b.exercises.map((e: any) => [e.exercise, e.category, e.sets, e.firstSet])).toEqual([
    ['bench press', 'benchPress', 2, 1], ['lat pulldown', 'pullUp', 2, 2], ['pull up', 'pullUp', 1, 4], ['cable crossover', 'flye', 1, 7]]);
  expect(b.exercises[0]).toMatchObject({ reps: 13, topKg: 50, volumeKg: 8 * 40 + 5 * 50 });
  expect(b.exercises[1]).toMatchObject({ topKg: null, volumeKg: null });
  expect(b.volumeKg).toBe(570);
  expect(b.workS).toBe(160);
  expect(b.restS).toBe(480);
  expect(b.avgRestS).toBe(60);
  expect(b.sets[0]).toEqual({ n: 1, exercise: 'bench press', reps: 8, kg: 40, workS: 20, restAfterS: 60 });
  expect(b.sets[1].kg).toBeNull();
  expect(b.sets[4]).toMatchObject({ exercise: null });
  // Muscles: bench x2 and flye x1 train the chest; pull up and lat pulldown x3 train the back.
  expect(b.muscles.find((x: any) => x.group === 'chest')).toEqual({ group: 'chest', sets: 3, primarySets: 3 });
  expect(b.muscles.find((x: any) => x.group === 'back')).toEqual({ group: 'back', sets: 3, primarySets: 3 });
  expect(b.muscles.find((x: any) => x.group === 'biceps')).toEqual({ group: 'biceps', sets: 3, primarySets: 0 });
  expect(b.muscles.find((x: any) => x.group === 'shoulders')).toEqual({ group: 'shoulders', sets: 3, primarySets: 0 });
  expect(b.garminConnect).toBeNull();
  expect(b.namesMatchConnect).toBeNull();
  expect(r.notes).toContain(NOTES.namesFile);
  expect(r.notes).toContain(NOTES.noWeight);
});

test('strength: weight 0 is null and all weights 0 give a null volume', () => {
  const b = strengthOf({ setMesgs: sets([bench, bench]) }, null)!.block as any;
  expect(b.volumeKg).toBeNull();
  expect(b.exercises[0].volumeKg).toBeNull();
  expect(b.sets.every((x: any) => x.kg === null)).toBe(true);
});

test('strength: the last set has no rest after it; no active set gives no block', () => {
  const m = { setMesgs: sets([bench]).slice(0, 1) };
  expect((strengthOf(m, null)!.block as any).sets[0].restAfterS).toBeNull();
  expect((strengthOf(m, null)!.block as any).avgRestS).toBeNull();
  expect(strengthOf({ setMesgs: [] }, null)).toBeNull();
  expect(strengthOf({}, null)).toBeNull();
});

test('strength: sets sort by start time and the list stops at 120 rows', () => {
  const many = sets(Array.from({ length: 130 }, () => bench));
  const r = strengthOf({ setMesgs: [...many].reverse() }, null)!;
  expect((r.block as any).activeSets).toBe(130);
  expect((r.block as any).sets).toHaveLength(120);
  expect(r.notes).toContain(NOTES.setsCut);
});

test('exercise names: subtype 0 is valid, an unknown subtype falls back to the category, camelCase becomes words', () => {
  expect(exerciseOf({ category: ['flye'], categorySubtype: [0] })).toEqual({ exercise: 'cable crossover', category: 'flye' });
  expect(exerciseOf({ category: ['pullUp'], categorySubtype: [13] })?.exercise).toBe('lat pulldown');
  expect(exerciseOf({ category: ['benchPress'], categorySubtype: [9999] })?.exercise).toBe('bench press');
  expect(exerciseOf({ category: ['benchPress', 'x'], categorySubtype: [null] })?.exercise).toBe('bench press');
  expect(exerciseOf({ category: ['unknown'] })).toBeNull();
  expect(exerciseOf({})).toBeNull();
  expect(exerciseOf({ category: [undefined, 'pullUp'] })).toBeNull();
  expect(plainWords('latPulldown')).toBe('lat pulldown');
  expect(plainWords('CABLE_CROSSOVER')).toBe('cable crossover');
});

test('every Garmin exercise category has a muscle entry', () => {
  const cats = Object.values((Profile as any).types.exerciseCategory) as string[];
  expect(cats).toHaveLength(53);
  for (const c of cats) expect(MUSCLES[c], c).toBeDefined();
  for (const c of Object.keys(MUSCLES)) expect(cats).toContain(c);
});

test('Garmin Connect summary: names, match and mismatch', () => {
  const json = JSON.stringify([{ category: 'BENCH_PRESS', subCategory: null, sets: 2, reps: 18, volumeKg: null },
    { category: 'FLYE', subCategory: 'CABLE_CROSSOVER', sets: 1, reps: 10, volumeKg: 12.5 }, { category: 'UNKNOWN', subCategory: null, sets: 1, reps: 10, volumeKg: null }]);
  const c = connectOf(json)!;
  expect(c.map((x) => x.exercise)).toEqual(['bench press', 'cable crossover', 'unknown']);
  const m = { setMesgs: sets([bench, bench, cross, { cat: undefined }]) };
  const ok = strengthOf(m, c)!;
  expect((ok.block as any).namesMatchConnect).toBe(true);
  expect((ok.block as any).garminConnect).toEqual(c);
  expect(ok.notes).not.toContain(NOTES.namesFile);
  expect(ok.notes).not.toContain(NOTES.namesDiffer);
  const bad = strengthOf({ setMesgs: sets([bench, bench, latPull, { cat: undefined }]) }, c)!;
  expect((bad.block as any).namesMatchConnect).toBe(false);
  expect((bad.block as any).exercises).toHaveLength(2);
  expect(bad.notes).toContain(NOTES.namesDiffer);
  expect(connectOf(null)).toBeNull();
  expect(connectOf('not json')).toBeNull();
  expect(connectOf('[{"category":5}]')).toBeNull();
});

// ---- run ---------------------------------------------------------------------------------------
const session = { avgCadence: 72, avgFractionalCadence: 0.5, avgRunningCadence: 72, avgPower: 250, avgStepLength: 1020, avgStanceTime: 300, avgVerticalOscillation: 90, avgVerticalRatio: 9.2,
  enhancedAvgSpeed: 2.5, totalDistance: 3000, totalTimerTime: 1200 };
const lap = (o: object = {}) => ({ totalDistance: 1000, totalTimerTime: 400, enhancedAvgSpeed: 2.5, avgHeartRate: 130, maxHeartRate: 150, avgRunningCadence: 74, avgFractionalCadence: 0.25, avgPower: 260,
  avgStepLength: 1000, avgStanceTime: 305, avgVerticalOscillation: 92, ...o });
/** One record each 10 s; speed is constant; heart rate rises by `rise` in the second half. */
function records(n: number, rise: number, o: { noHr?: boolean } = {}): any[] {
  return Array.from({ length: n }, (_, i) => ({ timestamp: at(i * 10), enhancedSpeed: 3, ...(o.noHr && i % 2 ? {} : { heartRate: i < n / 2 ? 140 : 140 * (1 + rise) }) }));
}

test('run: cadence in steps per minute, units, laps and the whole-run form', () => {
  const r = runOf({ lapMesgs: [lap(), lap({ avgRunningCadence: undefined, avgCadence: undefined, avgPower: undefined })], recordMesgs: [] }, session, false, 1200);
  const b = r.block as any;
  expect(b).toMatchObject({ treadmill: false, cadenceSpm: 145, powerW: 250, stepLengthM: 1.02, stanceMs: 300, verticalOscillationMm: 90, verticalRatioPct: 9.2 });
  expect(b.paceSPerKm).toBeCloseTo(400, 5);
  expect(b.laps).toHaveLength(2);
  expect(b.laps[0]).toMatchObject({ n: 1, distanceKm: 1, timerS: 400, paceSPerKm: 400, avgHr: 130, maxHr: 150, cadenceSpm: 148.5, powerW: 260, stepLengthM: 1, stanceMs: 305, verticalOscillationMm: 92 });
  expect(b.laps[1]).toMatchObject({ cadenceSpm: null, powerW: null });
  expect(r.notes).toEqual([]);
});

test('run: a field that is absent in the file is null, never 0', () => {
  const b = runOf({ lapMesgs: [], recordMesgs: [] }, { enhancedAvgSpeed: 2, avgPower: 0 }, false, 100).block as any;
  expect(b).toMatchObject({ cadenceSpm: null, powerW: null, stepLengthM: null, stanceMs: null, verticalOscillationMm: null, verticalRatioPct: null, hrRiseForSamePacePct: null, laps: [] });
});

test('run: whole-run values fall back to the records', () => {
  const recs = [{ cadence: 70, fractionalCadence: 0, power: 200, stepLength: 1000, stanceTime: 300, verticalOscillation: 90, verticalRatio: 9 },
    { cadence: 72, fractionalCadence: 0.5, power: 220, stepLength: 1100, stanceTime: 310, verticalOscillation: 94, verticalRatio: 10 }, { cadence: 0 }];
  const b = runOf({ recordMesgs: recs }, {}, false, 100).block as any;
  expect(b).toMatchObject({ cadenceSpm: 142.5, powerW: 210, stepLengthM: 1.05, stanceMs: 305, verticalOscillationMm: 92, verticalRatioPct: 9.5 });
});

test('run: heart rate rise for the same speed', () => {
  const m = { recordMesgs: records(150, 0.1) };
  expect(hrRiseForSamePacePct(m, 1500)).toBeCloseTo(10, 5);
  expect(hrRiseForSamePacePct({ recordMesgs: records(150, 0) }, 1500)).toBeCloseTo(0, 5);
  // A half slower than 10:00 per km (walking or stops) gives null.
  const slow = records(150, 0.1).map((r, i) => (i >= 75 ? { ...r, enhancedSpeed: 1.5 } : r));
  expect(hrRiseForSamePacePct({ recordMesgs: slow }, 1500)).toBeNull();
  expect(hrRiseForSamePacePct(m, 1100)).toBeNull();
  expect(hrRiseForSamePacePct({ recordMesgs: records(150, 0.1, { noHr: true }) }, 1500)).toBeNull();
  expect(hrRiseForSamePacePct({ recordMesgs: [] }, 1500)).toBeNull();
  expect((runOf(m, session, false, 1500).block as any).hrRiseForSamePacePct).toBeCloseTo(10, 5);
  const t = runOf(m, session, true, 1500);
  expect((t.block as any).hrRiseForSamePacePct).toBeNull();
  expect((t.block as any).treadmill).toBe(true);
  expect(t.notes).toEqual([NOTES.treadmill]);
});

test('zones: the session message, any zone count, boundary missing above the last zone', () => {
  const z = zonesOf({ timeInZoneMesgs: [{ referenceMesg: 'set', timeInHrZone: [1, 2] },
    { referenceMesg: 'session', timeInHrZone: [3, 30, 200, 0], hrZoneHighBoundary: [85, 101, 118], timeInPowerZone: [5, 6], powerZoneHighBoundary: [100, 200] }] });
  expect(z.hr).toEqual([{ zone: 0, timeS: 3, upToBpm: 85 }, { zone: 1, timeS: 30, upToBpm: 101 }, { zone: 2, timeS: 200, upToBpm: 118 }, { zone: 3, timeS: 0, upToBpm: null }]);
  expect(z.power).toEqual([{ zone: 0, timeS: 5, upToW: 100 }, { zone: 1, timeS: 6, upToW: 200 }]);
  expect(zonesOf({}).hr).toBeNull();
  expect(zonesOf({ timeInZoneMesgs: [{ referenceMesg: 'lap', timeInHrZone: [1] }] }).hr).toBeNull();
});

// ---- the tool on stored activities ------------------------------------------------------------
const send = (e: Encoder, n: number, m: object) => (e as any).onMesg(n, m);
const M = Profile.MesgNum;

/** A small FIT file: a session, optional laps, sets, records and a time-in-zone message. */
function fit(o: { sport: string; subSport: string; sets?: S[]; laps?: object[]; records?: object[]; session?: object; zones?: object }): Buffer {
  const e = new Encoder();
  send(e, M.FILE_ID, { type: 'activity', manufacturer: 'garmin', product: 1, serialNumber: 99, timeCreated: T0 });
  send(e, M.SESSION, { timestamp: at(1800), startTime: T0, sport: o.sport, subSport: o.subSport, totalTimerTime: 1800, totalElapsedTime: 1800, maxHeartRate: 160, totalTrainingEffect: 2.5, ...o.session });
  for (const l of o.laps ?? []) send(e, M.LAP, { timestamp: at(900), startTime: T0, ...l });
  for (const s of sets(o.sets ?? [])) send(e, M.SET, { timestamp: s.startTime, ...s });
  for (const r of o.records ?? []) send(e, M.RECORD, r);
  if (o.zones) send(e, M.TIME_IN_ZONE, { timestamp: at(1800), referenceMesg: 'session', ...o.zones });
  return Buffer.from(e.close());
}

let n = 0;
function setup() {
  const root = mkdtempSync(join(tmpdir(), 'coach-detail-'));
  const p = paths(root), a = openAnalyzed(p.analyzedDb), r = openRecords(p.recordsDb);
  r.setSetting('timezone', 'UTC');
  const add = (sport: Sport, rawSport: string, buf: Buffer | null, o: Partial<Activity> = {}) => {
    const id = `d${n++}`;
    const rawPath = join(root, `${o.source === 'garmin_api' ? '' : 'x'}${id}.fit`);
    if (buf) writeFileSync(rawPath, buf);
    const act: Activity = { id, source: 'garmin_export', startUtc: T0.toISOString(), utcOffsetMin: 0, sport, rawSport, deviceKey: 'k', timerS: 1800, elapsedS: 1900, distanceM: 5000, poolLengthM: null,
      avgHr: 130, hrCoverage: 1, load: 40, rawPath, calcVersion: CALC_VERSION, deletedAt: null, ...o };
    a.insertActivity(act, []);
    return id;
  };
  return { root, a, r, add, detail: (id: string) => activityDetail(a, r, id) as any };
}

test('strength activity: common part, zones, training effect and the strength block, no NaN', () => {
  const { add, detail } = setup();
  const id = add('strength', 'training/strengthTraining', fit({ sport: 'training', subSport: 'strengthTraining', sets: [bench, latPull, bench],
    zones: { timeInHrZone: [10, 600, 300], hrZoneHighBoundary: [85, 101, 118] } }));
  const d = detail(id);
  expect(d).toMatchObject({ id, day: '2027-04-14', start: '06:00', type: 'strength', sport: 'strength', timerS: 1800, elapsedS: 1900, distanceKm: 5, load: 40, avgHr: 130, maxHr: 160,
    trainingEffect: { aerobic: 2.5, anaerobic: null }, detail: 'ok' });
  expect(d.timerSText).toBe('30:00');
  expect(d.zones.hr).toHaveLength(3);
  expect(d.zones.hr[1]).toMatchObject({ zone: 1, timeS: 600, timeSText: '10:00', upToBpm: 101 });
  expect(d.zones.power).toBeNull();
  expect(d.strength.activeSets).toBe(3);
  expect(d.strength.exercises.map((e: any) => e.exercise)).toEqual(['bench press', 'lat pulldown']);
  expect(d.strength.avgRestSText).toBe('1:00');
  expect(d.notes).toContain(NOTES.namesFile);
  expect(d.run).toBeUndefined();
  expect(JSON.stringify(d)).not.toMatch(/NaN|undefined|Infinity/);
  expect(JSON.stringify(d)).not.toMatch(/serial/i);
});

test('strength activity from the API: the Connect summary is found by the file name and by the stored mapping', () => {
  const { a, add, detail } = setup();
  const buf = fit({ sport: 'training', subSport: 'strengthTraining', sets: [bench, bench, cross] });
  const summary = JSON.stringify([{ category: 'BENCH_PRESS', subCategory: null, sets: 2, reps: 20, volumeKg: null }, { category: 'FLYE', subCategory: 'CABLE_CROSSOVER', sets: 1, reps: 10, volumeKg: null }]);
  const byName = add('strength', 'training/strengthTraining', buf, { source: 'garmin_api' });
  a.setMeta(`exsum:${byName}`, 'ignored');
  expect(detail(byName).strength.garminConnect).toBeNull();
  // The raw file of a synced activity is named <remoteId>.fit: here the id d<n> is not digits, so use the mapping.
  const mapped = add('strength', 'training/strengthTraining', buf, { source: 'garmin_api' });
  a.setMeta(`remote_of:${mapped}`, '555');
  a.setMeta('exsum:555', summary);
  const d = detail(mapped);
  expect(d.strength.namesMatchConnect).toBe(true);
  expect(d.strength.garminConnect.map((x: any) => x.exercise)).toEqual(['bench press', 'cable crossover']);
  a.setMeta('exsum:555', JSON.stringify([{ category: 'SQUAT', subCategory: null, sets: 3, reps: 30, volumeKg: null }]));
  const e = detail(mapped);
  expect(e.strength.namesMatchConnect).toBe(false);
  expect(e.notes).toContain(NOTES.namesDiffer);
  expect(e.strength.exercises.map((x: any) => x.exercise)).toEqual(['bench press', 'cable crossover']);
});

test('the file name <digits>.fit of a garmin_api activity gives the remote id', () => {
  const { root, a, r } = setup();
  const buf = fit({ sport: 'training', subSport: 'strengthTraining', sets: [bench] });
  writeFileSync(join(root, '777.fit'), buf);
  a.insertActivity({ id: 'api1', source: 'garmin_api', startUtc: T0.toISOString(), utcOffsetMin: 0, sport: 'strength', rawSport: 'training/strengthTraining', deviceKey: 'k', timerS: 10, elapsedS: 10,
    distanceM: null, poolLengthM: null, avgHr: null, hrCoverage: 0, load: null, rawPath: join(root, '777.fit'), calcVersion: CALC_VERSION, deletedAt: null }, []);
  a.setMeta('exsum:777', JSON.stringify([{ category: 'BENCH_PRESS', subCategory: null, sets: 1, reps: 10, volumeKg: null }]));
  expect((activityDetail(a, r, 'api1') as any).strength.namesMatchConnect).toBe(true);
});

test('an export activity that sync matched as a duplicate has only the remote: key and still gets the Connect summary', () => {
  const { a, r, add } = setup();
  const id = add('strength', 'training/strengthTraining', fit({ sport: 'training', subSport: 'strengthTraining', sets: [bench] }));
  a.setMeta('remote:4242', id);
  a.setMeta('exsum:4242', JSON.stringify([{ category: 'BENCH_PRESS', subCategory: null, sets: 1, reps: 10, volumeKg: null }]));
  expect((activityDetail(a, r, id) as any).strength.namesMatchConnect).toBe(true);
});

test('swim with a missing raw file: the missing-file note and the swim_review note', () => {
  const { add, detail } = setup();
  const d = detail(add('swim_pool', 'swimming/lapSwimming', null));
  expect(d.detail).toBe('none');
  expect(d.notes).toEqual([NOTES.none, NOTES.swim]);
});

test('run activity: run block with laps, outdoor heart rate rise, treadmill note', () => {
  const { add, detail } = setup();
  const recs = records(150, 0.1);
  const outdoor = detail(add('run', 'running/generic', fit({ sport: 'running', subSport: 'generic', session: { ...session, totalTimerTime: 1800 }, laps: [lap(), lap()], records: recs }), { timerS: 1800 }));
  expect(outdoor.run.treadmill).toBe(false);
  expect(outdoor.run.laps).toHaveLength(2);
  expect(outdoor.run.hrRiseForSamePacePct).toBeCloseTo(10, 1);
  expect(outdoor.run.paceSPerKm).toBe(400);
  expect(outdoor.run.paceSPerKmText).toBe('6:40');
  expect(outdoor.strength).toBeUndefined();
  expect(outdoor.notes).not.toContain(NOTES.treadmill);
  const tread = detail(add('run', 'running/treadmill', fit({ sport: 'running', subSport: 'treadmill', session, laps: [lap()], records: recs }), { timerS: 1800 }));
  expect(tread.run.treadmill).toBe(true);
  expect(tread.run.hrRiseForSamePacePct).toBeNull();
  expect(tread.notes).toContain(NOTES.treadmill);
  expect(JSON.stringify(outdoor)).not.toMatch(/NaN|undefined/);
});

test('ride activity: ride block with laps; other sports: plain laps', () => {
  const { add, detail } = setup();
  const ride = detail(add('ride', 'cycling/generic', fit({ sport: 'cycling', subSport: 'generic', session: { enhancedAvgSpeed: 8, avgCadence: 85, avgPower: 180 }, laps: [{ totalDistance: 10000, totalTimerTime: 1200, enhancedAvgSpeed: 7.5, avgHeartRate: 140, avgCadence: 80, avgPower: 170 }] })));
  expect(ride.ride).toMatchObject({ speedKmh: 28.8, cadenceRpm: 85, powerW: 180 });
  expect(ride.ride.laps[0]).toEqual({ n: 1, distanceKm: 10, timerS: 1200, timerSText: '20:00', speedKmh: 27, avgHr: 140, cadenceRpm: 80, powerW: 170 });
  const walk = detail(add('other', 'walking/generic', fit({ sport: 'walking', subSport: 'generic', laps: [{ totalDistance: 1000, totalTimerTime: 600, avgHeartRate: 100 }] })));
  expect(walk.laps).toEqual([{ n: 1, timerS: 600, timerSText: '10:00', distanceKm: 1, avgHr: 100 }]);
  expect(walk.run).toBeUndefined();
});

test('pilates with active sets gets a strength block', () => {
  const { add, detail } = setup();
  const d = detail(add('other', 'fitnessEquipment/pilates', fit({ sport: 'fitnessEquipment', subSport: 'pilates', sets: [{ cat: ['core'], sub: [null] }] })));
  expect(d.strength.activeSets).toBe(1);
  expect(d.type).toBe('pilates');
});

test('swim: common part and a pointer to swim_review, no strength or run block', () => {
  const { add, detail, r } = setup();
  const pool = detail(add('swim_pool', 'swimming/lapSwimming', fit({ sport: 'swimming', subSport: 'lapSwimming', sets: [bench] })));
  expect(pool.notes).toEqual([NOTES.swim]);
  expect(pool.strength).toBeUndefined();
  expect(pool.run).toBeUndefined();
  expect(pool.detail).toBe('ok');
  // A swim without the watch on the athlete has no heart rate of its own.
  const id = add('swim_open', 'swimming/openWater', fit({ sport: 'swimming', subSport: 'openWater', zones: { timeInHrZone: [1, 2] } }));
  r.saveSwimFact({ activityId: id, watchWorn: false });
  const off = detail(id);
  expect(off).toMatchObject({ avgHr: null, load: null, maxHr: null, trainingEffect: null, zones: { hr: null, power: null } });
});

test('missing or unreadable raw file: detail none with a note, unknown or deleted id throws', () => {
  const { a, r, add, detail } = setup();
  const missing = detail(add('strength', 'training/strengthTraining', null));
  expect(missing).toMatchObject({ detail: 'none', timerS: 1800, trainingEffect: null, zones: { hr: null, power: null } });
  expect(missing.notes).toEqual([NOTES.none]);
  expect(missing.strength).toBeUndefined();
  expect(detail(add('run', 'running/generic', Buffer.from('not a fit file'))).detail).toBe('none');
  expect(readActivityFile(join(tmpdir(), 'does-not-exist.fit'))).toBeNull();
  expect(() => detail('nope')).toThrow('Unknown activity');
  const gone = add('strength', 'training/strengthTraining', null, { deletedAt: '2027-01-01T00:00:00.000Z' });
  expect(() => activityDetail(a, r, gone)).toThrow('Unknown activity');
});

test('tool: registered with a schema and descriptions; activities points to it', async () => {
  const root = mkdtempSync(join(tmpdir(), 'coach-detail-tool-'));
  const tools = buildTools(root);
  expect(typeof tools.activity_detail).toBe('function');
  expect(INPUT_SCHEMAS.activity_detail!.safeParse({ activity_id: 'x' }).success).toBe(true);
  expect(INPUT_SCHEMAS.activity_detail!.safeParse({}).success).toBe(false);
  expect(TOOL_DESCRIPTIONS.activity_detail).toMatch(/swim_review/);
  expect(TOOL_DESCRIPTIONS.activities).toContain('call activity_detail with its id');
  expect(ACTIVITY_NOTES.detail).toContain('activity_detail');
  await expect(tools.activity_detail!({ activity_id: 'nope' })).rejects.toThrow('Unknown activity');
});
