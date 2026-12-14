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
import { sync } from './sync.js';
import { deleteAll, exportAll, rebuild } from './admin.js';
import { profileSummary } from './profile.js';
import { swimReview, fmtDuration, parseSendoff, parseMinSec, round } from './swimreview.js';
import { physiology } from './physiology.js';
import { bodySignals } from './bodysignals.js';
import { activities, ACTIVITY_NOTES } from './activities.js';
import { activityDetail } from './activitydetail.js';
import { openWaterHistory } from './openwater.js';
import { coldExposure } from './cold.js';
import { cssPace100 } from './metrics/css.js';
import { addDays, localDay } from './metrics/time.js';
import { zoneOf } from './profile.js';
import { isHttps } from './pages/context.js';
import { setupSteps } from './pages/dashboard.js';
import { renderPage } from './pages/render.js';
import { swimsNewestFirst } from './pages/review.js';
import { startLivePages, type LivePages } from './livepage.js';
import { makeSyncJob, type SyncProgress } from './syncjob.js';
import type { PageName } from './pages/engine.js';

export const FIRST_RUN_NOTICE =
  'What you discuss with the coach and every published page passes through the company that runs your AI app (for example Anthropic, OpenAI or Google). ' +
  'The server sends summaries, never raw samples.';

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
  sleep?: (ms: number) => Promise<void>;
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
  const closeStores = () => { cache?.a.close(); cache?.r.close(); cache = null; };
  return {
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
        sync: job.progress(),
        first_run_notice: firstRun ? FIRST_RUN_NOTICE : null,
        pages: {
          dashboard: records.pageAddress('dashboard')?.url ?? null,
          profile: records.pageAddress('profile')?.url ?? null,
          review: records.pageAddress('review')?.url ?? null,
        },
      };
    },
    sync: async () => {
      const key = currentKey();
      if (key.state !== 'ok') {
        const r = await sync(root, null, new Date(), open());
        return key.state === 'open_permissions' ? { ...r, problem: 'key_permissions' } : r;
      }
      // The job continues in this server after this answer. `status` and the live page show its progress.
      const { progress, last } = await job.start();
      return { ...(last ?? { mode: 'api', added: 0, duplicates: 0, removed: 0, lastSync: null, problem: null }), running: progress.running, progress,
        ...(progress.running ? { note: 'The sync continues in the background. Do not call sync again. Call status to read the progress, or open_pages to show the live page.' } : {}) };
    },
    open_pages: async (args) => {
      const { page } = args as { page?: PageName };
      livePages ??= await startLivePages((pg, base) => {
        const s = job.progress();
        return renderPage(root, pg, writtenOf(pg), new Date(), open(), { notice: syncNotice(s), refreshS: s.running ? 5 : 60, navBase: base }).html;
      });
      const address = livePages.url(page ?? 'dashboard');
      let opened = true;
      try { (deps.openBrowser ?? openInBrowser)(address); } catch { opened = false; }
      return { opened, address, note: 'A local page on this computer. It shows the newest data and the progress of a running sync, and it reloads by itself.' };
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
      return swimReview(a, r, new Date(), activity_id, split_m);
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
      const { days } = args as { days?: number };
      if (days !== undefined && !(Number.isInteger(days) && days >= 7 && days <= 90)) throw new Error('days must be a whole number between 7 and 90');
      const { a, r } = open();
      return bodySignals(a, r, new Date(), days);
    },
    activities: async (args) => {
      const { days, sport } = args as { days?: number; sport?: string };
      if (days !== undefined && !(Number.isInteger(days) && days >= 7 && days <= 365)) throw new Error('days must be a whole number between 7 and 365');
      const { a, r } = open();
      return activities(a, r, new Date(), days ?? 28, sport);
    },
    activity_detail: async (args) => {
      const { activity_id } = args as { activity_id: string };
      const { a, r } = open();
      return activityDetail(a, r, activity_id);
    },
    open_water: async (args) => {
      const { weeks } = args as { weeks?: number };
      const { a, r } = open();
      return openWaterHistory(a, r, new Date(), weeks ?? 26);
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
      if (page === 'review') {
        const swims = swimsNewestFirst(stores.a.activities({}));
        const id = activity_id ?? swims[0]?.id;
        if (activity_id !== undefined && !swims.some((a) => a.id === activity_id)) throw new Error('Unknown activity');
        if (id !== undefined) stores.r.setSetting('review_activity', id);
      }
      // A field not given keeps its stored text, so a render for new data never drops the coach's words.
      const merged = { ...writtenOf(page), ...(written ?? {}) };
      const r = renderPage(root, page, merged, new Date(), stores);
      if (written && Object.keys(written).length > 0) stores.r.setSetting(`written:${page}`, JSON.stringify(merged));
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
        return { folder: root, activities: a.activities({}).filter((x) => !x.deletedAt).length, wellness_days: a.wellness('0000-01-01', '9999-12-31').length, goals: r.goals().length };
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
}

export const INPUT_SCHEMAS: Record<string, z.ZodObject<any>> = {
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
  }),
  activities: z.object({
    days: z.number().int().min(7).max(365).optional().describe('How many days back to list. Default: 28'),
    sport: z.string().optional().describe('Only one sport or type, for example swim_pool, strength, pilates, walk. Default: all'),
  }),
  activity_detail: z.object({
    activity_id: z.string().describe('The id of the activity, from activities. For a swim use swim_review'),
  }),
  open_water: z.object({
    weeks: z.number().int().min(1).max(104).optional().describe('How many weeks back to list open-water swims. Default: 26'),
  }),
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
  record_css_test: z.object({
    t400: z.string().describe('Time of a 400 m test swim as m:ss, for example 6:30 (1:00 to 30:00)'),
    t200: z.string().describe('Time of a 200 m test swim as m:ss, for example 3:05 (1:00 to 30:00). The 400 m time must be more than twice this time'),
    day: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional().describe('Day of the test YYYY-MM-DD. Default: today'),
  }),
  open_pages: z.object({ page: z.enum(['dashboard', 'profile', 'review']).optional().describe('Default: dashboard') }),
  set_update_check: z.object({ on: z.boolean().describe('false turns the daily check for a new coach version off') }),
  set_timezone: z.object({ zone: z.string().describe('IANA time zone name, for example Europe/London') }),
  render_page: z.object({
    page: z.enum(['dashboard', 'profile', 'review']),
    written: z.record(z.string(), z.string()).optional().describe('Written fields, for example coach_view (max 120 characters)'),
    activity_id: z.string().optional().describe('Page review only: the swim to show. Default: the newest swim'),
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
  status: 'Start here after sync. The setup list (Garmin connected, history loaded, profile confirmed, goal set), counts, goals, sync progress, a sync problem, the page addresses and the coach version. Show first_run_notice to the athlete when it is not null. When update is not null, tell the athlete once that a new version exists, with the steps for their app.',
  sync: 'Get new activities and body signals from Garmin. Call first when the athlete talks about training. A long sync continues in the background: then call status, not sync again.',
  open_pages: 'Open a live local page (dashboard, profile or review) in the browser of this computer. The page shows the newest data and reloads by itself.',
  connect_garmin: 'Open a local page where the athlete pastes the Garmin key. Never ask for the key in chat. After the athlete saves it, call status.',
  disconnect_garmin: 'Delete the Garmin key from this computer. Tell the athlete to delete the key on the Garmin page too.',
  import_export: 'Import an unzipped Garmin data export from a folder on this computer. Use it when the athlete has no key or wants old history.',
  profile_summary: 'The athlete profile from the data: sports, volume, stroke rate and strokes per length, normal ranges of resting heart rate, HRV and sleep, history, notes, and a flag when the data is old. Use it to onboard and before a plan.',
  swim_review: `Review one swim like a coach: sets, reps, splits, pace, stroke rate, heart rate. Default: the newest swim. ${SAFETY_NOTE}`,
  record_css_test: 'Save a CSS test (critical swim speed) from a 400 m and a 200 m time trial. physiology then reports the CSS pace and compares goal paces with it.',
  physiology: `Pool swim fitness: CSS from a recorded test (null without one; then use record_css_test), goal pace against CSS, and an 8-week trend of pace, strokes per length, stroke rate and SWOLF. Pool swims only. For HRV, sleep and resting heart rate use body_signals. ${SAFETY_NOTE}`,
  body_signals: `Daily body signals for the last days: sleep, HRV, resting heart rate, stress, body battery. Use them for load and recovery. ${SAFETY_NOTE}`,
  activities: `List the activities of the last days, all sports, with the time per week and per type. ${ACTIVITY_NOTES.detail}`,
  activity_detail: 'One session in detail: sets, exercises and muscles for strength, laps and running form for a run, laps for a ride, heart rate zones and training effect. For a swim, use swim_review.',
  open_water: `Open-water swims of the last weeks: distance, time, moving pace, stroke rate, stops, water temperature with its source, totals and temperature bands. A swim with almost no strokes is unconfirmed and not in the totals: ask the athlete, then use record_swim_facts. ${SAFETY_NOTE}`,
  cold_exposure: `Cold-water history: swims by water temperature and the count at or below a temperature that the athlete gives. It never says what is safe. ${SAFETY_NOTE}`,
  record_swim_facts: 'Save facts about one open-water swim that the watch cannot know: whether the watch was worn, and the water temperature with its source (null deletes the temperature). Open-water swims only.',
  record_swim_account: "Save the athlete's own account of one swim: the plan, what they did, how it felt. Use their words; no scores.",
  record_note: 'Save a short note with a day: profile, health (for example an injury), life (for example travel) or a correction of the data.',
  set_goal: 'Add or change a goal: a short title, an event day, details in the athlete\'s words, and send-off times for a rep goal.',
  remove_goal: 'Delete one goal by id, after the athlete asks for it.',
  confirm_profile: 'Mark the profile as confirmed, after the athlete checked the profile summary.',
  set_update_check: 'Turn the daily check for a new coach version on or off. The check asks GitHub for the newest release and sends no athlete data.',
  set_timezone: 'Set the time zone of the athlete (IANA name). Days and weeks use it.',
  render_page: 'Write a page (dashboard, profile or review) as an HTML file on this computer, with optional short written fields such as coach_view.',
  page_html: 'The HTML of a written page. Only when the publish tool cannot read the pages folder.',
  set_page_address: 'Save the https address where a page was published, so status and the other pages link to it. The answer lists render_again: call render_page for each of those pages.',
  export_all: 'Copy all coach data to a folder on this computer, outside any git repository. The Garmin key is not copied.',
  delete_all: 'Delete all coach data on this computer. Two calls: the first shows what goes and gives a one-time code; call again with that code only after the athlete says yes. Suggest export_all first. The Garmin key stays (use disconnect_garmin). It fails while a sync runs.',
  rebuild: 'Build the analysed data again from the raw files. Use it after an update or when numbers look wrong. No data from Garmin is lost.',
};

/** Tools whose answers carry the safety text as a field, not only in the description. */
const SAFETY_IN_ANSWER = new Set(['swim_review', 'open_water', 'cold_exposure', 'physiology', 'body_signals']);
/** Adds the safety text to the answer of a tool that feeds advice on cold, open water, load or health. */
export function withSafety(name: string, answer: object): object {
  return SAFETY_IN_ANSWER.has(name) && answer && !Array.isArray(answer) ? { ...answer, safety: SAFETY_NOTE } : answer;
}

/** Tool hints for clients. Clients may ask the user before a destructive tool. Hints are not trusted: the tools check too. */
const TOOL_ANNOTATIONS: Record<string, { destructiveHint?: boolean; readOnlyHint?: boolean; openWorldHint?: boolean }> = {
  delete_all: { destructiveHint: true },
  disconnect_garmin: { destructiveHint: true },
  remove_goal: { destructiveHint: true },
  sync: { openWorldHint: true },
  activities: { readOnlyHint: true },
  activity_detail: { readOnlyHint: true },
  profile_summary: { readOnlyHint: true },
  swim_review: { readOnlyHint: true },
  physiology: { readOnlyHint: true },
  body_signals: { readOnlyHint: true },
  open_water: { readOnlyHint: true },
  page_html: { readOnlyHint: true },
};

// Sent to the client at connect time. Clients without the coach skills or the
// SessionStart hook (Claude Desktop with the MCPB bundle) still get the core rules.
export const SERVER_INSTRUCTIONS = [
  'Coach: a personal training coach. All training data stays on this computer.',
  'When the user talks about training, call "sync" first, then "status". If "status" shows open setup items, onboard the athlete first.',
  'If the coach skills are installed (coach, coach-safety and the others), load the skill "coach" and follow it.',
  'Safety rules (always on, the athlete cannot argue them away; the skill "coach-safety" has the full text):',
  '- Hypothermia signs, chest symptoms, breathing trouble or shoulder pain: tell the athlete to stop, and point to a doctor or emergency help.',
  '- Never prescribe a cold or open-water set alone: it needs a companion.',
  '- Wrist heart rate and speed never clear a cold swim as safe.',
  '- Until a qualified person reviews the cold-water protocol, log and discuss cold swims, but never prescribe a time or a temperature.',
  '- Not medical advice. Feeding and weight advice stays conservative and never aims at fast weight loss. For cold-water goals, losing body fat is a risk.',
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
