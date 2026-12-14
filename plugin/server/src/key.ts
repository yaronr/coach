import { mkdirSync, readFileSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { writePrivate } from './private.js';

export type KeyState = { state: 'ok'; key: string } | { state: 'missing' } | { state: 'open_permissions' };

export function defaultKeyFile(env: NodeJS.ProcessEnv = process.env): string {
  if (env.COACH_GARMIN_KEY_FILE) return env.COACH_GARMIN_KEY_FILE;
  return join(env.HOME ?? env.USERPROFILE ?? homedir(), '.config', 'garmin', 'connect-personal-api-key');
}

/** Reads the Garmin key. The key never leaves this function except in the 'ok' state. */
export function readKey(file: string = defaultKeyFile(), platform: NodeJS.Platform = process.platform): KeyState {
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

/** Saves the key for the owner only. Replaces an older key. */
export function saveKey(file: string, key: string): void {
  mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
  writePrivate(file, key.trim() + '\n');
}
