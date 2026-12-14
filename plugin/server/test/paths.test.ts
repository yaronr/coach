import { expect, test } from 'vitest';
import { dataRoot, paths } from '../src/paths.js';

test('data root defaults to ~/.coach', () => {
  expect(dataRoot({ HOME: '/h' })).toBe('/h/.coach');
});
test('COACH_DATA_DIR overrides the default', () => {
  expect(dataRoot({ HOME: '/h', COACH_DATA_DIR: '/x' })).toBe('/x');
});
test('paths lays out the data root', () => {
  expect(paths('/r')).toEqual({
    raw: '/r/raw', analyzedDb: '/r/analyzed.db', recordsDb: '/r/records.db',
    pages: '/r/pages', settings: '/r/settings.json',
  });
});
