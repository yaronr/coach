import type { RecordsStore } from './store/records.js';
import { VERSION } from './version.js';

/** Where the newest release is announced. The check sends no athlete data: GitHub sees only a request from this computer. */
export const RELEASES_API = 'https://api.github.com/repos/yaronr/coach/releases/latest';
export const RELEASES_PAGE = 'https://github.com/yaronr/coach/releases/latest';
const DAY_MS = 24 * 60 * 60 * 1000;

/** Gets the tag of the newest release, for example "v0.2.0". Null when it cannot. */
export type LatestRelease = () => Promise<string | null>;

export const githubLatest: LatestRelease = async () => {
  try {
    const res = await fetch(RELEASES_API, {
      headers: { accept: 'application/vnd.github+json', 'user-agent': 'coach-update-check' },
      signal: AbortSignal.timeout(5000),
    });
    if (!res.ok) return null;
    const body = (await res.json()) as { tag_name?: unknown };
    return typeof body.tag_name === 'string' ? body.tag_name : null;
  } catch {
    return null;
  }
};

/** "v1.2.3" or "1.2.3" to [1, 2, 3]. Null for anything else, pre-releases included. */
export function parseVersion(v: string): [number, number, number] | null {
  const m = /^v?(\d+)\.(\d+)\.(\d+)$/.exec(v.trim());
  return m ? [Number(m[1]), Number(m[2]), Number(m[3])] : null;
}

export function isNewer(latest: string, current: string): boolean {
  const a = parseVersion(latest);
  const b = parseVersion(current);
  if (!a || !b) return false;
  for (let i = 0; i < 3; i++) if (a[i] !== b[i]) return a[i]! > b[i]!;
  return false;
}

export interface UpdateInfo {
  current: string;
  latest: string;
  release_page: string;
  how: Record<'claude_desktop' | 'claude_code' | 'other_apps', string>;
}

const HOW: UpdateInfo['how'] = {
  claude_desktop: 'Download coach.mcpb from the release page and open it. Then open Customize > Plugins and select Check for updates for the yaronr marketplace. Then start a new chat.',
  claude_code: 'Type /plugin marketplace update yaronr, then /plugin update coach@yaronr, then restart Claude Code.',
  other_apps: 'Download the ZIP from github.com/yaronr/coach again, replace the folder coach-main, copy the skill folders again and restart the app.',
};

export const UPDATE_CHECK_OFF = 'update_check_off';
const CHECKED_AT = 'update_checked_at';
const LATEST = 'update_latest';

/**
 * The update notice for status, from the saved result of the last check. At most once a day it starts a new check
 * in the background; the next status call shows its result. Never throws and never waits for the network.
 * Returns the started check so tests can wait for it.
 */
export function updateNotice(r: RecordsStore, latest: LatestRelease | null, now: Date, current = VERSION): { update: UpdateInfo | null; check: Promise<void> | null } {
  if (!latest || r.setting(UPDATE_CHECK_OFF) === 'true') return { update: null, check: null };
  const saved = r.setting(LATEST);
  const update = saved && isNewer(saved, current) ? { current, latest: saved.replace(/^v/, ''), release_page: RELEASES_PAGE, how: HOW } : null;
  const at = Date.parse(r.setting(CHECKED_AT) ?? '');
  if (Number.isFinite(at) && now.getTime() - at < DAY_MS && now.getTime() >= at) return { update, check: null };
  // Save the time first, so a failing network gives one try a day, not one per call.
  r.setSetting(CHECKED_AT, now.toISOString());
  const check = latest().then((tag) => { if (tag && parseVersion(tag)) r.setSetting(LATEST, tag); }, () => {}).catch(() => {});
  return { update, check };
}

/** The default check: off in tests and when COACH_UPDATE_CHECK=off. */
export function defaultLatest(env: NodeJS.ProcessEnv = process.env): LatestRelease | null {
  if (env.VITEST || env.NODE_ENV === 'test' || env.COACH_UPDATE_CHECK === 'off') return null;
  return githubLatest;
}
