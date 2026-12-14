import { execFileSync } from 'node:child_process';

/** A place for one secret outside plain files. */
export interface SecretStore {
  /** The secret, or null when there is none. Throws when the store cannot be read. */
  get(): string | null;
  /** Saves the secret and replaces an older one. Throws when it cannot be saved. */
  set(value: string): void;
  /** Deletes the secret. True when there was one. */
  remove(): boolean;
}

/** Runs /usr/bin/security. `input` goes to stdin, so a secret never shows in the process list. */
export type SecurityRunner = (args: string[], input?: string) => { status: number; stdout: string };

const runSecurity: SecurityRunner = (args, input) => {
  try {
    const stdout = execFileSync('/usr/bin/security', args, { input, encoding: 'utf8', stdio: ['pipe', 'pipe', 'ignore'], timeout: 15000 });
    return { status: 0, stdout };
  } catch (e) {
    const err = e as { status?: number | null; stdout?: string };
    return { status: err.status ?? 1, stdout: err.stdout ?? '' };
  }
};

// `security` exits with 44 when the item is not in the keychain.
const NOT_FOUND = 44;

/** A generic password in the macOS login keychain. Only /usr/bin/security writes and reads it, so macOS shows no access prompt. */
export function macKeychain(service = 'coach.garmin', account = 'personal-api-key', run: SecurityRunner = runSecurity): SecretStore {
  const quote = (s: string) => `"${s.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`;
  return {
    get() {
      const r = run(['find-generic-password', '-s', service, '-a', account, '-w']);
      if (r.status === NOT_FOUND) return null;
      if (r.status !== 0) throw new Error('The keychain could not be read');
      const v = r.stdout.trim();
      return v || null;
    },
    set(value) {
      if (/[\r\n]/.test(value)) throw new Error('A secret cannot hold a line break');
      // `security -i` reads the command from stdin: the secret is not an argument of any process.
      const r = run(['-i'], `add-generic-password -U -s ${quote(service)} -a ${quote(account)} -w ${quote(value)}\n`);
      if (r.status !== 0) throw new Error('The keychain could not save the secret');
      if (this.get() !== value) throw new Error('The keychain did not keep the secret');
    },
    remove() {
      const r = run(['delete-generic-password', '-s', service, '-a', account]);
      if (r.status === 0) return true;
      if (r.status === NOT_FOUND) return false;
      throw new Error('The keychain could not delete the secret');
    },
  };
}

/**
 * The secret store for the Garmin key on this computer, or null for a plain owner-only file.
 * macOS uses the login keychain. Windows and Linux use the file for now.
 * An explicit key file (COACH_GARMIN_KEY_FILE), COACH_KEYCHAIN=off or a test run also selects the file.
 */
export function defaultKeyStore(env: NodeJS.ProcessEnv = process.env, platform: NodeJS.Platform = process.platform): SecretStore | null {
  // Tests never use the real keychain, also when they run without vitest.config.ts.
  if (platform !== 'darwin' || env.COACH_GARMIN_KEY_FILE || env.COACH_KEYCHAIN === 'off' || env.VITEST || env.NODE_ENV === 'test') return null;
  return macKeychain();
}
