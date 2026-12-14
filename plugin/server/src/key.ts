import { existsSync, mkdirSync, readFileSync, rmSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { writePrivate } from './private.js';
import type { SecretStore } from './secretstore.js';

export type KeyState = { state: 'ok'; key: string } | { state: 'missing' } | { state: 'open_permissions' };

export function defaultKeyFile(env: NodeJS.ProcessEnv = process.env): string {
  if (env.COACH_GARMIN_KEY_FILE) return env.COACH_GARMIN_KEY_FILE;
  return join(env.HOME ?? env.USERPROFILE ?? homedir(), '.config', 'garmin', 'connect-personal-api-key');
}

/**
 * Reads the Garmin key. The key never leaves this function except in the 'ok' state.
 * With a store (the macOS keychain), the store comes first. The file stays a fallback,
 * for a key saved before the keychain was used or when the keychain cannot be read.
 */
export function readKey(file: string = defaultKeyFile(), platform: NodeJS.Platform = process.platform, store: SecretStore | null = null): KeyState {
  if (store) {
    try {
      const key = store.get();
      if (key) return { state: 'ok', key };
    } catch { /* Use the file. */ }
  }
  let mode: number;
  try {
    mode = statSync(file).mode;
  } catch {
    return { state: 'missing' };
  }
  // Windows has no owner, group and other bits. A file in the user's profile is private to the user there.
  if (platform !== 'win32' && (mode & 0o077) !== 0) return { state: 'open_permissions' };
  const key = readFileSync(file, 'utf8').trim();
  return key ? { state: 'ok', key } : { state: 'missing' };
}

/**
 * Saves the key and replaces an older key. With a store, the key goes to the store and an old key file is deleted,
 * so the key is in one place only. When the store fails, the key goes to an owner-only file.
 */
export function saveKey(file: string, key: string, store: SecretStore | null = null): 'store' | 'file' {
  const value = key.trim();
  if (store) {
    let saved = false;
    try { store.set(value); saved = true; } catch { /* Use the file. */ }
    if (saved) {
      rmSync(file, { force: true });
      return 'store';
    }
    // An older key in the store would win over the new file: delete it.
    try { store.remove(); } catch { /* The file key is still saved below. */ }
  }
  mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
  writePrivate(file, value + '\n');
  return 'file';
}

/** Deletes the key from the store and the file. `stuck` is true when the store could not delete its key. */
export function removeKey(file: string, store: SecretStore | null = null): { removed: boolean; stuck: boolean } {
  let removed = false;
  let stuck = false;
  if (store) {
    try { removed = store.remove(); } catch { stuck = true; }
  }
  if (existsSync(file)) { rmSync(file); removed = true; }
  return { removed, stuck };
}

/** Where the key is now: the store (keychain), the file, or nowhere. */
export function keyLocation(file: string, store: SecretStore | null = null): 'keychain' | 'file' | null {
  if (store) {
    try { if (store.get()) return 'keychain'; } catch { /* Check the file. */ }
  }
  return existsSync(file) ? 'file' : null;
}
