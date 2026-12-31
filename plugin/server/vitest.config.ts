import { defineConfig } from 'vitest/config';

// Tests never read the real Garmin key of the computer they run on.
// global-tmp.ts puts every test temp folder in one run folder and deletes it after the run.
export default defineConfig({
  test: {
    env: { COACH_GARMIN_KEY_FILE: '/nonexistent/coach-test/no-key' },
    globalSetup: ['./test/global-tmp.ts'],
  },
});
