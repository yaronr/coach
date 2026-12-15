import { readFileSync } from 'node:fs';
import { expect, test } from 'vitest';
import { plural } from '../src/pages/context.js';
import { fill, renderPage, WRITTEN, type PageName } from '../src/pages/render.js';
import { openAnalyzed } from '../src/store/analyzed.js';
import { openRecords } from '../src/store/records.js';
import { paths } from '../src/paths.js';
import { addOpenSwim, addRepSwim, makeColdRoot, makeRepRoot, makeWatchOffRoot, makeRoot, openSwimSamples, NEWEST, NOW } from './fixtures/page-data.js';
import { buildTools, INPUT_SCHEMAS } from '../src/index.js';
import { startLivePages } from '../src/livepage.js';

const STALE_NOW = new Date(NOW.getTime() + 200 * 86400000);
const written = { coach_view: 'Recovery is steady. Keep the easy swims easy.' };
const render = (root: string, page: PageName, w: Record<string, string> = written, now = NOW) =>
  readFileSync(renderPage(root, page, w, now).path, 'utf8');

test.each(['swimmer', 'empty', 'runner'] as const)('dashboard for fixture %s matches the stored file', async (f) => {
  await expect(render(makeRoot(f), 'dashboard')).toMatchFileSnapshot(`./golden/dashboard-${f}.html`);
});
test.each(['swimmer', 'empty', 'runner'] as const)('profile for fixture %s matches the stored file', async (f) => {
  await expect(render(makeRoot(f), 'profile')).toMatchFileSnapshot(`./golden/profile-${f}.html`);
});
test('the swimmer dashboard shows gauges with verdicts, trend charts, freestyle charts and bars', () => {
  const html = render(makeRoot('swimmer'), 'dashboard');
  expect(html).toMatch(/chip (ok|low|high|up)">(Normal|Low|High)</);
  expect(html).not.toMatch(/Below range|In range|Above range/);
  expect(html.match(/<article class="card chart">/g)).toHaveLength(7); // 3 trends (pace is an empty state: no rep sets) and 4 freestyle charts
  expect(html).toContain('class="bar"');
  expect(html).toContain('Body today');
  expect(html).not.toContain('Showing data up to');
});
test('freestyle charts: own section, no double tiles, none without pool swims', () => {
  const html = render(makeRoot('swimmer'), 'dashboard');
  expect(html).toContain('<h2>Freestyle in the 25 m pool</h2>');
  for (const t of ['SWOLF', 'Stroke rate', 'Strokes per length', 'Freestyle pace']) expect(html).toContain(`">${t}</h3>`);
  expect(html).not.toContain('<span>Stroke rate</span>');
  for (const f of ['empty', 'runner'] as const) {
    const other = render(makeRoot(f), 'dashboard');
    expect(other).not.toContain('Freestyle in the');
    expect(other).toContain('<span>Stroke rate</span>');
  }
});
test('a swimmer of mostly another stroke keeps the tiles of that stroke', () => {
  const root = makeRoot('swimmer');
  for (let k = 0; k < 5; k++) addRepSwim(root, `b${k}`, `2027-04-0${k + 1}`, 40, () => 28, { stroke: 'breaststroke' });
  const html = render(root, 'dashboard');
  expect(html).toContain('<h2>Freestyle in the 25 m pool</h2>');
  expect(html).toContain('<span>Stroke rate</span>');
  expect(html).toContain('breaststroke, 800 lengths');
});
test('the empty athlete sees the setup list and no gauge verdict', () => {
  const html = render(makeRoot('empty'), 'dashboard');
  expect(html).toContain('Garmin connected');
  expect(html).not.toMatch(/>(Normal|Low|High)</);
  expect(html).not.toContain('Showing data up to');
});
test('the runner has no swim bars and says so', () => {
  const html = render(makeRoot('runner'), 'dashboard');
  expect(html).toContain('No swims in 12 weeks');
  expect(html).not.toContain('class="bar"');
});
test.each(['dashboard', 'profile', 'review'] as const)('page rules on %s: no script, no external URL, title, search meta, as-of time', (page) => {
  const html = render(makeRoot('swimmer'), page);
  expect(html).not.toMatch(/<script|src="http|href="http/);
  expect(html).toMatch(/<title>.+<\/title>\s*<meta name="claude:search"/);
  expect(html).toContain('As of');
});
test('written text is escaped and limited', () => {
  const root = makeRoot('swimmer');
  expect(() => renderPage(root, 'dashboard', { coach_view: 'x'.repeat(121) }, NOW)).toThrow(/coach_view.*120/);
  expect(render(root, 'dashboard', { coach_view: '<b>hi</b>' })).toContain('&lt;b&gt;hi');
});
test('an unknown written field is rejected', () => {
  expect(() => renderPage(makeRoot('empty'), 'dashboard', { nope: 'x' }, NOW)).toThrow(/nope/);
});
test('a missing written field shows the fixed text and is reported', () => {
  const root = makeRoot('empty');
  const r = renderPage(root, 'dashboard', {}, NOW);
  expect(r.missingWritten).toEqual(Object.keys(WRITTEN.dashboard));
  expect(readFileSync(r.path, 'utf8')).toContain("Your data is loaded. Ask your coach for today&#x27;s view.");
  expect(render(root, 'profile', {})).toContain('This is what your coach knows about you.');
});
test('no page holds a position or a per-second series', () => {
  for (const page of ['dashboard', 'profile'] as const) expect(render(makeRoot('swimmer'), page)).not.toMatch(/positionLat|recordMesgs/);
});
test('the pages are under the size limit', () => {
  for (const page of ['dashboard', 'profile'] as const) expect(renderPage(makeRoot('swimmer'), page, written, NOW).bytes).toBeLessThan(80000);
});
test('every placeholder is filled', () => {
  for (const page of ['dashboard', 'profile'] as const) expect(render(makeRoot('swimmer'), page)).not.toMatch(/\{\{/);
  expect(() => fill('{{a}} {{{b}}}', { a: 'x' }, {})).toThrow(/Unfilled/);
  expect(fill('{{a}} {{{b}}}', { a: '<i>' }, { b: '<i>' })).toBe('&lt;i&gt; <i>');
});
test('stale data: the page uses the newest data day as the as-of day and shows no zero bars', () => {
  const root = makeRoot('swimmer');
  const fresh = render(root, 'dashboard');
  const html = render(root, 'dashboard', written, STALE_NOW);
  expect(html).toContain('Showing data up to 13 Apr 2027. Sync or load a new export.');
  expect(html).toContain('Body on 13 Apr');
  expect(html).toMatch(/chip (ok|low|high|up)">(Normal|Low|High)</);
  expect(html).not.toMatch(/Below range|In range|Above range/);
  expect(html).not.toMatch(/: 0 km/);
  expect(html).not.toContain('This week so far');
  expect(html).not.toContain('>Now<');
  expect(html.match(/<path class="bar/g)!.length).toBeGreaterThanOrEqual(10);
  expect(html.match(/class="gv"[^>]*>[^<]+</g)).toEqual(fresh.match(/class="gv"[^>]*>[^<]+</g));
});
test('stale data: the headline uses the last complete week, and the open week is marked', () => {
  const html = render(makeRoot('swimmer'), 'dashboard', written, STALE_NOW);
  expect(html).toContain('class="bar now"');
  expect(html).toContain('Week not complete');
  const fresh = render(makeRoot('swimmer'), 'dashboard');
  const head = (h: string) => h.match(/<b>([\d.]+)<\/b> <span>km last week/)![1];
  expect(head(html)).toBe(head(fresh));
});
test('stale profile also shows the banner', () => {
  expect(render(makeRoot('swimmer'), 'profile', written, STALE_NOW)).toContain('Showing data up to');
});
test('navigation uses stored addresses and plain text otherwise', () => {
  const root = makeRoot('empty');
  expect(render(root, 'dashboard')).toContain('<span aria-current="page">Today</span>');
  openRecords(paths(root).recordsDb).setPageAddress('profile', 'me', 'https://example.invalid/me.html');
  const html = render(root, 'dashboard');
  expect(html).toContain('<a href="https://example.invalid/me.html">Me</a>');
  expect(html).toContain('<span aria-current="page">Today</span>');
});
test('health notes show on the profile and are escaped', () => {
  const root = makeRoot('swimmer');
  openRecords(paths(root).recordsDb).addNote({ kind: 'health', day: '2027-04-01', text: 'Left <knee> sore' });
  const html = render(root, 'profile');
  expect(html).toContain('Left &lt;knee&gt; sore');
  void openAnalyzed;
});

test('navigation drops a stored address that is not https', () => {
  const root = makeRoot('empty');
  openRecords(paths(root).recordsDb).setPageAddress('profile', 'me', 'javascript:alert(1)');
  const html = render(root, 'dashboard');
  expect(html).not.toContain('javascript:');
  expect(html).toContain('<span>Me</span>');
  openRecords(paths(root).recordsDb).setPageAddress('profile', 'me', 'https://example.invalid/me');
  expect(render(root, 'dashboard')).toContain('<a href="https://example.invalid/me">Me</a>');
});
test('no ISO dates reach the athlete', () => {
  for (const page of ['dashboard', 'profile'] as const) {
    const body = render(makeRoot('swimmer'), page, written, STALE_NOW).replace(/<style>[\s\S]*?<\/style>/, '');
    expect(body).not.toMatch(/\b20\d\d-\d\d-\d\d\b/);
  }
  expect(render(makeRoot('swimmer'), 'profile')).toMatch(/\d+ [A-Z][a-z]{2} 2027 to \d+ [A-Z][a-z]{2} 2027/);
});
test('header shows the time once when the sync is in the same minute, else the sync day', () => {
  const root = makeRoot('empty');
  openAnalyzed(paths(root).analyzedDb).setMeta('last_sync', NOW.toISOString());
  expect(render(root, 'dashboard')).toMatch(/<p class="date">As of Wed 14 Apr 07:00<\/p>/);
  openAnalyzed(paths(root).analyzedDb).setMeta('last_sync', '2027-04-10T05:00:00Z');
  expect(render(root, 'dashboard')).toContain('As of Wed 14 Apr 07:00 · synced 10 Apr<');
});
test('gauge hints: only the range at 28 days, the count below, not enough data below 14', () => {
  const full = render(makeRoot('swimmer'), 'dashboard');
  expect(full).toMatch(/<p class="hint">Normal \d+–\d+ · \d+ days<\/p>/);
  expect(full).not.toMatch(/of 28 days/);
  const root = makeRoot('swimmer');
  const a = openAnalyzed(paths(root).analyzedDb);
  for (let k = 0; k < 28; k++) { const d = new Date(Date.parse('2027-04-13') - k * 86400000).toISOString().slice(0, 10);
    a.upsertWellness({ day: d, restingHr: 50, hrvMs: 60, sleepH: 7, bodyBattery: null, steps: null, intensityMin: null, stressAvg: null }); }
  expect(render(root, 'dashboard')).toMatch(/<p class="hint">Normal 50–50<\/p>/);
  expect(render(makeRoot('empty'), 'dashboard')).toContain('<p class="hint">Not enough data</p>');
});
test('empty states: one goal card, one-line threshold pace, setup folds at the bottom', () => {
  const html = render(makeRoot('empty'), 'dashboard');
  expect(html).toContain('<article class="card stat empty"><h3>No goal yet</h3><p class="hint">Tell your coach your goal</p></article>');
  expect(html).toContain('<h3>Pace per 100 m</h3><p class="hint">Needs two rep sets</p></article>');
  expect(html).not.toContain('class="card readiness"');
  expect(html).toContain('<p class="btn">Next: connect Garmin</p>');
  expect(html.indexOf('<summary>Setup</summary>')).toBeGreaterThan(html.indexOf('<summary>More numbers</summary>'));
  expect(html).not.toContain('id="setup"');
});
test('plurals', () => {
  const root = makeRoot('swimmer');
  const html = render(root, 'profile');
  expect(html).not.toMatch(/\b1 (sessions|swims|days|weeks)\b/);
  expect(html).toMatch(/\d+ sessions/);
});
test('plural words', () => {
  expect(plural(1, 'session')).toBe('1 session');
  expect(plural(2, 'session')).toBe('2 sessions');
  expect(plural(0, 'day')).toBe('0 days');
});

test.each(['swimmer', 'empty', 'runner'] as const)('review for fixture %s matches the stored file', async (f) => {
  await expect(render(makeRoot(f), 'review')).toMatchFileSnapshot(`./golden/review-${f}.html`);
});
test('dashboard and review with rep data match the stored files', async () => {
  await expect(render(makeRepRoot(), 'dashboard', { ...written, readiness_next: 'Swim 8 x 100 m at 1:24.' })).toMatchFileSnapshot('./golden/dashboard-reps.html');
  await expect(render(makeRepRoot([{ reps: 45, sendoffS: 120 }, { reps: 45, sendoffS: 100 }]), 'dashboard', { ...written, readiness_next: 'Swim 8 x 100 m at 1:24.' })).toMatchFileSnapshot('./golden/dashboard-sendoffs.html');
  await expect(render(makeRepRoot(), 'review', { ...written, next_time: 'Start the first rep slower.' })).toMatchFileSnapshot('./golden/review-reps.html');
});
test('review with several blocks and the athlete account matches the stored file', async () => {
  const root = makeRepRoot();
  openRecords(paths(root).recordsDb).setSetting('review_activity', 'blocks');
  const html = render(root, 'review');
  await expect(html).toMatchFileSnapshot('./golden/review-blocks.html');
  expect(html).toContain('<h2>Your set</h2>');
  expect(html).toContain('<li>400 m warm-up</li>');
  expect(html).toContain('Planned by your coach<');
  expect(html).not.toContain('Felt fine'); // the athlete's words stay off the page
  expect(html.indexOf('Your set')).toBeLessThan(html.indexOf('What the watch saw'));
  expect(html).toContain('1 x 200 m</dt>'); // a mixed or unknown stroke has no stroke word
  expect(html).not.toContain('Tell your coach what you swam');
  expect(html).toContain('text-anchor="middle">6</text>'); // the x axis shows the rep numbers of the tooltip
  expect(html).toContain('Rep 6: 2:00');
  expect(html).not.toContain('text-anchor="middle">1</text>');
  expect(html).toContain('<dt>Rep 6</dt><dd>2:00 · 2:00');
});
test('review: no account gives one hint, an own set, cut and escaped lines', () => {
  const root = makeRepRoot();
  expect(render(root, 'review')).toContain('Tell your coach what you swam');
  expect(render(root, 'review')).not.toContain('Your set');
  openRecords(paths(root).recordsDb).saveAccount({ activityId: 'rep3', prescribed: false, plan: '', done: `<b>x</b>\n${'y'.repeat(100)}\n\n${Array.from({ length: 40 }, (_, i) => `l${i}`).join('\n')}`, felt: '' });
  const html = render(root, 'review');
  expect(html).toContain('<li>&lt;b&gt;x&lt;/b&gt;</li>');
  expect(html).toContain(`<li>${'y'.repeat(79)}…</li>`);
  expect(html.match(/<h2>Your set<\/h2>.*?<\/ul>/)![0].match(/<li>/g)).toHaveLength(30);
  expect(html).toContain('Your own set</p>');
  expect(html).not.toContain('Effort');
});
test('review: a main set of 2 reps shows the chart without a verdict', () => {
  const root = makeRoot('empty');
  addRepSwim(root, 'two', '2027-04-13', 2, (k) => 20 + k * 5);
  const html = render(root, 'review');
  expect(html).toContain('Pace per rep');
  expect(html).not.toMatch(/Pace (faded|held)|You got faster|chip (note|ok|up)">(Faded|Held|Faster)/);
  expect(html).not.toMatch(/Strokes (held|went)/);
  expect(render(makeRepRoot(), 'review')).toContain('Pace faded');
});
test('readiness card: the progress bar sits inside the Longest swim tile', () => {
  const html = render(makeRepRoot(), 'dashboard');
  expect(html).toMatch(/<article class="card tile"><span>Longest swim<\/span>.*?<svg class="prog".*?<\/svg><\/article>/);
  expect(html).not.toContain('</div><svg class="prog"');
});
test('open water review shows the part-by-part section', async () => {
  const root = makeRoot('swimmer');
  addOpenSwim(root, 'ow1', '2027-04-13', openSwimSamples());
  const html = render(root, 'review');
  expect(html).toContain('Open water swim');
  expect(html).toContain('Your swim, part by part');
  expect(html).toContain('Pace per 500 m');
  expect(html).toContain('Pace faded');
  expect(html).toContain('Stroke rate dropped');
  expect(html).toContain('20 s or more without strokes');
  expect(html).toContain('17 °C');
  expect(html).not.toContain('Rep detail needs a pool swim');
  expect(html).not.toContain('Main set');
  await expect(html).toMatchFileSnapshot('./golden/review-openwater.html');
});
test('open water review without a file says there is no part-by-part data', () => {
  const root = makeRoot('swimmer');
  addOpenSwim(root, 'ow1', '2027-04-13');
  const html = render(root, 'review');
  expect(html).toContain('No part-by-part data for this swim');
  expect(html).not.toContain('Your swim, part by part');
});
test('open water review with almost no strokes says so', () => {
  const root = makeRoot('swimmer');
  addOpenSwim(root, 'ow1', '2027-04-13', Array.from({ length: 200 }, (_, i) => ({ distanceM: i * 3, cadence: 0 })));
  expect(render(root, 'review')).toContain('The watch counted almost no strokes');
});
test('open water review with fewer than 3 splits shows the tiles only', () => {
  const root = makeRoot('swimmer');
  addOpenSwim(root, 'ow1', '2027-04-13', openSwimSamples().filter((x) => x.distanceM <= 1100));
  const html = render(root, 'review');
  expect(html).toContain('Your swim, part by part');
  expect(html).not.toContain('c-ow-pace');
  expect(html).toContain('Moving pace per 100 m');
});
test('readiness card: rep goal with a verdict, a pace chart and the written next step', () => {
  const html = render(makeRepRoot(), 'dashboard', { ...written, readiness_next: 'Swim 8 x 100 m at 1:24.' });
  expect(html).toContain('<article class="card readiness"><h3>90 x 100 m freestyle</h3>');
  expect(html).toContain('Fading');
  expect(html).toContain('8 of 90');
  expect(html).toContain('Half proven');
  expect(html).toContain('Next: Swim 8 x 100 m at 1:24.');
  expect(html).toMatch(/Your pace on 100 m reps (got slower|stays near)/);
  expect(html).toContain('id="c-pace"');
  expect(render(makeRepRoot(), 'dashboard')).toContain('Next: Ask your coach for the next step.');
});
test('readiness card: a distance goal shows the longest swim and last week only', () => {
  const root = makeRoot('swimmer');
  openRecords(paths(root).recordsDb).saveGoal({ title: 'Swim 5 km', day: '2027-09-01', details: '' });
  const html = render(root, 'dashboard');
  expect(html).toContain('class="card readiness"');
  expect(html).toContain('Longest swim');
  expect(html).toMatch(/Swum last week/);
  expect(html).not.toContain('Most in one swim');
  expect(html).toMatch(/Not proven|Half proven|Proven/);
});
test('readiness card: not enough data, and no card without a target', () => {
  const root = makeRoot('empty');
  openRecords(paths(root).recordsDb).saveGoal({ title: '8 x 100 m', day: '2027-09-01', details: '' });
  expect(render(root, 'dashboard')).toContain('Not enough data');
  const none = makeRoot('swimmer');
  openRecords(paths(none).recordsDb).saveGoal({ title: 'Feel strong', day: null, details: '' });
  expect(render(none, 'dashboard')).not.toContain('class="card readiness"');
});
test('review: the chosen activity, else the newest swim', () => {
  const root = makeRepRoot();
  const newest = render(root, 'review');
  expect(newest).toContain('Tue 13 Apr');
  expect(newest).toContain('8 x 100 m freestyle');
  expect(newest).toContain('Pace faded');
  expect(newest).toContain('Send-off');
  expect(newest).not.toContain('Next time:');
  openRecords(paths(root).recordsDb).setSetting('review_activity', 'rep2');
  const chosen = render(root, 'review');
  expect(chosen).toContain('Sat 3 Apr');
  expect(chosen).toContain('Pace held');
  openRecords(paths(root).recordsDb).setSetting('review_activity', 'nope');
  expect(render(root, 'review')).toContain('Tue 13 Apr');
});
test('review: empty state, written limits, low confidence note, nav item', () => {
  expect(render(makeRoot('runner'), 'review')).toContain('No swim yet');
  const root = makeRepRoot();
  expect(() => renderPage(root, 'review', { next_time: 'x'.repeat(121) }, NOW)).toThrow(/next_time.*120/);
  expect(() => renderPage(root, 'dashboard', { readiness_next: 'x'.repeat(121) }, NOW)).toThrow(/readiness_next.*120/);
  expect(render(root, 'review', { next_time: '<i>x' })).toContain('Next time: &lt;i&gt;x');
  expect(render(root, 'review', {})).toContain('Your coach has not reviewed this swim yet.');
  expect(render(root, 'review')).toContain('<span aria-current="page">Last swim</span>');
  expect(render(root, 'review')).not.toContain('guide only</p>'.replace('guide only', 'Mixed strokes or drills'));
  const mixed = makeRoot('empty');
  addRepSwim(mixed, 'm1', '2027-04-13', 6, () => 22, { stroke: 'drill' });
  const html = render(mixed, 'review');
  expect(html).toContain('Mixed strokes or drills: these numbers are a guide only');
});
test('review: more than 60 reps keep every rep in the chart and a summary in the table', () => {
  const root = makeRoot('empty');
  addRepSwim(root, 'big', '2027-04-13', 70, () => 22);
  const r = renderPage(root, 'review', written, NOW);
  const html = readFileSync(r.path, 'utf8');
  expect(r.bytes).toBeLessThan(80000);
  expect(html.match(/<circle class="hit"/g)!.length).toBeGreaterThanOrEqual(140);
  expect(html).toContain('Fastest rep');
});
test('live pages serve /review', async () => {
  const live = await startLivePages((pg) => `<p>${pg}</p>`);
  const res = await fetch(live.url('review'));
  expect(res.status).toBe(200);
  expect(await res.text()).toBe('<p>review</p>');
  live.close();
});
test('render_page review: activity_id picks the swim, the default is the newest, an unknown id throws', async () => {
  const root = makeRepRoot();
  const tools = buildTools(root);
  const call = (args: object) => tools.render_page!(args) as Promise<any>;
  const r = await call({ page: 'review', activity_id: 'rep2' });
  expect(readFileSync(r.path, 'utf8')).toContain('Sat 3 Apr');
  expect(openRecords(paths(root).recordsDb).setting('review_activity')).toBe('rep2');
  await expect(call({ page: 'review', activity_id: 'nope' })).rejects.toThrow('Unknown activity');
  expect(openRecords(paths(root).recordsDb).setting('review_activity')).toBe('rep2');
  const d = await call({ page: 'review' });
  expect(readFileSync(d.path, 'utf8')).toContain('Tue 13 Apr');
  expect(openRecords(paths(root).recordsDb).setting('review_activity')).toBe('rep3');
  expect(INPUT_SCHEMAS.render_page!.safeParse({ page: 'review', activity_id: 'x' }).success).toBe(true);
});
test('live pages: a render error gives 500 and the server stays up', async () => {
  let bad = true;
  const live = await startLivePages((pg) => { if (bad) throw new Error('boom'); return `<p>${pg}</p>`; });
  expect((await fetch(live.url('dashboard'))).status).toBe(500);
  bad = false;
  expect((await fetch(live.url('dashboard'))).status).toBe(200);
  live.close();
});
test('render_page: a failed render does not store the written text', async () => {
  const root = makeRepRoot();
  const tools = buildTools(root);
  await expect(tools.render_page!({ page: 'dashboard', written: { coach_view: 'x'.repeat(200) } })).rejects.toThrow();
  expect(openRecords(paths(root).recordsDb).setting('written:dashboard')).toBeNull();
});

test('cold water card: stacked weekly hours, facts, hint, no verdict', async () => {
  const html = render(makeColdRoot(), 'dashboard');
  expect(html).toContain('Cold water');
  expect(html).toContain('Hours in open water by water temperature');
  expect(html).toContain('class="cb0"');
  expect(html).toContain('below 16 °C');
  expect(html).toContain('Last swim 3 days ago');
  expect(html).toContain('longest 0 h 40');
  expect(html).toContain('At or below 12 °C');
  expect(html).toContain('1 swim in 90 days');
  expect(html).toContain('A record of logged swims, not a measure of acclimation.');
  expect(html).not.toMatch(/NaN|undefined/);
  await expect(html).toMatchFileSnapshot('./golden/dashboard-cold.html');
});
test('cold water card: not shown with fewer than 3 swims with a known temperature', () => {
  expect(render(makeRoot('swimmer'), 'dashboard')).not.toContain('Cold water');
  const root = makeRoot('swimmer');
  addOpenSwim(root, 'a', '2027-04-11'); addOpenSwim(root, 'b', '2027-04-10');
  expect(render(root, 'dashboard')).not.toContain('Cold water');
});
test('review: a swim with the watch off the athlete shows the water and one hint, no charts', async () => {
  const html = render(makeWatchOffRoot(), 'review');
  expect(html).toContain('The watch was not on you in this swim. Time and distance are from the boat.');
  expect(html).toContain('15 °C');
  expect(html).toContain('official value');
  expect(html).not.toContain('The watch counted almost no strokes');
  expect(html).not.toContain('Your swim, part by part');
  expect(html).not.toMatch(/NaN|undefined|c-ow-/);
  await expect(html).toMatchFileSnapshot('./golden/review-watch-off.html');
});
test('review: the water note shows the athlete source', () => {
  const root = makeRoot('swimmer');
  addOpenSwim(root, 'ow1', '2027-04-13', openSwimSamples());
  openRecords(paths(root).recordsDb).saveSwimFact({ activityId: 'ow1', waterTempC: 12, tempSource: 'thermometer' });
  const html = render(root, 'review');
  expect(html).toContain('12 °C');
  expect(html).toContain('your thermometer');
  expect(html).not.toContain('wrist, a guide only</span></article></div>');
});
