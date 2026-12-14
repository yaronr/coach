import type { AnalyzedStore } from './store/analyzed.js';
import type { RecordsStore } from './store/records.js';
import type { Note, Sport } from './types.js';
import { coverage } from './metrics/coverage.js';
import { normalRange, type Range } from './metrics/range.js';
import { strokeStats, type StrokeStats } from './metrics/swim.js';
import { addDays, daysBetween, localDay } from './metrics/time.js';
import { newestDataDay } from './metrics/newest.js';

export interface ProfileSummary { asOf: string; newestActivityDay: string | null; newestDataDay: string | null; stale: boolean; windowEnd: string;
  sportsMix: { sport: Sport; sessions: number; hours: number }[];
  swim: { sessions: number; km: number; longestHours: number | null; poolShare: number } | null;
  wellness: { restingHr: Range | null; hrvMs: Range | null; sleepH: Range | null };
  stroke: StrokeStats | null; coverage: ReturnType<typeof coverage>; notes: Note[]; confirmed: boolean }

export function zoneOf(r: RecordsStore): string {
  return r.setting('timezone') ?? Intl.DateTimeFormat().resolvedOptions().timeZone;
}

const round1 = (x: number) => Math.round(x * 10) / 10;

export function profileSummary(a: AnalyzedStore, r: RecordsStore, now: Date): ProfileSummary {
  const zone = zoneOf(r);
  const realToday = localDay(now.toISOString(), null, zone);
  const acts = a.activities({}).filter((x) => !x.deletedAt);
  const withDay = acts.map((x) => ({ x, day: localDay(x.startUtc, x.utcOffsetMin, zone) }));
  const newest = withDay.reduce<string | null>((m, y) => (m === null || y.day > m ? y.day : m), null);
  const allWellness = a.wellness('0000-01-01', '9999-12-31');
  const newestAny = newestDataDay(acts, allWellness, zone);
  // Stale data: every windowed value is computed as of the newest data day, the same as the pages.
  const stale = newestAny !== null && daysBetween(newestAny, realToday) > 28;
  const today = stale ? newestAny! : realToday;
  const yearAgo = addDays(today, -365);
  const lastYear = withDay.filter((y) => y.day > yearAgo && y.day <= today);

  const mix = new Map<Sport, { sessions: number; s: number }>();
  for (const { x } of lastYear) {
    const m = mix.get(x.sport) ?? { sessions: 0, s: 0 };
    m.sessions++; m.s += x.timerS;
    mix.set(x.sport, m);
  }
  const sportsMix = [...mix].map(([sport, m]) => ({ sport, sessions: m.sessions, hours: round1(m.s / 3600) }))
    .sort((p, q) => q.hours - p.hours);

  const swims = lastYear.filter(({ x }) => x.sport === 'swim_pool' || x.sport === 'swim_open').map(({ x }) => x);
  const swim = swims.length === 0 ? null : {
    sessions: swims.length,
    km: round1(swims.reduce((t, x) => t + (x.distanceM ?? 0), 0) / 1000),
    longestHours: round1(Math.max(...swims.map((x) => x.timerS)) / 3600),
    poolShare: Math.round((swims.filter((x) => x.sport === 'swim_pool').length / swims.length) * 100) / 100,
  };

  const wellness = a.wellness(addDays(today, -400), today);
  const rangeOf = (pick: (w: (typeof wellness)[number]) => number | null) =>
    normalRange(wellness.map((w) => ({ day: w.day, v: pick(w) })), today);

  const poolActs = acts.filter((x) => x.sport === 'swim_pool' && x.startUtc >= addDays(today, -60));
  const stroke = strokeStats(acts, a.lengths(poolActs.map((x) => x.id)), today, zone);

  return {
    asOf: now.toISOString(),
    newestActivityDay: newest,
    newestDataDay: newestAny,
    stale,
    windowEnd: today,
    sportsMix, swim,
    wellness: { restingHr: rangeOf((w) => w.restingHr), hrvMs: rangeOf((w) => w.hrvMs), sleepH: rangeOf((w) => w.sleepH) },
    stroke,
    coverage: coverage(acts, allWellness),
    notes: r.notes(),
    confirmed: r.setting('profile_confirmed') === 'true',
  };
}
