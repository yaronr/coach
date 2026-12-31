import type { Activity, Length, Sport } from '../types.js';
import { localDay } from './time.js';
import { median, mostCommon } from './swim.js';
import type { RepHr, SetHr } from './hrreps.js';
import { repEfficiency, setEfficiency, type RepEfficiency, type SetEfficiency } from './efficiency.js';

export interface Rep extends RepEfficiency { n: number; lengths: number; distanceM: number; timeS: number; pace100S: number; stroke: string;
  strokesPerLength: number | null; restAfterS: number | null; splits?: { distanceM: number; timeS: number; pace100S: number }[]; hr?: RepHr }
export interface RepSet { distanceM: number; stroke: string; reps: Rep[]; avgPace100S: number; firstPace100S: number;
  lastPace100S: number; fade100S: number; restS: number | null; cycleS: number | null; splFirst: number | null; splLast: number | null;
  efficiency: SetEfficiency; hr?: SetHr | null }
/** Reps in a row with one distance and one stroke: one line of the set as swum. */
export interface RepBlock { count: number; distanceM: number; stroke: string; avgPace100S: number; restS: number | null }
export interface SessionReview { activityId: string; day: string; sport: Sport; distanceM: number | null; timerS: number;
  swimS: number | null; restS: number | null; pace100S: number | null; avgHr: number | null;
  strokeMix: { stroke: string; distanceM: number }[]; reps: Rep[]; blocks: RepBlock[]; main: RepSet | null; confidence: 'ok' | 'low' }

/** Coach judgement: a rep is one stroke when at least this share of its lengths use it. */
const SAME_STROKE = 0.8;
/** Coach judgement: a set needs at least this many reps to count as a main set. */
const MIN_SET_REPS = 4;
/** Coach judgement: above this share of drill, unknown or mixed distance the stroke data is unreliable. */
const LOW_STROKE_SHARE = 0.2;
/** Coach judgement: above this gap between length distance and watch distance the lengths are unreliable. */
const LOW_DISTANCE_GAP = 0.1;
/** Coach judgement: a rep longer than the split distance is cut into splits; the default split is 100 m. */
export const SPLIT_M = 100;
const NOISY_STROKES = new Set(['drill', 'unknown', 'mixed']);

const sum = (v: number[]) => v.reduce((s, x) => s + x, 0);
const mean = (v: number[]) => sum(v) / v.length;
const pace100 = (timeS: number, distanceM: number) => (distanceM > 0 ? (timeS / distanceM) * 100 : 0);
const splitsOf = (ls: Length[], pool: number, splitM: number) => {
  const per = Math.max(1, Math.round(splitM / pool)), out: { distanceM: number; timeS: number; pace100S: number }[] = [];
  for (let i = 0; i < ls.length; i += per) {
    const c = ls.slice(i, i + per), distanceM = c.length * pool;
    const timeS = sum(c.map((l) => l.timerS));
    out.push({ distanceM, timeS, pace100S: pace100(timeS, distanceM) });
  }
  return out;
};
const strokeOf = (l: Length) => l.stroke ?? 'unknown';

export function fmtPace(s: number): string {
  const t = Math.round(s);
  return `${Math.floor(t / 60)}:${String(t % 60).padStart(2, '0')}`;
}

function repStroke(ls: Length[]): string {
  const top = mostCommon(ls.map(strokeOf)) ?? 'unknown';
  return ls.filter((l) => strokeOf(l) === top).length / ls.length >= SAME_STROKE ? top : 'mixed';
}

export function repsOf(a: Activity, lengths: Length[], splitM = SPLIT_M): Rep[] {
  if (a.sport !== 'swim_pool' || !a.poolLengthM) return [];
  const pool = a.poolLengthM;
  const rows = lengths.filter((l) => l.activityId === a.id).sort((x, y) => x.idx - y.idx);
  const reps: Rep[] = [];
  let cur: Length[] = [], rest = 0;
  const close = () => {
    if (cur.length === 0) return;
    const timeS = sum(cur.map((l) => l.timerS)), distanceM = cur.length * pool;
    reps.push({ n: reps.length + 1, lengths: cur.length, distanceM, timeS, pace100S: pace100(timeS, distanceM),
      stroke: repStroke(cur), strokesPerLength: median(cur.filter((l) => l.strokes !== null).map((l) => l.strokes as number)),
      restAfterS: null, ...repEfficiency(cur, pool), ...(distanceM >= 2 * splitM ? { splits: splitsOf(cur, pool, splitM) } : {}) });
    cur = [];
  };
  for (const l of rows) {
    if (l.active) {
      if (cur.length === 0 && reps.length > 0) reps[reps.length - 1]!.restAfterS = rest;
      if (cur.length === 0) rest = 0;
      cur.push(l);
    } else {
      close();
      rest += l.timerS;
    }
  }
  close();
  return reps;
}

function repSet(distanceM: number, stroke: string, reps: Rep[]): RepSet {
  const k = Math.max(1, Math.floor(reps.length / 3));
  const first = reps.slice(0, k), last = reps.slice(-k);
  const firstPace100S = mean(first.map((r) => r.pace100S)), lastPace100S = mean(last.map((r) => r.pace100S));
  const restS = median(reps.slice(0, -1).filter((r) => r.restAfterS !== null).map((r) => r.restAfterS as number));
  const spl = (rs: Rep[]) => median(rs.filter((r) => r.strokesPerLength !== null).map((r) => r.strokesPerLength as number));
  return { distanceM, stroke, reps, avgPace100S: mean(reps.map((r) => r.pace100S)), firstPace100S, lastPace100S,
    fade100S: lastPace100S - firstPace100S, restS, cycleS: restS === null ? null : mean(reps.map((r) => r.timeS)) + restS,
    splFirst: spl(first), splLast: spl(last), efficiency: setEfficiency(first, last, spl(first), spl(last), reps.length) };
}

export function repGroups(reps: Rep[], minReps = MIN_SET_REPS): RepSet[] {
  const groups = new Map<string, Rep[]>();
  for (const r of reps) {
    const key = `${r.distanceM}|${r.stroke}`;
    groups.set(key, [...(groups.get(key) ?? []), r]);
  }
  return [...groups.values()].filter((g) => g.length >= minReps)
    .map((g) => repSet(g[0]!.distanceM, g[0]!.stroke, g))
    .sort((x, y) => y.distanceM * y.reps.length - x.distanceM * x.reps.length);
}

/** Reps in a row with one distance and one stroke. */
function repRuns(reps: Rep[]): Rep[][] {
  const runs: Rep[][] = [];
  for (const r of reps) {
    const last = runs[runs.length - 1];
    if (last && last[0]!.distanceM === r.distanceM && last[0]!.stroke === r.stroke) last.push(r); else runs.push([r]);
  }
  return runs;
}

/** Coach judgement: two repeats in a row that differ by more than 5 % from the last repeats start a new set, for example a warm-up before the main set. A slow fade stays one set. */
const NEW_SET = 0.05;
/** The sets of a swim in order: equal repeats in a row, split where the pace jumps. */
export function setsInOrder(reps: Rep[], minReps = MIN_SET_REPS): RepSet[] {
  const out: Rep[][] = [];
  for (const run of repRuns(reps)) {
    let cur: Rep[] = [];
    run.forEach((r, i) => {
      const base = median(cur.slice(-5).map((x) => x.pace100S)), off = (x: Rep | undefined) => (base === null || !x ? 0 : (x.pace100S - base) / base);
      const a = off(r), b = i + 1 < run.length ? off(run[i + 1]) : a;
      if (cur.length > 0 && Math.abs(a) > NEW_SET && Math.abs(b) > NEW_SET && Math.sign(a) === Math.sign(b)) { out.push(cur); cur = []; }
      cur.push(r);
    });
    if (cur.length) out.push(cur);
  }
  return out.filter((g) => g.length >= minReps).map((g) => repSet(g[0]!.distanceM, g[0]!.stroke, g));
}

/** Coach judgement: up to this many equal reps read best side by side, not as a trend. */
export const FEW_REPS = 3;
/** Coach judgement: a pace jump of more than 10 % between two reps is a different swim, for example an easy 400 and then a test 400. */
const PACE_JUMP = 0.1;
/**
 * Equal reps in a row, cut where the pace jumps and stays there. A slow build or fade stays one run.
 * Four or more reps are cut only where both sides have two reps, so one odd rep never cuts them.
 * With two or three reps, one very different rep is a swim of its own.
 */
function effortRuns(reps: Rep[]): Rep[][] {
  const out: Rep[][] = [];
  for (const run of repRuns(reps)) {
    const side = run.length > FEW_REPS ? 2 : 1;
    let cur: Rep[] = [];
    run.forEach((r, i) => {
      const prev = cur[cur.length - 1], next = run[i + 1];
      if (prev && cur.length >= side && run.length - i >= side) {
        const base = median(cur.slice(-5).map((x) => x.pace100S)) as number;
        const off = (x: Rep) => (x.pace100S - base) / base, a = off(r);
        const jumps = Math.abs(a) > PACE_JUMP && Math.abs(r.pace100S - prev.pace100S) / prev.pace100S > PACE_JUMP;
        const stays = next ? Math.abs(off(next)) > PACE_JUMP && Math.sign(off(next)) === Math.sign(a) : true;
        if (jumps && stays) { out.push(cur); cur = []; }
      }
      cur.push(r);
    });
    out.push(cur);
  }
  return out;
}

const metres = (g: Rep[]) => g.length * g[0]!.distanceM;
const avgPace = (g: Rep[]) => mean(g.map((r) => r.pace100S)) ?? Infinity;
/** The run with the most distance. With equal distance the faster run wins, because the easy one is often the warm-up. */
const longest = (runs: Rep[][]) => runs.reduce<Rep[] | null>((top, g) =>
  (!top || metres(g) > metres(top) || (metres(g) === metres(top) && avgPace(g) < avgPace(top)) ? g : top), null);

/** Coach judgement: the main set is the run of consecutive equal reps with the most distance; two reps are enough to name it. */
const MAIN_MIN_REPS = 2;
export function mainSet(reps: Rep[]): RepSet | null {
  const best = longest(effortRuns(reps).filter((g) => g.length >= MAIN_MIN_REPS));
  return best && repSet(best[0]!.distanceM, best[0]!.stroke, best);
}

/** The splits with the full split distance. A short last part is too noisy to judge. */
export const fullSplits = (rep: Rep) => (rep.splits ?? []).filter((x, _, all) => Math.abs(x.distanceM - all[0]!.distanceM) < 1);
/** Coach judgement: a swim without any repeat shows its longest rep when it has at least this many splits. */
const MIN_SINGLE_SPLITS = 3;
/**
 * One to three equal swims to show side by side, also when their paces differ a lot.
 * The main set wins, unless these swims contain it or have more than twice its distance.
 * Null when the main set has more reps, or when nothing is long enough to compare.
 */
export function fewReps(reps: Rep[]): Rep[] | null {
  const main = mainSet(reps)?.reps ?? null;
  const few = longest(repRuns(reps).filter((g) => g.length <= FEW_REPS && (g.length >= MAIN_MIN_REPS || fullSplits(g[0]!).length >= MIN_SINGLE_SPLITS)));
  if (few && (!main || few.includes(main[0]!) || metres(few) > 2 * metres(main))) return few;
  return main && main.length <= FEW_REPS ? main : null;
}

/** True when the reps are one set and every rep is near the middle pace, so one average and one send-off describe the set. */
export const samePace = (reps: Rep[]): boolean => {
  const mid = median(reps.map((r) => r.pace100S));
  return mid !== null && effortRuns(reps).length === 1 && reps.every((r) => Math.abs(r.pace100S - mid) <= mid * PACE_JUMP);
};

export function repBlocks(reps: Rep[]): RepBlock[] {
  return effortRuns(reps).map((g) => ({ count: g.length, distanceM: g[0]!.distanceM, stroke: g[0]!.stroke, avgPace100S: mean(g.map((r) => r.pace100S)),
    restS: median(g.slice(0, -1).filter((r) => r.restAfterS !== null).map((r) => r.restAfterS as number)) }));
}

export function sessionReview(a: Activity, lengths: Length[], zone: string, splitM = SPLIT_M): SessionReview {
  const base = { activityId: a.id, day: localDay(a.startUtc, a.utcOffsetMin, zone), sport: a.sport,
    distanceM: a.distanceM, timerS: a.timerS, avgHr: a.avgHr };
  const none = { swimS: null, restS: null, strokeMix: [], reps: [] as Rep[], blocks: [] as RepBlock[], main: null, confidence: 'ok' as const };
  if (a.sport === 'swim_open') return { ...base, ...none, pace100S: a.distanceM ? pace100(a.timerS, a.distanceM) : null };
  if (a.sport !== 'swim_pool' || !a.poolLengthM) return { ...base, ...none, pace100S: null };
  const rows = lengths.filter((l) => l.activityId === a.id);
  const active = rows.filter((l) => l.active), pool = a.poolLengthM;
  const swimS = sum(active.map((l) => l.timerS)), lenM = active.length * pool;
  const mix = new Map<string, number>();
  for (const l of active) mix.set(strokeOf(l), (mix.get(strokeOf(l)) ?? 0) + pool);
  const noisyM = sum([...mix].filter(([s]) => NOISY_STROKES.has(s)).map(([, m]) => m));
  const gap = a.distanceM ? Math.abs(lenM - a.distanceM) / a.distanceM : 0;
  const reps = repsOf(a, lengths, splitM);
  return { ...base, swimS: rows.length ? swimS : null, restS: rows.length ? sum(rows.filter((l) => !l.active).map((l) => l.timerS)) : null,
    pace100S: lenM > 0 ? pace100(swimS, lenM) : null,
    strokeMix: [...mix].map(([stroke, distanceM]) => ({ stroke, distanceM })).sort((x, y) => y.distanceM - x.distanceM),
    reps, blocks: repBlocks(reps), main: mainSet(reps),
    confidence: (lenM > 0 && noisyM / lenM > LOW_STROKE_SHARE) || gap > LOW_DISTANCE_GAP ? 'low' : 'ok' };
}
