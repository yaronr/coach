import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { inflateRawSync } from 'node:zlib';
import { writePrivate } from '../private.js';
import type { WellnessDay } from '../types.js';
import { ProviderHttpError, type ExerciseSummary, type Provider, type RemoteActivity } from './provider.js';

const DEFAULT_BASE = 'https://personal.connectapi.garmin.com';
// VERIFIED (garmin/connect-personal-api-python constants.py, README, FAQ).
const TOKEN_PATH = '/personalapitoken-service/personal-api/personal-api-key/token';
const PAGE = 100;
// Garmin issues a token for 24 hours. The token endpoint answers 504 with 'retry-after: 120' when it is called often
// (observed on the live API), so the token is kept in a private file and used again until it is 23 hours old.
const TOKEN_MAX_AGE_MS = 23 * 3600 * 1000;
// A 429 answer is not tried again here: Garmin allows 100 requests in about one minute (observed on the live API). The sync decides to wait or to stop.
const RETRY_STATUS = new Set([502, 503, 504]);
const SUMMARY_DAYS = 28;

export interface GarminOpts {
  fetch?: typeof fetch; baseUrl?: string;
  /** Private file that keeps the 24-hour token between runs. */
  tokenFile?: string;
  /** Waits before a second and third try of a failed request. */
  retryDelaysMs?: number[];
  now?: () => number;
}

type Json = unknown;
type Obj = Record<string, unknown>;

const isObj = (v: Json): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v);
const num = (v: Json): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null);

/** Read the central directory of a ZIP and return the bytes of the first .fit entry. */
export function unzipFit(zip: Buffer): Buffer {
  let eocd = -1;
  for (let i = zip.length - 22; i >= Math.max(0, zip.length - 22 - 65535); i--) {
    if (zip.readUInt32LE(i) === 0x06054b50) { eocd = i; break; }
  }
  if (eocd < 0) throw new Error('not a zip file');
  const count = zip.readUInt16LE(eocd + 10);
  let p = zip.readUInt32LE(eocd + 16);
  let pick: { name: string; method: number; csize: number; local: number } | null = null;
  for (let n = 0; n < count; n++) {
    if (p + 46 > zip.length || zip.readUInt32LE(p) !== 0x02014b50) throw new Error('bad zip directory');
    const method = zip.readUInt16LE(p + 10);
    const csize = zip.readUInt32LE(p + 20);
    const nameLen = zip.readUInt16LE(p + 28);
    const extraLen = zip.readUInt16LE(p + 30);
    const commentLen = zip.readUInt16LE(p + 32);
    const local = zip.readUInt32LE(p + 42);
    const name = zip.toString('utf8', p + 46, p + 46 + nameLen);
    if (name.toLowerCase().endsWith('.fit')) { pick = { name, method, csize, local }; break; }
    p += 46 + nameLen + extraLen + commentLen;
  }
  if (!pick) throw new Error('no .fit file in zip');
  if (zip.readUInt32LE(pick.local) !== 0x04034b50) throw new Error('bad zip entry');
  const start = pick.local + 30 + zip.readUInt16LE(pick.local + 26) + zip.readUInt16LE(pick.local + 28);
  const data = zip.subarray(start, start + pick.csize);
  if (pick.method === 0) return Buffer.from(data);
  if (pick.method === 8) return inflateRawSync(data);
  throw new Error(`unsupported zip method ${pick.method}`);
}

const isFit = (b: Buffer): boolean => b.length >= 12 && b.toString('latin1', 8, 12) === '.FIT';

export function garminProvider(key: string, opts: GarminOpts = {}): Provider {
  const f = opts.fetch ?? fetch;
  const base = (opts.baseUrl ?? DEFAULT_BASE).replace(/\/+$/, '');
  const delays = opts.retryDelaysMs ?? [1000, 3000];
  const clock = opts.now ?? Date.now;
  const keyId = createHash('sha256').update(key).digest('hex').slice(0, 16);
  let token: string | null = null;
  let pending: Promise<string> | null = null;

  async function send(url: string, init: RequestInit): Promise<Response> {
    for (let attempt = 0; ; attempt++) {
      const last = attempt >= delays.length;
      try {
        const r = await f(url, init);
        if (last || !RETRY_STATUS.has(r.status)) return r;
      } catch {
        // Drop the original error: it could echo request headers.
        if (last) throw new Error('network error');
      }
      await new Promise((ok) => setTimeout(ok, delays[attempt]));
    }
  }

  function storedToken(): string | null {
    if (!opts.tokenFile || !existsSync(opts.tokenFile)) return null;
    try {
      const j = JSON.parse(readFileSync(opts.tokenFile, 'utf8')) as { keyId?: string; token?: string; at?: number };
      if (j.keyId !== keyId || typeof j.token !== 'string' || typeof j.at !== 'number') return null;
      const age = clock() - j.at;
      return age >= 0 && age < TOKEN_MAX_AGE_MS ? j.token : null;
    } catch { return null; }
  }

  async function fetchToken(): Promise<string> {
    const r = await send(base + TOKEN_PATH, { method: 'POST', headers: { Accept: '*/*', Authorization: `ApiKey ${key}` } });
    if (!r.ok) throw new ProviderHttpError(r.status);
    const t = (await r.text()).trim();
    if (!t) throw new ProviderHttpError(r.status, 'empty token');
    if (opts.tokenFile) { try { writePrivate(opts.tokenFile, JSON.stringify({ keyId, token: t, at: clock() })); } catch { /* the token still works for this run */ } }
    return t;
  }

  function getToken(force: boolean): Promise<string> {
    if (!force && !token) token = storedToken();
    if (!force && token) return Promise.resolve(token);
    if (!pending) {
      pending = fetchToken().then(t => { token = t; return t; }).finally(() => { pending = null; });
    }
    return pending;
  }

  async function get(path: string, accept: string): Promise<Response> {
    for (let attempt = 0; ; attempt++) {
      const t = await getToken(attempt > 0);
      const r = await send(base + path, { method: 'GET', headers: { Accept: accept, Authorization: `Bearer ${t}` } });
      if (r.status === 401 && attempt === 0) { token = null; continue; }
      if (r.status === 429) {
        const e = new ProviderHttpError(429);
        let secs = Number(r.headers.get('retry-after'));
        try { const b = JSON.parse(await r.text()) as Json; if (isObj(b) && num(b.retryInSeconds) !== null) secs = num(b.retryInSeconds)!; } catch { /* header value stays */ }
        e.retryAfterS = Number.isFinite(secs) && secs > 0 ? Math.ceil(secs) : null;
        throw e;
      }
      if (!r.ok) throw new ProviderHttpError(r.status);
      return r;
    }
  }

  async function getJson(path: string): Promise<Json> {
    const r = await get(path, 'application/json');
    const text = await r.text();
    if (!text.trim()) return null;
    try { return JSON.parse(text); } catch { return null; }
  }

  /** A metric that is missing (404, empty or unreadable) is absent; every other error stays. */
  async function optional(path: string): Promise<Json> {
    try { return await getJson(path); } catch (e) {
      if (e instanceof ProviderHttpError && e.status === 404) return null;
      throw e;
    }
  }

  // Daily summaries answer a range of days in one request: { data: [ { calendarDate, heartRate.restingValue,
  // bodyBattery.maxValue } ] }. One request covers SUMMARY_DAYS days, to stay inside Garmin's request limit.
  type Sum = { rhr: number | null; bb: number | null; steps: number | null; intensityMin: number | null; stressAvg: number | null };
  const sums = new Map<string, Sum>();
  const sumDone = new Set<string>();
  /** Intensity minutes: moderate + 2 x vigorous, Garmin's own count (Coach judgement: follow Garmin). A missing part counts as 0 when the other exists. */
  const intensityOf = (row: Obj): number | null => {
    const m = isObj(row.intensityMinutes) ? num(row.intensityMinutes.moderate) : null, v = isObj(row.intensityMinutes) ? num(row.intensityMinutes.vigorous) : null;
    return m === null && v === null ? null : (m ?? 0) + 2 * (v ?? 0);
  };
  /** Garmin uses negative stress values for "not enough data". */
  const stressOf = (row: Obj): number | null => { const s = isObj(row.stress) ? num(row.stress.avgLevel) : null; return s !== null && s >= 0 ? s : null; };
  async function summaryRows(from: string, to: string): Promise<Map<string, Sum>> {
    const j = await optional(`/usersummary-service/v2/dailysummaries?startDate=${from}&endDate=${to}`);
    const rows: Json[] = isObj(j) && Array.isArray(j.data) ? j.data : Array.isArray(j) ? j : [];
    const out = new Map<string, Sum>();
    for (const row of rows) {
      if (!isObj(row) || typeof row.calendarDate !== 'string') continue;
      const rhr = isObj(row.heartRate) ? num(row.heartRate.restingValue) : num(row.restingHeartRate);
      const bb = isObj(row.bodyBattery) ? num(row.bodyBattery.maxValue) : null;
      const steps = isObj(row.movement) && isObj(row.movement.steps) ? num(row.movement.steps.value) : null;
      out.set(row.calendarDate.slice(0, 10), { rhr, bb, steps, intensityMin: intensityOf(row), stressAvg: stressOf(row) });
    }
    return out;
  }
  async function summary(day: string): Promise<Sum | undefined> {
    if (!sumDone.has(day)) {
      const end = Date.parse(`${day}T00:00:00Z`);
      const from = new Date(end - (SUMMARY_DAYS - 1) * 86400000).toISOString().slice(0, 10);
      for (const [d, s] of await summaryRows(from, day)) sums.set(d, s);
      for (let t = end; t > end - SUMMARY_DAYS * 86400000; t -= 86400000) sumDone.add(new Date(t).toISOString().slice(0, 10));
    }
    return sums.get(day);
  }

  /** `summarizedExerciseSets` of a listed activity (observed on the live API). volume is in grams; 0 means body weight. Missing or malformed: undefined. */
  function exerciseSummaryOf(v: Json): ExerciseSummary[] | undefined {
    if (!Array.isArray(v)) return undefined;
    const out: ExerciseSummary[] = [];
    for (const e of v) {
      if (!isObj(e) || typeof e.category !== 'string' || !e.category) return undefined;
      const sets = num(e.sets), reps = num(e.reps), vol = num(e.volume);
      if (sets === null || reps === null) return undefined;
      out.push({ category: e.category, subCategory: typeof e.subCategory === 'string' && e.subCategory ? e.subCategory : null, sets, reps,
        volumeKg: vol !== null && vol > 0 ? Math.round(vol / 100) / 10 : null });
    }
    return out.length > 0 ? out : undefined;
  }

  function toRemote(a: Json): RemoteActivity | null {
    if (!isObj(a)) return null;
    const id = a.activityId;
    if (typeof id !== 'number' && typeof id !== 'string') return null;
    const gmt = typeof a.startTimeGMT === 'string' ? a.startTimeGMT : null;
    if (!gmt) return null;
    const d = new Date(/[zZ]|[+-]\d\d:?\d\d$/.test(gmt) ? gmt : gmt.replace(' ', 'T') + 'Z');
    if (Number.isNaN(d.getTime())) return null;
    const type = isObj(a.activityType) && typeof a.activityType.typeKey === 'string' ? a.activityType.typeKey : 'unknown';
    const exerciseSummary = exerciseSummaryOf(a.summarizedExerciseSets);
    return { remoteId: String(id), startUtc: d.toISOString(), sport: type, ...(exerciseSummary ? { exerciseSummary } : {}) };
  }

  return {
    name: 'garmin_api',

    async list(fromDay, toDay) {
      const out: RemoteActivity[] = [];
      for (let start = 0; ; start += PAGE) {
        // VERIFIED path and params (client.py search_activities); response fields UNVERIFIED beyond the probe script.
        const j = await getJson(`/activitylist-service/activities/search/activities?start=${start}&limit=${PAGE}&startDate=${fromDay}&endDate=${toDay}`);
        const items: Json[] = Array.isArray(j) ? j
          : isObj(j) && Array.isArray(j.activities) ? j.activities
          : isObj(j) && Array.isArray(j.activityList) ? j.activityList : [];
        for (const a of items) { const r = toRemote(a); if (r) out.push(r); }
        if (items.length < PAGE) break;
      }
      return out;
    },

    async fit(remoteId) {
      if (!/^\d+$/.test(remoteId)) throw new Error('bad activity id');
      // VERIFIED path (client.py download_activity): ZIP bytes.
      const r = await get(`/download-service/files/activity/${remoteId}`, 'application/zip, application/x-zip-compressed, application/octet-stream');
      const buf = Buffer.from(await r.arrayBuffer());
      if (buf.length === 0) throw new Error('empty activity file');
      return isFit(buf) ? buf : unzipFit(buf);
    },

    async daySummaries(fromDay, toDay) {
      if (Date.parse(`${toDay}T00:00:00Z`) - Date.parse(`${fromDay}T00:00:00Z`) >= SUMMARY_DAYS * 86400000) throw new Error('at most 28 days');
      return [...(await summaryRows(fromDay, toDay))].map(([day, s]) => ({ day, steps: s.steps, intensityMin: s.intensityMin, stressAvg: s.stressAvg }));
    },

    async wellness(day) {
      const out: Partial<WellnessDay> = {};
      // Field names observed on the live API (names and types only).
      const sum = await summary(day);
      if (sum?.rhr != null) out.restingHr = sum.rhr;
      if (sum?.bb != null) out.bodyBattery = sum.bb;
      if (sum?.steps != null) out.steps = sum.steps;
      if (sum?.intensityMin != null) out.intensityMin = sum.intensityMin;
      if (sum?.stressAvg != null) out.stressAvg = sum.stressAvg;

      const hrv = await optional(`/hrv-service/hrv/${day}`);
      const avg = isObj(hrv) && isObj(hrv.hrvSummary) ? num(hrv.hrvSummary.lastNightAvg) : null;
      if (avg !== null) out.hrvMs = avg;

      const sleep = await optional(`/sleep-service/sleep/dailySleep?date=${day}`);
      const dto = isObj(sleep) && isObj(sleep.dailySleepDTO) ? sleep.dailySleepDTO : sleep;
      const secs = isObj(dto) ? num(dto.sleepTimeSeconds) : null;
      if (secs !== null && secs > 0) out.sleepH = Math.round((secs / 3600) * 100) / 100;

      return out;
    },
  };
}
