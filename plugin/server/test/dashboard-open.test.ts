import { existsSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, test, vi } from 'vitest';
import { buildTools, canAutoOpen } from '../src/index.js';
import { startLivePages } from '../src/livepage.js';
import { addRepSwim, makeRepRoot } from './fixtures/page-data.js';

const MIN = 60_000;
afterEach(() => { vi.useRealTimers(); });
const setup = (root = makeRepRoot(), over: object = {}) => {
  const opened: string[] = [];
  const tools = buildTools(root, { openBrowser: (u) => { opened.push(u); }, keyFile: '/nonexistent/key', autoOpen: true, ...over });
  return { root, opened, tools, status: async () => ((await tools.status!({})) as any).dashboard, call: (n: string, a: object = {}) => tools[n]!(a) as Promise<any> };
};
const clock = () => { vi.useFakeTimers({ toFake: ['Date'], now: new Date('2027-04-14T09:00:00Z') }); return (ms: number) => vi.setSystemTime(Date.now() + ms); };

test('status opens the dashboard once in a session', async () => {
  const t = setup();
  const d = await t.status();
  expect(d).toMatchObject({ opened_now: true, open: true, opens_every_session: true });
  expect(t.opened).toEqual([d.address]);
  expect((await fetch(d.address)).status).toBe(200);
  expect(await t.status()).toMatchObject({ opened_now: false, open: true });
  expect(t.opened).toHaveLength(1);
});

test('parallel calls open one tab and one server', async () => {
  const t = setup();
  const [a, b] = await Promise.all([t.status(), t.status()]);
  expect(t.opened).toHaveLength(1);
  expect([a.opened_now, b.opened_now]).toEqual([true, false]);
  expect(b).toMatchObject({ open: true, address: a.address });
  const u = setup();
  const [p, s] = await Promise.all([u.call('open_pages', { page: 'review' }), u.status()]);
  expect(u.opened).toEqual([p.address]);
  expect(s.address).toBe(p.address.replace('review', 'dashboard'));
});

test('an open tab does not create the folder again when another app deleted the data', async () => {
  const t = setup();
  const d = await t.status();
  const other = setup(t.root, { autoOpen: false });
  const { code } = await other.call('delete_all');
  expect(await other.call('delete_all', { confirm: code })).toEqual({ deleted: true });
  expect((await fetch(d.address.replace('dashboard', 'version'))).status).toBe(500);
  expect((await fetch(d.address)).status).toBe(500);
  expect(existsSync(t.root)).toBe(false);
});

test('a tab that the athlete closed stays closed in the session, and opens in the next session', async () => {
  const t = setup(), later = clock();
  await t.status();
  later(10 * MIN);
  expect(await t.status()).toMatchObject({ opened_now: false, open: false });
  later(31 * MIN);
  // The next session starts with sync, so status is not the first call.
  await t.call('sync');
  expect(await t.status()).toMatchObject({ opened_now: true });
  expect(t.opened).toHaveLength(2);
});

test('a tab that is still open is not opened again in the next session', async () => {
  const t = setup(), later = clock();
  const d = await t.status();
  later(31 * MIN);
  await fetch(d.address.replace('dashboard', 'version'));
  expect(await t.status()).toMatchObject({ opened_now: false, open: true });
  expect(t.opened).toHaveLength(1);
});

test('no data: nothing opens, and the dashboard opens when there is data', async () => {
  const t = setup(mkdtempSync(join(tmpdir(), 'empty-')));
  expect(await t.status()).toMatchObject({ opened_now: false, open: false, address: null });
  addRepSwim(t.root, 'a1', '2027-04-13', 6, () => 22);
  expect(await t.status()).toMatchObject({ opened_now: true });
});

test('every_session false is remembered, true turns it on again, and open_pages still works', async () => {
  const t = setup();
  expect(await t.call('open_pages', { every_session: false })).toMatchObject({ opened: false, opens_every_session: false });
  expect(t.opened).toHaveLength(0);
  const next = setup(t.root);
  expect(await next.status()).toMatchObject({ opened_now: false, opens_every_session: false });
  expect((await next.call('open_pages', { page: 'review' })).address).toMatch(/review$/);
  expect(next.opened).toHaveLength(1);
  await next.call('open_pages', { every_session: true });
  expect(await setup(t.root).status()).toMatchObject({ opened_now: true, opens_every_session: true });
});

test('a browser that does not start never breaks status', async () => {
  const t = setup(undefined, { openBrowser: () => { throw new Error('no browser'); } });
  expect(await t.status()).toMatchObject({ opened_now: false });
});

test('coach_text: missing, current, and old after a goal change, a new swim or a new day', async () => {
  const t = setup(), later = clock();
  expect((await t.status()).coach_text).toBe('missing');
  const write = () => t.call('render_page', { page: 'dashboard', written: { coach_view: 'Good week.' } });
  await write();
  expect((await t.status()).coach_text).toBe('current');
  await t.call('render_page', { page: 'dashboard' });
  await t.call('set_goal', { title: '20 x 100 m' });
  expect((await t.status()).coach_text).toBe('old');
  await t.call('render_page', { page: 'dashboard' });
  expect((await t.status()).coach_text).toBe('old');
  await write();
  expect((await t.status()).coach_text).toBe('current');
  addRepSwim(t.root, 'new', '2027-04-14', 6, () => 22);
  expect((await t.status()).coach_text).toBe('old');
  await write();
  later(24 * 60 * MIN);
  expect((await t.status()).coach_text).toBe('old');
});

test('the data version changes after a write here or in another process, and not after a read', async () => {
  const t = setup();
  const d = await t.status();
  const version = async () => (await fetch(d.address.replace('dashboard', 'version'))).text();
  const v1 = await version();
  await t.status(); await t.call('activities'); await fetch(d.address);
  expect(await version()).toBe(v1);
  await t.call('render_page', { page: 'dashboard', written: { coach_view: 'New words here.' } });
  const v2 = await version();
  expect(v2).not.toBe(v1);
  expect(await (await fetch(d.address)).text()).toContain('New words here.');
  await setup(t.root, { autoOpen: false }).call('set_goal', { title: '10 km' });
  expect(await version()).not.toBe(v2);
});

test('the live page allows only its own script; the written file has no script', async () => {
  const t = setup();
  const d = await t.status();
  const res = await fetch(d.address), html = await res.text();
  const nonce = /script-src 'nonce-([^']+)'/.exec(res.headers.get('content-security-policy')!)![1];
  expect(html).toContain(`<script nonce="${nonce}">`);
  expect(html.match(/<script/g)).toHaveLength(1);
  expect((await fetch(d.address)).headers.get('content-security-policy')).not.toContain(nonce);
  expect((await t.call('render_page', { page: 'dashboard' })).path).toBeTruthy();
  expect((await t.call('page_html', { page: 'dashboard' })).html).not.toContain('<script');
});

test('delete_all closes the live page, so an open tab does not create the folder again', async () => {
  const t = setup();
  const d = await t.status();
  const { code } = await t.call('delete_all');
  expect(await t.call('delete_all', { confirm: code })).toEqual({ deleted: true });
  await expect(fetch(d.address.replace('dashboard', 'version'))).rejects.toThrow();
  expect(existsSync(join(t.root, 'records.db'))).toBe(false);
});

test('a page that is not ready tries again by itself', async () => {
  const live = await startLivePages(() => { throw new Error('boom'); }, () => 'v1');
  const r = await fetch(live.url('dashboard'));
  expect(r.status).toBe(500);
  expect(await r.text()).toContain('const v = "not ready"');
  live.close();
});

test('no automatic opening in tests, CI, SSH or with COACH_DASHBOARD=off', () => {
  expect(canAutoOpen({})).toBe(true);
  for (const env of [{ CI: '1' }, { SSH_CONNECTION: 'x' }, { COACH_DASHBOARD: 'off' }, { VITEST: 'true' }]) expect(canAutoOpen(env)).toBe(false);
});
