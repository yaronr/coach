import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from 'vitest';
import { buildTools } from '../src/index.js';
import { saveKey } from '../src/key.js';
import { startLivePages } from '../src/livepage.js';
import { ProviderHttpError, type Provider } from '../src/providers/provider.js';
import { makeSyncJob } from '../src/syncjob.js';
import type { SyncResult } from '../src/sync.js';
import { poolSwimFit } from './fixtures/make-fit.js';

const res = (over: Partial<SyncResult>): SyncResult => ({ mode: 'api', added: 0, duplicates: 0, removed: 0, lastSync: 'x', problem: null, ...over });

test('the job runs rounds until nothing is left, waits between rounds, and reports whole-job counts', async () => {
  const waits: number[] = [];
  let n = 0;
  const job = makeSyncJob(async (on) => {
    n++;
    if (n === 1) { on({ activitiesDone: 100, activitiesTotal: 155, daysDone: 0, daysTotal: 210 }); return res({ added: 100, left: { activities: 55, body_days: 210 }, retry_in_seconds: 27 }); }
    if (n === 2) { on({ activitiesDone: 55, activitiesTotal: 55, daysDone: 20, daysTotal: 210 }); return res({ added: 55, left: { activities: 0, body_days: 190 }, retry_in_seconds: 30 }); }
    on({ activitiesDone: 0, activitiesTotal: 0, daysDone: 190, daysTotal: 190 }); return res({});
  }, { sleep: async (ms) => { waits.push(ms); } });
  const first = await job.start(5);
  expect(first.last).toMatchObject({ added: 100 });
  await job.idle();
  expect(n).toBe(3);
  expect(waits.filter((w) => w > 5)).toEqual([28000, 31000]);
  expect(job.progress()).toMatchObject({ running: false, activities_done: 155, activities_left: 0, body_days_done: 210, body_days_left: 0, problem: null });
  expect(job.progress().finished_at).not.toBeNull();
});

test('a second start while a job runs does not start a second job; a key problem stops the job', async () => {
  let n = 0;
  let release!: () => void;
  const gate = new Promise<void>((ok) => { release = ok; });
  const job = makeSyncJob(async () => { n++; await gate; return res({ lastSync: null, problem: 'key_rejected' }); }, { sleep: async () => {} });
  const a = await job.start(1);
  expect(a.progress.running).toBe(true);
  expect((await job.start(1)).progress.running).toBe(true);
  expect(n).toBe(1);
  release();
  await job.idle();
  expect(job.progress()).toMatchObject({ running: false, problem: 'key_rejected' });
});

test('sync continues in the background; status and the live page show the progress', async () => {
  const root = mkdtempSync(join(tmpdir(), 'coach-job-'));
  const keyFile = join(root, 'key');
  saveKey(keyFile, 'FAKE-KEY-123456');
  const items = [1, 2, 3].map((i) => ({ id: `r${i}`, start: `2027-04-0${i}T06:00:00Z`,
    buf: poolSwimFit({ start: new Date(`2027-04-0${i}T06:00:00Z`), utcOffsetMin: 0, poolLengthM: 25, lengths: [{ timerS: 28, strokes: 14, stroke: 'freestyle' }], serial: i }) }));
  let budget = 1;
  let release!: () => void;
  const gate = new Promise<void>((ok) => { release = ok; });
  const prov: Provider = {
    name: 'garmin_api',
    list: async () => items.map((i) => ({ remoteId: i.id, startUtc: i.start, sport: 'swimming' })),
    fit: async (id) => { if (budget-- <= 0) throw Object.assign(new ProviderHttpError(429), { retryAfterS: 300 }); return items.find((i) => i.id === id)!.buf; },
  };
  let opened = '';
  const tools = buildTools(root, { keyFile, provider: () => prov, openBrowser: (u) => { opened = u; }, sleep: async (ms) => { if (ms > 1000) { await gate; budget = 10; } } });
  const r = (await tools.sync!({})) as any;
  expect(r).toMatchObject({ added: 1, running: true, progress: { activities_done: 1, activities_left: 2 } });
  expect(r.note).toContain('background');
  const st = (await tools.status!({})) as any;
  expect(st.sync).toMatchObject({ running: true, activities_left: 2 });
  expect(st.sync.waiting_until).not.toBeNull();
  await expect(tools.delete_all!({ confirm: 'DELETE' })).rejects.toThrow(/sync is running/);

  const page = (await tools.open_pages!({})) as any;
  expect(page.address).toBe(opened);
  const html = await (await fetch(page.address)).text();
  expect(html).toContain('Sync with Garmin is running. Loaded: 1 activity. Left: 2 activities.');
  const version = async () => (await fetch(page.address.replace('dashboard', 'version'))).text();
  const during = await version();
  expect(html).toContain(JSON.stringify(during));
  expect(html).toContain(`href="${new URL(page.address).pathname.replace('dashboard', 'profile')}"`);
  expect((await fetch(page.address.replace('dashboard', 'nope'))).status).toBe(404);
  expect((await fetch(page.address, { method: 'POST' })).status).toBe(404);

  release();
  for (let i = 0; i < 200 && ((await tools.status!({})) as any).sync.running; i++) await new Promise((ok) => setTimeout(ok, 5));
  const done = (await tools.status!({})) as any;
  expect(done.sync).toMatchObject({ running: false, activities_done: 3, activities_left: 0, problem: null });
  expect(done.counts.activities).toBe(3);
  const after = await (await fetch(page.address)).text();
  expect(after).not.toContain('Sync with Garmin is running');
  expect(await version()).not.toBe(during);
  expect(await version()).toBe(await version());
});

test('the live pages answer only on the local address', async () => {
  const live = await startLivePages((p) => `<p>${p}</p>`);
  const u = new URL(live.url('profile'));
  expect(u.hostname).toBe('127.0.0.1');
  const r = await fetch(live.url('profile'));
  expect(await r.text()).toBe('<p>profile</p>');
  expect(r.headers.get('content-security-policy')).toContain("default-src 'none'");
  expect((await fetch(`http://localhost:${u.port}${u.pathname}`)).status).toBe(404);
  live.close();
});
