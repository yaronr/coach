import type { AnalyzedStore } from './store/analyzed.js';
import type { RecordsStore } from './store/records.js';
import type { Sport } from './types.js';
import { zoneOf } from './profile.js';
import { addDays, daysBetween, localDay, weekStart } from './metrics/time.js';
import { round } from './swimreview.js';

export const ACTIVITY_NOTES = {
  load: 'Load exists only when the activity has heart-rate zones. A session without a load is still training.',
  strength: 'A strength or pilates session with no load still counts as training. Count it with its time.',
  check: 'Check these sessions before advice on load or on the timing of a hard swim.',
  detail: 'For the sets, exercises, laps and running form of one session, call activity_detail with its id.',
};

/** One answer lists at most 200 rows; `offset` gives the next ones. Weeks and types are computed on all rows of the window. */
export const MAX_LIST = 200;
/** A longer window has no week table: the tool `history` has months, quarters and years. */
const MAX_WEEK_DAYS = 366;

const SPORT_TYPE: Record<Exclude<Sport, 'other'>, string> = { swim_pool: 'pool swim', swim_open: 'open-water swim', strength: 'strength', run: 'run', ride: 'ride' };
const OTHER_BY_GROUP: Record<string, string> = { walking: 'walk', hiking: 'hike', kayaking: 'kayak', swimming: 'swim' };

/** A plain label of an activity, from our sport and Garmin's raw type ("group/type"). */
export function activityType(sport: Sport, rawSport: string): string {
  if (sport !== 'other') return SPORT_TYPE[sport];
  const [group = '', kind = ''] = rawSport.toLowerCase().split('/');
  if (kind === 'pilates') return 'pilates';
  if (group === 'training' && kind === 'cardiotraining') return 'cardio';
  return OTHER_BY_GROUP[group] ?? 'other';
}

/** Local "HH:MM" of a start. The activity's own offset wins; the zone is used when it is null. */
export const startOf = (utc: string, offsetMin: number | null, zone: string): string => offsetMin !== null
  ? new Date(new Date(utc).getTime() + offsetMin * 60000).toISOString().slice(11, 16)
  : new Intl.DateTimeFormat('en-GB', { timeZone: zone, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(new Date(utc));

const byTime = (m: Map<string, { sessions: number; timerS: number }>) =>
  [...m].map(([type, v]) => ({ type, ...v })).sort((x, y) => y.timerS - x.timerS || x.type.localeCompare(y.type));

/** Every activity of the last days, all sports, with the time per week and per type. */
export function activities(a: AnalyzedStore, r: RecordsStore, now: Date, days = 28, sport?: string, range?: { from: string; to: string }, offset = 0): object {
  const zone = zoneOf(r);
  const today = localDay(now.toISOString(), null, zone);
  const from = range?.from ?? addDays(today, -(days - 1)), to = range?.to ?? today;
  const want = sport?.trim().toLowerCase();
  const rows = a.activities({}).filter((x) => !x.deletedAt)
    .map((x) => {
      const type = activityType(x.sport, x.rawSport);
      // A swim without the watch on the athlete has no heart rate of its own, as in swim_review.
      const off = x.sport === 'swim_open' && r.swimFact(x.id)?.watchWorn === false;
      return { x, type, day: localDay(x.startUtc, x.utcOffsetMin, zone), avgHr: off ? null : x.avgHr, load: off ? null : x.load };
    })
    .filter((y) => y.day >= from && y.day <= to && (!want || y.x.sport.toLowerCase() === want || y.type === want))
    .sort((p, q) => q.x.startUtc.localeCompare(p.x.startUtc));
  const list = rows.slice(offset, offset + MAX_LIST).map((y) => ({ id: y.x.id, day: y.day, start: startOf(y.x.startUtc, y.x.utcOffsetMin, zone), sport: y.x.sport, type: y.type,
    timerS: y.x.timerS, distanceKm: y.x.distanceM === null ? null : y.x.distanceM / 1000, avgHr: y.avgHr, load: y.load }));
  const weeks = [];
  const longRange = daysBetween(from, to) > MAX_WEEK_DAYS;
  if (!longRange) for (let ws = weekStart(from); ws <= weekStart(to); ws = addDays(ws, 7)) {
    const inWeek = rows.filter((y) => y.day >= ws && y.day <= addDays(ws, 6));
    const m = new Map<string, { sessions: number; timerS: number }>();
    for (const y of inWeek) { const v = m.get(y.type) ?? { sessions: 0, timerS: 0 }; v.sessions++; v.timerS += y.x.timerS; m.set(y.type, v); }
    const loads = inWeek.filter((y) => y.load !== null);
    weeks.push({ weekStart: ws, byType: byTime(m), totalS: inWeek.reduce((s, y) => s + y.x.timerS, 0), sessions: inWeek.length,
      load: loads.reduce((s, y) => s + y.load!, 0), withLoad: loads.length });
  }
  const all = new Map<string, { sessions: number; timerS: number; lastDay: string }>();
  for (const y of rows) {
    const v = all.get(y.type) ?? { sessions: 0, timerS: 0, lastDay: y.day };
    v.sessions++; v.timerS += y.x.timerS; if (y.day > v.lastDay) v.lastDay = y.day;
    all.set(y.type, v);
  }
  const byType = [...all].map(([type, v]) => ({ type, ...v, daysSince: daysBetween(v.lastDay, today) })).sort((x, y) => y.timerS - x.timerS || x.type.localeCompare(y.type));
  const next = offset + list.length < rows.length ? offset + list.length : null;
  return round({ today, from, to, list, list_total: rows.length, ...(next !== null ? { next_offset: next } : {}), weeks: longRange ? null : weeks, byType, notes: [...(longRange ? ['This range is longer than a year, so it has no week table. For trends use history.'] : []), ACTIVITY_NOTES.load, ACTIVITY_NOTES.strength, ACTIVITY_NOTES.check, ACTIVITY_NOTES.detail] });
}
