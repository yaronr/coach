import { randomInt } from 'node:crypto';
import { existsSync, readFileSync, realpathSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { McpServer } from '@modelcontextprotocol/server';
import { StdioServerTransport } from '@modelcontextprotocol/server/stdio';
import * as z from 'zod/v4';
import type { Note, TempSource } from './types.js';
import { dataRoot, paths } from './paths.js';
import { importExport } from './ingest/import-export.js';
import { openRecords, type RecordsStore } from './store/records.js';
import { openAnalyzed, type AnalyzedStore } from './store/analyzed.js';
import { ensureDir, privateFile, writePrivate } from './private.js';
import { defaultKeyFile, keyLocation, readKey, removeKey } from './key.js';
import { defaultKeyStore, type SecretStore } from './secretstore.js';
import { defaultLatest, UPDATE_CHECK_OFF, updateNotice, type LatestRelease } from './updatecheck.js';
import { VERSION } from './version.js';
import { startKeyPanel, type KeyCheck, type KeyPanel, openInBrowser } from './keypanel.js';
import { garminProvider } from './providers/garmin.js';
import { ProviderHttpError, type Provider } from './providers/provider.js';
import { sync, wantFullHistory } from './sync.js';
import { history, rangeOf, type HistoryInput } from './history.js';
import { deleteAll, exportAll, rebuild } from './admin.js';
import { profileSummary } from './profile.js';
import { swimReview, fmtDuration, parseSendoff, parseMinSec, round } from './swimreview.js';
import { physiology } from './physiology.js';
import { bodySignals } from './bodysignals.js';
import { activities, ACTIVITY_NOTES } from './activities.js';
import { activityDetail } from './activitydetail.js';
import { openWaterHistory } from './openwater.js';
import { coldExposure } from './cold.js';
import { HEALTH_NOTE, healthReports, openFindings, recordReport, updateReport, type ReportInput, type ReportUpdate } from './health/health.js';
import { recordInsight, teamNotes, type InsightInput } from './health/insights.js';
import { CLINICIAN_CONDITIONS, foodProfile, FUEL_NOTE, fuelGuide, recordFoodProfile, recordFueling, type FoodProfileInput, type FuelingInput } from './nutrition.js';
import { comparePlan, plannedSessions, planSession, sessionBrief, type SessionInput } from './sessions.js';
import { ROLES, type Role } from './team.js';
import { cssPace100 } from './metrics/css.js';
import { addDays, daysBetween, localDay } from './metrics/time.js';
import { zoneOf } from './profile.js';
import { isHttps } from './pages/context.js';
import { setupSteps } from './pages/dashboard.js';
import { renderPage } from './pages/render.js';
import { pickSwim, REVIEW_PIN, REVIEW_PIN_NEWEST, swimsNewestFirst } from './pages/review.js';
import { startLivePages, TAB_GONE_MS, type LivePages } from './livepage.js';
import { makeSyncJob, type SyncProgress } from './syncjob.js';
import type { PageName } from './pages/engine.js';

export const FIRST_RUN_NOTICE =
  'What you discuss with the coach and every published page passes through the company that runs your AI app (for example Anthropic, OpenAI or Google). ' +
  'The server sends summaries, never raw samples. A health report that you attach to the chat goes to that company too: cover your name and ID number before you attach it.';

const withSendoffText = <G extends { sendoffs?: { reps: number; sendoffS: number }[] }>(g: G): G =>
  (g.sendoffs ? { ...g, sendoffs: g.sendoffs.map((o) => ({ ...o, sendoffSText: fmtDuration(o.sendoffS) })) } : g);

export type Tool = (args: object) => Promise<object>;

export interface ToolDeps {
  keyFile?: string;
  /** The key store. Default: the macOS keychain, but none when keyFile is given. */
  keyStore?: SecretStore | null;
  /** Gets the newest release tag. Default: GitHub, but none in tests. Null: no update check. */
  latestRelease?: LatestRelease | null;
  /** Receives the background update check, so tests can wait for it. */
  onUpdateCheck?: (check: Promise<void>) => void;
  provider?: (key: string) => Provider;
  openBrowser?: (url: string) => void;
  /** May `status` open the dashboard? Default: yes, but not in tests, in CI, over SSH or with COACH_DASHBOARD=off. */
  autoOpen?: boolean;
  sleep?: (ms: number) => Promise<void>;
}

const DASHBOARD_OFF = 'dashboard_auto_open_off';
const DASHBOARD_TEXT_FOR = 'dashboard_text_for';
/** The swim that the coach's words on the review page are about. */
const REVIEW_TEXT_FOR = 'review_text_for';
/** After this time without a tool call, the next call counts as a new session (Claude Desktop keeps one server for all chats). */
const SESSION_GAP_MS = 30 * 60_000;

export function canAutoOpen(env: NodeJS.ProcessEnv = process.env): boolean {
  return !(env.VITEST || env.NODE_ENV === 'test' || env.CI || env.SSH_CONNECTION || env.COACH_DASHBOARD === 'off');
}

export function buildTools(root: string, deps: ToolDeps = {}): Record<string, Tool> {
  const p = paths(root);
  const keyFile = deps.keyFile ?? defaultKeyFile();
  const keyStore = deps.keyStore !== undefined ? deps.keyStore : deps.keyFile ? null : defaultKeyStore();
  const latestRelease = deps.latestRelease !== undefined ? deps.latestRelease : defaultLatest();
  const currentKey = () => readKey(keyFile, process.platform, keyStore);
  const makeProvider = deps.provider ?? ((key: string) => garminProvider(key, { tokenFile: `${keyFile}.token` }));
  let panel: KeyPanel | null = null;
  let livePages: LivePages | null = null;
  let startingPages: Promise<LivePages> | null = null;
  const autoOpen = deps.autoOpen ?? canAutoOpen();
  let openedAt: number | null = null;
  let openedThisSession = false;
  let lastCall = Date.now();
  let generation = 0;
  let pendingReport: { id: number; code: string; expires: number; snapshot: string } | null = null;
  let pendingDelete: { code: string; expires: number; snapshot: string } | null = null;
  // One sync job for each server. It continues across Garmin's request limit without a new tool call.
  const job = makeSyncJob((onProgress) => {
    const key = currentKey();
    return sync(root, key.state === 'ok' ? makeProvider(key.key) : null, new Date(), open(), { onProgress });
  }, { sleep: deps.sleep });
  const syncNotice = (s: SyncProgress): string => {
    if (!s.running) return '';
    const wait = s.waiting_until ? ' Garmin limits the speed, so the sync waits a moment.' : '';
    const n = (count: number, one: string, many: string) => `${count} ${count === 1 ? one : many}`;
    const left = [s.activities_left > 0 ? n(s.activities_left, 'activity', 'activities') : '', s.body_days_left > 0 ? n(s.body_days_left, 'day of body signals', 'days of body signals') : ''].filter(Boolean);
    const done = [s.activities_done > 0 ? n(s.activities_done, 'activity', 'activities') : '', s.body_days_done > 0 ? n(s.body_days_done, 'day of body signals', 'days of body signals') : ''].filter(Boolean);
    return 'Sync with Garmin is running.' + (done.length ? ` Loaded: ${done.join(' and ')}.` : '') + (left.length ? ` Left: ${left.join(' and ')}.` : '') + `${wait} This page updates by itself.`;
  };
  const writtenOf = (page: PageName): Record<string, string> => {
    if (page === 'review') {
      // Words about one swim never show on another swim. Older versions saved only the chosen swim.
      const { a, r } = open();
      if (pickSwim(a.activities({}), r)?.id !== (r.setting(REVIEW_TEXT_FOR) ?? r.setting(REVIEW_PIN))) return {};
    }
    try { return JSON.parse(open().r.setting(`written:${page}`) ?? '{}') as Record<string, string>; } catch { return {}; }
  };
  const checkKey = async (key: string): Promise<KeyCheck> => {
    const today = new Date().toISOString().slice(0, 10);
    try {
      await makeProvider(key).list(today, today);
      return 'ok';
    } catch (e) {
      return e instanceof ProviderHttpError && (e.status === 401 || e.status === 403) ? 'rejected' : 'unknown';
    }
  };
  // One pair of open handles per data root. delete_all and rebuild close them; the next call opens them again.
  let cache: { a: AnalyzedStore; r: RecordsStore } | null = null;
  const open = () => {
    ensureDir(root);
    return (cache ??= { a: openAnalyzed(p.analyzedDb), r: openRecords(p.recordsDb) });
  };
  const closeStores = () => { cache?.a.close(); cache?.r.close(); cache = null; generation++; };
  const today = () => localDay(new Date().toISOString(), null, zoneOf(open().r));
  const showPage = async (page: PageName): Promise<{ opened: boolean; address: string }> => {
    // Set before the first await: tool calls can run in parallel, and only one may open the dashboard by itself.
    openedAt = Date.now(); openedThisSession = true;
    // A tab can outlive the data folder (delete_all in another app). It must not create the folder again.
    const needData = () => { if (!existsSync(root)) throw new Error('No data'); };
    startingPages ??= startLivePages(
      (pg, base) => { needData(); return renderPage(root, pg, writtenOf(pg), new Date(), open(), { notice: syncNotice(job.progress()), navBase: base }).html; },
      () => { needData(); const { a, r } = open(); return JSON.stringify([generation, a.version(), r.version(), syncNotice(job.progress()), today()]); },
    );
    try { livePages = await startingPages; } catch (e) { startingPages = null; openedAt = null; openedThisSession = false; throw e; }
    const address = livePages.url(page);
    try { (deps.openBrowser ?? openInBrowser)(address); } catch { return { opened: false, address }; }
    return { opened: true, address };
  };
  const tabOpen = () => livePages !== null && Date.now() - Math.max(openedAt ?? 0, livePages.lastSeen() ?? 0) < TAB_GONE_MS;
  // What the coach's words on the dashboard were written for: the day, the newest activity and the goals.
  const dashboardFacts = (): string => {
    const { a, r } = open();
    const newest = a.activities({}).filter((x) => !x.deletedAt).reduce<{ id: string; startUtc: string } | null>((m, x) => (m && m.startUtc >= x.startUtc ? m : x), null);
    return JSON.stringify([today(), newest?.id ?? null, r.goals()]);
  };
  /** Opens the dashboard once per session, as soon as there is something to show. It never makes status fail. */
  const dashboardState = async (hasData: boolean) => {
    const { r } = open();
    const every = r.setting(DASHBOARD_OFF) !== 'true';
    let opened_now = false;
    if (autoOpen && every && hasData && !openedThisSession && !tabOpen()) {
      try { opened_now = (await showPage('dashboard')).opened; } catch { /* The athlete can still ask for the page. */ }
    } else if (startingPages) await startingPages.catch(() => {});
    const w = writtenOf('dashboard');
    return {
      opened_now, open: tabOpen(), address: livePages?.url('dashboard') ?? null, opens_every_session: every,
      coach_text: !w.coach_view && !w.readiness_next ? 'missing' : r.setting(DASHBOARD_TEXT_FOR) === dashboardFacts() ? 'current' : 'old',
    };
  };
  const tools: Record<string, Tool> = {
    status: async () => {
      ensureDir(root);
      let settings: Record<string, unknown> = {};
      if (existsSync(p.settings)) settings = JSON.parse(readFileSync(p.settings, 'utf8'));
      if (!settings.created_at) {
        settings.created_at = new Date().toISOString();
        writePrivate(p.settings, JSON.stringify(settings, null, 2));
      }
      privateFile(p.settings);
      const keyState = currentKey().state;
      const { a: analyzed, r: records } = open();
      // The pages read this setting; the saved key is the source.
      if ((records.setting('garmin_connected') === 'true') !== (keyState === 'ok')) records.setSetting('garmin_connected', String(keyState === 'ok'));
      const live = analyzed.activities({}).filter((a) => !a.deletedAt);
      // The notice shows once; delete_all removes the data root, so the notice shows again after it.
      const firstRun = records.setting('first_run_notice_shown') === null;
      if (firstRun) records.setSetting('first_run_notice_shown', 'true');
      const keyProblem = keyState === 'open_permissions' ? 'key_permissions' : null;
      const { update, check } = updateNotice(records, latestRelease, new Date());
      if (check) deps.onUpdateCheck?.(check);
      return {
        setup: setupSteps(records, keyState === 'ok', live.length > 0),
        last_sync: analyzed.meta('last_sync'),
        counts: {
          activities: live.length,
          swims: live.filter((a) => a.sport === 'swim_pool' || a.sport === 'swim_open').length,
          wellness_days: analyzed.wellness('0000-01-01', '9999-12-31').length,
        },
        problem: keyProblem ?? (analyzed.meta('sync_problem') || null),
        // 'file' on macOS: the key was saved before the keychain was used. connect_garmin again moves it to the keychain.
        key_location: keyLocation(keyFile, keyStore),
        version: VERSION,
        // Not null when a newer release exists. Tell the athlete once, with the steps for their app.
        update,
        goals: records.goals().map(withSendoffText),
        // Counts and the doctor's open findings. The values are in health_reports.
        health: { reports: records.reports().filter((x) => x.status === 'confirmed').length, drafts: records.reports().filter((x) => x.status === 'draft').map((x) => ({ id: x.id, kind: x.kind, day: x.day })),
          open_findings: openFindings(records) },
        team_insights_open: records.insights().length,
        sync: job.progress(),
        // coach_text missing or old: call render_page for the dashboard with new words.
        dashboard: await dashboardState(live.length > 0 || job.progress().running),
        first_run_notice: firstRun ? FIRST_RUN_NOTICE : null,
        pages: {
          dashboard: records.pageAddress('dashboard')?.url ?? null,
          profile: records.pageAddress('profile')?.url ?? null,
          review: records.pageAddress('review')?.url ?? null,
        },
      };
    },
    sync: async (args) => {
      const { full_history } = args as { full_history?: boolean };
      const key = currentKey();
      if (key.state !== 'ok') {
        const r = await sync(root, null, new Date(), open());
        return key.state === 'open_permissions' ? { ...r, problem: 'key_permissions' } : r;
      }
      if (full_history) {
        if (job.progress().running) throw new Error('A sync is running. Ask for the full history when the sync is done.');
        const { a, r } = open();
        wantFullHistory(a, localDay(new Date().toISOString(), null, zoneOf(r)));
      }
      // The job continues in this server after this answer. `status` and the live page show its progress.
      const { progress, last } = await job.start();
      return { ...(last ?? { mode: 'api', added: 0, duplicates: 0, removed: 0, lastSync: null, problem: null }), running: progress.running, progress,
        ...(progress.running ? { note: 'The sync continues in the background. Do not call sync again. Call status to read the progress, and the open dashboard shows it too.' } : {}) };
    },
    open_pages: async (args) => {
      const { page, every_session } = args as { page?: PageName; every_session?: boolean };
      if (every_session !== undefined) open().r.setSetting(DASHBOARD_OFF, every_session ? 'false' : 'true');
      if (every_session === false && page === undefined) return { opened: false, opens_every_session: false, note: 'The dashboard no longer opens by itself. The athlete can ask for it at any time.' };
      return { ...(await showPage(page ?? 'dashboard')), note: 'A local page on this computer. It shows new data and the progress of a running sync by itself.' };
    },
    connect_garmin: async () => {
      // The user pastes the key in a local browser page. The key never passes through this answer.
      panel?.close();
      const opened = await startKeyPanel({ keyFile, store: keyStore, check: checkKey, open: deps.openBrowser });
      panel = opened;
      opened.closed.then(() => { if (panel === opened) panel = null; });
      return {
        opened: true,
        address: opened.url,
        closes_in_minutes: 10,
        next: 'The user pastes the key in the browser page. Then call status: garmin_connected becomes true.',
      };
    },
    disconnect_garmin: async () => {
      panel?.close();
      const { removed, stuck } = removeKey(keyFile, keyStore);
      rmSync(`${keyFile}.token`, { force: true });
      if (stuck) return { removed, problem: 'key_still_in_keychain', note: 'The keychain could not delete the key. Tell the user to open Keychain Access, find "coach.garmin" and delete it, and to delete the key on the Garmin page too.' };
      return { removed, note: 'The key is deleted from this computer. Tell the user to delete the key on the Garmin page too.' };
    },
    import_export: async (args) => {
      const { path } = args as { path: string };
      const { a, r } = open();
      const zone = r.setting('timezone') ?? undefined;
      const { failed, ...counts } = importExport(root, path, { zone, store: a });
      a.setMeta('last_sync', new Date().toISOString());
      return { ...counts, failed: failed.length };
    },
    profile_summary: async () => {
      const { a, r } = open();
      return profileSummary(a, r, new Date());
    },
    swim_review: async (args) => {
      const { activity_id, split_m } = args as { activity_id?: string; split_m?: number };
      const { a, r } = open();
      const review = swimReview(a, r, new Date(), activity_id, split_m) as { swim: { activityId: string } | null };
      return { ...review, ...(review.swim ? comparePlan(review.swim.activityId, a, r) ?? {} : {}) };
    },
    session_brief: async () => {
      const { a, r } = open();
      return sessionBrief(a, r, new Date());
    },
    plan_session: async (args) => {
      const { a, r } = open();
      return planSession(args as SessionInput, a, r, new Date());
    },
    planned_sessions: async (args) => {
      const { a, r } = open();
      return plannedSessions(args as { id?: number; activity_id?: string; remove?: boolean }, a, r);
    },
    record_css_test: async (args) => {
      const { t400, t200, day } = args as { t400: string; t200: string; day?: string };
      const t400S = parseMinSec(t400, 60, 1800), t200S = parseMinSec(t200, 60, 1800);
      if (t400S === null) throw new Error(`Bad 400 m time "${t400}": write it as m:ss, for example 6:30, between 1:00 and 30:00`);
      if (t200S === null) throw new Error(`Bad 200 m time "${t200}": write it as m:ss, for example 3:05, between 1:00 and 30:00`);
      if (cssPace100(t400S, t200S) === null) throw new Error('The 400 m time must be more than twice the 200 m time: the 400 m pace must be slower than the 200 m pace. Check both times.');
      if (day !== undefined && !/^\d{4}-\d{2}-\d{2}$/.test(day)) throw new Error(`Bad day "${day}": write it as YYYY-MM-DD`);
      const { r } = open();
      const today = localDay(new Date().toISOString(), null, zoneOf(r));
      if (day !== undefined && (Number.isNaN(Date.parse(`${day}T00:00:00Z`)) || addDays(day, 0) !== day)) throw new Error(`Bad day "${day}": this date does not exist. Write a real date as YYYY-MM-DD`);
      if (day !== undefined && day > today) throw new Error(`Bad day "${day}": a test cannot be in the future (today is ${today})`);
      const when = day ?? today;
      const test = r.addCssTest({ day: when, t400S, t200S });
      return { test: round({ day: test.day, t400S, t200S, pace100S: cssPace100(t400S, t200S) }) };
    },
    physiology: async () => {
      const { a, r } = open();
      return physiology(a, r, new Date());
    },
    body_signals: async (args) => {
      const { days, ...x } = args as { days?: number; from?: string; to?: string };
      if (days !== undefined && !(Number.isInteger(days) && days >= 7 && days <= 90)) throw new Error('days must be a whole number between 7 and 90. For older days give from and to');
      const { a, r } = open(), now = new Date();
      const range = x.from || x.to ? rangeOf(x, localDay(now.toISOString(), null, zoneOf(r)), 28) : undefined;
      if (range && daysBetween(range.from, range.to) > 366) throw new Error('At most one year of days in one answer. For trends over years use history');
      return bodySignals(a, r, now, days, range);
    },
    activities: async (args) => {
      const { days, sport, offset, ...x } = args as { days?: number; sport?: string; offset?: number; from?: string; to?: string };
      if (days !== undefined && !(Number.isInteger(days) && days >= 7)) throw new Error('days must be a whole number of 7 or more');
      const { a, r } = open(), now = new Date();
      return activities(a, r, now, days ?? 28, sport, x.from || x.to ? rangeOf(x, localDay(now.toISOString(), null, zoneOf(r)), days ?? 28) : undefined, offset);
    },
    activity_detail: async (args) => {
      const { activity_id } = args as { activity_id: string };
      const { a, r } = open();
      return activityDetail(a, r, activity_id);
    },
    open_water: async (args) => {
      const { weeks, offset, ...x } = args as { weeks?: number; offset?: number; from?: string; to?: string };
      const { a, r } = open(), now = new Date();
      return openWaterHistory(a, r, now, weeks ?? 26, x.from || x.to ? rangeOf(x, localDay(now.toISOString(), null, zoneOf(r)), 7 * (weeks ?? 26)) : undefined, offset);
    },
    history: async (args) => {
      const { a, r } = open();
      const x = args as HistoryInput;
      rangeOf({ from: x.from }, '9999-12-31', 1); rangeOf({ to: x.to }, '9999-12-31', 1);
      return history(x, a, r, new Date());
    },
    cold_exposure: async (args) => {
      const { at_or_below_c } = args as { at_or_below_c?: number };
      if (at_or_below_c !== undefined && !(at_or_below_c >= 0 && at_or_below_c <= 30)) throw new Error('at_or_below_c must be between 0 and 30');
      const { a, r } = open();
      return coldExposure(a, r, new Date(), at_or_below_c);
    },
    record_swim_facts: async (args) => {
      const { activity_id, watch_worn, water_temp_c, temp_source } = args as { activity_id: string; watch_worn?: boolean; water_temp_c?: number | null; temp_source?: TempSource };
      const { a, r } = open();
      const act = a.activities({}).find((x) => x.id === activity_id && !x.deletedAt);
      if (!act) throw new Error('Unknown activity');
      if (act.sport !== 'swim_open') throw new Error('Swim facts are for open-water swims');
      if (watch_worn === undefined && water_temp_c === undefined) throw new Error('Give watch_worn or water_temp_c');
      if (typeof water_temp_c === 'number' && !(water_temp_c >= -2 && water_temp_c <= 35)) throw new Error('water_temp_c must be between -2 and 35 degrees C');
      return { fact: r.saveSwimFact({ activityId: activity_id, watchWorn: watch_worn, waterTempC: water_temp_c, tempSource: temp_source }) };
    },
    record_swim_account: async (args) => {
      const { activity_id, prescribed, plan, done, felt } = args as { activity_id: string; prescribed: boolean; plan?: string; done: string; felt?: string };
      const { a, r } = open();
      if (!a.activities({}).some((x) => x.id === activity_id && !x.deletedAt)) throw new Error('Unknown activity');
      r.saveAccount({ activityId: activity_id, prescribed, plan: plan ?? '', done, felt: felt ?? '' });
      return { saved: true };
    },
    record_health_report: async (args) => {
      const { a, r } = open();
      return recordReport(args as ReportInput, a, r, new Date());
    },
    update_health_report: async (args) => {
      const { a, r } = open();
      return updateReport(args as ReportUpdate, a, r, new Date());
    },
    health_reports: async (args) => {
      const { a, r } = open();
      return healthReports(args as { id?: number; marker?: string }, a, r);
    },
    remove_health_report: async (args) => {
      const { id, confirm } = args as { id: number; confirm?: string };
      const { r } = open();
      const d = r.report(id);
      if (!d) throw new Error(`No health report with id ${id}`);
      const will_remove = { id, kind: d.kind, day: d.day, results: d.results.length, findings: d.findings.length,
        insights: r.insights(true).filter((x) => x.reportIds.includes(id)).map((x) => ({ id: x.id, role: x.role, topic: x.topic })) };
      const snapshot = JSON.stringify(will_remove);
      if (!confirm || !pendingReport || pendingReport.snapshot !== snapshot || pendingReport.id !== id || pendingReport.code !== confirm || Date.now() > pendingReport.expires) {
        pendingReport = { id, code: `REMOVE-${randomInt(1000, 10000)}`, expires: Date.now() + 5 * 60_000, snapshot };
        return { removed: false, ...(confirm ? { problem: 'The code is wrong or too old, or the data changed. This is a new code.' } : {}),
          will_remove,
          code: pendingReport.code, expires_in_minutes: 5,
          next: 'Show will_remove to the athlete. This cannot be undone. Call again with confirm set to the code ONLY after the athlete says yes.' };
      }
      pendingReport = null;
      return r.deleteReport(id);
    },
    record_food_profile: async (args) => recordFoodProfile(args as FoodProfileInput, open().r, new Date()),
    record_fueling: async (args) => {
      const { a, r } = open();
      return recordFueling(args as FuelingInput, a, r);
    },
    fuel_guide: async (args) => {
      const { a, r } = open();
      return fuelGuide(args as { duration_min?: number; weight_kg?: number }, a, r, new Date());
    },
    record_insight: async (args) => recordInsight(args as InsightInput, open().r, new Date()),
    team_notes: async (args) => teamNotes(args as { role?: Role; include_closed?: boolean }, open().r),
    record_note: async (args) => {
      const { kind, day, text } = args as { kind: Note['kind']; day: string; text: string };
      return { note: open().r.addNote({ kind, day, text }) };
    },
    set_goal: async (args) => {
      const { id, title, day, details, sendoffs } = args as { id?: number; title: string; day?: string; details?: string; sendoffs?: { reps: number; sendoff_s?: number; sendoff?: string }[] };
      const parsed = sendoffs?.map((s) => ({ reps: s.reps, sendoffS: parseSendoff(s) }));
      return { goal: withSendoffText(open().r.saveGoal({ id, title, day: id === undefined ? day ?? null : day, details: id === undefined ? details ?? '' : details, sendoffs: parsed })) };
    },
    remove_goal: async (args) => {
      const { id } = args as { id: number };
      return { removed: open().r.removeGoal(id) };
    },
    confirm_profile: async () => {
      open().r.setSetting('profile_confirmed', 'true');
      return { confirmed: true };
    },
    set_update_check: async (args) => {
      const { on } = args as { on: boolean };
      open().r.setSetting(UPDATE_CHECK_OFF, on ? 'false' : 'true');
      return { update_check: on ? 'on' : 'off' };
    },
    set_timezone: async (args) => {
      const { zone } = args as { zone: string };
      try { new Intl.DateTimeFormat('en-CA', { timeZone: zone }); } catch { throw new Error(`Unknown time zone: ${zone}`); }
      open().r.setSetting('timezone', zone);
      return { zone };
    },
    render_page: async (args) => {
      const { page, written, activity_id } = args as { page: PageName; written?: Record<string, string>; activity_id?: string };
      const stores = open();
      const pin = [REVIEW_PIN, REVIEW_PIN_NEWEST].map((k) => [k, stores.r.setting(k)] as const);
      const textFor = stores.r.setting(REVIEW_TEXT_FOR) ?? stores.r.setting(REVIEW_PIN);
      if (page === 'review') {
        const swims = swimsNewestFirst(stores.a.activities({}));
        const id = activity_id ?? swims[0]?.id;
        if (activity_id !== undefined && !swims.some((a) => a.id === activity_id)) throw new Error('Unknown activity');
        if (id !== undefined) {
          // Data from an older version: keep the owner of the words before the chosen swim changes.
          stores.r.setSetting(REVIEW_TEXT_FOR, textFor ?? '');
          stores.r.setSetting(REVIEW_PIN, id);
          stores.r.setSetting(REVIEW_PIN_NEWEST, swims[0]!.id);
        }
      }
      // A field not given keeps its stored text, so a render for new data never drops the coach's words.
      // On the review page this is true only for the same swim.
      const merged = { ...writtenOf(page), ...(written ?? {}) };
      let r: ReturnType<typeof renderPage>;
      try { r = renderPage(root, page, merged, new Date(), stores); } catch (e) {
        // A page that failed does not change which swim the live page shows.
        if (page === 'review') for (const [k, v] of pin) stores.r.setSetting(k, v ?? '');
        throw e;
      }
      if (written && Object.keys(written).length > 0) {
        stores.r.setSetting(`written:${page}`, JSON.stringify(merged));
        if (page === 'dashboard') stores.r.setSetting(DASHBOARD_TEXT_FOR, dashboardFacts());
        if (page === 'review') stores.r.setSetting(REVIEW_TEXT_FOR, stores.r.setting(REVIEW_PIN) ?? '');
      }
      return { path: r.path, bytes: r.bytes, written: merged, missing_written: r.missingWritten, address: stores.r.pageAddress(page)?.url ?? null };
    },
    page_html: async (args) => {
      const { page } = args as { page: PageName };
      const { r } = open();
      const file = join(paths(root).pages, `${page}.html`);
      // Only the fallback publish path calls this, so a normal render_page answer stays small.
      if (!existsSync(file)) throw new Error('Call render_page for this page first');
      const html = readFileSync(file, 'utf8');
      const addr = r.pageAddress(page);
      return { page, bytes: Buffer.byteLength(html), slug: addr?.slug ?? null, address: addr?.url ?? null, html };
    },
    export_all: async (args) => {
      const { destination } = args as { destination: string };
      return exportAll(root, destination);
    },
    delete_all: async (args) => {
      const { confirm } = args as { confirm?: string };
      if (job.progress().running) throw new Error('A sync is running. Try again when the sync is done.');
      // Two steps. The first call only shows what goes and gives a one-time code.
      // The second call must bring that code within 5 minutes, after the athlete said yes.
      const counts = () => {
        const { a, r } = open();
        return { folder: root, activities: a.activities({}).filter((x) => !x.deletedAt).length, wellness_days: a.wellness('0000-01-01', '9999-12-31').length, goals: r.goals().length,
          health_reports: r.reports().length, fueling_logs: r.fuelings().length, planned_sessions: r.plannedSessions().length, food_profile: foodProfile(r) !== null, team_insights: r.insights(true).length };
      };
      const now = counts();
      // The code is good only for the data that the athlete saw: a change after the preview needs a new preview.
      const valid = !!confirm && !!pendingDelete && confirm === pendingDelete.code && Date.now() <= pendingDelete.expires && JSON.stringify(now) === pendingDelete.snapshot;
      if (!valid) {
        pendingDelete = { code: `DELETE-${randomInt(1000, 10000)}`, expires: Date.now() + 5 * 60_000, snapshot: JSON.stringify(now) };
        return {
          deleted: false,
          ...(confirm ? { problem: 'The code is wrong or too old, or the data changed. This is a new code.' } : {}),
          will_delete: now,
          garmin_key: 'stays (use disconnect_garmin to delete it)',
          code: pendingDelete.code,
          expires_in_minutes: 5,
          next: 'Show will_delete to the athlete. This cannot be undone; suggest export_all first. Call delete_all again with confirm set to the code ONLY after the athlete says yes in their own words.',
        };
      }
      pendingDelete = null;
      // An open tab would create an empty data folder again.
      livePages?.close(); livePages = null; startingPages = null; openedAt = null;
      closeStores();
      deleteAll(root, 'DELETE');
      return { deleted: true };
    },
    rebuild: async () => {
      if (job.progress().running) throw new Error('A sync is running. Try again when the sync is done.');
      ensureDir(root);
      closeStores();
      const { failed, ...counts } = rebuild(root);
      return { ...counts, failed: failed.length };
    },
    set_page_address: async (args) => {
      const { page, slug, url } = args as { page: PageName; slug: string; url: string };
      if (!isHttps(url)) throw new Error('The page address must start with https:');
      const { r } = open();
      r.setPageAddress(page, slug, url);
      // The other pages link to this page, so they must be rendered again with the new address.
      const render_again = (['dashboard', 'profile', 'review'] as const).filter((x) => x !== page && r.pageAddress(x) !== null);
      return { page, slug, url, render_again };
    },
  };
  return Object.fromEntries(Object.entries(tools).map(([name, tool]): [string, Tool] => [name, async (args) => {
    if (Date.now() - lastCall > SESSION_GAP_MS) openedThisSession = false;
    lastCall = Date.now();
    return tool(args);
  }]));
}

const DAY = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const RESULT = {
  label: z.string().min(1).max(80).describe('The label as printed on the report. When the report is not in English, give the English name'),
  marker: z.string().optional().describe('Only when the label alone is not clear: the key of a known measurement, for example ferritin, max_hr, peak_mets'),
  value: z.number().optional().describe('The number as printed. Never convert it. Give value or text, not both'),
  text: z.string().max(300).optional().describe('A result in words, for example Negative'),
  comparator: z.enum(['<', '>']).optional().describe('Only when the report prints it, for example <5'),
  unit: z.string().max(30).optional().describe('The unit as printed'),
  ref_low: z.number().optional().describe('Low end of the range printed on the report. Leave out when none is printed. Never from memory'),
  ref_high: z.number().optional().describe('High end of the range printed on the report. Leave out when none is printed. Never from memory'),
  flag: z.string().max(20).optional().describe('The mark printed next to the value, for example H or L'),
};
const STAGE = z.object({
  phase: z.enum(['rest', 'exercise', 'recovery']),
  at: z.string().optional().describe('Time from the start of this phase as m:ss, as printed. Recovery starts again at 0:00. When the report counts from the start of the test, leave at out for the recovery rows'),
  at_s: z.number().int().min(0).max(10800).optional().describe('The same time, only when the report prints seconds'),
  hr: z.number().optional(), sbp: z.number().optional().describe('Upper blood pressure'), dbp: z.number().optional().describe('Lower blood pressure'),
  speed_kmh: z.number().optional(), speed_mph: z.number().optional().describe('Only when the report prints mph'), grade_pct: z.number().optional(), watts: z.number().optional(), mets: z.number().optional(),
  lactate: z.number().optional().describe('mmol/L'), vo2: z.number().optional().describe('ml/kg/min'),
});
const REPORT_HEAD = {
  place: z.string().max(80).optional().describe('The lab or clinic. No name of a person'),
  mode: z.string().max(40).optional().describe('Exercise test: treadmill, bike, arm or swim'),
  method: z.string().max(80).optional().describe('Exercise test: the protocol, for example Bruce or 25 W each 2 min. Write it in the same way each year'),
  conditions: z.string().max(300).optional().describe('What can change the values, in the words of the athlete or the report: fasting, time of day, illness, medicine, why the test stopped, how the athlete recovered'),
  conclusion: z.string().max(3000).optional().describe("The doctor's conclusion, word for word (translated when needed). No names and no ID number"),
};
const FINDING = z.object({
  text: z.string().min(1).max(500).describe('One sentence of the report, word for word'),
  area: z.enum(['heart', 'breathing', 'fainting', 'other']).describe('heart also covers EKG, blood pressure and chest pain. When you are not sure, choose heart'),
});
const ROLE = z.enum(ROLES);

export const INPUT_SCHEMAS: Record<string, z.ZodObject<any>> = {
  record_health_report: z.object({
    kind: z.enum(['bloodwork', 'exercise_test', 'medical_exam', 'other']).describe('medical_exam: a sports medical exam with more than one part'),
    day: DAY.describe('The day of the test, not the day of the print. YYYY-MM-DD'),
    ...REPORT_HEAD,
    results: z.array(z.object(RESULT)).max(200).optional().describe('One item for each printed value'),
    stages: z.array(STAGE).max(120).optional().describe('The step table of an exercise test: one item for each row, in order. Leave out the ST levels'),
    findings: z.array(FINDING).max(30).optional().describe('Every sentence of the report that is not normal, that asks for a follow-up or that you are not sure about, also when it is in conclusion too. Needed with a conclusion: give [] only when every sentence is normal'),
  }),
  update_health_report: z.object({
    id: z.number().int(),
    confirm: z.boolean().optional().describe('true only after the athlete compared every value with the report and said yes. Not in the same call as a correction'),
    kind: z.enum(['bloodwork', 'exercise_test', 'medical_exam', 'other']).optional(),
    day: DAY.optional(),
    ...REPORT_HEAD,
    results: z.array(z.object({ row: z.number().int().min(1).optional().describe('The row to replace. Leave out to add a result'), ...RESULT })).max(200).optional(),
    remove_rows: z.array(z.number().int().min(1)).max(200).optional(),
    stages: z.array(STAGE).max(120).optional().describe('Replaces the whole step table'),
    markers: z.array(z.object({ row: z.number().int().min(1), marker: z.string() })).max(200).optional().describe('Links an unknown row to a known measurement. Does not change the value'),
    add_findings: z.array(FINDING).max(30).optional(),
    remove_findings: z.array(z.number().int()).max(30).optional().describe('Drafts only: a finding that was read wrongly'),
    finding: z.object({
      id: z.number().int(),
      status: z.enum(['open', 'discussed', 'cleared']).describe('cleared: a doctor who knows this finding said that the athlete may train without limits. discussed: the athlete spoke with a doctor, with limits or with more tests to do'),
      doctor_said: z.string().max(500).optional().describe("What the doctor told the athlete, in the athlete's words. Needed for discussed and cleared"),
      day: DAY.optional().describe('Day of the talk with the doctor. Default: today'),
    }).optional(),
  }),
  health_reports: z.object({
    id: z.number().int().optional().describe('One report in full'),
    marker: z.string().optional().describe('All values of one measurement over time, for example ferritin or max_hr'),
  }),
  remove_health_report: z.object({ id: z.number().int(), confirm: z.string().optional().describe('Leave out on the first call. On the second call: the code from the first answer, after the athlete said yes') }),
  record_food_profile: z.object({
    conditions: z.array(z.enum(CLINICIAN_CONDITIONS)).optional().describe('The health conditions that the athlete named. [] when the athlete said none. Needed the first time. Later calls add to the list'),
    remove_condition: z.enum(CLINICIAN_CONDITIONS).optional().describe('Only when a doctor or a licensed dietitian said that general sports ranges are fine again. Needs professional_said'),
    professional_said: z.string().max(300).optional(),
    allergies: z.string().max(300).optional().describe('Allergies, intolerances and coeliac disease, with how serious they are. "none" when the athlete said none. Needed the first time'),
    eating: z.string().max(500).optional().describe('How the athlete eats: vegetarian, religious rules, meal times, dislikes, a food budget'),
    gut: z.string().max(300).optional().describe('Stomach trouble in training: what, when, with which food'),
  }),
  record_fueling: z.object({
    activity_id: z.string().describe('From activities, history lists or swim_review'),
    before: z.string().max(300).optional().describe("Food and drink before, with the time, in the athlete's words"),
    during: z.string().max(500).optional().describe('Feeds in the session: what and when'),
    after: z.string().max(300).optional(),
    carbs_during_g: z.number().min(0).max(3000).optional().describe('Total grams of carbohydrate in the whole session, when the athlete read it from the packs. Never estimate it. The server makes the rate for each hour'),
    gut: z.enum(['good', 'some_trouble', 'bad']).optional().describe('How the stomach took it, from the athlete'),
    note: z.string().max(300).optional(),
  }),
  fuel_guide: z.object({
    duration_min: z.number().int().min(10).max(2400).optional().describe('Planned length of the session or event in minutes'),
    weight_kg: z.number().min(35).max(250).optional().describe('Only when the athlete offers it. Default: the newest confirmed health report'),
  }),
  record_insight: z.object({
    close: z.number().int().optional().describe('Only to close an insight: its id, with reason and no other field'),
    reason: z.string().max(300).optional(),
    role: ROLE.optional().describe('The professional who writes'),
    kind: z.enum(['insight', 'advice', 'question_for_athlete', 'question_for_doctor']).optional().describe('Default: insight'),
    topic: z.string().max(60).optional().describe('Short, for example iron or heart rate at the same step'),
    text: z.string().max(600).optional().describe('What it means for this athlete and goal, in plain words'),
    basis: z.string().max(400).optional().describe('The numbers behind it, quoted from a tool, with their days'),
    confidence: z.enum(['measured', 'likely', 'guess']).optional(),
    report_ids: z.array(z.number().int()).max(20).optional().describe('The confirmed health reports behind it'),
    for_roles: z.array(ROLE).max(8).optional().describe('The professionals who must use it'),
    replaces: z.array(z.number().int()).max(20).optional().describe('Older insights that this one replaces'),
  }),
  team_notes: z.object({
    role: ROLE.optional().describe('Only what this professional wrote or must read. Default: all'),
    include_closed: z.boolean().optional(),
  }),
  record_note: z.object({
    kind: z.enum(['profile', 'health', 'life', 'correction']),
    day: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).describe('YYYY-MM-DD'),
    text: z.string().min(1).max(500),
  }),
  set_goal: z.object({
    id: z.number().int().optional().describe('Only to change an existing goal'),
    title: z.string().min(1).max(40).describe('Short name of the goal, for example Open water 10 km'),
    day: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional().describe('Event day YYYY-MM-DD, when there is one'),
    details: z.string().max(600).optional().describe('What success means, in the athlete\'s words: distance, intervals, conditions'),
    sendoffs: z.array(z.object({
      reps: z.number().int().min(1).max(500),
      sendoff_s: z.number().int().min(20).max(3600).optional().describe('Send-off in seconds. Give this or sendoff, not both'),
      sendoff: z.string().optional().describe('Send-off as m:ss, for example 2:00. Give this or sendoff_s, not both'),
    })).max(12).optional()
      .describe('Send-off times for a rep goal, in order, for example 20 reps on 2:00 then 20 reps on 1:55. Each item needs exactly one of sendoff_s or sendoff'),
  }),
  remove_goal: z.object({ id: z.number().int() }),
  record_swim_account: z.object({
    activity_id: z.string(),
    prescribed: z.boolean().describe('True when the coach prescribed this swim'),
    plan: z.string().max(1000).optional().describe('What the coach or the athlete planned; empty when none'),
    done: z.string().min(1).max(1500).describe('The set as the athlete tells it, one line per part, for example "400 m warm-up\n2 x 50 build"'),
    felt: z.string().max(2000).optional().describe("How the swim felt, in the athlete's own words: what was easy, what was hard, any pain. No score"),
  }),
  swim_review: z.object({
    activity_id: z.string().optional().describe('Default: the newest swim'),
    split_m: z.number().int().min(50).max(1000).optional().describe('Reps of at least two times this length are cut into splits of this many metres, rounded to whole pool lengths. Default: 100'),
  }),
  body_signals: z.object({
    days: z.number().int().min(7).max(90).optional().describe('How many days back to list. Default: 28'),
    from: DAY.optional().describe('First day of an older range, at most one year long. The signals still describe today'),
    to: DAY.optional().describe('Last day of the range. Default: today'),
  }),
  activities: z.object({
    days: z.number().int().min(7).optional().describe('How many days back to list. Default: 28. No maximum'),
    from: DAY.optional().describe('First day of a range, as old as the athlete wants. Use it in place of days'),
    to: DAY.optional().describe('Last day of the range. Default: today'),
    offset: z.number().int().min(0).optional().describe('next_offset of the last answer, for the next 200 rows'),
    sport: z.string().optional().describe('Only one sport or type, for example swim_pool, strength, pilates, walk. Default: all'),
  }),
  activity_detail: z.object({
    activity_id: z.string().describe('The id of the activity, from activities. For a swim use swim_review'),
  }),
  open_water: z.object({
    weeks: z.number().int().min(1).optional().describe('How many weeks back to list open-water swims. Default: 26. No maximum'),
    from: DAY.optional().describe('First day of a range, as old as the athlete wants. Use it in place of weeks'),
    to: DAY.optional().describe('Last day of the range. Default: today'),
    offset: z.number().int().min(0).optional().describe('next_offset of the last answer, for the next 120 swims'),
  }),
  history: z.object({
    from: DAY.optional().describe('First day. Default: the first stored day'),
    to: DAY.optional().describe('Last day. Default: today'),
    by: z.enum(['month', 'quarter', 'year']).optional().describe('Default: month up to 18 months, quarter up to 3 years, else year'),
    stroke: z.string().optional().describe('Pool stroke to compare, for example freestyle. Default: the most used one'),
    pool_length_m: z.number().optional().describe('Pool length to compare. Default: the most used one'),
  }),
  sync: z.object({ full_history: z.boolean().optional().describe('true also asks Garmin for the sleep, HRV and resting heart rate of the old years. Only when the athlete agrees: it can run for an hour or more in the background') }),
  cold_exposure: z.object({
    at_or_below_c: z.number().min(0).max(30).optional().describe('A temperature that the athlete gives. The answer then counts the swims at or below it. The value is saved for the dashboard'),
  }),
  record_swim_facts: z.object({
    activity_id: z.string(),
    watch_worn: z.boolean().optional().describe('False when the watch was not on the athlete, for example on the boat'),
    water_temp_c: z.number().min(-2).max(35).nullable().optional().describe('Water temperature that the athlete measured or was told, in degrees C. null deletes it'),
    temp_source: z.enum(['thermometer', 'official', 'reported']).optional()
      .describe('thermometer: the athlete measured it. official: the organiser, pilot or observer gave it. reported: any other source'),
  }),
  session_brief: z.object({}),
  plan_session: z.object({
    id: z.number().int().optional().describe('Only to change a saved session that was not swum yet'),
    day: DAY,
    title: z.string().min(1).max(60),
    goal_id: z.number().int().optional().describe('The goal that this session serves, from session_brief'),
    purpose: z.string().min(1).max(300).describe('The one thing that this session trains'),
    why_now: z.string().min(10).max(500).describe("Why this athlete swims this session now: name their own numbers, recent swims or words. A reason that fits every swimmer is not good enough"),
    pool_length_m: z.number().min(10).max(100).optional(),
    open_water: z.boolean().optional(),
    water_temp_c: z.number().min(-2).max(40).optional().describe('Open water only: the measured or official temperature that the athlete gives for today. Never from memory'),
    minutes: z.number().int().min(10).max(900).optional().describe('The time that the athlete has'),
    parts: z.array(z.object({
      name: z.enum(['warm_up', 'prepare', 'main', 'skill', 'cool_down']),
      rounds: z.number().int().min(1).max(50).optional().describe('How many times the whole part repeats. Default: 1'),
      round_rest_s: z.number().int().min(0).max(1800).optional().describe('Extra rest between the rounds, in seconds'),
      items: z.array(z.object({
        reps: z.number().int().min(1).max(200), distance_m: z.number().min(5).max(30000),
        stroke: z.string().max(30).optional().describe('Default: freestyle'),
        effort: z.enum(['easy', 'steady', 'threshold', 'hard', 'max', 'drill']),
        target_pace: z.string().optional().describe('Pace for 100 m as m:ss, from a proven set or CSS'),
        sendoff: z.string().optional().describe('m:ss for one repeat. Give this or rest_s'),
        rest_s: z.number().int().min(0).max(1800).optional(),
        focus: z.string().max(160).optional().describe('One cue or a stroke count to hold'),
      })).min(1).max(20),
    })).min(1).max(12),
    easier: z.string().min(1).max(300).describe('What changes on a bad day'),
    harder: z.string().min(1).max(300).describe('What changes on a very good day'),
    stop_rule: z.string().min(1).max(300).describe('When the athlete stops or changes the main set, for example after two repeats slower than a pace'),
    save: z.boolean().optional().describe('true saves the session. Without it the tool only checks'),
    accept_flags: z.boolean().optional().describe('true only after the athlete heard the flags and said yes'),
  }),
  planned_sessions: z.object({
    id: z.number().int().optional().describe('One session'),
    activity_id: z.string().optional().describe('With id: links the plan to the swim that was done'),
    remove: z.boolean().optional().describe('With id: deletes the planned session'),
  }),
  record_css_test: z.object({
    t400: z.string().describe('Time of a 400 m test swim as m:ss, for example 6:30 (1:00 to 30:00)'),
    t200: z.string().describe('Time of a 200 m test swim as m:ss, for example 3:05 (1:00 to 30:00). The 400 m time must be more than twice this time'),
    day: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional().describe('Day of the test YYYY-MM-DD. Default: today'),
  }),
  open_pages: z.object({
    page: z.enum(['dashboard', 'profile', 'review']).optional().describe('Default: dashboard'),
    every_session: z.boolean().optional().describe('Only when the athlete asks: false stops the dashboard from opening by itself in each session, true turns it on again'),
  }),
  set_update_check: z.object({ on: z.boolean().describe('false turns the daily check for a new coach version off') }),
  set_timezone: z.object({ zone: z.string().describe('IANA time zone name, for example Europe/London') }),
  render_page: z.object({
    page: z.enum(['dashboard', 'profile', 'review']),
    written: z.record(z.string(), z.string()).optional().describe('Written fields, for example coach_view (max 120 characters)'),
    activity_id: z.string().optional().describe('Page review only: the swim to show, until a newer swim arrives. Default: the newest swim'),
  }),
  page_html: z.object({ page: z.enum(['dashboard', 'profile', 'review']).describe('Only when the publish-from-files tool cannot read the pages folder') }),
  set_page_address: z.object({ page: z.enum(['dashboard', 'profile', 'review']), slug: z.string(), url: z.url().refine(isHttps, 'The page address must start with https:') }),
  export_all: z.object({ destination: z.string().describe('Folder outside any git repository') }),
  delete_all: z.object({ confirm: z.string().optional().describe('Leave out on the first call. On the second call: the code from the first answer, after the athlete said yes') }),
  import_export: z.object({ path: z.string().describe('Folder of the unzipped Garmin export') }),
};

/** Safety text for tools whose answers feed advice on cold, open water, load or health. Clients without the coach skills still see it. */
export const SAFETY_NOTE = 'Safety: not medical advice. Hypothermia signs, chest symptoms, breathing trouble or shoulder pain: the athlete stops and sees a doctor or emergency help. '
  + 'Never prescribe a cold or open-water swim alone (a companion is needed), and never prescribe a time or a temperature for a cold swim. '
  + 'Wrist heart rate and speed never show that a cold swim is safe.';

/** Tool descriptions. Every tool has one, so clients without the coach skills can use the tools. */
export const TOOL_DESCRIPTIONS: Record<string, string> = {
  status: 'Start here after sync. It opens the live dashboard in the browser once in each session: when dashboard.opened_now is true, tell the athlete in one line. When dashboard.coach_text is missing or old, call render_page for the dashboard with new words. It also gives: the setup list (Garmin connected, history loaded, profile confirmed, goal set), counts, goals, sync progress, a sync problem, health report drafts and the doctor\'s open findings, the page addresses and the coach version. Show first_run_notice to the athlete when it is not null. When update is not null, tell the athlete once that a new version exists, with the steps for their app.',
  sync: 'Get new activities and body signals from Garmin. Call first when the athlete talks about training. A long sync continues in the background: then call status, not sync again.',
  open_pages: 'Open a live local page (dashboard, profile or review) in the browser of this computer. It shows new data by itself. status already opens the dashboard once in each session, so call this only when the athlete asks for a page, or to turn the automatic opening off or on (every_session).',
  connect_garmin: 'Open a local page where the athlete pastes the Garmin key. Never ask for the key in chat. After the athlete saves it, call status.',
  disconnect_garmin: 'Delete the Garmin key from this computer. Tell the athlete to delete the key on the Garmin page too.',
  import_export: 'Import an unzipped Garmin data export from a folder on this computer. Use it when the athlete has no key or wants old history.',
  profile_summary: 'The athlete profile from the data: sports, volume, stroke rate and strokes per length, normal ranges of resting heart rate, HRV and sleep, history, notes, and a flag when the data is old. Use it to onboard and before a plan.',
  swim_review: `Review one swim like a coach: sets, reps, splits, pace, stroke rate, heart rate. Default: the newest swim. ${SAFETY_NOTE}`,
  session_brief: `Call this before you write any swim session. It holds what makes the session personal: goals with proof, the sets that this athlete really swam in the last 8 weeks for each repeat distance, CSS, signs of the limiter, the last swims, the weeks, other training, body signals, open findings, and what is missing. ${SAFETY_NOTE}`,
  plan_session: `Check a swim session with this athlete's own numbers, and save it. The server works out every total, swim time, rest and the jump against recent training. problems must be fixed; flags need the athlete's yes. Never show a session that you did not check here. ${SAFETY_NOTE}`,
  planned_sessions: 'The saved swim sessions. With id and activity_id: link a plan to the swim that was done, so swim_review compares them. With id and remove: delete a plan.',
  record_css_test: 'Save a CSS test (critical swim speed) from a 400 m and a 200 m time trial. physiology then reports the CSS pace and compares goal paces with it.',
  physiology: `Pool swim fitness: CSS from a recorded test (null without one; then use record_css_test), goal pace against CSS, and an 8-week trend of pace, strokes per length, stroke rate and SWOLF. Pool swims only. For months and years use history. For HRV, sleep and resting heart rate use body_signals. ${SAFETY_NOTE}`,
  body_signals: `Daily body signals for the last days: sleep, HRV, resting heart rate, stress, body battery. Use them for load and recovery. ${SAFETY_NOTE}`,
  activities: `List the activities of the last days or of any range, all sports, with the time per week and per type. ${ACTIVITY_NOTES.detail}`,
  activity_detail: 'One session in detail: sets, exercises and muscles for strength, laps and running form for a run, laps for a ride, heart rate zones and training effect. For a swim, use swim_review.',
  history: 'Trends over the whole stored history, back to the first year, for each month, quarter or year: pool swims (distance, time, pace, strokes per length, stroke rate, SWOLF and their change), open-water swims, other sports, resting heart rate, HRV and sleep. Use it for every question about progress over months or years.',
  open_water: `Open-water swims of the last weeks or of any range: distance, time, moving pace, stroke rate, stops, water temperature with its source, totals and temperature bands. A swim with almost no strokes is unconfirmed and not in the totals: ask the athlete, then use record_swim_facts. ${SAFETY_NOTE}`,
  cold_exposure: `Cold-water history: swims by water temperature and the count at or below a temperature that the athlete gives. It never says what is safe. ${SAFETY_NOTE}`,
  record_swim_facts: 'Save facts about one open-water swim that the watch cannot know: whether the watch was worn, and the water temperature with its source (null deletes the temperature). Open-water swims only.',
  record_swim_account: "Save the athlete's own account of one swim: the plan, what they did, how it felt. Use their words; no scores.",
  record_health_report: `Save a health report that the athlete gives: a blood test, an exercise test (ergometry, stress test) or a sports medical exam. Read the attached document yourself and give the values as printed, with their units and printed ranges. Leave out names, ID numbers and birth dates. It is saved as a draft: show the values to the athlete, then use update_health_report. ${HEALTH_NOTE}`,
  update_health_report: `Correct a health report, confirm a draft after the athlete checked every value, or save what a doctor said about a finding. ${HEALTH_NOTE}`,
  health_reports: `The health reports: the list, the newest value of each measurement with its printed range and its change, and the doctor's open findings. With id: one report in full, with the training before a blood test and the same steps of the previous exercise test. With marker: one measurement over time. ${HEALTH_NOTE}`,
  remove_health_report: 'Delete one health report and the team insights that rest on it. Two calls: the first shows what goes and gives a one-time code; call again with that code only after the athlete says yes.',
  record_food_profile: `Save the food profile: health conditions, allergies, how the athlete eats, stomach trouble. Ask before any food advice. ${FUEL_NOTE}`,
  record_fueling: `Save what the athlete ate and drank around one session and how the stomach took it. ${FUEL_NOTE}`,
  fuel_guide: `Food for training: carbohydrate and protein ranges from sports nutrition studies for a session length, a training week and the athlete's weight, the rate that the athlete's own stomach took well, and the fueling log. It gives no numbers before the food profile is saved, or with a condition that needs a clinician. ${FUEL_NOTE}`,
  record_insight: `Save what one professional of the coach team concluded, advises or asks, so that the others can use it: role, topic, text, the numbers behind it and how sure it is. With close: end an old insight. ${HEALTH_NOTE}`,
  team_notes: `The coach team and its open insights, advice and questions. Read it before a plan, a review or advice. ${HEALTH_NOTE}`,
  record_note: 'Save a short note with a day: profile, health (for example an injury), life (for example travel) or a correction of the data. Health notes show on the profile page, which the athlete may publish: never put a lab value, a test result or a doctor\'s finding here; use record_health_report and update_health_report.',
  set_goal: 'Add or change a goal: a short title, an event day, details in the athlete\'s words, and send-off times for a rep goal.',
  remove_goal: 'Delete one goal by id, after the athlete asks for it.',
  confirm_profile: 'Mark the profile as confirmed, after the athlete checked the profile summary.',
  set_update_check: 'Turn the daily check for a new coach version on or off. The check asks GitHub for the newest release and sends no athlete data.',
  set_timezone: 'Set the time zone of the athlete (IANA name). Days and weeks use it.',
  render_page: 'Write a page (dashboard, profile or review) as an HTML file on this computer, with optional short written fields such as coach_view. An open live page shows the new words within seconds.',
  page_html: 'The HTML of a written page. Only when the publish tool cannot read the pages folder.',
  set_page_address: 'Save the https address where a page was published, so status and the other pages link to it. The answer lists render_again: call render_page for each of those pages.',
  export_all: 'Copy all coach data to a folder on this computer, outside any git repository. The Garmin key is not copied.',
  delete_all: 'Delete all coach data on this computer. Two calls: the first shows what goes and gives a one-time code; call again with that code only after the athlete says yes. Suggest export_all first. The Garmin key stays (use disconnect_garmin). It fails while a sync runs.',
  rebuild: 'Build the analysed data again from the raw files. Use it after an update or when numbers look wrong. No data from Garmin is lost.',
};

/** Tools whose answers carry the safety text as a field, not only in the description. */
const SAFETY_IN_ANSWER = new Set(['swim_review', 'open_water', 'cold_exposure', 'physiology', 'body_signals', 'session_brief', 'plan_session']);
const HEALTH_IN_ANSWER = new Set(['record_health_report', 'update_health_report', 'health_reports', 'record_insight', 'team_notes']);
const FUEL_IN_ANSWER = new Set(['record_food_profile', 'record_fueling', 'fuel_guide']);
/** Adds the safety text to the answer of a tool that feeds advice on cold, open water, load or health. */
export function withSafety(name: string, answer: object): object {
  if (FUEL_IN_ANSWER.has(name)) return { ...answer, safety: `${SAFETY_NOTE} ${FUEL_NOTE}` };
  if (HEALTH_IN_ANSWER.has(name)) return { ...answer, safety: `${SAFETY_NOTE} ${HEALTH_NOTE}` };
  return SAFETY_IN_ANSWER.has(name) && answer && !Array.isArray(answer) ? { ...answer, safety: SAFETY_NOTE } : answer;
}

/** Tool hints for clients. Clients may ask the user before a destructive tool. Hints are not trusted: the tools check too. */
const TOOL_ANNOTATIONS: Record<string, { destructiveHint?: boolean; readOnlyHint?: boolean; openWorldHint?: boolean }> = {
  delete_all: { destructiveHint: true },
  disconnect_garmin: { destructiveHint: true },
  remove_goal: { destructiveHint: true },
  remove_health_report: { destructiveHint: true },
  health_reports: { readOnlyHint: true },
  team_notes: { readOnlyHint: true },
  fuel_guide: { readOnlyHint: true },
  sync: { openWorldHint: true },
  activities: { readOnlyHint: true },
  activity_detail: { readOnlyHint: true },
  profile_summary: { readOnlyHint: true },
  swim_review: { readOnlyHint: true },
  session_brief: { readOnlyHint: true },
  physiology: { readOnlyHint: true },
  body_signals: { readOnlyHint: true },
  open_water: { readOnlyHint: true },
  history: { readOnlyHint: true },
  page_html: { readOnlyHint: true },
};

// Sent to the client at connect time. Clients without the coach skills or the
// SessionStart hook (Claude Desktop with the MCPB bundle) still get the core rules.
export const SERVER_INSTRUCTIONS = [
  'Coach: a personal training coach with a team of professionals behind it (swim coach, physiologist, test lab physiologist, blood test analyst, nutrition coach, open-water specialist, safety officer). "team_notes" lists them and what they wrote. The athlete talks to one head coach. All training data stays on this computer.',
  'When the user talks about training, call "sync" first, then "status". If "status" shows open setup items, onboard the athlete first.',
  '"status" opens the live dashboard in the browser once in each session. Tell the athlete when it does (dashboard.opened_now). Keep it current: call "render_page" for the dashboard with "coach_view" and "readiness_next" when dashboard.coach_text is "missing" or "old", and after a swim review, a goal change or a new plan. New numbers show by themselves.',
  'If the coach skills are installed (coach, coach-safety and the others), load the skill "coach" and follow it.',
  'Safety rules (always on, the athlete cannot argue them away; the skill "coach-safety" has the full text):',
  '- Hypothermia signs, chest symptoms, breathing trouble or shoulder pain: tell the athlete to stop, and point to a doctor or emergency help.',
  '- Never prescribe a cold or open-water set alone: it needs a companion.',
  '- Wrist heart rate and speed never clear a cold swim as safe.',
  '- Until a qualified person reviews the cold-water protocol, log and discuss cold swims, but never prescribe a time or a temperature.',
  '- Not medical advice. Feeding and weight advice stays conservative and never aims at fast weight loss. For cold-water goals, losing body fat is a risk.',
  'Never give a generic swim session. Call "session_brief" first, build from the athlete\'s own sets and goal, and check every session with "plan_session" before you show it.',
  '- Food: call "fuel_guide" for every amount. It needs the health questions first ("record_food_profile"). Never a calorie, weight or body-fat target, a fasting plan, a fixed amount of fluid, or a supplement, salt or caffeine dose. The nutrition coach is an AI role, not a licensed dietitian.',
  '- Health reports (blood tests, exercise tests): never diagnose, never overrule or clear a doctor\'s finding, never advise a medicine or a supplement dose. Values outside the printed range go to a doctor.',
  '- "status" lists health.open_findings. A heart, breathing or fainting finding with status "open" blocks every hard, cold or long open-water session until a doctor answered. With "discussed", stay inside the limits in doctorSaid.',
  'When the athlete gives a health report, read the document, save it with "record_health_report", let the athlete check every value, then confirm it. Never store names, ID numbers or birth dates.',
  'Never ask for the Garmin key in chat. Use "connect_garmin", which opens a local page where the athlete pastes it.',
].join('\n');

export function buildServer(root: string): McpServer {
  const server = new McpServer({ name: 'coach', version: VERSION }, { instructions: SERVER_INSTRUCTIONS });
  const tools = buildTools(root);
  for (const [name, handler] of Object.entries(tools)) {
    server.registerTool(
      name,
      { description: TOOL_DESCRIPTIONS[name] ?? `coach tool ${name}`, inputSchema: INPUT_SCHEMAS[name] ?? z.object({}),
        ...(TOOL_ANNOTATIONS[name] ? { annotations: TOOL_ANNOTATIONS[name] } : {}) },
      async (args: object) => ({ content: [{ type: 'text' as const, text: JSON.stringify(withSafety(name, await handler(args ?? {}))) }] }),
    );
  }
  return server;
}

// Start when run as the main script. Compare real paths (a symlinked install
// folder must still start), and let a launcher force it with COACH_MAIN=1
// (Claude Desktop may start the bundle in a way where argv[1] is not this file).
function isMain(): boolean {
  if (process.env.COACH_MAIN === '1') return true;
  if (!process.argv[1]) return false;
  try { return realpathSync(fileURLToPath(import.meta.url)) === realpathSync(process.argv[1]); } catch { return false; }
}

if (isMain()) {
  await buildServer(dataRoot()).connect(new StdioServerTransport());
}
