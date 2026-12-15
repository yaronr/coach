import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync } from 'node:fs';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { decodeFit } from './fit/decode.js';
import type { ImportResult } from './ingest/import-export.js';
import { paths } from './paths.js';
import { openAnalyzed, type AnalyzedStore } from './store/analyzed.js';
import { openRecords } from './store/records.js';
import type { Activity, Length, Source, WellnessDay } from './types.js';

function* walk(dir: string): Generator<string> {
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, e.name);
    if (e.isDirectory()) yield* walk(full);
    else if (e.isFile()) yield full;
  }
}

function inside(parent: string, child: string): boolean {
  const rel = relative(resolve(parent), resolve(child));
  return rel === '' || (!rel.startsWith('..') && !rel.startsWith(sep) && resolve(rel) !== rel);
}

function inGitRepo(dir: string): boolean {
  let d = resolve(dir);
  for (;;) {
    if (existsSync(join(d, '.git'))) return true;
    const parent = dirname(d);
    if (parent === d) return false;
    d = parent;
  }
}

/** Copy the whole data root to destFolder. Refuses a destination inside a git repository or inside the data root. */
export function exportAll(root: string, destFolder: string): { files: number; bytes: number } {
  if (inside(root, destFolder)) throw new Error('Destination is inside the data folder');
  if (inGitRepo(destFolder)) throw new Error('Destination is inside a git repository');
  mkdirSync(destFolder, { recursive: true });
  cpSync(root, destFolder, { recursive: true });
  let files = 0;
  let bytes = 0;
  for (const f of walk(destFolder)) { files++; bytes += statSync(f).size; }
  return { files, bytes };
}

/** Delete the whole data root. Needs the exact word DELETE. */
export function deleteAll(root: string, confirm: string): void {
  if (confirm !== 'DELETE') throw new Error('Type DELETE to confirm');
  rmSync(root, { recursive: true, force: true });
}

/** Sync progress keys that rebuild copies from the old analyzed.db. */
const KEPT_META = ['last_sync', 'wellness_sync', 'wellness_pending', 'summary_back', 'full_history_from'] as const;
/** Meta key prefixes that rebuild copies: Garmin Connect set summaries (no raw file holds them) and the remote id mapping of synced activities. */
const KEPT_PREFIXES = ['exsum:', 'remote:', 'remote_of:'] as const;

/**
 * Drop analyzed.db and decode every file under raw/ again. records.db stays.
 * The source of a file is the folder name under raw/garmin/. The remote id mapping
 * (`remote:*`, `remote_of:*`) of activities that are rebuilt and the Garmin Connect set summaries
 * (`exsum:*`) are copied from the old file (KEPT_PREFIXES), so the next sync does not download
 * the rebuilt activities again. An activity with no raw file loses its mapping and is downloaded again.
 * Body signals from the Garmin API have no raw file, so every old wellness_day row and
 * the sync progress keys (KEPT_META) are copied to the new file. A value decoded again
 * from a raw file wins over the old value of the same day; the old value fills the gaps.
 * The new file is built next to the old one and renamed over it at the end, so a crash or
 * an error during the rebuild leaves the old analyzed.db as it was.
 */
export function rebuild(root: string): ImportResult {
  const p = paths(root);
  let zone: string | undefined;
  if (existsSync(p.recordsDb)) { const rec = openRecords(p.recordsDb); zone = rec.setting('timezone') ?? undefined; rec.close(); }
  const useZone = zone ?? Intl.DateTimeFormat().resolvedOptions().timeZone;
  const keptMeta: [string, string][] = [];
  let keptWellness: WellnessDay[] = [];
  // Activities that sync marked as deleted stay deleted after the rebuild.
  const deleted = new Map<string, string>();
  if (existsSync(p.analyzedDb)) {
    const old = openAnalyzed(p.analyzedDb);
    for (const k of KEPT_META) { const v = old.meta(k); if (v !== null) keptMeta.push([k, v]); }
    for (const prefix of KEPT_PREFIXES) keptMeta.push(...old.metaWithPrefix(prefix));
    keptWellness = old.wellness('0000-01-01', '9999-12-31');
    for (const a of old.activities({})) if (a.deletedAt) deleted.set(a.id, a.deletedAt);
    old.close();
  }
  const tmp = p.analyzedDb + '.rebuild';
  const SUFFIXES = ['', '-wal', '-shm', '-journal'];
  for (const suffix of SUFFIXES) rmSync(tmp + suffix, { force: true });
  const store = openAnalyzed(tmp);
  let result: ImportResult;
  try {
    result = fill(store, p.raw, useZone, deleted, keptWellness, keptMeta);
    store.close();
  } catch (e) {
    try { store.close(); } catch { /* already closed */ }
    for (const suffix of SUFFIXES) rmSync(tmp + suffix, { force: true });
    throw e;
  }
  // The old file was closed cleanly above, so it has no journal to replay; delete leftovers
  // so SQLite never applies an old journal to the new file. The rename is atomic.
  for (const suffix of SUFFIXES.slice(1)) rmSync(p.analyzedDb + suffix, { force: true });
  renameSync(tmp, p.analyzedDb);
  return result;
}

/** Write the kept rows and every file under raw/ into a new, empty store. */
function fill(store: AnalyzedStore, raw: string, useZone: string, deleted: Map<string, string>,
  keptWellness: WellnessDay[], keptMeta: [string, string][]): ImportResult {
  const result: ImportResult = { files: 0, activities: 0, wellnessFiles: 0, duplicates: 0, skipped: {}, failed: [] };
  // Ids of the activities of the new file. A remote id mapping is kept only for these: an activity that has no raw file
  // any more must be downloaded again by the next sync, so its mapping must not stay.
  const seen = new Set<string>();
  const kept = (k: string, v: string): boolean => k.startsWith('remote:') ? seen.has(v) : k.startsWith('remote_of:') ? seen.has(k.slice('remote_of:'.length)) : true;
  // Old rows first: the upsert keeps an old value only where the file value is null.
  const keep = (): void => store.tx(() => {
    for (const w of keptWellness) store.upsertWellness(w);
    for (const [k, v] of keptMeta) if (kept(k, v)) store.setMeta(k, v);
  });
  if (!existsSync(raw)) { keep(); return result; }
  const acts: { source: string; file: string; activity: Omit<Activity, 'source' | 'rawPath' | 'deletedAt'>; lengths: Length[] }[] = [];
  const wellness: WellnessDay[][] = [];
  for (const file of walk(raw)) {
    result.files++;
    const parts = relative(join(raw, 'garmin'), file).split(sep);
    const source = parts.length > 1 ? parts[0] : 'garmin_export';
    let d;
    try { d = decodeFit(readFileSync(file), useZone); } catch { result.failed.push(file); continue; }
    if (d.kind === 'skipped') result.skipped[d.reason] = (result.skipped[d.reason] ?? 0) + 1;
    else if (d.kind === 'wellness') { result.wellnessFiles++; wellness.push(d.days); }
    else if (seen.has(d.activity.id)) result.duplicates++;
    else { seen.add(d.activity.id); acts.push({ source, file, activity: d.activity, lengths: d.lengths }); }
  }
  store.tx(() => {
    for (const a of acts) seen.add(a.activity.id);
    keep();
    for (const a of acts) {
      store.insertActivity({ ...a.activity, source: a.source as Source, rawPath: a.file, deletedAt: deleted.get(a.activity.id) ?? null }, a.lengths);
      result.activities++;
    }
    for (const days of wellness) for (const w of days) store.upsertWellness(w);
  });
  return result;
}
