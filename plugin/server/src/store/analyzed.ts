import { DatabaseSync } from 'node:sqlite';
import { dirname } from 'node:path';
import { ensureDir, privateFile } from '../private.js';
import type { Activity, Length, Sport, WellnessDay } from '../types.js';

export interface AnalyzedStore {
  tx<T>(fn: () => T): T;
  insertActivity(a: Activity, lengths: Length[]): void;
  hasActivity(id: string): boolean;
  markDeleted(id: string, at: string): void;
  upsertWellness(d: WellnessDay): void;
  activities(q: { sports?: Sport[]; fromUtc?: string; toUtc?: string }): Activity[];
  lengths(activityIds: string[]): Length[];
  wellness(fromDay: string, toDay: string): WellnessDay[];
  /** The stored open-water summary of one swim, or null when none is stored for this version. */
  owSummary(id: string, version: number): object | null;
  saveOwSummary(id: string, version: number, summary: object): void;
  meta(key: string): string | null;
  /** Every meta row whose key starts with the prefix. */
  metaWithPrefix(prefix: string): [string, string][];
  setMeta(key: string, value: string): void;
  /** Changes after each write to the database, also by another process. */
  version(): string;
  close(): void;
}

const SCHEMA = `
CREATE TABLE IF NOT EXISTS activity (
  id TEXT PRIMARY KEY, source TEXT NOT NULL, start_utc TEXT NOT NULL, utc_offset_min INTEGER,
  sport TEXT NOT NULL, raw_sport TEXT NOT NULL, device_key TEXT NOT NULL, timer_s REAL NOT NULL,
  elapsed_s REAL NOT NULL, distance_m REAL, pool_length_m REAL, avg_hr REAL, hr_coverage REAL NOT NULL,
  load REAL, raw_path TEXT NOT NULL, calc_version INTEGER NOT NULL, deleted_at TEXT);
CREATE TABLE IF NOT EXISTS length (
  activity_id TEXT NOT NULL, idx INTEGER NOT NULL, timer_s REAL NOT NULL, strokes INTEGER,
  stroke TEXT, cadence REAL, active INTEGER NOT NULL, PRIMARY KEY (activity_id, idx));
CREATE TABLE IF NOT EXISTS wellness_day (
  day TEXT PRIMARY KEY, resting_hr REAL, hrv_ms REAL, sleep_h REAL, body_battery REAL,
  steps REAL, intensity_min REAL, stress_avg REAL);
CREATE TABLE IF NOT EXISTS ow_summary (activity_id TEXT PRIMARY KEY, version INTEGER NOT NULL, json TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
`;

type Row = Record<string, any>;

export function openAnalyzed(file: string): AnalyzedStore {
  ensureDir(dirname(file));
  const db = new DatabaseSync(file);
  db.exec(SCHEMA);
  // Files made before the daily activity signals have the older wellness_day table.
  const have = new Set((db.prepare('PRAGMA table_info(wellness_day)').all() as Row[]).map((c) => c.name));
  for (const c of ['steps', 'intensity_min', 'stress_avg']) if (!have.has(c)) db.exec(`ALTER TABLE wellness_day ADD COLUMN ${c} REAL`);
  privateFile(file);
  let depth = 0;
  const toActivity = (r: Row): Activity => ({
    id: r.id, source: r.source, startUtc: r.start_utc, utcOffsetMin: r.utc_offset_min,
    sport: r.sport, rawSport: r.raw_sport, deviceKey: r.device_key, timerS: r.timer_s,
    elapsedS: r.elapsed_s, distanceM: r.distance_m, poolLengthM: r.pool_length_m, avgHr: r.avg_hr,
    hrCoverage: r.hr_coverage, load: r.load, rawPath: r.raw_path, calcVersion: r.calc_version,
    deletedAt: r.deleted_at,
  });
  return {
    version() {
      // total_changes: writes of this connection. data_version: writes of another process.
      const n = (sql: string) => Object.values(db.prepare(sql).get() as Record<string, unknown>)[0];
      return `${n('SELECT total_changes()')}.${n('PRAGMA data_version')}`;
    },
    close() { db.close(); },
    tx<T>(fn: () => T): T {
      if (depth > 0) return fn();
      db.exec('BEGIN IMMEDIATE');
      depth++;
      try {
        const out = fn();
        db.exec('COMMIT');
        return out;
      } catch (e) {
        db.exec('ROLLBACK');
        throw e;
      } finally {
        depth--;
      }
    },
    insertActivity(a, lengths) {
      this.tx(() => {
        db.prepare(`INSERT INTO activity VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(
          a.id, a.source, a.startUtc, a.utcOffsetMin, a.sport, a.rawSport, a.deviceKey, a.timerS,
          a.elapsedS, a.distanceM, a.poolLengthM, a.avgHr, a.hrCoverage, a.load, a.rawPath,
          a.calcVersion, a.deletedAt);
        const ins = db.prepare(`INSERT INTO length VALUES (?,?,?,?,?,?,?)`);
        for (const l of lengths) {
          ins.run(l.activityId, l.idx, l.timerS, l.strokes, l.stroke, l.cadence, l.active ? 1 : 0);
        }
      });
    },
    hasActivity(id) {
      return db.prepare('SELECT 1 AS x FROM activity WHERE id = ?').get(id) !== undefined;
    },
    markDeleted(id, at) {
      db.prepare('UPDATE activity SET deleted_at = ? WHERE id = ? AND deleted_at IS NULL').run(at, id);
    },
    upsertWellness(d) {
      db.prepare(`INSERT INTO wellness_day (day, resting_hr, hrv_ms, sleep_h, body_battery, steps, intensity_min, stress_avg)
        VALUES (?,?,?,?,?,?,?,?) ON CONFLICT(day) DO UPDATE SET
          resting_hr = COALESCE(excluded.resting_hr, resting_hr),
          hrv_ms = COALESCE(excluded.hrv_ms, hrv_ms),
          sleep_h = COALESCE(excluded.sleep_h, sleep_h),
          body_battery = COALESCE(excluded.body_battery, body_battery),
          steps = COALESCE(excluded.steps, steps),
          intensity_min = COALESCE(excluded.intensity_min, intensity_min),
          stress_avg = COALESCE(excluded.stress_avg, stress_avg)`)
        .run(d.day, d.restingHr, d.hrvMs, d.sleepH, d.bodyBattery, d.steps, d.intensityMin, d.stressAvg);
    },
    activities(q) {
      const where: string[] = [];
      const args: string[] = [];
      if (q.sports && q.sports.length > 0) {
        where.push(`sport IN (${q.sports.map(() => '?').join(',')})`);
        args.push(...q.sports);
      } else if (q.sports) {
        return [];
      }
      if (q.fromUtc) { where.push('start_utc >= ?'); args.push(q.fromUtc); }
      if (q.toUtc) { where.push('start_utc <= ?'); args.push(q.toUtc); }
      const sql = `SELECT * FROM activity ${where.length ? 'WHERE ' + where.join(' AND ') : ''} ORDER BY start_utc`;
      return (db.prepare(sql).all(...args) as Row[]).map(toActivity);
    },
    lengths(ids) {
      if (ids.length === 0) return [];
      const sql = `SELECT * FROM length WHERE activity_id IN (${ids.map(() => '?').join(',')}) ORDER BY activity_id, idx`;
      return (db.prepare(sql).all(...ids) as Row[]).map((r) => ({
        activityId: r.activity_id, idx: r.idx, timerS: r.timer_s, strokes: r.strokes,
        stroke: r.stroke, cadence: r.cadence, active: r.active === 1,
      }));
    },
    wellness(fromDay, toDay) {
      return (db.prepare('SELECT * FROM wellness_day WHERE day >= ? AND day <= ? ORDER BY day')
        .all(fromDay, toDay) as Row[]).map((r) => ({
        day: r.day, restingHr: r.resting_hr, hrvMs: r.hrv_ms, sleepH: r.sleep_h, bodyBattery: r.body_battery,
        steps: r.steps, intensityMin: r.intensity_min, stressAvg: r.stress_avg,
      }));
    },
    owSummary(id, version) {
      const r = db.prepare('SELECT json FROM ow_summary WHERE activity_id = ? AND version = ?').get(id, version) as Row | undefined;
      return r ? JSON.parse(r.json) : null;
    },
    saveOwSummary(id, version, summary) {
      // The summary is a cache: a failed write (a locked file) must not fail the tool that reads.
      try {
        db.prepare('INSERT INTO ow_summary (activity_id, version, json) VALUES (?,?,?) ON CONFLICT(activity_id) DO UPDATE SET version = excluded.version, json = excluded.json')
          .run(id, version, JSON.stringify(summary));
      } catch { /* The next call makes the summary again. */ }
    },
    meta(key) {
      const r = db.prepare('SELECT value FROM meta WHERE key = ?').get(key) as Row | undefined;
      return r ? r.value : null;
    },
    metaWithPrefix(prefix) {
      return (db.prepare('SELECT key, value FROM meta WHERE substr(key, 1, ?) = ?').all(prefix.length, prefix) as Row[]).map((r) => [r.key as string, r.value as string]);
    },
    setMeta(key, value) {
      db.prepare('INSERT INTO meta (key, value) VALUES (?,?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').run(key, value);
    },
  };
}
