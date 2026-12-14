import { copyFileSync, existsSync, mkdirSync, readFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { paths } from '../paths.js';

/** Copy a file into raw/garmin/<source>/. Raw is immutable: different bytes under the same name throw. */
export function storeRaw(root: string, source: string, srcFile: string): string {
  const dir = join(paths(root).raw, 'garmin', source);
  const dest = join(dir, basename(srcFile));
  if (existsSync(dest)) {
    if (!readFileSync(dest).equals(readFileSync(srcFile))) {
      throw new Error(`raw file exists with different bytes: ${dest}`);
    }
    return dest;
  }
  mkdirSync(dir, { recursive: true });
  copyFileSync(srcFile, dest);
  return dest;
}
