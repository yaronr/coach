import { existsSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { basename, join } from 'node:path';
import { decodeFit, type Decoded } from '../fit/decode.js';
import { paths } from '../paths.js';
import { openAnalyzed, type AnalyzedStore } from '../store/analyzed.js';
import { storeRaw } from '../store/raw.js';
import type { Activity, Length, WellnessDay } from '../types.js';

export interface ImportResult {
  files: number; activities: number; wellnessFiles: number; duplicates: number;
  skipped: Record<string, number>; failed: string[];
}

const SOURCE = 'garmin_export';

function* walk(dir: string): Generator<string> {
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, e.name);
    if (e.isDirectory()) yield* walk(full);
    else if (e.isFile()) yield full;
  }
}

/**
 * Import a Garmin export folder. Files are decoded first (a bad file is listed in `failed`),
 * then all new rows are written in one transaction. A throw inside it rolls back the rows
 * and removes the raw files that this run copied.
 */
export function importExport(root: string, folder: string, opts: { zone?: string; store?: AnalyzedStore } = {}): ImportResult {
  const zone = opts.zone ?? Intl.DateTimeFormat().resolvedOptions().timeZone;
  const store = opts.store ?? openAnalyzed(paths(root).analyzedDb);
  const result: ImportResult = { files: 0, activities: 0, wellnessFiles: 0, duplicates: 0, skipped: {}, failed: [] };
  const newActs: { file: string; activity: Omit<Activity, 'source' | 'rawPath' | 'deletedAt'>; lengths: Length[] }[] = [];
  const wellness: { file: string; days: WellnessDay[] }[] = [];
  const seen = new Set<string>();

  for (const file of walk(folder)) {
    result.files++;
    let d: Decoded;
    try {
      d = decodeFit(readFileSync(file), zone);
    } catch {
      result.failed.push(file);
      continue;
    }
    if (d.kind === 'skipped') {
      result.skipped[d.reason] = (result.skipped[d.reason] ?? 0) + 1;
    } else if (d.kind === 'wellness') {
      result.wellnessFiles++;
      wellness.push({ file, days: d.days });
    } else if (seen.has(d.activity.id) || store.hasActivity(d.activity.id)) {
      result.duplicates++;
    } else {
      seen.add(d.activity.id);
      newActs.push({ file, activity: d.activity, lengths: d.lengths });
    }
  }

  // Only files that did not exist before this run are removed when the run fails.
  const fresh = new Set<string>();
  const track = (file: string): string => {
    const dest = join(paths(root).raw, 'garmin', SOURCE, basename(file));
    if (!existsSync(dest)) fresh.add(dest);
    return storeRaw(root, SOURCE, file);
  };
  try {
    store.tx(() => {
      for (const a of newActs) {
        const rawPath = track(a.file);
        store.insertActivity({ ...a.activity, source: SOURCE, rawPath, deletedAt: null }, a.lengths);
        result.activities++;
      }
      for (const w of wellness) {
        track(w.file);
        for (const day of w.days) store.upsertWellness(day);
      }
    });
  } catch (e) {
    for (const f of fresh) rmSync(f, { force: true });
    throw e;
  }
  return result;
}
