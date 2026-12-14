import { describe, expect, test } from 'vitest';
import { decodeFit } from '../src/fit/decode.js';
import { hrvFit, junkFile, monitoringFit, poolSwimFit, settingsFit, sleepFit } from './fixtures/make-fit.js';

const ZONE = 'Europe/Athens';
const lengths = [{ timerS: 28, strokes: 14, stroke: 'freestyle' }, { timerS: 20, strokes: 0, stroke: 'drill', active: false }];
const base = { start: new Date('2027-04-11T21:30:00Z'), utcOffsetMin: 120, poolLengthM: 25, lengths };

function act(buf: Buffer) {
  const d = decodeFit(buf, ZONE);
  if (d.kind !== 'activity') throw new Error('not an activity: ' + d.kind);
  return d;
}

describe('decodeFit', () => {
  test('pool swim: sport, offset, lengths, load', () => {
    const d = act(poolSwimFit({ ...base, hrZoneS: [0, 600, 1200, 600, 0, 0, 0] }));
    expect(d.activity).toMatchObject({ sport: 'swim_pool', utcOffsetMin: 120, poolLengthM: 25, load: 80 });
    expect(d.lengths.map((l) => l.active)).toEqual([true, false]);
    expect(d.lengths[0]).toMatchObject({ strokes: 14, stroke: 'freestyle' });
  });
  test('no heart rate gives load null and coverage 0', () => {
    const d = act(poolSwimFit({ ...base, hrZoneS: [0, 600, 1200, 600, 0, 0, 0], hr: false }));
    expect(d.activity.load).toBeNull();
    expect(d.activity.hrCoverage).toBe(0);
  });
  test('same start, device and sport give the same id', () => {
    expect(act(poolSwimFit(base)).activity.id).toBe(act(poolSwimFit({ ...base, lengths: [] })).activity.id);
    expect(act(poolSwimFit({ ...base, serial: 2 })).activity.id).not.toBe(act(poolSwimFit(base)).activity.id);
  });
  test('sleep belongs to the local day the athlete woke up', () => {
    const d = decodeFit(sleepFit({ levels: [
      { at: new Date('2027-04-12T20:40:00Z'), level: 'light' },
      { at: new Date('2027-04-12T22:40:00Z'), level: 'deep' },
      { at: new Date('2027-04-13T01:00:00Z'), level: 'rem' },
      { at: new Date('2027-04-13T03:20:00Z'), level: 'awake' },
    ] }), ZONE);
    if (d.kind !== 'wellness') throw new Error('kind');
    expect(d.days[0]).toMatchObject({ day: '2027-04-13', sleepH: 6.7 });
  });
  test('monitoring and HRV files give wellness days', () => {
    const m = decodeFit(monitoringFit({ day: new Date('2027-04-12T10:00:00Z'), restingHr: 52 }), ZONE);
    const h = decodeFit(hrvFit({ at: new Date('2027-04-13T04:00:00Z'), lastNightAverage: 48 }), ZONE);
    expect(m).toMatchObject({ kind: 'wellness', days: [{ day: '2027-04-12', restingHr: 52 }] });
    expect(h).toMatchObject({ kind: 'wellness', days: [{ day: '2027-04-13', hrvMs: 48 }] });
  });
  test('a text file is skipped as not_fit; a settings file as other_file_type', () => {
    expect(decodeFit(junkFile(), ZONE)).toEqual({ kind: 'skipped', reason: 'not_fit' });
    expect(decodeFit(settingsFit(), ZONE)).toEqual({ kind: 'skipped', reason: 'other_file_type' });
  });
});
