import { existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { decodeFit, localDay } from './fit/decode.js';
import { addDays, daysBetween } from './metrics/time.js';
import { paths } from './paths.js';
import { ProviderHttpError, type Provider } from './providers/provider.js';
import { openAnalyzed, type AnalyzedStore } from './store/analyzed.js';
import { openRecords, type RecordsStore } from './store/records.js';
import type { Activity, Length, WellnessDay } from './types.js';

export type SyncProblem = null | 'no_key' | 'key_rejected' | 'key_permissions' | 'network' | 'garmin_busy' | 'partial_rolled_back';
export type SyncResult = { mode: 'api' | 'export_only'; added: number; duplicates: number; removed: number;
  lastSync: string | null; problem: SyncProblem;
  /** Set when Garmin's request limit stopped the sync part way: what the next sync still has to fetch. */
  left?: { activities: number; body_days: number }; retry_in_seconds?: number;
  /** Older days whose steps, intensity minutes and stress the next syncs still fetch. Not part of `left`: the sync job does not run again for it. */
  summary_days_left?: number };

const WINDOW_DAYS = 7;
const MAX_WAIT_S = 40;
/** The daily activity numbers are loaded back to the first stored activity, and at least two years; 6 requests per sync stay well under Garmin's 100 requests per minute. */
const BACKFILL_DAYS = 730, MAX_BACK_CHUNKS = 6, CHUNK_DAYS = 28;
const DAY_MS = 86400000;
const day = (d: Date) => d.toISOString().slice(0, 10);
/** Coach judgement: a stored Garmin Connect set summary is at most 8 KB; a longer one is skipped. */
const MAX_EXSUM_BYTES = 8192;

/**
 * Asks the next syncs for the sleep, HRV and resting heart rate of every day from the first activity to the first night that is stored.
 * Garmin limits the speed (3 requests a day of history), so this runs only when the athlete asks. Returns the number of days that were added.
 */
export function wantFullHistory(store: AnalyzedStore, today: string): number {
  const first = store.activities({})[0]?.startUtc.slice(0, 10);
  if (first === undefined) return 0;
  const night = store.wellness('0000-01-01', today).find((w) => w.sleepH !== null || w.hrvMs !== null)?.day ?? today;
  const [pFrom, pTo] = (store.meta('wellness_pending') || '').split('..');
  // The days that Garmin already answered with nothing are not asked again.
  const asked = store.meta('full_history_from');
  if (asked && asked <= first) return pFrom && pTo ? daysBetween(pFrom, pTo) + 1 : 0;
  const to = [addDays(night, -1), ...(pTo ? [pTo] : [])].sort().at(-1)!, from = [first, ...(pFrom ? [pFrom] : [])].sort()[0]!;
  if (from > to) return 0;
  store.setMeta('wellness_pending', `${from}..${to}`);
  store.setMeta('full_history_from', first);
  return daysBetween(from, to) + 1;
}

/** Garmin Connect's set summary of each listed activity, as meta `exsum:<remoteId>`. It is overwritten each sync (the athlete may rename exercises). A store error is ignored. */
function storeExerciseSummaries(store: AnalyzedStore, listed: Awaited<ReturnType<Provider['list']>>): void {
  for (const r of listed) {
    if (!r.exerciseSummary) continue;
    try {
      const json = JSON.stringify(r.exerciseSummary);
      if (json.length <= MAX_EXSUM_BYTES) store.setMeta(`exsum:${r.remoteId}`, json);
    } catch { /* The summary is a guide: a failed write changes nothing else. */ }
  }
}

function problemOf(e: unknown): SyncProblem {
  if (e instanceof ProviderHttpError) {
    if (e.status === 401 || e.status === 403) return 'key_rejected';
    if (e.status === 429 || e.status >= 500) return 'garmin_busy';
  }
  return 'network';
}

export interface SyncOpts {
  sleep?: (ms: number) => Promise<void>;
  /** `waitMs` is set while the sync waits for Garmin's request limit. */
  onProgress?: (p: { activitiesDone: number; activitiesTotal: number; daysDone: number; daysTotal: number; waitMs?: number }) => void;
}

export async function sync(root: string, provider: Provider | null, now: Date, stores?: { a: AnalyzedStore; r: RecordsStore }, opts: SyncOpts = {}): Promise<SyncResult> {
  const p = paths(root);
  const a = stores?.a ?? openAnalyzed(p.analyzedDb);
  const r = stores?.r ?? (provider ? openRecords(p.recordsDb) : null);
  try {
    return await syncWith(root, provider, now, a, r, opts.sleep ?? ((ms) => new Promise((ok) => setTimeout(ok, ms))), opts.onProgress);
  } finally {
    if (!stores) { a.close(); r?.close(); }
  }
}

async function syncWith(root: string, provider: Provider | null, now: Date, store: AnalyzedStore, records: RecordsStore | null, sleep: (ms: number) => Promise<void>, onProgress?: SyncOpts['onProgress']): Promise<SyncResult> {
  const p = paths(root);
  const lastSync = store.meta('last_sync');
  if (provider === null) {
    return { mode: 'export_only', added: 0, duplicates: 0, removed: 0, lastSync, problem: 'no_key' };
  }
  const zone = records!.setting('timezone') ?? Intl.DateTimeFormat().resolvedOptions().timeZone;
  const fail = (problem: SyncProblem): SyncResult => {
    store.setMeta('sync_problem', problem ?? '');
    return { mode: 'api', added: 0, duplicates: 0, removed: 0, lastSync, problem };
  };
  // The window starts at the last API sync. After an export import with no API sync yet, it starts at the
  // newest stored activity, so the gap between the export and today is fetched.
  const newest = store.activities({}).filter((x) => !x.deletedAt).reduce<string | null>((m, x) => (m === null || x.startUtc > m ? x.startUtc : m), null);
  const anchor = store.meta('api_sync') || newest;
  // A sync that stopped part way keeps its start day in 'sync_from', so the next sync lists the same window.
  const resume = store.meta('sync_from');
  const windowStart = resume ? new Date(`${resume}T00:00:00Z`) : anchor ? new Date(new Date(anchor).getTime() - WINDOW_DAYS * DAY_MS) : null;
  const fromDay = windowStart ? day(windowStart) : '2000-01-01';
  const toDay = day(now);

  // Network phase: nothing is written to the store here, except the Garmin Connect set summaries (a guide, written alone). Garmin limits the requests per minute, so a long first
  // sync stops part way. What was fetched is saved, and the next sync continues.
  const fetched: { remoteId: string; buf: Buffer }[] = [];
  let listed: Awaited<ReturnType<Provider['list']>>;
  const wellness: WellnessDay[] = [];
  let waited = false;
  let report: (waitMs?: number) => void = () => {};
  let retryIn: number | null = null;
  let stop: SyncProblem = null;
  /** Runs one fetch. False means: stop fetching in this sync. One short wait for the request limit is allowed. */
  const attempt = async (fn: () => Promise<void>): Promise<boolean> => {
    for (;;) {
      try { await fn(); return true; } catch (e) {
        if (e instanceof ProviderHttpError && e.status === 429) {
          const s = e.retryAfterS ?? 60;
          if (!waited && s <= MAX_WAIT_S) { waited = true; report((s + 1) * 1000); await sleep((s + 1) * 1000); continue; }
          retryIn = s;
          return false;
        }
        stop = problemOf(e);
        return false;
      }
    }
  };
  try {
    listed = await provider.list(fromDay, toDay);
  } catch (e) {
    return fail(problemOf(e));
  }
  storeExerciseSummaries(store, listed);
  const todo = listed.filter((r) => store.meta(`remote:${r.remoteId}`) === null).sort((x, y) => (x.startUtc < y.startUtc ? 1 : -1));
  // The body-signal days are counted before the first download, so the progress shows the whole job.
  const top = store.meta('wellness_sync') || (windowStart ? day(windowStart) : '');
  const [pFrom, pTo] = (store.meta('wellness_pending') || '').split('..');
  const days: string[] = [];
  if (provider.wellness && top) {
    for (let t = Date.parse(`${toDay}T00:00:00Z`); t >= Date.parse(`${top}T00:00:00Z`); t -= DAY_MS) days.push(day(new Date(t)));
    if (pFrom && pTo) for (let t = Date.parse(`${pTo}T00:00:00Z`); t >= Date.parse(`${pFrom}T00:00:00Z`); t -= DAY_MS) { const d = day(new Date(t)); if (!days.includes(d)) days.push(d); }
  }
  report = (waitMs) => onProgress?.({ activitiesDone: fetched.length, activitiesTotal: todo.length, daysDone: wellness.length, daysTotal: days.length, ...(waitMs ? { waitMs } : {}) });
  report();
  let go = true;
  for (const r of todo) {
    go = await attempt(async () => { fetched.push({ remoteId: r.remoteId, buf: await provider.fit(r.remoteId) }); });
    report();
    if (!go) break;
  }
  if (stop === 'key_rejected') return fail('key_rejected');
  const activitiesLeft = todo.length - fetched.length;

  // Body signals, newest day first: the days since the last sync, then the older days a stopped sync left.
  for (const d of days) {
    if (!go) break;
    go = await attempt(async () => {
      const w = await provider.wellness!(d);
      wellness.push({ day: d, restingHr: null, hrvMs: null, sleepH: null, bodyBattery: null, steps: null, intensityMin: null, stressAvg: null, ...w });
    });
    report();
  }
  const daysLeft = days.slice(wellness.length);
  const wellnessProblem: SyncProblem = stop;
  // Older days: steps, intensity minutes and stress only. A stop here ends the backfill and nothing else: no problem, no `left`.
  const oldest = store.activities({})[0]?.startUtc.slice(0, 10), twoYears = addDays(toDay, -BACKFILL_DAYS);
  const floor = oldest !== undefined && oldest < twoYears ? oldest : twoYears;
  let back = store.meta('summary_back') || toDay;
  const startBack = back;
  const backRows: WellnessDay[] = [];
  if (provider.daySummaries && go && stop === null && retryIn === null) {
    try {
      for (let n = 0; n < MAX_BACK_CHUNKS && back > floor; n++) {
        const to = addDays(back, -1), from = addDays(to, -(CHUNK_DAYS - 1)) < floor ? floor : addDays(to, -(CHUNK_DAYS - 1));
        for (const s of await provider.daySummaries(from, to)) {
          if (s.day >= from && s.day <= to && (s.steps !== null || s.intensityMin !== null || s.stressAvg !== null)) {
            backRows.push({ day: s.day, restingHr: null, hrvMs: null, sleepH: null, bodyBattery: null, steps: s.steps, intensityMin: s.intensityMin, stressAvg: s.stressAvg });
          }
        }
        back = from;
      }
    } catch { /* The rows of the finished chunks are kept; the next sync continues at `back`. */ }
  }
  // A failure before anything was fetched changes nothing.
  if (stop && fetched.length === 0 && wellness.length === 0) return fail(stop);

  // Decode everything before the first write.
  const dec: { remoteId: string; activity: Omit<Activity, 'source' | 'rawPath' | 'deletedAt'>; lengths: Length[] }[] = [];
  let duplicates = 0;
  const known = new Map<string, string>();
  const dupMeta: [string, string][] = [];
  try {
    for (const f of fetched) {
      const d = decodeFit(f.buf, zone);
      if (d.kind !== 'activity') continue;
      if (store.hasActivity(d.activity.id) || known.has(d.activity.id)) {
        duplicates++;
        dupMeta.push([f.remoteId, d.activity.id]);
        continue;
      }
      known.set(d.activity.id, f.remoteId);
      dec.push({ remoteId: f.remoteId, activity: d.activity, lengths: d.lengths });
    }
  } catch {
    return fail('partial_rolled_back');
  }

  const listedIds = new Set(listed.map((r) => r.remoteId));
  const written: string[] = [];
  let removed = 0;
  const nowIso = now.toISOString();
  try {
    store.tx(() => {
      const dir = join(p.raw, 'garmin', provider.name);
      mkdirSync(dir, { recursive: true });
      for (const a of dec) {
        const rawPath = join(dir, `${a.remoteId}.fit`);
        if (!existsSync(rawPath)) written.push(rawPath);
        writeFileSync(rawPath, fetched.find((f) => f.remoteId === a.remoteId)!.buf);
        store.insertActivity({ ...a.activity, source: provider.name, rawPath, deletedAt: null }, a.lengths);
        store.setMeta(`remote:${a.remoteId}`, a.activity.id);
        store.setMeta(`remote_of:${a.activity.id}`, a.remoteId);
      }
      for (const [r, id] of dupMeta) store.setMeta(`remote:${r}`, id);
      for (const w of wellness) store.upsertWellness(w);
      for (const w of backRows) store.upsertWellness(w);
      if (back !== startBack) store.setMeta('summary_back', back);
      if (days.length > 0) {
        store.setMeta('wellness_sync', toDay);
        store.setMeta('wellness_pending', daysLeft.length > 0 ? `${daysLeft[daysLeft.length - 1]}..${daysLeft[0]}` : '');
      }
      if (windowStart) {
        const from = windowStart.toISOString();
        for (const a of store.activities({ fromUtc: from })) {
          if (a.source !== provider.name || a.deletedAt) continue;
          const remote = store.meta(`remote_of:${a.id}`);
          if (!remote) continue;
          if (!listedIds.has(remote)) { store.markDeleted(a.id, nowIso); removed++; }
        }
      }
      store.setMeta('last_sync', nowIso);
      if (activitiesLeft === 0) store.setMeta('api_sync', nowIso);
      store.setMeta('sync_from', activitiesLeft === 0 ? '' : fromDay);
      store.setMeta('sync_problem', wellnessProblem ?? '');
    });
  } catch {
    for (const f of written) rmSync(f, { force: true });
    return fail('partial_rolled_back');
  }
  const left = activitiesLeft > 0 || daysLeft.length > 0 ? { activities: activitiesLeft, body_days: daysLeft.length } : undefined;
  const summaryLeft = provider.daySummaries ? Math.max(0, daysBetween(floor, back)) : 0;
  return { mode: 'api', added: dec.length, duplicates, removed, lastSync: nowIso, problem: wellnessProblem,
    ...(left ? { left, retry_in_seconds: retryIn ?? 60 } : {}), ...(summaryLeft > 0 ? { summary_days_left: summaryLeft } : {}) };
}
