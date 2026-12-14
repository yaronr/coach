import { defineConfig } from 'vitest/config';

// Tests never read the real Garmin key of the computer they run on.
export default defineConfig({ test: { env: { COACH_GARMIN_KEY_FILE: '/nonexistent/coach-test/no-key' } } });
