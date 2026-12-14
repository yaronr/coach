import { existsSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from 'vitest';
import { keyLocation, readKey, removeKey, saveKey } from '../src/key.js';
import { defaultKeyStore, macKeychain, type SecretStore, type SecurityRunner } from '../src/secretstore.js';

const tmpKey = () => join(mkdtempSync(join(tmpdir(), 'coach-ks-')), 'garmin', 'key');
const memStore = (fail: Partial<Record<'get' | 'set' | 'remove', boolean>> = {}): SecretStore & { value: string | null } => ({
  value: null,
  get() { if (fail.get) throw new Error('locked'); return this.value; },
  set(v) { if (fail.set) throw new Error('locked'); this.value = v; },
  remove() { if (fail.remove) throw new Error('locked'); const had = this.value !== null; this.value = null; return had; },
});

// A fake /usr/bin/security that keeps one item in memory and records every call.
function fakeSecurity() {
  let item: string | null = null;
  const calls: { args: string[]; input?: string }[] = [];
  const run: SecurityRunner = (args, input) => {
    calls.push({ args, input });
    if (args[0] === 'find-generic-password') return item === null ? { status: 44, stdout: '' } : { status: 0, stdout: item + '\n' };
    if (args[0] === 'delete-generic-password') { const had = item !== null; item = null; return { status: had ? 0 : 44, stdout: '' }; }
    if (args[0] === '-i') {
      const m = /-w "((?:[^"\\]|\\.)*)"\n$/.exec(input ?? '');
      if (!m) return { status: 1, stdout: '' };
      item = m[1]!.replace(/\\(.)/g, '$1');
      return { status: 0, stdout: '' };
    }
    return { status: 1, stdout: '' };
  };
  return { run, calls };
}

test('macKeychain saves through stdin, never as a process argument, and reads the value back', () => {
  const sec = fakeSecurity();
  const kc = macKeychain('svc', 'acct', sec.run);
  expect(kc.get()).toBeNull();
  kc.set('FAKE-a"b\\c');
  expect(kc.get()).toBe('FAKE-a"b\\c');
  for (const c of sec.calls) expect(c.args.join(' ')).not.toContain('FAKE');
  expect(kc.remove()).toBe(true);
  expect(kc.remove()).toBe(false);
});

test('macKeychain refuses a line break and reports a read failure', () => {
  const kc = macKeychain('svc', 'acct', fakeSecurity().run);
  expect(() => kc.set('FAKE\nadd-generic-password')).toThrow(/line break/);
  const broken = macKeychain('svc', 'acct', () => ({ status: 51, stdout: '' }));
  expect(() => broken.get()).toThrow(/could not be read/);
});

test('defaultKeyStore uses the keychain only on macOS without an explicit key file', () => {
  expect(defaultKeyStore({}, 'darwin')).not.toBeNull();
  expect(defaultKeyStore({}, 'win32')).toBeNull();
  expect(defaultKeyStore({}, 'linux')).toBeNull();
  expect(defaultKeyStore({ COACH_GARMIN_KEY_FILE: '/x' }, 'darwin')).toBeNull();
  expect(defaultKeyStore({ COACH_KEYCHAIN: 'off' }, 'darwin')).toBeNull();
  expect(defaultKeyStore({ VITEST: 'true' }, 'darwin')).toBeNull();
  expect(defaultKeyStore({ NODE_ENV: 'test' }, 'darwin')).toBeNull();
});

test('with a store, saveKey puts the key there only and deletes an old key file', () => {
  const f = tmpKey();
  saveKey(f, 'FAKE-OLD-0001');
  expect(existsSync(f)).toBe(true);
  const store = memStore();
  expect(saveKey(f, ' FAKE-NEW-0002 ', store)).toBe('store');
  expect(store.value).toBe('FAKE-NEW-0002');
  expect(existsSync(f)).toBe(false);
  expect(readKey(f, 'darwin', store)).toEqual({ state: 'ok', key: 'FAKE-NEW-0002' });
});

test('an old key file still works when the store is empty or cannot be read', () => {
  const f = tmpKey();
  saveKey(f, 'FAKE-FILE-0001');
  expect(readKey(f, 'darwin', memStore())).toEqual({ state: 'ok', key: 'FAKE-FILE-0001' });
  expect(readKey(f, 'darwin', memStore({ get: true }))).toEqual({ state: 'ok', key: 'FAKE-FILE-0001' });
});

test('when the store cannot save, the key goes to the owner-only file', () => {
  const f = tmpKey();
  expect(saveKey(f, 'FAKE-KEY-0003', memStore({ set: true }))).toBe('file');
  expect(readKey(f)).toEqual({ state: 'ok', key: 'FAKE-KEY-0003' });
});

test('removeKey deletes the key from the store and the file, and reports a stuck store', () => {
  const f = tmpKey();
  const store = memStore();
  saveKey(f, 'FAKE-KEY-0004', store);
  expect(removeKey(f, store)).toEqual({ removed: true, stuck: false });
  expect(readKey(f, 'darwin', store)).toEqual({ state: 'missing' });
  expect(removeKey(f, store)).toEqual({ removed: false, stuck: false });
  saveKey(f, 'FAKE-KEY-0005');
  expect(removeKey(f, memStore({ remove: true }))).toEqual({ removed: true, stuck: true });
  expect(existsSync(f)).toBe(false);
});

test('when the store cannot save, an older key in the store is deleted so the new file key wins', () => {
  const f = tmpKey();
  const store = memStore();
  saveKey(f, 'FAKE-OLD-STORE', store);
  const flaky = { ...store, set() { throw new Error('locked'); } } as SecretStore;
  // Bind the in-memory value of `store` through `flaky`.
  flaky.get = store.get.bind(store); flaky.remove = store.remove.bind(store);
  expect(saveKey(f, 'FAKE-NEW-FILE', flaky)).toBe('file');
  expect(readKey(f, 'darwin', store)).toEqual({ state: 'ok', key: 'FAKE-NEW-FILE' });
});

test('keyLocation says where the key is', () => {
  const f = tmpKey();
  const store = memStore();
  expect(keyLocation(f, store)).toBeNull();
  saveKey(f, 'FAKE-KEY-0006');
  expect(keyLocation(f, store)).toBe('file');
  saveKey(f, 'FAKE-KEY-0007', store);
  expect(keyLocation(f, store)).toBe('keychain');
});
