import { mkdtempSync, existsSync, readFileSync, readdirSync, statSync, chmodSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from 'vitest';
import { buildTools } from '../src/index.js';
import { templatesDir } from '../src/paths.js';

function setup() {
  const root = mkdtempSync(join(tmpdir(), 'coach-test-'));
  const tools = buildTools(root);
  const callTool = (name: string, args: object) => tools[name]!(args) as Promise<any>;
  return { root, callTool };
}

test('templatesDir follows CLAUDE_PLUGIN_ROOT', () => {
  expect(templatesDir({ CLAUDE_PLUGIN_ROOT: '/p' })).toBe('/p/templates');
});
test('templatesDir falls back to the nearest parent holding templates/', () => {
  expect(existsSync(join(templatesDir({}), 'platform-test.html'))).toBe(true);
});
test('status reports an empty setup list on a new data root', async () => {
  const { callTool } = setup();
  const r = await callTool('status', {});
  expect(r.setup).toEqual({ garmin_connected: false, history_loaded: false,
    profile_confirmed: false, goal_set: false });
  expect(r.first_run_notice).toContain('passes through the company that runs your AI app');
});
test('first-run notice shows once and again after delete_all', async () => {
  const { callTool } = setup();
  expect((await callTool('status', {})).first_run_notice).toContain('passes through the company that runs your AI app');
  expect((await callTool('status', {})).first_run_notice).toBeNull();
  await callTool('delete_all', { confirm: (await callTool('delete_all', {})).code });
  expect((await callTool('status', {})).first_run_notice).toContain('passes through the company that runs your AI app');
});
test('set_goal stores send-offs and keeps them on update without send-offs', async () => {
  const { callTool } = setup();
  const g = (await callTool('set_goal', { title: 'Reps', sendoffs: [{ reps: 20, sendoff_s: 130 }, { reps: 20, sendoff_s: 125 }] })).goal;
  expect(g.sendoffs).toEqual([{ reps: 20, sendoffS: 130, sendoffSText: '2:10' }, { reps: 20, sendoffS: 125, sendoffSText: '2:05' }]);
  await callTool('set_goal', { id: g.id, title: 'Reps 2' });
  expect((await callTool('status', {})).goals[0].sendoffs).toHaveLength(2);
  expect((await callTool('status', {})).goals[0].sendoffs[0].sendoffSText).toBe('2:10');
});
test('set_goal accepts a send-off as m:ss text, exactly one form, and rejects bad text', async () => {
  const { callTool } = setup();
  const g = (await callTool('set_goal', { title: 'Reps', sendoffs: [{ reps: 20, sendoff: '2:10' }, { reps: 20, sendoff_s: 125 }] })).goal;
  expect(g.sendoffs.map((s: any) => s.sendoffS)).toEqual([130, 125]);
  for (const bad of [{ reps: 3 }, { reps: 3, sendoff: '2:10', sendoff_s: 130 }, { reps: 3, sendoff: 'abc' }, { reps: 3, sendoff: '1:75' }, { reps: 3, sendoff: '0:10' }]) {
    await expect(callTool('set_goal', { title: 'Reps', sendoffs: [bad] })).rejects.toThrow(/send-off/i);
  }
});
test('status keeps created_at across calls', async () => {
  const { root, callTool } = setup();
  await callTool('status', {});
  const a = JSON.parse(readFileSync(join(root, 'settings.json'), 'utf8')).created_at;
  await callTool('status', {});
  const b = JSON.parse(readFileSync(join(root, 'settings.json'), 'utf8')).created_at;
  expect(a).toBeTruthy();
  expect(b).toBe(a);
});
test('render_page writes the page and set_page_address stores the link', async () => {
  const { root, callTool } = setup();
  const r = await callTool('render_page', { page: 'dashboard', written: { coach_view: 'Hello' } });
  expect(r.path).toBe(join(root, 'pages', 'dashboard.html'));
  expect(r.missing_written).toEqual(['readiness_next']);
  expect(r.address).toBeNull();
  await callTool('set_page_address', { page: 'dashboard', slug: 'dash', url: 'https://example.invalid/dash' });
  expect((await callTool('render_page', { page: 'dashboard', written: {} })).address).toBe('https://example.invalid/dash');
  const second = await callTool('set_page_address', { page: 'profile', slug: 'p', url: 'https://example.invalid/p' });
  expect(second.render_again).toEqual(['dashboard']);
  expect((await callTool('set_page_address', { page: 'dashboard', slug: 'dash', url: 'https://example.invalid/dash' })).render_again).toEqual(['profile']);
});

test('page_html returns the rendered file unchanged, with the stored address', async () => {
  const { root, callTool } = setup();
  await expect(callTool('page_html', { page: 'dashboard' })).rejects.toThrow(/render_page/);
  const r = await callTool('render_page', { page: 'dashboard', written: { coach_view: 'Hello' } });
  const h = await callTool('page_html', { page: 'dashboard' });
  expect(h.html).toBe(readFileSync(join(root, 'pages', 'dashboard.html'), 'utf8'));
  expect(h.bytes).toBe(r.bytes);
  expect(h.slug).toBeNull();
  expect(r.html).toBeUndefined();
  await callTool('set_page_address', { page: 'dashboard', slug: 'dash', url: 'https://example.invalid/dash' });
  expect(await callTool('page_html', { page: 'dashboard' })).toMatchObject({ slug: 'dash', address: 'https://example.invalid/dash' });
});
test('render_page keeps the stored text of a field that is not given', async () => {
  const { root, callTool } = setup();
  await callTool('render_page', { page: 'dashboard', written: { coach_view: 'Keep this view' } });
  const r = await callTool('render_page', { page: 'dashboard' });
  expect(r.written).toEqual({ coach_view: 'Keep this view' });
  expect(readFileSync(join(root, 'pages', 'dashboard.html'), 'utf8')).toContain('Keep this view');
  const s = await callTool('render_page', { page: 'dashboard', written: { readiness_next: 'Two easy swims' } });
  expect(s.written).toEqual({ coach_view: 'Keep this view', readiness_next: 'Two easy swims' });
  expect(s.missing_written).toEqual([]);
});
test('set_page_address accepts https only', async () => {
  const { callTool } = setup();
  await expect(callTool('set_page_address', { page: 'dashboard', slug: 'x', url: 'javascript:alert(1)' })).rejects.toThrow(/https/);
  await expect(callTool('set_page_address', { page: 'dashboard', slug: 'x', url: 'http://example.invalid/a' })).rejects.toThrow(/https/);
  expect((await callTool('set_page_address', { page: 'dashboard', slug: 'x', url: 'https://example.invalid/a' })).url).toBe('https://example.invalid/a');
});
test('set_page_address schema rejects javascript: URLs', async () => {
  const { INPUT_SCHEMAS } = await import('../src/index.js');
  const schema = INPUT_SCHEMAS.set_page_address!;
  expect(schema.safeParse({ page: 'dashboard', slug: 'x', url: 'javascript:alert(1)' }).success).toBe(false);
  expect(schema.safeParse({ page: 'dashboard', slug: 'x', url: 'http://example.invalid' }).success).toBe(false);
  expect(schema.safeParse({ page: 'dashboard', slug: 'x', url: 'https://example.invalid' }).success).toBe(true);
});
test('200 status calls do not grow the number of open files', async () => {
  const { callTool } = setup();
  await callTool('status', {});
  const open = () => readdirSync('/dev/fd').length;
  const before = open();
  for (let i = 0; i < 200; i++) await callTool('status', {});
  expect(open() - before).toBeLessThan(10);
});
test('delete_all needs two calls: a preview with a one-time code, then that code', async () => {
  const { root, callTool } = setup();
  await callTool('confirm_profile', {});
  const preview = await callTool('delete_all', {});
  expect(preview.deleted).toBe(false);
  expect(preview.code).toMatch(/^DELETE-\d{4}$/);
  expect(preview.will_delete).toMatchObject({ folder: root, activities: 0, goals: 0 });
  expect(existsSync(root)).toBe(true);
  // The old one-word confirm and a wrong code delete nothing, and the wrong code ends the old one.
  expect((await callTool('delete_all', { confirm: 'DELETE' })).deleted).toBe(false);
  expect((await callTool('delete_all', { confirm: preview.code })).deleted).toBe(false);
  expect(existsSync(root)).toBe(true);
  const fresh = await callTool('delete_all', {});
  expect((await callTool('delete_all', { confirm: fresh.code })).deleted).toBe(true);
  expect(existsSync(root)).toBe(false);
  // A code works once.
  expect((await callTool('delete_all', { confirm: fresh.code })).deleted).toBe(false);
});
test('a delete_all code is no good when the data changed after the preview', async () => {
  const { root, callTool } = setup();
  const preview = await callTool('delete_all', {});
  await callTool('set_goal', { title: 'New goal' });
  const r = await callTool('delete_all', { confirm: preview.code });
  expect(r.deleted).toBe(false);
  expect(r.will_delete.goals).toBe(1);
  expect(existsSync(root)).toBe(true);
  expect((await callTool('delete_all', { confirm: r.code })).deleted).toBe(true);
});
test('stores are reopened after delete_all and the tools still work', async () => {
  const { root, callTool } = setup();
  await callTool('confirm_profile', {});
  await callTool('delete_all', { confirm: (await callTool('delete_all', {})).code });
  expect(existsSync(root)).toBe(false);
  expect((await callTool('status', {})).setup.profile_confirmed).toBe(false);
});
test('data root is private: folder 700, files 600', async () => {
  const base = mkdtempSync(join(tmpdir(), 'coach-perm-'));
  const root = join(base, 'data');
  mkdirSync(root, { mode: 0o755 });
  chmodSync(root, 0o755);
  const tools = buildTools(root);
  await tools.status!({});
  await tools.render_page!({ page: 'dashboard', written: {} });
  const mode = (f: string) => statSync(f).mode & 0o777;
  expect(mode(root)).toBe(0o700);
  expect(mode(join(root, 'pages'))).toBe(0o700);
  for (const f of ['analyzed.db', 'records.db', 'settings.json', 'pages/dashboard.html']) expect(mode(join(root, f))).toBe(0o600);
  chmodSync(join(root, 'records.db'), 0o644);
  await buildTools(root).status!({});
  expect(mode(join(root, 'records.db'))).toBe(0o600);
});

test('goals: set, change, list in status, remove; the pages show days to go', async () => {
  const { mkdtempSync, readFileSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const { buildTools } = await import('../src/index.js');
  const { renderPage } = await import('../src/pages/render.js');
  const root = mkdtempSync(join(tmpdir(), 'coach-goal-'));
  const tools = buildTools(root, { keyFile: join(root, 'nokey') });
  expect(((await tools.status!({})) as any).setup.goal_set).toBe(false);
  const far = ((await tools.set_goal!({ title: 'Open water 10 km', day: '2027-08-14' })) as any).goal;
  const near = ((await tools.set_goal!({ title: '40 x 100', day: '2027-04-24', details: '20 on 2:10' })) as any).goal;
  await tools.set_goal!({ title: 'Swim more relaxed' });
  await tools.set_goal!({ id: far.id, title: 'Open water 12 km', day: '2027-08-15', details: 'sample details' });
  const st = (await tools.status!({})) as any;
  expect(st.setup.goal_set).toBe(true);
  expect(st.goals.map((g: any) => [g.title, g.day])).toEqual([['40 x 100', '2027-04-24'], ['Open water 12 km', '2027-08-15'], ['Swim more relaxed', null]]);
  const html = readFileSync(renderPage(root, 'dashboard', {}, new Date('2027-04-14T07:00:00Z')).path, 'utf8');
  expect(html).toContain('<b class="gnum">10</b><span class="hint">days to go</span>');
  expect(html).toContain('24 Apr 2027');
  expect(html).toContain('No date yet');
  expect(html).not.toContain('No goal yet');
  const later = readFileSync(renderPage(root, 'dashboard', {}, new Date('2027-05-01T07:00:00Z')).path, 'utf8');
  expect(later).not.toContain('40 x 100'); // a goal whose day is past leaves the page
  expect(((await tools.remove_goal!({ id: near.id })) as any).removed).toBe(true);
  expect(((await tools.status!({})) as any).goals).toHaveLength(2);
  await expect(tools.set_goal!({ id: 999, title: 'x' })).rejects.toThrow(/No goal/);
});
test('set_goal with id keeps day and details when they are omitted', async () => {
  const { callTool } = setup();
  const g = (await callTool('set_goal', { title: 'Reps', day: '2027-05-01', details: '20 on 2:10' })).goal;
  const u = (await callTool('set_goal', { id: g.id, title: 'Reps', sendoffs: [{ reps: 20, sendoff_s: 130 }] })).goal;
  expect(u).toMatchObject({ day: '2027-05-01', details: '20 on 2:10', sendoffs: [{ reps: 20, sendoffS: 130 }] });
});
test('every tool has its own description, and advice tools carry the safety text', async () => {
  const { TOOL_DESCRIPTIONS, SAFETY_NOTE, withSafety } = await import('../src/index.js');
  const names = Object.keys(buildTools(mkdtempSync(join(tmpdir(), 'coach-desc-'))));
  expect(names.filter((n) => !TOOL_DESCRIPTIONS[n])).toEqual([]);
  expect(Object.keys(TOOL_DESCRIPTIONS).filter((n) => !names.includes(n))).toEqual([]);
  for (const n of ['swim_review', 'open_water', 'cold_exposure', 'physiology', 'body_signals']) {
    expect(TOOL_DESCRIPTIONS[n]).toContain(SAFETY_NOTE);
    expect((withSafety(n, { x: 1 }) as any).safety).toBe(SAFETY_NOTE);
  }
  expect(SAFETY_NOTE).toMatch(/never prescribe a time or a temperature/);
  expect((withSafety('status', { x: 1 }) as any).safety).toBeUndefined();
});
