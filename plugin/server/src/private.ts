import { chmodSync, existsSync, mkdirSync, writeFileSync } from 'node:fs';

/** Create a folder that only the owner can use, and tighten an existing one. */
export function ensureDir(dir: string): void {
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  chmodSync(dir, 0o700);
}

/** Owner-only read and write on an existing file. */
export function privateFile(file: string): void {
  if (existsSync(file)) chmodSync(file, 0o600);
}

export function writePrivate(file: string, data: string | Uint8Array): void {
  writeFileSync(file, data, { mode: 0o600 });
  chmodSync(file, 0o600);
}
