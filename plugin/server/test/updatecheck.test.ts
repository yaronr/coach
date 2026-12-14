import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from 'vitest';
import { buildTools } from '../src/index.js';
import { defaultLatest, isNewer, parseVersion } from '../src/updatecheck.js';
import { VERSION } from '../src/version.js';

const repo = join(import.meta.dirname, '..', '..', '..');
const readJson = (p: string) => JSON.parse(readFileSync(join(repo, p), 'utf8'));

test('the version is the same in every file that holds it', () => {
  expect(parseVersion(VERSION)).not.toBeNull();
  expect(readJson('plugin/.claude-plugin/plugin.json').version).toBe(VERSION);
  expect(readJson('plugin/server/package.json').version).toBe(VERSION);
  expect(readJson('publish/mcpb/manifest.json').version).toBe(VERSION);
});

test('versions compare by number, and odd tags never count as newer', () => {
  expect(isNewer('v0.2.0', '0.1.0')).toBe(true);
  expect(isNewer('0.10.0', '0.9.9')).toBe(true);
  expect(isNewer('v1.0.0', '1.0.0')).toBe(false);
  expect(isNewer('v0.1.0', '0.2.0')).toBe(false);
  expect(isNewer('v0.2.0-beta.1', '0.1.0')).toBe(false);
  expect(isNewer('latest', '0.1.0')).toBe(false);
});

test('the check is off in tests and with COACH_UPDATE_CHECK=off', () => {
  expect(defaultLatest({ VITEST: 'true' })).toBeNull();
  expect(defaultLatest({ COACH_UPDATE_CHECK: 'off' })).toBeNull();
  expect(defaultLatest({})).not.toBeNull();
});

function setup(tag: string | null | 'throw') {
  let calls = 0;
  const checks: Promise<void>[] = [];
  const tools = buildTools(mkdtempSync(join(tmpdir(), 'coach-upd-')), {
    latestRelease: async () => { calls++; if (tag === 'throw') throw new Error('offline'); return tag; },
    onUpdateCheck: (c) => { checks.push(c); },
  });
  const status = async () => (await tools.status!({})) as any;
  return { tools, status, calls: () => calls, settle: () => Promise.all(checks) };
}

test('status shows a newer release after the background check, and checks at most once a day', async () => {
  const t = setup('v9.0.0');
  const first = await t.status();
  expect(first.version).toBe(VERSION);
  expect(first.update).toBeNull();
  await t.settle();
  const second = await t.status();
  expect(second.update).toMatchObject({ current: VERSION, latest: '9.0.0', release_page: 'https://github.com/yaronr/coach/releases/latest' });
  expect(Object.keys(second.update.how)).toEqual(['claude_desktop', 'claude_code', 'other_apps']);
  expect(t.calls()).toBe(1);
});

test('no notice when the release is not newer, or when the check fails', async () => {
  for (const tag of [`v${VERSION}`, null, 'throw'] as const) {
    const t = setup(tag);
    await t.status();
    await t.settle();
    expect((await t.status()).update).toBeNull();
  }
});

test('set_update_check off stops the check and hides the notice', async () => {
  const t = setup('v9.0.0');
  await t.status();
  await t.settle();
  expect(await t.tools.set_update_check!({ on: false })).toEqual({ update_check: 'off' });
  const before = t.calls();
  expect((await t.status()).update).toBeNull();
  expect(t.calls()).toBe(before);
  await t.tools.set_update_check!({ on: true });
  expect((await t.status()).update).not.toBeNull();
});
