import { existsSync, mkdtempSync, readFileSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from 'vitest';
import { readKey, saveKey } from '../src/key.js';
import { startKeyPanel, type KeyCheck } from '../src/keypanel.js';

const tmpKey = () => join(mkdtempSync(join(tmpdir(), 'coach-key-')), 'cfg', 'garmin', 'key');
const post = (url: string, key: string, headers: Record<string, string> = {}) =>
  fetch(url, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded', ...headers }, body: new URLSearchParams({ key }) });
const panelFor = async (check?: (k: string) => Promise<KeyCheck>) => {
  const keyFile = tmpKey();
  let opened = '';
  const panel = await startKeyPanel({ keyFile, check, open: (u) => { opened = u; } });
  return { keyFile, panel, opened: () => opened };
};

test('saveKey writes an owner-only file that readKey accepts', () => {
  const f = tmpKey();
  saveKey(f, '  FAKE-KEY-0001 \n');
  expect(readKey(f)).toEqual({ state: 'ok', key: 'FAKE-KEY-0001' });
  if (process.platform !== 'win32') expect(statSync(f).mode & 0o077).toBe(0);
});
test('readKey on Windows does not use the permission bits', () => {
  const f = tmpKey();
  saveKey(f, 'FAKE-KEY-0001');
  expect(readKey(f, 'win32').state).toBe('ok');
});
test('the panel serves a form on a local address with a secret path and opens it', async () => {
  const { panel, opened } = await panelFor();
  expect(opened()).toBe(panel.url);
  expect(panel.url).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/k\/[\w-]{20,}$/);
  const res = await fetch(panel.url);
  const html = await res.text();
  expect(res.status).toBe(200);
  expect(html).toContain('type="password"');
  expect(html).not.toContain('<script');
  expect(res.headers.get('cache-control')).toBe('no-store');
  expect((await fetch(panel.url.replace(/\/k\/.*/, '/k/wrong'))).status).toBe(404);
  panel.close();
  await panel.closed;
});
test('a pasted key is saved, never echoed, and the panel closes', async () => {
  const { panel, keyFile } = await panelFor(async () => 'ok');
  const res = await post(panel.url, ' FAKE-KEY-123456 ');
  const html = await res.text();
  expect(res.status).toBe(200);
  expect(html).toContain('Garmin is connected');
  expect(html).not.toContain('FAKE-KEY-123456');
  expect(readFileSync(keyFile, 'utf8')).toBe('FAKE-KEY-123456\n');
  await panel.closed;
  await expect(fetch(panel.url)).rejects.toThrow();
});
test('with a key store, the panel saves the key there and writes no key file', async () => {
  const keyFile = tmpKey();
  let stored: string | null = null;
  const store = { get: () => stored, set: (v: string) => { stored = v; }, remove: () => { const had = stored !== null; stored = null; return had; } };
  const panel = await startKeyPanel({ keyFile, store, check: async () => 'ok', open: () => {} });
  const res = await post(panel.url, ' FAKE-KEY-STORE-1 ');
  expect(res.status).toBe(200);
  expect(stored).toBe('FAKE-KEY-STORE-1');
  expect(existsSync(keyFile)).toBe(false);
  expect(readKey(keyFile, 'darwin', store)).toEqual({ state: 'ok', key: 'FAKE-KEY-STORE-1' });
  await panel.closed;
});
test('a key that Garmin rejects is not saved and the form shows why', async () => {
  const { panel, keyFile } = await panelFor(async () => 'rejected');
  const res = await post(panel.url, 'FAKE-KEY-123456');
  expect(res.status).toBe(400);
  expect(await res.text()).toContain('Garmin did not accept this key');
  expect(existsSync(keyFile)).toBe(false);
  panel.close();
});
test('when Garmin cannot be reached the key is saved as unchecked', async () => {
  const { panel, keyFile } = await panelFor(async () => { throw new Error('offline'); });
  const res = await post(panel.url, 'FAKE-KEY-123456');
  expect(await res.text()).toContain('not checked yet');
  expect(existsSync(keyFile)).toBe(true);
  await panel.closed;
});
test('empty text, text with spaces and posts from another site are refused', async () => {
  const { panel, keyFile } = await panelFor();
  expect((await post(panel.url, 'short')).status).toBe(400);
  expect((await post(panel.url, 'two words of text')).status).toBe(400);
  expect((await post(panel.url, 'FAKE-KEY-123456', { origin: 'https://evil.example' })).status).toBe(403);
  expect(existsSync(keyFile)).toBe(false);
  panel.close();
});
test('an opaque origin is refused; the page asks the browser to send its real origin', async () => {
  const { panel, keyFile } = await panelFor();
  expect((await fetch(panel.url)).headers.get('referrer-policy')).toBe('same-origin');
  expect((await post(panel.url, 'FAKE-KEY-123456', { origin: 'null' })).status).toBe(403);
  expect((await post(panel.url, 'FAKE-KEY-123456', { 'sec-fetch-site': 'cross-site' })).status).toBe(403);
  expect(existsSync(keyFile)).toBe(false);
  expect((await post(panel.url, 'FAKE-KEY-123456', { origin: new URL(panel.url).origin, 'sec-fetch-site': 'same-origin' })).status).toBe(200);
  expect(existsSync(keyFile)).toBe(true);
  await panel.closed;
});
