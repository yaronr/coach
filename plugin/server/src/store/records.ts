import { DatabaseSync } from 'node:sqlite';
import { dirname } from 'node:path';
import { ensureDir, privateFile } from '../private.js';
import type { CssTest, Fueling, Goal, HealthReport, HealthReportData, Insight, Note, PlannedSession, SessionAccount, SwimFact, TempSource } from '../types.js';

export interface RecordsStore {
  addNote(n: Omit<Note, 'id' | 'createdAt'>): Note;
  notes(kind?: Note['kind']): Note[];
  /** Adds a goal, or changes the goal with this id. */
  saveGoal(g: { id?: number; title: string; day?: string | null; details?: string; sendoffs?: { reps: number; sendoffS: number }[] }): Goal;
  /** Open goals: dated goals first by day, then goals with no day. */
  goals(): Goal[];
  removeGoal(id: number): boolean;
  /** Saves the athlete's account of a swim; a second save of the same swim replaces the first. */
  saveAccount(x: Omit<SessionAccount, 'createdAt'>): void;
  account(activityId: string): SessionAccount | null;
  addCssTest(t: { day: string; t400S: number; t200S: number }): CssTest;
  /** The test with the newest day; the newest entry wins on the same day. */
  latestCssTest(): CssTest | null;
  /** Merges into the stored fact: undefined keeps a field, null clears it. A temperature with no source is 'reported'. */
  saveSwimFact(x: { activityId: string; watchWorn?: boolean | null; waterTempC?: number | null; tempSource?: TempSource | null }): SwimFact;
  swimFact(activityId: string): SwimFact | null;
  swimFacts(): Map<string, SwimFact>;
  /** Adds a report as a draft. */
  addReport(d: HealthReportData): HealthReport;
  saveReport(id: number, d: HealthReportData, status: HealthReport['status']): HealthReport;
  report(id: number): HealthReport | null;
  /** Newest first. */
  reports(): HealthReport[];
  /** Deletes the report and every insight that rests on it. */
  deleteReport(id: number): { removed: boolean; insights: number };
  addInsight(x: Omit<Insight, 'id' | 'createdAt' | 'closedAt' | 'closedReason'>): Insight;
  closeInsight(id: number, reason: string): Insight;
  /** Newest first. Closed ones only when asked. */
  insights(closed?: boolean): Insight[];
  /** A second save of the same session replaces the first. */
  saveFueling(f: Fueling): void;
  fueling(activityId: string): Fueling | null;
  fuelings(): Fueling[];
  /** Adds a planned session, or replaces the one with this id. */
  savePlanned(s: Omit<PlannedSession, 'id' | 'createdAt' | 'activityId'>, id?: number): PlannedSession;
  /** By day. */
  plannedSessions(): PlannedSession[];
  linkPlanned(id: number, activityId: string): void;
  removePlanned(id: number): boolean;
  /** All or nothing. */
  tx<T>(f: () => T): T;
  setSetting(key: string, value: string): void;
  setting(key: string): string | null;
  setPageAddress(page: string, slug: string, url: string): void;
  pageAddress(page: string): { slug: string; url: string } | null;
  /** Changes after each write to the database, also by another process. */
  version(): string;
  close(): void;
}

const SCHEMA = `
CREATE TABLE IF NOT EXISTS note (id INTEGER PRIMARY KEY AUTOINCREMENT, kind TEXT NOT NULL,
  day TEXT NOT NULL, text TEXT NOT NULL, created_at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS goal (id INTEGER PRIMARY KEY AUTOINCREMENT, title TEXT NOT NULL, day TEXT,
  details TEXT NOT NULL, sendoffs TEXT NOT NULL DEFAULT '[]', created_at TEXT NOT NULL, removed_at TEXT);
CREATE TABLE IF NOT EXISTS session_account (activity_id TEXT PRIMARY KEY, prescribed INTEGER NOT NULL, plan TEXT NOT NULL,
  done TEXT NOT NULL, effort INTEGER, felt TEXT NOT NULL DEFAULT '', created_at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS css_test (id INTEGER PRIMARY KEY AUTOINCREMENT, day TEXT NOT NULL, t400_s INTEGER NOT NULL,
  t200_s INTEGER NOT NULL, created_at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS swim_fact (activity_id TEXT PRIMARY KEY, watch_worn INTEGER, water_temp_c REAL, temp_source TEXT, created_at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS health_report (id INTEGER PRIMARY KEY AUTOINCREMENT, kind TEXT NOT NULL, day TEXT NOT NULL, status TEXT NOT NULL,
  data TEXT NOT NULL, created_at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS insight (id INTEGER PRIMARY KEY AUTOINCREMENT, role TEXT NOT NULL, kind TEXT NOT NULL, day TEXT NOT NULL, topic TEXT NOT NULL,
  text TEXT NOT NULL, basis TEXT NOT NULL, confidence TEXT NOT NULL, report_ids TEXT NOT NULL, for_roles TEXT NOT NULL,
  closed_at TEXT, closed_reason TEXT, created_at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS fueling (activity_id TEXT PRIMARY KEY, data TEXT NOT NULL, created_at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS planned_session (id INTEGER PRIMARY KEY AUTOINCREMENT, day TEXT NOT NULL, data TEXT NOT NULL, activity_id TEXT, created_at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS setting (key TEXT PRIMARY KEY, value TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS page_address (page TEXT PRIMARY KEY, slug TEXT NOT NULL, url TEXT NOT NULL);
`;

type Row = Record<string, any>;

export function openRecords(file: string): RecordsStore {
  ensureDir(dirname(file));
  const db = new DatabaseSync(file);
  // A deleted health report must leave no readable bytes in the file.
  db.exec('PRAGMA secure_delete = ON');
  db.exec(SCHEMA);
  // Databases made before the athlete's own words were stored have no such column.
  if (!(db.prepare('PRAGMA table_info(session_account)').all() as { name: string }[]).some((c) => c.name === 'felt')) db.exec("ALTER TABLE session_account ADD COLUMN felt TEXT NOT NULL DEFAULT ''");
  if (!(db.prepare('PRAGMA table_info(goal)').all() as { name: string }[]).some((c) => c.name === 'sendoffs')) db.exec("ALTER TABLE goal ADD COLUMN sendoffs TEXT NOT NULL DEFAULT '[]'");
  privateFile(file);
  const toNote = (r: Row): Note => ({ id: Number(r.id), kind: r.kind, day: r.day, text: r.text, createdAt: r.created_at });
  const toGoal = (r: Row): Goal => ({ id: Number(r.id), title: r.title, day: r.day ?? null, details: r.details, sendoffs: JSON.parse(r.sendoffs ?? '[]'), createdAt: r.created_at });
  const toReport = (r: Row): HealthReport => ({ ...(JSON.parse(r.data) as HealthReportData), id: Number(r.id), status: r.status, createdAt: r.created_at });
  const reportOf = (id: number): HealthReport | null => {
    const r = db.prepare('SELECT * FROM health_report WHERE id = ?').get(id) as Row | undefined;
    return r ? toReport(r) : null;
  };
  const toInsight = (r: Row): Insight => ({ id: Number(r.id), role: r.role, kind: r.kind, day: r.day, topic: r.topic, text: r.text, basis: r.basis, confidence: r.confidence,
    reportIds: JSON.parse(r.report_ids), forRoles: JSON.parse(r.for_roles), closedAt: r.closed_at ?? null, closedReason: r.closed_reason ?? null, createdAt: r.created_at });
  const insightOf = (id: number): Insight => toInsight(db.prepare('SELECT * FROM insight WHERE id = ?').get(id) as Row);
  const plannedOf = (): PlannedSession[] => (db.prepare('SELECT * FROM planned_session ORDER BY day, id').all() as Row[])
    .map((r) => ({ ...JSON.parse(r.data), id: Number(r.id), activityId: r.activity_id ?? null, createdAt: r.created_at }) as PlannedSession);
  const tx = <T>(f: () => T): T => {
    db.exec('BEGIN IMMEDIATE');
    try { const x = f(); db.exec('COMMIT'); return x; } catch (e) { db.exec('ROLLBACK'); throw e; }
  };
  const toFact = (r: Row): SwimFact => ({ activityId: r.activity_id, watchWorn: r.watch_worn === null ? null : r.watch_worn === 1,
    waterTempC: r.water_temp_c ?? null, tempSource: r.temp_source ?? null, createdAt: r.created_at });
  const factOf = (id: string): SwimFact | null => {
    const r = db.prepare('SELECT * FROM swim_fact WHERE activity_id = ?').get(id) as Row | undefined;
    return r ? toFact(r) : null;
  };
  return {
    version() {
      // total_changes: writes of this connection. data_version: writes of another process.
      const n = (sql: string) => Object.values(db.prepare(sql).get() as Record<string, unknown>)[0];
      return `${n('SELECT total_changes()')}.${n('PRAGMA data_version')}`;
    },
    close() { db.close(); },
    addNote(n) {
      // createdAt is wall-clock bookkeeping, not a metric; allowed here (not in metrics/charts/pages).
      const createdAt = new Date().toISOString();
      const res = db.prepare('INSERT INTO note (kind, day, text, created_at) VALUES (?,?,?,?)')
        .run(n.kind, n.day, n.text, createdAt);
      return { id: Number(res.lastInsertRowid), kind: n.kind, day: n.day, text: n.text, createdAt };
    },
    notes(kind) {
      const rows = kind
        ? db.prepare('SELECT * FROM note WHERE kind = ? ORDER BY id').all(kind)
        : db.prepare('SELECT * FROM note ORDER BY id').all();
      return (rows as Row[]).map(toNote);
    },
    saveGoal(g) {
      if (g.id !== undefined) {
        const res = db.prepare('UPDATE goal SET title = ?, day = CASE WHEN ? THEN ? ELSE day END, details = COALESCE(?, details), sendoffs = COALESCE(?, sendoffs) WHERE id = ? AND removed_at IS NULL')
          .run(g.title, g.day === undefined ? 0 : 1, g.day ?? null, g.details ?? null, g.sendoffs ? JSON.stringify(g.sendoffs) : null, g.id);
        if (Number(res.changes) === 0) throw new Error(`No goal with id ${g.id}`);
        return toGoal(db.prepare('SELECT * FROM goal WHERE id = ?').get(g.id) as Row);
      }
      const res = db.prepare('INSERT INTO goal (title, day, details, sendoffs, created_at) VALUES (?,?,?,?,?)').run(g.title, g.day ?? null, g.details ?? '', JSON.stringify(g.sendoffs ?? []), new Date().toISOString());
      return toGoal(db.prepare('SELECT * FROM goal WHERE id = ?').get(Number(res.lastInsertRowid)) as Row);
    },
    goals() {
      const rows = db.prepare('SELECT * FROM goal WHERE removed_at IS NULL ORDER BY day IS NULL, day, id').all() as Row[];
      return rows.map(toGoal);
    },
    removeGoal(id) {
      return Number(db.prepare('UPDATE goal SET removed_at = ? WHERE id = ? AND removed_at IS NULL').run(new Date().toISOString(), id).changes) > 0;
    },
    saveAccount(x) {
      db.prepare('INSERT INTO session_account (activity_id, prescribed, plan, done, felt, created_at) VALUES (?,?,?,?,?,?) ' +
        'ON CONFLICT(activity_id) DO UPDATE SET prescribed = excluded.prescribed, plan = excluded.plan, done = excluded.done, felt = excluded.felt, created_at = excluded.created_at')
        .run(x.activityId, x.prescribed ? 1 : 0, x.plan, x.done, x.felt, new Date().toISOString());
    },
    account(activityId) {
      const r = db.prepare('SELECT * FROM session_account WHERE activity_id = ?').get(activityId) as Row | undefined;
      return r ? { activityId: r.activity_id, prescribed: r.prescribed === 1, plan: r.plan, done: r.done, felt: r.felt ?? '', createdAt: r.created_at } : null;
    },
    addCssTest(t) {
      const createdAt = new Date().toISOString();
      const res = db.prepare('INSERT INTO css_test (day, t400_s, t200_s, created_at) VALUES (?,?,?,?)').run(t.day, t.t400S, t.t200S, createdAt);
      return { id: Number(res.lastInsertRowid), day: t.day, t400S: t.t400S, t200S: t.t200S, createdAt };
    },
    latestCssTest() {
      const r = db.prepare('SELECT * FROM css_test ORDER BY day DESC, id DESC LIMIT 1').get() as Row | undefined;
      return r ? { id: Number(r.id), day: r.day, t400S: Number(r.t400_s), t200S: Number(r.t200_s), createdAt: r.created_at } : null;
    },
    saveSwimFact(x) {
      const old = factOf(x.activityId);
      const watchWorn = x.watchWorn === undefined ? old?.watchWorn ?? null : x.watchWorn;
      const waterTempC = x.waterTempC === undefined ? old?.waterTempC ?? null : x.waterTempC;
      const tempSource = waterTempC === null ? null : x.tempSource ?? (x.waterTempC === undefined ? old?.tempSource : null) ?? 'reported';
      db.prepare('INSERT INTO swim_fact (activity_id, watch_worn, water_temp_c, temp_source, created_at) VALUES (?,?,?,?,?) ' +
        'ON CONFLICT(activity_id) DO UPDATE SET watch_worn = excluded.watch_worn, water_temp_c = excluded.water_temp_c, temp_source = excluded.temp_source')
        .run(x.activityId, watchWorn === null ? null : watchWorn ? 1 : 0, waterTempC, tempSource, old?.createdAt ?? new Date().toISOString());
      return factOf(x.activityId)!;
    },
    swimFact: factOf,
    swimFacts() {
      return new Map((db.prepare('SELECT * FROM swim_fact').all() as Row[]).map((r) => [r.activity_id as string, toFact(r)]));
    },
    addReport(d) {
      const res = db.prepare("INSERT INTO health_report (kind, day, status, data, created_at) VALUES (?,?,'draft',?,?)").run(d.kind, d.day, JSON.stringify(d), new Date().toISOString());
      return reportOf(Number(res.lastInsertRowid))!;
    },
    saveReport(id, d, status) {
      const res = db.prepare('UPDATE health_report SET kind = ?, day = ?, status = ?, data = ? WHERE id = ?').run(d.kind, d.day, status, JSON.stringify(d), id);
      if (Number(res.changes) === 0) throw new Error(`No health report with id ${id}`);
      return reportOf(id)!;
    },
    report: reportOf,
    reports: () => (db.prepare('SELECT * FROM health_report ORDER BY day DESC, id DESC').all() as Row[]).map(toReport),
    deleteReport(id) {
      return tx(() => {
        const tied = (db.prepare('SELECT * FROM insight').all() as Row[]).map(toInsight).filter((x) => x.reportIds.includes(id));
        for (const x of tied) db.prepare('DELETE FROM insight WHERE id = ?').run(x.id);
        return { removed: Number(db.prepare('DELETE FROM health_report WHERE id = ?').run(id).changes) > 0, insights: tied.length };
      });
    },
    addInsight(x) {
      const res = db.prepare('INSERT INTO insight (role, kind, day, topic, text, basis, confidence, report_ids, for_roles, created_at) VALUES (?,?,?,?,?,?,?,?,?,?)')
        .run(x.role, x.kind, x.day, x.topic, x.text, x.basis, x.confidence, JSON.stringify(x.reportIds), JSON.stringify(x.forRoles), new Date().toISOString());
      return insightOf(Number(res.lastInsertRowid));
    },
    closeInsight(id, reason) {
      const res = db.prepare('UPDATE insight SET closed_at = ?, closed_reason = ? WHERE id = ? AND closed_at IS NULL').run(new Date().toISOString(), reason, id);
      if (Number(res.changes) === 0) throw new Error(`No open insight with id ${id}`);
      return insightOf(id);
    },
    insights: (closed = false) => (db.prepare(`SELECT * FROM insight ${closed ? '' : 'WHERE closed_at IS NULL'} ORDER BY day DESC, id DESC`).all() as Row[]).map(toInsight),
    saveFueling(f) {
      db.prepare('INSERT INTO fueling (activity_id, data, created_at) VALUES (?,?,?) ON CONFLICT(activity_id) DO UPDATE SET data = excluded.data').run(f.activityId, JSON.stringify(f), new Date().toISOString());
    },
    fueling(activityId) {
      const r = db.prepare('SELECT data FROM fueling WHERE activity_id = ?').get(activityId) as Row | undefined;
      return r ? (JSON.parse(r.data) as Fueling) : null;
    },
    fuelings: () => (db.prepare('SELECT data FROM fueling').all() as Row[]).map((r) => JSON.parse(r.data) as Fueling),
    savePlanned(s, id) {
      const data = JSON.stringify(s);
      if (id !== undefined) {
        if (Number(db.prepare('UPDATE planned_session SET day = ?, data = ? WHERE id = ?').run(s.day, data, id).changes) === 0) throw new Error(`No planned session with id ${id}`);
        return plannedOf().find((p) => p.id === id)!;
      }
      const res = db.prepare('INSERT INTO planned_session (day, data, created_at) VALUES (?,?,?)').run(s.day, data, new Date().toISOString());
      return plannedOf().find((p) => p.id === Number(res.lastInsertRowid))!;
    },
    plannedSessions: plannedOf,
    linkPlanned(id, activityId) {
      // One swim answers one plan.
      tx(() => { db.prepare('UPDATE planned_session SET activity_id = NULL WHERE activity_id = ?').run(activityId); db.prepare('UPDATE planned_session SET activity_id = ? WHERE id = ?').run(activityId, id); });
    },
    removePlanned: (id) => Number(db.prepare('DELETE FROM planned_session WHERE id = ?').run(id).changes) > 0,
    tx,
    setSetting(key, value) {
      db.prepare('INSERT INTO setting (key, value) VALUES (?,?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').run(key, value);
    },
    setting(key) {
      const r = db.prepare('SELECT value FROM setting WHERE key = ?').get(key) as Row | undefined;
      return r ? r.value : null;
    },
    setPageAddress(page, slug, url) {
      db.prepare('INSERT INTO page_address (page, slug, url) VALUES (?,?,?) ON CONFLICT(page) DO UPDATE SET slug = excluded.slug, url = excluded.url').run(page, slug, url);
    },
    pageAddress(page) {
      const r = db.prepare('SELECT slug, url FROM page_address WHERE page = ?').get(page) as Row | undefined;
      return r ? { slug: r.slug, url: r.url } : null;
    },
  };
}
