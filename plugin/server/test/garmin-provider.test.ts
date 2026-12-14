import { describe, expect, it } from 'vitest';
import { deflateRawSync } from 'node:zlib';
import { garminProvider } from '../src/providers/garmin.js';
import { ProviderHttpError } from '../src/providers/provider.js';

const KEY = 'SECRET-KEY-123';
type Call = { url: string; auth: string; method: string };

function fake(handler: (path: string, n: number) => Response | { status: number; body?: string }) {
  const calls: Call[] = [];
  const f = (async (url: string, init: RequestInit) => {
    const u = new URL(url);
    const path = u.pathname + u.search;
    const headers = init.headers as Record<string, string>;
    calls.push({ url: path, auth: headers.Authorization, method: init.method ?? 'GET' });
    const r = handler(path, calls.length);
    if (r instanceof Response) return r;
    return new Response(r.status === 204 ? null : (r.body ?? ''), { status: r.status });
  }) as unknown as typeof fetch;
  return { f, calls };
}
const TOKEN = '/personalapitoken-service/personal-api/personal-api-key/token';
const json = (v: unknown) => new Response(JSON.stringify(v), { status: 200 });

function zip(name: string, data: Buffer, method: 0 | 8): Buffer {
  const comp = method === 8 ? deflateRawSync(data) : data;
  const nm = Buffer.from(name);
  const lh = Buffer.alloc(30);
  lh.writeUInt32LE(0x04034b50, 0); lh.writeUInt16LE(method, 8);
  lh.writeUInt32LE(comp.length, 18); lh.writeUInt32LE(data.length, 22); lh.writeUInt16LE(nm.length, 26);
  const local = Buffer.concat([lh, nm, comp]);
  const ch = Buffer.alloc(46);
  ch.writeUInt32LE(0x02014b50, 0); ch.writeUInt16LE(method, 10);
  ch.writeUInt32LE(comp.length, 20); ch.writeUInt32LE(data.length, 24); ch.writeUInt16LE(nm.length, 28);
  ch.writeUInt32LE(0, 42);
  const cd = Buffer.concat([ch, nm]);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(1, 8); end.writeUInt16LE(1, 10);
  end.writeUInt32LE(cd.length, 12); end.writeUInt32LE(local.length, 16);
  return Buffer.concat([local, cd, end]);
}
const fitBytes = () => { const b = Buffer.alloc(40, 7); b.write('.FIT', 8, 'latin1'); return b; };

const act = (i: number) => ({ activityId: 1000 + i, startTimeGMT: '2026-05-01 06:30:00', activityType: { typeKey: 'lap_swimming' } });

describe('garminProvider', () => {
  it('exchanges the key once and uses the bearer token', async () => {
    const { f, calls } = fake(p => p === TOKEN ? { status: 200, body: 'tok1\n' } : json([]));
    const g = garminProvider(KEY, { fetch: f });
    await g.list('2026-05-01', '2026-05-02');
    await g.list('2026-05-01', '2026-05-02');
    expect(calls.filter(c => c.url === TOKEN)).toHaveLength(1);
    expect(calls[0]).toMatchObject({ method: 'POST', auth: `ApiKey ${KEY}` });
    expect(calls.slice(1).every(c => c.auth === 'Bearer tok1')).toBe(true);
  });

  it('retries once with a new token after 401', async () => {
    let tokens = 0, datas = 0;
    const { f, calls } = fake(p => {
      if (p === TOKEN) return { status: 200, body: `tok${++tokens}` };
      return ++datas === 1 ? { status: 401 } : json([]);
    });
    await garminProvider(KEY, { fetch: f }).list('2026-05-01', '2026-05-02');
    expect(tokens).toBe(2);
    expect(calls.at(-1)?.auth).toBe('Bearer tok2');
  });

  it('throws 401 after the second 401', async () => {
    const { f, calls } = fake(p => p === TOKEN ? { status: 200, body: 't' } : { status: 401 });
    await expect(garminProvider(KEY, { fetch: f }).list('a', 'b')).rejects.toMatchObject({ status: 401 });
    expect(calls).toHaveLength(4);
  });

  it('403 on token exchange never leaks the key', async () => {
    const { f } = fake(() => ({ status: 403, body: `bad ${KEY}` }));
    const e = await garminProvider(KEY, { fetch: f }).list('a', 'b').catch(x => x);
    expect(e).toBeInstanceOf(ProviderHttpError);
    expect(e.status).toBe(403);
    expect(String(e.message) + String(e.stack)).not.toContain(KEY);
  });

  it('pages 100 + 100 + 30 and maps fields', async () => {
    const sizes = [100, 100, 30];
    const { f, calls } = fake(p => {
      if (p === TOKEN) return { status: 200, body: 't' };
      const start = Number(new URL('http://x' + p).searchParams.get('start'));
      const n = sizes[start / 100];
      return json(n === 30 ? { activityList: Array.from({ length: n }, (_, i) => act(start + i)) } : Array.from({ length: n }, (_, i) => act(start + i)));
    });
    const out = await garminProvider(KEY, { fetch: f }).list('2026-05-01', '2026-05-31');
    expect(out).toHaveLength(230);
    expect(out[0]).toEqual({ remoteId: '1000', startUtc: '2026-05-01T06:30:00.000Z', sport: 'lap_swimming' });
    const q = new URL('http://x' + calls[1].url).searchParams;
    expect([q.get('limit'), q.get('startDate'), q.get('endDate')]).toEqual(['100', '2026-05-01', '2026-05-31']);
    expect(calls.filter(c => c.url !== TOKEN)).toHaveLength(3);
  });

  it('fit extracts deflate and stored ZIP entries and passes bare FIT through', async () => {
    const fit = fitBytes();
    for (const body of [zip('a.fit', fit, 8), zip('A.FIT', fit, 0), fit]) {
      const { f, calls } = fake(p => p === TOKEN ? { status: 200, body: 't' } : new Response(new Uint8Array(body), { status: 200 }));
      const out = await garminProvider(KEY, { fetch: f }).fit('123');
      expect(out.equals(fit)).toBe(true);
      expect(calls[1].url).toBe('/download-service/files/activity/123');
    }
  });

  it('wellness reads steps, intensity minutes and stress; a negative stress and missing parts are null', async () => {
    const { f } = fake(p => {
      if (p === TOKEN) return { status: 200, body: 't' };
      if (p.startsWith('/usersummary-service')) return json({ data: [
        { calendarDate: '2026-05-01', movement: { steps: { value: 8000 } }, intensityMinutes: { moderate: 20, vigorous: 10 }, stress: { avgLevel: 31 } },
        { calendarDate: '2026-04-30', movement: 'x', intensityMinutes: { moderate: 15 }, stress: { avgLevel: -1 } },
        { calendarDate: '2026-04-29', stress: { avgLevel: -2 }, intensityMinutes: null }] });
      return { status: 404 };
    });
    const g = garminProvider(KEY, { fetch: f });
    expect(await g.wellness!('2026-05-01')).toEqual({ steps: 8000, intensityMin: 40, stressAvg: 31 });
    expect(await g.wellness!('2026-04-30')).toEqual({ intensityMin: 15 });
    expect(await g.wellness!('2026-04-29')).toEqual({});
  });

  it('daySummaries returns only the three activity fields, for at most 28 days in one request', async () => {
    const { f, calls } = fake(p => {
      if (p === TOKEN) return { status: 200, body: 't' };
      return json({ data: [{ calendarDate: '2024-12-02', heartRate: { restingValue: 50 }, bodyBattery: { maxValue: 70 }, movement: { steps: { value: 4000 } }, intensityMinutes: { moderate: 5, vigorous: 0 }, stress: { avgLevel: 22 } }] });
    });
    const g = garminProvider(KEY, { fetch: f });
    expect(await g.daySummaries!('2024-12-01', '2024-12-28')).toEqual([{ day: '2024-12-02', steps: 4000, intensityMin: 5, stressAvg: 22 }]);
    expect(calls.filter(c => c.url.startsWith('/usersummary-service'))).toHaveLength(1);
    expect(calls.find(c => c.url.startsWith('/usersummary-service'))!.url).toContain('startDate=2024-12-01&endDate=2024-12-28');
    await expect(g.daySummaries!('2024-12-01', '2024-12-29')).rejects.toThrow();
  });

  it('wellness maps fields and a 404 leaves that field absent', async () => {
    const { f, calls } = fake(p => {
      if (p === TOKEN) return { status: 200, body: 't' };
      if (p.startsWith('/usersummary-service')) return json({ data: [{ calendarDate: '2026-04-30', heartRate: { restingValue: 51 }, bodyBattery: { maxValue: 70 } }, { calendarDate: '2026-05-01', heartRate: { restingValue: 48 }, bodyBattery: { maxValue: 85 } }] });
      if (p.startsWith('/hrv-service')) return json({ hrvSummary: { lastNightAvg: 62 } });
      if (p.startsWith('/sleep-service')) return { status: 404 };
      return { status: 500 };
    });
    const g = garminProvider(KEY, { fetch: f });
    const w = await g.wellness!('2026-05-01');
    expect(w).toEqual({ restingHr: 48, hrvMs: 62, bodyBattery: 85 });
    expect('sleepH' in w).toBe(false);
    // One summary request covers 28 days: the day before needs no second summary request.
    expect(await g.wellness!('2026-04-30')).toMatchObject({ restingHr: 51, bodyBattery: 70 });
    expect(calls.filter(c => c.url.startsWith('/usersummary-service'))).toHaveLength(1);
    expect(calls.find(c => c.url.startsWith('/usersummary-service'))!.url).toContain('startDate=2026-04-04&endDate=2026-05-01');
  });

  it('wellness maps sleep seconds to hours', async () => {
    const { f } = fake(p => p === TOKEN ? { status: 200, body: 't' } : p.startsWith('/sleep-service') ? json({ sleepTimeSeconds: 27000 }) : { status: 204 });
    expect(await garminProvider(KEY, { fetch: f }).wellness!('2026-05-01')).toEqual({ sleepH: 7.5 });
  });

  it('a 502, 503 or 504 answer is tried three times; a 429 is thrown at once with the wait Garmin asks for', async () => {
    const { f, calls } = fake(p => p === TOKEN ? { status: 200, body: 't' } : { status: 503 });
    await expect(garminProvider(KEY, { fetch: f, retryDelaysMs: [0, 0] }).list('a', 'b')).rejects.toMatchObject({ status: 503 });
    expect(calls).toHaveLength(4);
    const once = fake((p, n) => p === TOKEN ? (n === 1 ? { status: 504 } : { status: 200, body: 't' }) : json([]));
    expect(await garminProvider(KEY, { fetch: once.f, retryDelaysMs: [0, 0] }).list('a', 'b')).toEqual([]);
    expect(once.calls.filter(c => c.url === TOKEN)).toHaveLength(2);
    const lim = fake(p => p === TOKEN ? { status: 200, body: 't' } : { status: 429, body: '{"count":101,"limit":100,"retryInSeconds":27}' });
    await expect(garminProvider(KEY, { fetch: lim.f, retryDelaysMs: [0, 0] }).list('a', 'b')).rejects.toMatchObject({ status: 429, retryAfterS: 27 });
    expect(lim.calls).toHaveLength(2);
  });

  it('the token is kept in a private file and used again until it is 23 hours old or the key changes', async () => {
    const { mkdtempSync, statSync, readFileSync } = await import('node:fs');
    const { tmpdir } = await import('node:os');
    const { join } = await import('node:path');
    const tokenFile = join(mkdtempSync(join(tmpdir(), 'coach-tok-')), 'key.token');
    let now = 1_000_000_000_000;
    const { f, calls } = fake(p => p === TOKEN ? { status: 200, body: 'tok' } : json([]));
    const mk = (key = KEY) => garminProvider(key, { fetch: f, tokenFile, now: () => now });
    const tokens = () => calls.filter(c => c.url === TOKEN).length;
    await mk().list('a', 'b'); await mk().list('a', 'b');
    expect(tokens()).toBe(1);
    if (process.platform !== 'win32') expect(statSync(tokenFile).mode & 0o777).toBe(0o600);
    expect(readFileSync(tokenFile, 'utf8')).not.toContain(KEY);
    now += 23 * 3600 * 1000 + 1;
    await mk().list('a', 'b');
    expect(tokens()).toBe(2);
    await mk('OTHER-KEY-456').list('a', 'b');
    expect(tokens()).toBe(3);
  });
  it('list reads summarizedExerciseSets: grams to kg, 0 grams is null, a missing or malformed list is absent', async () => {
    const { f } = fake(p => p === TOKEN ? { status: 200, body: 't' } : json([
      { ...act(1), summarizedExerciseSets: [{ category: 'BENCH_PRESS', reps: 30, sets: 3, volume: 1234567 }, { category: 'FLYE', subCategory: 'CABLE_CROSSOVER', reps: 20, sets: 2, volume: 0, extra: 'x' }] },
      { ...act(2), summarizedExerciseSets: [{ category: 'BENCH_PRESS', reps: 'many', sets: 3 }] },
      { ...act(3), summarizedExerciseSets: 'none' },
      { ...act(4), summarizedExerciseSets: [] },
      act(5)]));
    const out = await garminProvider(KEY, { fetch: f }).list('2026-05-01', '2026-05-02');
    expect(out[0]!.exerciseSummary).toEqual([{ category: 'BENCH_PRESS', subCategory: null, sets: 3, reps: 30, volumeKg: 1234.6 },
      { category: 'FLYE', subCategory: 'CABLE_CROSSOVER', sets: 2, reps: 20, volumeKg: null }]);
    for (const i of [1, 2, 3, 4]) expect(out[i]).not.toHaveProperty('exerciseSummary');
  });
});
