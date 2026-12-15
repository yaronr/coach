import type { AnalyzedStore } from './store/analyzed.js';
import type { RecordsStore } from './store/records.js';
import type { Activity, PlannedItem, PlannedPart, PlannedSession } from './types.js';
import { zoneOf } from './profile.js';
import { activityType } from './activities.js';
import { bodySignals } from './bodysignals.js';
import { openFindings, refuseIdentity } from './health/health.js';
import { cssPace100, NOISY } from './metrics/css.js';
import { goalTarget, readiness } from './metrics/readiness.js';
import { fmtPace, repBlocks, repsOf, setsInOrder, type Rep, type RepSet } from './metrics/reps.js';
import { median, mostCommon } from './metrics/swim.js';
import { addDays, daysBetween, localDay, weekStart } from './metrics/time.js';
import { fmtDuration, parseMinSec, round } from './swimreview.js';

export const SESSION_NOTES = {
  proven: 'proven holds what this athlete really swam in the last 8 weeks, for each repeat distance: the fastest set, the one with the most repeats and the latest. Build from these sets, not from a general table. After a break, only the latest set counts.',
  limiter: 'limiterSigns are numbers for a question, not a verdict. A different purpose of the sets can explain each of them.',
  estimate: 'Times with estimate: true use the athlete\'s recent pace. Times with a send-off or a target pace are exact.',
  flags: 'The limits behind these flags are a coach judgement, not science. The athlete can decide to go on after you say the reason. A problem must be fixed.',
  break: 'The athlete had a break. Paces and numbers from before it are old. Build from the swims after it, with easy swims, technique and a short even test set.',
  noCss: 'No CSS test is stored. Use proven paces and effort words, or put a CSS test in the next session.',
};

/** Coach judgements. */
const WINDOW = 56, SPIKE = 1.1, WEEK_JUMP = 1.2, FASTER_THAN_PROVEN_S = 3, MIN_REST_S = 5, STALE_DAYS = 28;
/** A break is 14 days or more with no swim. It matters for the first 4 swims after it. The first swims back are at most half as long again as the longest one since. */
const BREAK_DAYS = 14, SWIMS_BACK = 4, BACK_JUMP = 1.5, FIRST_BACK_M = 1500;
/** Margin: real rest at the goal send-off. Under 10 s the athlete needs more speed; over 15 s the pace can drop to allow more repeats. */
const LOW_MARGIN_S = 10, FADES_S = 2;
/** The product line for cold water (coach-open-water): the coach writes no session below it. */
const COLD_C = 18;
/** The upper end of what world-class coaches use in one session (Tonnessen 2024, set-design.md), and the longest single hard repeat. More is only normal for an athlete who did it before. */
const MAX_THRESHOLD_S = 40 * 60, MAX_HARD_S = 20 * 60, MAX_HARD_REP_S = 5 * 60;
const BREATH = /hypoxi|apn(o)?ea|underwater|lung[- ]capacity|breath control|breath[- ]?hold|hold (your |the )?breath|no[- ]breath|without (a )?breath|hyperventilat|breath\w* every (7|8|9|[1-9]\d|seven|eight|nine)/i;
const BREATH_OK = /\b(never|no|not|don't) (hold|breath[- ]?hold)\w*( (your|the))?( breath)?/gi;
const HARD = new Set(['threshold', 'hard', 'max']);
const EASIER: Record<PlannedItem['effort'], number> = { easy: 1.06, steady: 1, threshold: 0.97, hard: 0.95, max: 0.9, drill: 1.25 };

const pools = (acts: Activity[]) => acts.filter((x) => x.sport === 'swim_pool' && x.poolLengthM);
const isSwim = (x: Activity) => x.sport === 'swim_pool' || x.sport === 'swim_open';
const dayIn = (zone: string) => (x: Activity) => localDay(x.startUtc, x.utcOffsetMin, zone);

interface Proven { distanceM: number; day: string; activityId: string; poolLengthM: number; stroke: string; reps: number; avgPace100S: number; firstPace100S: number; lastPace100S: number; fade100S: number; restS: number | null; cycleS: number | null; strokesPerLengthFirst: number | null; strokesPerLengthLast: number | null; beforeBreak?: true }
interface Break { days: number; from: string; to: string | null; swimsSince: number }
interface Facts { zone: string; today: string; acts: Activity[]; day: (x: Activity) => string; stroke: string | null; repsById: Map<string, Rep[]>; brk: Break | null; sets: Proven[]; proven: { distanceM: number; sets: number; fastest: Proven; mostReps: Proven; latest: Proven }[]; typicalPace100S: number | null;
  css: { day: string; ageDays: number; pace100S: number } | null }

/** What the athlete swam in the last 8 weeks, in the form that a set needs. */
function factsOf(a: AnalyzedStore, r: RecordsStore, now: Date): Facts {
  const zone = zoneOf(r), today = localDay(now.toISOString(), null, zone), day = dayIn(zone);
  const acts = a.activities({}).filter((x) => !x.deletedAt && day(x) <= today);
  const recent = pools(acts).filter((x) => daysBetween(day(x), today) <= WINDOW);
  const lengths = recent.length ? a.lengths(recent.map((x) => x.id)) : [];
  const clean = lengths.filter((l) => l.active && l.stroke !== null && !NOISY.has(l.stroke));
  const stroke = mostCommon(clean.map((l) => l.stroke as string));
  const byId = new Map<string, typeof lengths>();
  for (const l of lengths) { const v = byId.get(l.activityId); if (v) v.push(l); else byId.set(l.activityId, [l]); }
  const repsById = new Map(recent.map((x) => [x.id, repsOf(x, byId.get(x.id) ?? [])] as const));
  // The newest break of the window that still matters. `to` null: the athlete is not back yet.
  const days = [...new Set(acts.filter((x) => isSwim(x) && daysBetween(day(x), today) <= WINDOW + STALE_DAYS).map(day))].sort();
  let brk: Break | null = null;
  days.forEach((d, i) => { const next = days[i + 1] ?? null, n = daysBetween(d, next ?? today); if (n >= BREAK_DAYS) brk = { days: n, from: d, to: next, swimsSince: acts.filter((x) => isSwim(x) && day(x) > d).length }; });
  const b = brk as Break | null;
  brk = b && b.swimsSince < SWIMS_BACK ? b : null;
  const old = (d: string) => (brk !== null && d <= (brk as Break).from ? { beforeBreak: true as const } : {});
  const sets: Proven[] = recent.flatMap((x) => setsInOrder(repsById.get(x.id)!).filter((s) => s.stroke === stroke).map((s: RepSet) => ({ distanceM: s.distanceM, day: day(x), activityId: x.id, poolLengthM: x.poolLengthM!, stroke: s.stroke, reps: s.reps.length,
    avgPace100S: s.avgPace100S, firstPace100S: s.firstPace100S, lastPace100S: s.lastPace100S, fade100S: s.fade100S, restS: s.restS, cycleS: s.cycleS, strokesPerLengthFirst: s.splFirst, strokesPerLengthLast: s.splLast, ...old(day(x)) })));
  const distances = [...new Set(sets.map((s) => s.distanceM))].sort((m, n) => m - n);
  const proven = distances.map((distanceM) => {
    const g = sets.filter((s) => s.distanceM === distanceM);
    return { distanceM, sets: g.length, fastest: g.reduce((m, s) => (s.avgPace100S < m.avgPace100S ? s : m)), mostReps: g.reduce((m, s) => (s.reps > m.reps || (s.reps === m.reps && s.day > m.day) ? s : m)), latest: g.reduce((m, s) => (s.day > m.day || (s.day === m.day && s.reps > m.reps) ? s : m)) };
  });
  const poolOf = new Map(recent.map((x) => [x.id, x.poolLengthM!]));
  const test = r.latestCssTest(), pace = test && cssPace100(test.t400S, test.t200S);
  const dayOf = new Map(recent.map((x) => [x.id, day(x)])), since = clean.filter((l) => l.stroke === stroke && !old(dayOf.get(l.activityId)!).beforeBreak);
  return { zone, today, acts, day, stroke, repsById, brk, sets, proven, typicalPace100S: median((since.length ? since : clean.filter((l) => l.stroke === stroke)).map((l) => (l.timerS / poolOf.get(l.activityId)!) * 100)),
    css: test && pace !== null ? { day: test.day, ageDays: daysBetween(test.day, today), pace100S: pace } : null };
}

/** A heart, breathing or fainting finding that no doctor answered blocks hard, long and open-water work. With an answer, the doctor's limits go with every session. */
const blocked = (r: RecordsStore) => openFindings(r).filter((f: any) => f.status === 'open' && f.area !== 'other');
const limited = (r: RecordsStore) => openFindings(r).filter((f: any) => f.status === 'discussed') as { text: string; doctorSaid: string }[];
const weekKm = (f: Facts, start: string) => f.acts.filter((x) => isSwim(x) && weekStart(f.day(x)) === start).reduce((s, x) => s + (x.distanceM ?? 0), 0) / 1000;
const longestIn = (f: Facts, keep: (day: string) => boolean) => Math.max(0, ...f.acts.filter((x) => isSwim(x) && keep(f.day(x))).map((x) => x.distanceM ?? 0));
const longest30 = (f: Facts) => longestIn(f, (d) => daysBetween(d, f.today) <= 30);

/** The first guess of the gap between the athlete and a rep goal, from numbers only. The form of the set follows from the gap. */
function gapOf(f: Facts, goal: { day: string | null }, t: { reps: number | null; repM: number | null; sendoffs: { reps: number; sendoffS: number }[] }): object | null {
  if (t.reps === null || t.repM === null) return null;
  const weeks = goal.day === null ? null : Math.floor(daysBetween(f.today, goal.day) / 7);
  if (f.brk) return { gap: 'return', weeksToGo: weeks, why: `A break of ${f.brk.days} days, and ${f.brk.swimsSince} swims since.`, form: 'Easy swims, technique and a short even test set. The goal set comes later.' };
  const own = f.proven.find((p) => p.distanceM === t.repM);
  if (!own) return { gap: 'unknown', weeksToGo: weeks, why: `No set of ${t.repM} m repeats in 8 weeks.`, form: 'A short even test set of the goal distance.' };
  const s = own.mostReps, sendoff = t.sendoffs.length ? Math.min(...t.sendoffs.map((o) => o.sendoffS)) : null, marginS = sendoff === null ? null : sendoff - (s.avgPace100S * t.repM) / 100;
  const base = { weeksToGo: weeks, repsNow: s.reps, repsGoal: t.reps, marginS, fade100S: s.fade100S, strokesPerLengthFirst: s.strokesPerLengthFirst, strokesPerLengthLast: s.strokesPerLengthLast };
  if (marginS !== null && marginS < LOW_MARGIN_S) return { gap: 'margin', ...base, why: 'Too little rest at the goal send-off.', form: 'Shorter repeats faster than the goal pace, with more rest and a held stroke count. Then a few repeats of the goal distance. Not the goal set again.' };
  if (s.fade100S > FADES_S) return { gap: 'even_pace', ...base, why: 'The pace falls in the biggest set.', form: 'Rounds with a short break, the first repeat at the mean pace, the stroke count held.' };
  if (s.reps < t.reps) return { gap: 'number', ...base, why: 'The pace holds, the number is missing.', form: `More repeats in rounds${marginS !== null && marginS > 15 ? ', a few seconds slower: there is enough rest for that' : ''}. A step to 1.3 or 1.5 times the repeats is normal for a set with no fade.` };
  return { gap: 'ready', ...base, why: 'The number and the pace are there.', form: 'Keep it with a weekly shorter version, and practise the start pace.' };
}

export function sessionBrief(a: AnalyzedStore, r: RecordsStore, now: Date): object {
  const f = factsOf(a, r, now), swims = f.acts.filter(isSwim).sort((x, y) => y.startUtc.localeCompare(x.startUtc));
  const last = swims[0], gap = last ? daysBetween(f.day(last), f.today) : null;
  const thisWeek = weekStart(f.today), weeks = [4, 3, 2, 1, 0].map((k) => ({ weekStart: addDays(thisWeek, -7 * k), km: weekKm(f, addDays(thisWeek, -7 * k)), ...(k === 0 ? { partial: true } : {}) }));
  const b = bodySignals(a, r, now) as { signals: Record<string, { position: string | null; avg7: number | null }> };
  const at = (m: number) => f.proven.find((p) => p.distanceM === m)?.fastest ?? null;
  const short = at(100) ?? at(50), long = f.proven.filter((p) => p.distanceM >= 200).at(-1)?.fastest ?? null;
  const plans = r.plannedSessions();
  const goals = r.goals().filter((g) => g.day === null || g.day >= f.today).map((g) => {
    const t = goalTarget(g), rd = t && readiness(t, f.acts, (ids) => a.lengths(ids), f.today, f.zone);
    return { ...(t ? { gapGuess: gapOf(f, g, t) } : {}), id: g.id, title: g.title, day: g.day, daysToGo: g.day === null ? null : daysBetween(f.today, g.day), details: g.details,
      ...(rd ? { proof: { pace100S: rd.pace100S, best: rd.best, sendoffs: rd.sendoffs, longestM: rd.longestM, distanceStatus: rd.distanceStatus } } : {}) };
  });
  const overCss = f.css ? f.proven.find((p) => p.distanceM >= 100 && p.mostReps.reps >= 8 && p.mostReps.avgPace100S < f.css!.pace100S - 3)?.mostReps : undefined;
  const missing = [...(overCss ? [`The CSS test says ${fmtPace(f.css!.pace100S)}, but the athlete held ${overCss.reps} x ${overCss.distanceM} m at ${fmtPace(overCss.avgPace100S)} on ${overCss.day}. Use the sets, say so, and plan a new CSS test.`] : []), ...(f.brk ? [`A break of ${f.brk.days} days from ${f.brk.from}${f.brk.to ? `, then ${f.brk.swimsSince} swims` : ', and no swim since'}. Use pattern 7 (back after a break) before the goal pattern.`] : []), ...(goals.length === 0 ? ['No goal. Ask for one: a session with no goal is generic.'] : []), ...(f.css === null ? [SESSION_NOTES.noCss] : f.css.ageDays > 60 ? ['The CSS test is older than 60 days. Plan a new one.'] : []),
    ...(gap === null ? ['No swim is stored.'] : gap > STALE_DAYS ? [`The last swim was ${gap} days ago. Start below the old level, with an easy test swim.`] : []),
    ...(f.proven.length === 0 ? ['No set of 4 or more equal repeats in the last 8 weeks. Ask what the athlete can swim now.'] : []),
    'Ask when not known from the chat or from profileNotes: time for this session, pool length, equipment, how the body feels today, illness, pain, and an old injury from the notes.'];
  const biggest = f.proven.map((p) => p.mostReps).sort((m, n) => n.reps * n.distanceM - m.reps * m.distanceM)[0];
  return round({ today: f.today, blocked_by_findings: blocked(r), doctor_limits: limited(r).map((x) => ({ finding: x.text, doctorSaid: x.doctorSaid })), break: f.brk, goals, css: f.css, stroke: f.stroke, typicalPace100S: f.typicalPace100S,
    proven: f.proven, limiterSigns: { shortRepPace100S: short && { distanceM: short.distanceM, pace100S: short.avgPace100S, restS: short.restS }, longRepPace100S: long && { distanceM: long.distanceM, pace100S: long.avgPace100S, restS: long.restS },
      lossFromShortToLongS: short && long ? long.avgPace100S - short.avgPace100S : null, biggestSet: biggest ? { reps: biggest.reps, distanceM: biggest.distanceM, fade100S: biggest.fade100S, restS: biggest.restS, strokesPerLengthFirst: biggest.strokesPerLengthFirst, strokesPerLengthLast: biggest.strokesPerLengthLast } : null },
    weeks, longestM30d: longest30(f), daysSinceLastSwim: gap,
    lastSwims: swims.slice(0, 5).map((x) => ({ id: x.id, day: f.day(x), sport: x.sport, km: (x.distanceM ?? 0) / 1000, totalS: x.timerS, blocks: x.sport === 'swim_pool' ? repBlocks(f.repsById.get(x.id) ?? []).slice(0, 14) : [],
      sets: x.sport === 'swim_pool' ? setsInOrder(f.repsById.get(x.id) ?? []).slice(0, 5).map((s) => ({ reps: s.reps.length, distanceM: s.distanceM, firstPace100S: s.firstPace100S, lastPace100S: s.lastPace100S, fade100S: s.fade100S, restS: s.restS, strokesPerLengthFirst: s.splFirst, strokesPerLengthLast: s.splLast })) : [], account: r.account(x.id), purpose: plans.find((p) => p.activityId === x.id)?.purpose ?? null })),
    otherTraining3d: f.acts.filter((x) => !isSwim(x) && daysBetween(f.day(x), f.today) <= 3).map((x) => ({ day: f.day(x), type: activityType(x.sport, x.rawSport), totalS: x.timerS })),
    body: Object.fromEntries(Object.entries(b.signals).filter(([k]) => ['hrv', 'restingHr', 'sleepH'].includes(k)).map(([k, v]) => [k, v.position])),
    healthNotes: r.notes('health').slice(-5).map((n) => ({ day: n.day, text: n.text })), profileNotes: r.notes('profile').slice(-8).map((n) => ({ day: n.day, text: n.text })),
    injuryNotes: injuryNotes(r), planned: plans.filter((p) => p.day >= f.today && p.activityId === null).map((p) => ({ id: p.id, day: p.day, title: p.title, purpose: p.purpose })),
    missing, notes: [SESSION_NOTES.proven, SESSION_NOTES.limiter, ...(f.brk ? [SESSION_NOTES.break] : [])] });
}

export interface ItemInput { reps: number; distance_m: number; stroke?: string; effort: PlannedItem['effort']; target_pace?: string; sendoff?: string; rest_s?: number; focus?: string }
export interface SessionInput { id?: number; day: string; title: string; goal_id?: number; purpose: string; why_now: string; pool_length_m?: number; open_water?: boolean; water_temp_c?: number; minutes?: number; parts: { name: PlannedPart['name']; rounds?: number; round_rest_s?: number; items: ItemInput[] }[];
  easier: string; harder: string; stop_rule: string; save?: boolean; accept_flags?: boolean }

/** Notes of the athlete that name a body part or an injury. The session must name them too. */
const INJURY = /shoulder|elbow|wrist|neck|back pain|lower back|hip|knee|ankle|rib|injur|tendon|rotator|surgery|sore|pain/i;
const injuryNotes = (r: RecordsStore) => [...r.notes('health'), ...r.notes('profile')].filter((n) => INJURY.test(n.text)).sort((m, n) => n.day.localeCompare(m.day)).slice(0, 5).map((n) => ({ day: n.day, text: n.text }));

const STROKES: Record<string, string> = { free: 'freestyle', fr: 'freestyle', crawl: 'freestyle', 'front crawl': 'freestyle', back: 'backstroke', breast: 'breaststroke', fly: 'butterfly' };
const strokeName = (s?: string) => { const t = s?.trim().toLowerCase() || 'freestyle'; return STROKES[t] ?? t; };
function toItem(x: ItemInput): PlannedItem {
  const s = (t: string | undefined, what: string) => { if (t === undefined) return null; const v = parseMinSec(t, 10, 5999); if (v === null) throw new Error(`Bad ${what} "${t}": write it as m:ss`); return v; };
  if (x.sendoff !== undefined && x.rest_s !== undefined) throw new Error('Give a send-off or a rest for an item, not both');
  return { reps: x.reps, distanceM: x.distance_m, stroke: strokeName(x.stroke), effort: x.effort, targetPace100S: s(x.target_pace, 'target pace'), sendoffS: s(x.sendoff, 'send-off'), restS: x.rest_s ?? null, focus: x.focus?.trim() || null };
}

/** Checks a session with the athlete's own numbers: every total, every send-off, and what is new for this athlete. Saves it when asked and when it has no problem. */
export function planSession(x: SessionInput, a: AnalyzedStore, r: RecordsStore, now: Date): object {
  const f = factsOf(a, r, now), problems: string[] = [], flags: string[] = [];
  if (!/^\d{4}-\d{2}-\d{2}$/.test(x.day) || Number.isNaN(Date.parse(`${x.day}T00:00:00Z`)) || addDays(x.day, 0) !== x.day) throw new Error(`Bad day "${x.day}": write a real date as YYYY-MM-DD`);
  if (x.day < f.today) throw new Error(`The day is past (today is ${f.today})`);
  // The same day and title is the same session: a second check must not count the saved one as another hard day.
  const twin = x.id === undefined ? r.plannedSessions().find((p) => p.activityId === null && p.day === x.day && p.title === x.title.trim()) : undefined;
  const selfId = x.id ?? twin?.id;
  if (x.id !== undefined && !r.plannedSessions().some((p) => p.id === x.id && p.activityId === null)) throw new Error(`No open planned session with id ${x.id}`);
  for (const t of [x.title, x.purpose, x.why_now, x.easier, x.harder, x.stop_rule]) refuseIdentity(t, 'The session');
  const goal = x.goal_id === undefined ? null : r.goals().find((g) => g.id === x.goal_id) ?? null;
  if (x.goal_id !== undefined && !goal) throw new Error(`No goal with id ${x.goal_id}`);
  const pool = x.open_water ? null : x.pool_length_m ?? null;
  if (!x.open_water && pool === null) problems.push('Give pool_length_m, or open_water true.');
  const parts: PlannedPart[] = x.parts.map((p) => ({ name: p.name, rounds: p.rounds ?? 1, roundRestS: p.round_rest_s ?? null, items: p.items.map(toItem) }));
  const paceFor = (i: PlannedItem): { pace: number | null; estimate: boolean } => {
    if (i.targetPace100S !== null) return { pace: i.targetPace100S, estimate: false };
    const base = i.stroke === (f.stroke ?? 'freestyle') ? f.typicalPace100S ?? f.css?.pace100S ?? null : null;
    return { pace: base === null ? null : base * EASIER[i.effort], estimate: true };
  };
  let hardM = 0, unknownTime = false, thresholdS = 0, veryHardS = 0, restTotalS = 0, normalS = 0;
  if (BREATH.test([x.title, x.purpose, x.why_now, x.easier, x.harder, x.stop_rule, ...x.parts.flatMap((p) => p.items.map((i) => i.focus ?? ''))].join(' . ').replace(BREATH_OK, ''))) problems.push('No breath-holding work: it can cause a blackout in the water.');
  const out = parts.map((p) => {
    let m = 0, s = 0;
    const items = p.items.map((i) => {
      const { pace, estimate } = paceFor(i), swimS = pace === null ? null : (pace * i.distanceM) / 100, label = `${i.reps} x ${i.distanceM} m`;
      if (pool !== null && Math.abs(i.distanceM / pool - Math.round(i.distanceM / pool)) > 0.05) problems.push(`${label}: ${i.distanceM} m is not a whole number of ${pool} m lengths.`);
      const restS = i.sendoffS !== null && swimS !== null ? i.sendoffS - swimS : i.restS;
      if (restS !== null && i.sendoffS !== null && restS < 0) (estimate ? flags : problems).push(`${label}: the send-off ${fmtPace(i.sendoffS)} is shorter than the swim time ${fmtPace(swimS!)}.`);
      else if (restS !== null && i.sendoffS !== null && restS < MIN_REST_S && i.reps > 1) flags.push(`${label}: only ${Math.round(restS)} s of rest on ${fmtPace(i.sendoffS)}.`);
      if (p.name === 'main' && HARD.has(i.effort) && i.targetPace100S === null) flags.push(`${label}: no target pace. A main set needs one from this athlete's proven sets or CSS.`);
      if (p.name === 'main' && i.reps > 1 && i.sendoffS === null && i.restS === null) problems.push(`${label}: give a send-off or a rest.`);
      // New for this athlete: compare with the proven set of the same distance.
      const mine = i.stroke === f.stroke && pool !== null ? f.sets.filter((q) => Math.abs(q.distanceM - i.distanceM) < 1 && Math.abs(q.poolLengthM - pool) < 0.1) : [];
      const own = mine.length === 0 ? null : { fastest: mine.reduce((m, q) => (q.avgPace100S < m.avgPace100S ? q : m)), mostReps: mine.reduce((m, q) => (q.reps > m.reps ? q : m)), latest: mine.reduce((m, q) => (q.day > m.day || (q.day === m.day && q.reps > m.reps) ? q : m)) };
      const total = i.reps * p.rounds, t = i.targetPace100S;
      // The label is the coach's choice. A pace near CSS or faster than the usual pace is hard work whatever the label says.
      const ref = f.css ? f.css.pace100S + 2 : f.typicalPace100S !== null ? f.typicalPace100S * 0.97 : null;
      const fast = (i.effort === 'easy' || i.effort === 'steady') && t !== null && ref !== null && t < ref && i.distanceM >= 50 && i.stroke === f.stroke, hard = HARD.has(i.effort) || fast;
      if (fast) flags.push(`${label}: the label is "${i.effort}", but ${fmtPace(t!)} is fast for this athlete now. It counts as hard work.`);
      if (i.effort === 'threshold' && t !== null && f.css && Math.abs(t - f.css.pace100S) > 3 && i.stroke === f.stroke) flags.push(`${label}: a threshold pace of ${fmtPace(t)} does not agree with the CSS of ${fmtPace(f.css.pace100S)} (test of ${f.css.day}). Name the right effort, or plan a new CSS test.`);
      // How the item compares with the last time: more than one harder thing at once is a common mistake.
      const last = own?.latest, nowRest = i.sendoffS !== null && swimS !== null ? i.sendoffS - swimS : i.restS;
      const vsLast = last && p.name === 'main' ? { day: last.day, repeats: total - last.reps, ...(t !== null ? { paceChangeS: t - last.avgPace100S } : {}), ...(nowRest !== null && last.restS !== null ? { restChangeS: nowRest - last.restS } : {}) } : null;
      if (vsLast && hard) {
        const harder = [vsLast.repeats > 0 ? `${vsLast.repeats} more repeats` : '', (vsLast.paceChangeS ?? 0) < -1.5 ? `${Math.round(-vsLast.paceChangeS!)} s faster` : '', (vsLast.restChangeS ?? 0) < -3 ? `${Math.round(-vsLast.restChangeS!)} s less rest` : ''].filter(Boolean);
        if (harder.length > 1) flags.push(`${label}: ${harder.join(' and ')} than the last set on ${last!.day}. Change one thing at a time.`);
        if (harder.length === 0 && Math.abs(vsLast.repeats) <= last!.reps / 2 && daysBetween(last!.day, x.day) <= 7 && Math.abs(vsLast.restChangeS ?? 0) <= 3 && Math.abs(vsLast.paceChangeS ?? 0) <= 3) flags.push(`${label}: this is almost the set of ${last!.day} again, and not harder. Say why, or change the form of the set.`);
      }
      normalS = Math.max(normalS, own ? (own.mostReps.reps * own.mostReps.avgPace100S * own.mostReps.distanceM) / 100 : 0);
      if (own && i.targetPace100S !== null && i.targetPace100S < own.fastest.avgPace100S - FASTER_THAN_PROVEN_S) flags.push(`${label}: the target ${fmtPace(i.targetPace100S)} is faster than the fastest set of this distance in 8 weeks (${fmtPace(own.fastest.avgPace100S)} on ${own.fastest.day}).`);
      if (f.brk && last && !last.beforeBreak && t !== null && t < last.avgPace100S - FASTER_THAN_PROVEN_S) flags.push(`${label}: ${fmtPace(t)} is much faster than the set after the break (${fmtPace(last.avgPace100S)}).`);
      if (own && hard && total > own.mostReps.reps * 1.5) flags.push(`${label}: ${total} repeats, and the most in 8 weeks is ${own.mostReps.reps}.`);
      if (swimS !== null && i.effort === 'threshold') thresholdS += total * swimS;
      if (swimS !== null && (i.effort === 'hard' || i.effort === 'max')) { veryHardS += total * swimS; if (swimS > MAX_HARD_REP_S) flags.push(`${label}: one repeat takes ${fmtPace(swimS)}. That is too long for a hard effort. Use shorter repeats or a lower effort.`); }
      const each = i.sendoffS ?? (swimS === null ? null : swimS + (i.restS ?? 0));
      if (each === null) unknownTime = true;
      m += i.reps * i.distanceM; s += i.reps * (each ?? 0);
      if (each !== null && swimS !== null) restTotalS += total * Math.max(0, each - swimS);
      if (hard) hardM += total * i.distanceM;
      return { text: label, effort: i.effort, stroke: i.stroke, targetPace100S: i.targetPace100S, ...(swimS !== null ? { swimTimeText: fmtPace(swimS), ...(estimate ? { estimate: true } : {}) } : {}), ...(i.sendoffS !== null ? { sendoffText: fmtPace(i.sendoffS) } : {}),
        ...(restS !== null ? { restText: `${Math.round(restS)} s` } : {}), ...(f.css && i.targetPace100S !== null ? { vsCssS: i.targetPace100S - f.css.pace100S } : {}), ...(own ? { proven: { mostReps: own.mostReps.reps, fastestPaceText: fmtPace(own.fastest.avgPace100S) } } : {}), ...(vsLast ? { vsLastTime: vsLast } : {}), ...(i.focus ? { focus: i.focus } : {}) };
    });
    const between = (p.roundRestS ?? 0) * (p.rounds - 1);
    if (p.rounds > 1 && p.name === 'main' && p.roundRestS === null) flags.push(`The main part has ${p.rounds} rounds. Give round_rest_s, the extra rest between rounds.`);
    restTotalS += between;
    return { name: p.name, rounds: p.rounds, ...(p.roundRestS ? { roundRestText: `${p.roundRestS} s` } : {}), items, distanceM: m * p.rounds, timeS: s * p.rounds + between };
  });
  const distanceM = out.reduce((s, p) => s + p.distanceM, 0), timeS = out.reduce((s, p) => s + p.timeS, 0);
  if (!parts.some((p) => p.name === 'warm_up')) problems.push('No warm-up.');
  if (hardM > 0 && !parts.some((p) => p.name === 'cool_down')) flags.push('No cool-down after hard work.');
  if (x.minutes !== undefined && !unknownTime && timeS > x.minutes * 60) problems.push(`The session takes about ${fmtDuration(timeS)}, and the athlete has ${x.minutes} minutes.`);
  if (veryHardS > MAX_HARD_S) flags.push(`${fmtDuration(veryHardS)} of hard and maximum swimming is more than world-class coaches plan for one session (about 20 minutes).`);
  if (thresholdS > Math.max(MAX_THRESHOLD_S, normalS * SPIKE)) flags.push(`${fmtDuration(thresholdS)} of threshold swimming is more than this athlete did before, and more than world-class coaches usually plan (about 40 minutes).`);
  const long = longest30(f), sinceBreak = f.brk?.to ? longestIn(f, (d) => d > f.brk!.from) : 0;
  if (long > 0 && distanceM > long * SPIKE) flags.push(`${Math.round(distanceM)} m is ${Math.round((distanceM / long - 1) * 100)} % longer than the longest swim of the last 30 days (${Math.round(long)} m).`);
  if (f.brk) {
    const cap = Math.max(sinceBreak * BACK_JUMP, FIRST_BACK_M);
    if (distanceM > cap) problems.push(`The athlete had a break of ${f.brk.days} days. Keep this session at ${Math.round(cap)} m or less.`);
    if (hardM > 0) flags.push(`Hard work in the first swims after a break of ${f.brk.days} days. Technique and easy swims come first; a short even test set is enough.`);
  } else if (!f.acts.some(isSwim)) flags.push('No swim is stored, so nothing here is checked against this athlete. Start easy and short.');
  // The base is the last 4 complete weeks that were swum, also for a plan in a later week.
  const ws = weekStart(x.day), before = [1, 2, 3, 4].map((k) => weekKm(f, addDays(weekStart(f.today), -7 * k))), avg = before.reduce((s, v) => s + v, 0) / 4;
  const plannedKm = r.plannedSessions().filter((p) => p.activityId === null && p.id !== selfId && p.day >= f.today && weekStart(p.day) === ws).reduce((s, p) => s + p.distanceM, 0) / 1000;
  const km = weekKm(f, ws) + plannedKm + distanceM / 1000;
  if (avg > 0 && km > avg * WEEK_JUMP) flags.push(`The week comes to ${round(km)} km, and the mean of the 4 weeks before is ${round(avg)} km.`);
  const hardNear = r.plannedSessions().filter((p) => p.id !== selfId && p.hardM > 0 && Math.abs(daysBetween(p.day, x.day)) <= 1);
  if (hardM > 0 && hardNear.length) flags.push(`Another hard session is planned on ${hardNear.map((p) => p.day).join(' and ')}. Put an easy or a free day between.`);
  const block = blocked(r);
  if (block.length && (hardM > 0 || x.open_water || distanceM > Math.max(long, 1000))) problems.push('A doctor\'s finding about the heart, breathing or fainting is open. No hard, long or open-water session until a doctor answered.');
  for (const l of limited(r)) if (hardM > 0 || x.open_water || distanceM > Math.max(long, 1000)) flags.push(`The doctor said about "${l.text}": "${l.doctorSaid}". The session must stay inside these limits.`);
  if (x.open_water) {
    flags.push('Open water: a companion is needed.');
    if (x.water_temp_c === undefined) problems.push('Ask for the measured or official water temperature of today, and give water_temp_c.');
    else if (x.water_temp_c < COLD_C) problems.push(`The water is ${x.water_temp_c} C. The coach writes no session for water below ${COLD_C} C (coach judgement). Log and discuss the swim only, or plan a pool session.`);
  }
  const hurt = injuryNotes(r);
  if (hurt.length > 0 && !INJURY.test([x.why_now, x.easier, x.stop_rule, x.purpose, ...x.parts.flatMap((p) => p.items.map((i) => i.focus ?? ''))].join(' '))) flags.push(`A note names an injury or pain: "${hurt[0]!.text.slice(0, 120)}". Ask how it is today, and put it in the stop rule.`);
  if (!goal) flags.push('No goal is linked. Say what this session is for.');
  const saved = x.save === true && problems.length === 0 && (flags.length === 0 || x.accept_flags === true);
  const s: Omit<PlannedSession, 'id' | 'createdAt' | 'activityId'> = { day: x.day, title: x.title.trim(), goalId: goal?.id ?? null, purpose: x.purpose.trim(), whyNow: x.why_now.trim(), poolLengthM: pool, openWater: !!x.open_water, parts, easier: x.easier.trim(), harder: x.harder.trim(), stopRule: x.stop_rule.trim(), distanceM, timeS: Math.round(timeS), hardM };
  const row = saved ? r.savePlanned(s, selfId) : null;
  return round({ saved: row !== null, ...(row ? { id: row.id } : {}), day: s.day, title: s.title, parts: out, distanceM, ...(unknownTime ? { time: 'not known: no pace is stored for this athlete' } : { sessionTimeText: fmtDuration(timeS), swimTimeText: fmtDuration(timeS - restTotalS) }), hardM, hardShareText: distanceM > 0 ? `${Math.round((hardM / distanceM) * 100)}%` : null,
    problems, flags, ...(x.save && !saved ? { next: problems.length ? 'Fix the problems, then call plan_session again.' : 'Tell the athlete the flags. After their yes, call again with accept_flags true, or change the session.' } : {}),
    notes: [SESSION_NOTES.estimate, ...(flags.length ? [SESSION_NOTES.flags] : []), ...(f.css ? [] : [SESSION_NOTES.noCss])] });
}

const view = (p: PlannedSession) => ({ ...p, parts: p.parts.map((q) => ({ ...q, items: q.items.map((i) => ({ text: `${i.reps} x ${i.distanceM} m ${i.stroke}`, effort: i.effort, ...(i.targetPace100S !== null ? { targetPaceText: fmtPace(i.targetPace100S) } : {}), ...(i.sendoffS !== null ? { sendoffText: fmtPace(i.sendoffS) } : {}), ...(i.restS !== null ? { restS: i.restS } : {}), ...(i.focus ? { focus: i.focus } : {}) })) })) });

/** The planned sessions, and the link from a plan to the swim that was done. */
export function plannedSessions(x: { id?: number; activity_id?: string; remove?: boolean }, a: AnalyzedStore, r: RecordsStore): object {
  if (x.id !== undefined) {
    const p = r.plannedSessions().find((y) => y.id === x.id);
    if (!p) throw new Error(`No planned session with id ${x.id}`);
    if (x.remove) return { removed: r.removePlanned(x.id) };
    if (x.activity_id !== undefined) {
      if (!a.activities({}).some((y) => y.id === x.activity_id && !y.deletedAt && isSwim(y))) throw new Error('Unknown swim');
      r.linkPlanned(x.id, x.activity_id);
      return { linked: true, ...comparePlan(x.activity_id, a, r)! };
    }
    return round({ session: view(p) });
  }
  return round({ sessions: r.plannedSessions().slice(-30).map(view) });
}

/** The plan next to what was swum: each main item against the repeats of the same distance. Null when the swim has no linked plan. */
export function comparePlan(activityId: string, a: AnalyzedStore, r: RecordsStore): { planned: object } | null {
  const p = r.plannedSessions().find((y) => y.activityId === activityId), act = a.activities({}).find((y) => y.id === activityId);
  if (!p || !act) return null;
  const reps = act.sport === 'swim_pool' ? repsOf(act, a.lengths([act.id])) : [];
  // Walk through the plan and the swim side by side, so a warm-up of the same distance is not taken for the main set.
  let at = 0;
  const main: (PlannedItem & { total: number; done: Rep[] })[] = [];
  for (const q of p.parts) {
    const items = q.items.map((i) => ({ ...i, total: i.reps * q.rounds, done: [] as Rep[] }));
    for (let k = 0; k < q.rounds; k++) for (const i of items) {
      const from = reps.findIndex((y, n) => n >= at && Math.abs(y.distanceM - i.distanceM) < 1);
      if (from < 0) continue;
      let n = from;
      while (n < reps.length && n - from < i.reps && Math.abs(reps[n]!.distanceM - i.distanceM) < 1) i.done.push(reps[n++]!);
      at = n;
    }
    if (q.name === 'main') main.push(...items);
  }
  return { planned: round({ id: p.id, title: p.title, purpose: p.purpose, stopRule: p.stopRule, plannedM: p.distanceM, swumM: act.distanceM,
    main: main.map((i) => { const done = i.done, mean = done.length ? done.reduce((s, q) => s + q.pace100S, 0) / done.length : null;
      return { text: `${i.total} x ${i.distanceM} m`, stroke: i.stroke, swumReps: done.length, targetPace100S: i.targetPace100S, pace100S: mean, ...(mean !== null && i.targetPace100S !== null ? { paceChangeS: mean - i.targetPace100S } : {}) }; }),
    note: 'The plan and the swim are matched in order. The watch can split or join repeats, and the athlete can change the order: ask.' }) as object };
}
