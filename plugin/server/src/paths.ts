import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

export function dataRoot(env: NodeJS.ProcessEnv = process.env): string {
  if (env.COACH_DATA_DIR) return env.COACH_DATA_DIR;
  return join(env.HOME ?? env.USERPROFILE ?? homedir(), '.coach');
}

export function paths(root: string) {
  return {
    raw: join(root, 'raw'),
    analyzedDb: join(root, 'analyzed.db'),
    recordsDb: join(root, 'records.db'),
    pages: join(root, 'pages'),
    settings: join(root, 'settings.json'),
  };
}

export function templatesDir(env: NodeJS.ProcessEnv = process.env): string {
  if (env.CLAUDE_PLUGIN_ROOT) return join(env.CLAUDE_PLUGIN_ROOT, 'templates');
  let dir = dirname(fileURLToPath(import.meta.url));
  for (;;) {
    const candidate = join(dir, 'templates');
    if (existsSync(candidate)) return candidate;
    const parent = dirname(dir);
    if (parent === dir) return join(dirname(fileURLToPath(import.meta.url)), 'templates');
    dir = parent;
  }
}
