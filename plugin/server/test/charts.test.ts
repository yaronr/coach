import { expect, test } from 'vitest';
import { barChart } from '../src/charts/bars.js';
import { gauge, type GaugeOpts } from '../src/charts/gauge.js';
import { lineChart } from '../src/charts/lines.js';
import { sparkline } from '../src/charts/spark.js';
import { emptyChart, esc } from '../src/charts/svg.js';

const hrvGauge: GaugeOpts = { label: 'HRV', value: '49', unit: 'ms', min: 40, max: 70, v: 49, band: [54, 62],
  status: { kind: 'low', text: 'Below range' }, hint: 'Normal 54–62 · 26 of 28 days', aria: 'HRV 49 milliseconds, below your normal 54 to 62' };
const sleepGauge: GaugeOpts = { label: 'Sleep', value: '7.0', unit: 'hours', min: 5, max: 9, v: 7, band: [6.8, 7.3],
  status: { kind: 'ok', text: 'In range' }, aria: 'Sleep 7.0 hours' };
const vol = { id: 'c-vol', title: 'Weekly distance', value: '34.6', unit: 'km last week', chip: { kind: 'up' as const, text: '+12.5 km in 11 weeks' },
  bars: [{ label: 'a', v: 22.1, tip: 'w1' }, { label: '', v: 24, tip: 'w2' }, { label: 'Now', v: 9.9, partial: true, tip: 'w3' }],
  yMax: 40, yTicks: [0, 20, 40], legend: [{ cls: 'k-bar', text: 'Swum' }], table: { head: ['Week', 'km'], rows: [['a', 22.1]] } };
const line = { id: 'c-line', title: 'Load', value: '+4%', unit: 'above', pts: [1, 2, null, 3, 4] as (number | null)[],
  tips: ['a', 'b', 'c', 'd', 'e'], xLabels: ['a', '', '', '', 'e'], yMin: 0, yMax: 5, yTicks: [0, 5], band: [1, 2] as [number, number],
  legend: [{ cls: 'k-line', text: 'Series' }], table: { head: ['x', 'y'], rows: [['a', 1]] } };

test('gauge matches the stored file', async () => {
  await expect(gauge(hrvGauge)).toMatchFileSnapshot('./golden/gauge-hrv.svg');
});
test('the gauge geometry matches the mockup', () => {
  const g = gauge(hrvGauge);
  expect(g).toContain('<path class="trk" d="M14.0 58.0 A46 46 0 0 1 106.0 58.0"/>');
  expect(g).toContain('<path class="band" d="M55.2 12.3 A46 46 0 0 1 90.8 23.8"/>');
  expect(g).toContain('<circle class="mk" cx="33.0" cy="20.8" r="6.5"/>');
});
test('a gauge without a value has no marker and says so', () => {
  const g = gauge({ ...sleepGauge, v: null, status: { kind: 'none', text: 'Not enough data' } });
  expect(g).not.toContain('class="mk"');
  expect(g).toContain('Not enough data');
});
test('a goal gauge draws a filled arc', () => {
  expect(gauge({ ...sleepGauge, fill: true, band: null })).toContain('class="val"');
});
test('labels and written lines are escaped', () => {
  expect(barChart({ ...vol, title: '<script>x</script>' })).not.toContain('<script>');
  expect(esc(`<a href="x">&'`)).toBe('&lt;a href=&quot;x&quot;&gt;&amp;&#x27;');
});
test('every chart has a heading, a data table and a legend', () => {
  for (const c of [barChart(vol), lineChart(line)]) {
    expect(c).toContain('<h3 id=');
    expect(c).toContain('<details class="tbl"><summary>Numbers</summary><table>');
    expect(c).toContain('class="lg"');
    expect(c).toContain('aria-labelledby=');
  }
});
test('a bar with value zero draws no bar', () => {
  expect(barChart({ ...vol, bars: [{ label: 'a', v: 0, tip: 'zero' }, { label: 'b', v: 5, tip: 'five' }] })).not.toContain('zero');
});
test('a null point splits the polyline in two', () => {
  expect(lineChart(line).match(/<polyline class="ln"/g)).toHaveLength(2);
  expect(sparkline([1, 2, null, 3, 4], [1, 2]).match(/<polyline class="ln"/g)).toHaveLength(2);
});
test('the line chart has the right-side axis, the band and the end dot', () => {
  const c = lineChart(line);
  expect(c).toContain('<text class="ax" x="282"');
  expect(c).toContain('class="bandf"');
  expect(c).toContain('class="dot"');
});
test('no chart output contains "<script" or "http"', () => {
  for (const c of [gauge(hrvGauge), barChart(vol), lineChart(line), sparkline([1, 2, 3]), emptyChart('t', 'm', 'n')]) expect(c).not.toMatch(/<script|http/);
});

test('a point between two gaps gets a dot', () => {
  const o = { id: 'i', title: 'T', value: '1', unit: '', tips: ['a', 'b', 'c', 'd', 'e'], xLabels: ['', '', '', '', ''], yMin: 0, yMax: 2, yTicks: [0, 1, 2], legend: [], table: { head: ['x'], rows: [] } };
  const n = (pts: (number | null)[]) => (lineChart({ ...o, pts }).match(/class="dot"/g) ?? []).length;
  expect(n([1, null, 1, null, 1])).toBe(3);
  expect(n([1, 1, 1, 1, 1])).toBe(1);
});
