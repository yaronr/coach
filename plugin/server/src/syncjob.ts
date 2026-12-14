import type { SyncProblem, SyncResult } from './sync.js';

export interface RoundProgress { activitiesDone: number; activitiesTotal: number; daysDone: number; daysTotal: number; waitMs?: number }
/** What the coach and the pages see of a sync. All counts are for the whole job, not for one round. */
export interface SyncProgress {
  running: boolean;
  started_at: string | null;
  finished_at: string | null;
  activities_done: number;
  activities_left: number;
  body_days_done: number;
  body_days_left: number;
  /** Garmin limits the requests per minute. While the job waits for the limit, this is the time it continues. */
  waiting_until: string | null;
  problem: SyncProblem;
}

export interface SyncJob {
  /** Starts a job when none runs. Resolves when the first round ends, or after `firstWaitMs`. */
  start(firstWaitMs?: number): Promise<{ progress: SyncProgress; last: SyncResult | null }>;
  progress(): SyncProgress;
  /** Resolves when the running job ends. For tests. */
  idle(): Promise<void>;
}

const MAX_ROUNDS = 40;

export function makeSyncJob(
  round: (onProgress: (p: RoundProgress) => void) => Promise<SyncResult>,
  o: { sleep?: (ms: number) => Promise<void>; now?: () => Date } = {},
): SyncJob {
  const sleep = o.sleep ?? ((ms) => new Promise<void>((ok) => { const t = setTimeout(ok, ms); t.unref?.(); }));
  const now = o.now ?? (() => new Date());
  const st: SyncProgress = { running: false, started_at: null, finished_at: null, activities_done: 0, activities_left: 0,
    body_days_done: 0, body_days_left: 0, waiting_until: null, problem: null };
  let job: Promise<void> | null = null;
  let last: SyncResult | null = null;

  async function run(firstDone: () => void): Promise<void> {
    let doneA = 0, doneD = 0;
    try {
      for (let i = 0; i < MAX_ROUNDS; i++) {
        let seen: RoundProgress = { activitiesDone: 0, activitiesTotal: 0, daysDone: 0, daysTotal: 0 };
        const r = await round((p) => {
          seen = p;
          st.activities_done = doneA + p.activitiesDone; st.activities_left = p.activitiesTotal - p.activitiesDone;
          st.body_days_done = doneD + p.daysDone; st.body_days_left = p.daysTotal - p.daysDone;
          st.waiting_until = p.waitMs ? new Date(now().getTime() + p.waitMs).toISOString() : null;
        });
        last = r;
        st.problem = r.problem;
        // A round that failed before its first write saved nothing: its fetches do not count.
        const saved = r.lastSync !== null && (r.problem === null || r.left !== undefined);
        if (saved) { doneA += seen.activitiesDone; doneD += seen.daysDone; }
        st.activities_done = doneA; st.body_days_done = doneD;
        st.activities_left = r.left?.activities ?? (r.problem ? st.activities_left : 0);
        st.body_days_left = r.left?.body_days ?? (r.problem ? st.body_days_left : 0);
        if (i === 0) firstDone();
        if (!r.left || (r.problem !== null && r.problem !== 'garmin_busy')) return;
        const waitS = (r.retry_in_seconds ?? 60) + 1;
        st.waiting_until = new Date(now().getTime() + waitS * 1000).toISOString();
        await sleep(waitS * 1000);
        st.waiting_until = null;
      }
    } catch {
      st.problem = 'network';
    } finally {
      st.running = false; st.waiting_until = null; st.finished_at = now().toISOString();
      firstDone();
    }
  }

  return {
    progress: () => ({ ...st }),
    idle: () => job ?? Promise.resolve(),
    async start(firstWaitMs = 20000) {
      if (!st.running) {
        Object.assign(st, { running: true, started_at: now().toISOString(), finished_at: null, activities_done: 0, activities_left: 0,
          body_days_done: 0, body_days_left: 0, waiting_until: null, problem: null });
        last = null;
        let firstDone!: () => void;
        const first = new Promise<void>((ok) => { firstDone = ok; });
        job = run(firstDone).finally(() => { job = null; });
        await Promise.race([first, sleep(firstWaitMs)]);
      }
      return { progress: { ...st }, last };
    },
  };
}
