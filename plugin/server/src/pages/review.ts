import { lineChart } from '../charts/lines.js';
import { emptyChart, esc, type ChipKind } from '../charts/svg.js';
import { readOpenWaterFile } from '../fit/openwater.js';
import { openWaterReview, owTemp, owWatch, type OpenWater, type OwTempSource } from '../metrics/openwater.js';
import { FADE_BAND_S } from '../metrics/readiness.js';
import { FEW_REPS, fewReps, fmtPace, fullSplits, samePace, sessionReview, type Rep, type RepSet, type SessionReview } from '../metrics/reps.js';
import type { RecordsStore } from '../store/records.js';
import type { Activity, SessionAccount } from '../types.js';
import { dayShort, fmtHM, tile, type Ctx } from './context.js';

/** Coach judgement: a change of up to 1 stroke per length between the first and last third is held. */
const SPL_BAND = 1;
/** Coach judgement: above this many reps the table holds only a summary, the chart still shows every rep. */
const MAX_TABLE_REPS = 60;
/** Pace axis: round to 5 s and keep 2 s of room, so the line does not touch the edge. */
const AXIS_STEP_S = 5, AXIS_ROOM_S = 2;
const MAX_X_LABELS = 6;

const round = (x: number, d = 0) => { const k = 10 ** d; return Math.round(x * k) / k; };
const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);
const fmtDur = (s: number) => (s >= 3600 ? fmtHM(s / 3600) : `${Math.round(s / 60)} min`);
const fmtSec = (s: number) => (s < 60 ? `${Math.round(s)} s` : fmtPace(s));
/** A stroke word reads naturally only for a known stroke. */
const strokeWord = (s: string) => (s === 'mixed' || s === 'unknown' ? '' : ` ${s}`);
/** Coach judgement: a verdict on pace needs at least this many reps. */
const MIN_VERDICT_REPS = 3;
const isSwim = (a: Activity) => (a.sport === 'swim_pool' || a.sport === 'swim_open') && !a.deletedAt;

export const swimsNewestFirst = (acts: Activity[]): Activity[] =>
  acts.filter(isSwim).sort((x, y) => y.startUtc.localeCompare(x.startUtc));

/** The swim that the coach chose, and the newest swim at that time. */
export const REVIEW_PIN = 'review_activity', REVIEW_PIN_NEWEST = 'review_newest';

/** The swim that the coach chose, until a newer swim arrives. Then, or without a choice, the newest swim. */
export function pickSwim(acts: Activity[], r: RecordsStore): Activity | null {
  const swims = swimsNewestFirst(acts), newest = swims[0] ?? null;
  // Older versions saved no newest swim, so their choice does not count.
  if (!newest || r.setting(REVIEW_PIN_NEWEST) !== newest.id) return newest;
  const id = r.setting(REVIEW_PIN);
  return swims.find((a) => a.id === id) ?? newest;
}

/** Seconds per 100 m on a normal axis: a slower pace is higher, like every other chart. */
export function paceAxis(paces: number[]) {
  const lo = Math.floor((Math.min(...paces) - AXIS_ROOM_S) / AXIS_STEP_S) * AXIS_STEP_S;
  const hi = Math.ceil((Math.max(...paces) + AXIS_ROOM_S) / AXIS_STEP_S) * AXIS_STEP_S;
  return { pts: paces, yMin: lo, yMax: hi, yTicks: [lo, (lo + hi) / 2, hi], tickFmt: fmtPace };
}

/** A label for at most MAX_X_LABELS points. */
export const spreadLabels = (n: number, label: (i: number) => string) =>
  Array.from({ length: n }, (_, i) => (i % Math.ceil(n / MAX_X_LABELS) === 0 ? label(i) : ''));

/** Adds a one-sentence finding under a chart card. */
export const withFinding = (card: string, sentence: string) => !sentence ? card : card.replace(/<\/article>$/, `<p class="hint">${esc(sentence)}</p></article>`);

export function paceFinding(set: RepSet): { kind: ChipKind; word: string; text: string } {
  const at = `${fmtPace(set.firstPace100S)} at the start, ${fmtPace(set.lastPace100S)} at the end.`;
  if (set.fade100S > FADE_BAND_S) return { kind: 'note', word: 'Faded', text: `Pace faded: ${at}` };
  if (set.fade100S < -FADE_BAND_S) return { kind: 'up', word: 'Faster', text: `You got faster: ${at}` };
  return { kind: 'ok', word: 'Held', text: `Pace held: ${at}` };
}

export function splFinding(set: RepSet): string | null {
  const { splFirst: a, splLast: b } = set;
  if (a === null || b === null) return null;
  const at = `${round(a, 1)} at the start, ${round(b, 1)} at the end.`;
  return b - a > SPL_BAND ? `Strokes went up: ${at}` : a - b > SPL_BAND ? `Strokes went down: ${at}` : `Strokes held: ${at}`;
}

function paceChart(set: RepSet): string {
  const reps = set.reps, ax = paceAxis(reps.map((r) => r.pace100S)), verdict = reps.length >= MIN_VERDICT_REPS, f = paceFinding(set);
  const mm = [...reps].sort((x, y) => x.pace100S - y.pace100S);
  const rows = reps.length > MAX_TABLE_REPS
    ? [['Start', fmtPace(set.firstPace100S)], ['End', fmtPace(set.lastPace100S)], ['Fastest rep', fmtPace(mm[0]!.pace100S)], ['Slowest rep', fmtPace(mm[mm.length - 1]!.pace100S)]]
    : reps.map((r) => [r.n, fmtPace(r.pace100S)]);
  return withFinding(lineChart({
    id: 'c-rep-pace', title: 'Pace per rep', value: fmtPace(set.avgPace100S), unit: 'per 100 m', ...(verdict ? { chip: { kind: f.kind, text: f.word } } : {}),
    pts: ax.pts, tips: reps.map((r) => `Rep ${r.n}: ${fmtPace(r.pace100S)}`), xLabels: spreadLabels(reps.length, (i) => String(reps[i]!.n)),
    yMin: ax.yMin, yMax: ax.yMax, yTicks: ax.yTicks, tickFmt: ax.tickFmt,
    legend: [{ cls: 'k-line', text: 'Each rep' }], table: { head: ['Rep', 'Pace per 100 m'], rows },
  }), verdict ? f.text : '');
}

function splChart(set: RepSet): string {
  const reps = set.reps, vals = reps.map((r) => r.strokesPerLength);
  const have = vals.filter((v): v is number => v !== null);
  if (have.length === 0) return '';
  const yMin = Math.floor(Math.min(...have)) - 1;
  let yMax = Math.ceil(Math.max(...have)) + 1;
  if ((yMax - yMin) % 2) yMax++;
  const rows = reps.length > MAX_TABLE_REPS
    ? [['Start', set.splFirst ?? '–'], ['End', set.splLast ?? '–']]
    : reps.map((r) => [r.n, r.strokesPerLength ?? '–']);
  const card = lineChart({
    id: 'c-rep-spl', title: 'Strokes per length', value: set.splLast === null ? '–' : String(round(set.splLast, 1)), unit: 'at the end',
    pts: vals, tips: reps.map((r) => `Rep ${r.n}: ${r.strokesPerLength ?? 'no count'}`), xLabels: spreadLabels(reps.length, (i) => String(reps[i]!.n)),
    yMin, yMax, yTicks: [yMin, (yMin + yMax) / 2, yMax],
    legend: [{ cls: 'k-line', text: 'Each rep' }], table: { head: ['Rep', 'Strokes per length'], rows },
  });
  const finding = set.reps.length >= MIN_VERDICT_REPS ? splFinding(set) : null;
  return finding ? withFinding(card, finding) : card;
}

/** Coach judgement: the split line shows at most this many reps, so the page stays short. */
const MAX_SPLIT_ROWS = 12;
/** A compact line of split paces for each rep that has splits. */
function splitsHtml(set: RepSet): string {
  const withSplits = set.reps.filter((r) => r.splits && r.splits.length > 0);
  if (withSplits.length === 0 || set.reps.length > MAX_TABLE_REPS) return '';
  const more = withSplits.length > MAX_SPLIT_ROWS ? `. ${withSplits.length - MAX_SPLIT_ROWS} more reps are not in this table` : '';
  return splitTable('Rep', withSplits.slice(0, MAX_SPLIT_ROWS).map((r) => ({ name: `Rep ${r.n}`, r })), `Pace per 100 m in each part of a rep${more}`);
}

const ordinal = (n: number) => `${n}${n % 100 >= 11 && n % 100 <= 13 ? 'th' : ['th', 'st', 'nd', 'rd'][n % 10] ?? 'th'}`;
/** "2nd 100 m" in a normal pool, "Part 2" when a part is not 100 m. */
const partName = (rep: Rep, i: number) => (Math.round(rep.splits![i]!.distanceM) === 100 ? `${ordinal(i + 1)} 100 m` : `Part ${i + 1}`);
/** Coach judgement: more parts than this go down the page, one row each, so the table fits a phone. */
const MAX_PART_COLS = 5;
const tableHtml = (head: string[], rows: string[][], hint: string) =>
  '<article class="card info"><div class="tscroll" tabindex="0" role="region" aria-label="Numbers"><table class="nums"><thead><tr>' + head.map((h) => `<th scope="col">${esc(h)}</th>`).join('') + '</tr></thead><tbody>' +
  rows.map((r) => '<tr>' + r.map((v, i) => (i === 0 ? `<th scope="row">${esc(v)}</th>` : `<td>${esc(v)}</td>`)).join('') + '</tr>').join('') +
  `</tbody></table></div>${hint ? `<p class="hint">${esc(hint)}</p>` : ''}</article>`;

/** One row for each rep, with a heading over every number. Few reps with many parts are turned: one column for each rep. */
function splitTable(corner: string, reps: { name: string; r: Rep }[], hint: string): string {
  const most = reps.reduce((m, x) => (x.r.splits!.length > m.splits!.length ? x.r : m), reps[0]!.r), parts = most.splits!.map((_, i) => partName(most, i).replace(/ 100 m$/, ' 100'));
  const strokes = reps.some((x) => x.r.strokesPerLength !== null);
  const cells = (r: Rep) => [...parts.map((_, i) => (r.splits![i] ? fmtPace(r.splits![i]!.pace100S) : '–')), fmtPace(r.timeS),
    ...(strokes ? [r.strokesPerLength === null ? '–' : String(round(r.strokesPerLength, 1))] : [])];
  const labels = [...parts, 'Total', ...(strokes ? ['Strokes per length'] : [])];
  if (parts.length <= MAX_PART_COLS || reps.length > FEW_REPS) return tableHtml([corner, ...labels], reps.map((x) => [x.name, ...cells(x.r)]), hint);
  const cols = reps.map((x) => cells(x.r));
  const table = tableHtml([corner, ...reps.map((x) => x.name)], labels.map((l, i) => [l, ...cols.map((c) => c[i]!)]), hint);
  return parts.length > MAX_SPLIT_ROWS ? `<details><summary>Numbers</summary>${table}</details>` : table;
}

/** Coach judgement: a line of splits needs at least 3 points to show a trend. */
const MIN_SPLIT_POINTS = 3;
const SERIES = ['k-line', 'k-line2', 'k-line3'];

const paceRange = (lo: number, hi: number) => (fmtPace(lo) === fmtPace(hi) ? fmtPace(lo) : `${fmtPace(lo)} to ${fmtPace(hi)}`);

/** One sentence on the pace inside the rep. Only full parts count, a short last part is too noisy. */
export function splitFinding(rep: Rep): string {
  const p = fullSplits(rep).map((x) => x.pace100S);
  if (p.length < MIN_SPLIT_POINTS) return '';
  const short = p.length < rep.splits!.length, start = p[0]!, end = p[p.length - 1]!;
  const lo = Math.min(...p), hi = Math.max(...p), slow = p.indexOf(hi), atEnd = short ? 'in the last full part' : 'at the end';
  if (hi - lo <= FADE_BAND_S) return `The pace stayed even, ${paceRange(lo, hi)} per 100 m.`;
  if (hi - Math.min(start, end) <= FADE_BAND_S) return `The middle was the fastest part, ${fmtPace(lo)} at best, with ${fmtPace(start)} at the start and ${fmtPace(end)} ${atEnd}.`;
  if (slow === p.length - 1) return `It got slower: ${fmtPace(start)} at the start, ${fmtPace(end)} ${atEnd}.`;
  if (slow === 0) return `The start was the slowest part: ${fmtPace(start)}, then ${fmtPace(end)} ${atEnd}.`;
  const name = partName(rep, slow);
  return `${name.startsWith('Part') ? name : `The ${name}`} was the slowest at ${fmtPace(hi)}, and the ${short ? 'last full part' : 'end'} was ${fmtPace(end)}.`;
}

/** One to three equal swims side by side: a line for each swim, one table and one finding. */
function fewSection(reps: Rep[]): string {
  const r0 = reps[0]!, one = reps.length === 1, same = samePace(reps), dist = `${Math.round(r0.distanceM)} m`;
  const names = reps.map((_, i) => (one ? dist : `${ordinal(i + 1)} ${dist}`));
  const head = one ? `${dist}${strokeWord(r0.stroke)}` : `${reps.length} x ${dist}${strokeWord(r0.stroke)}${same ? '' : ', at different paces'}`;
  const paces = reps.map((r) => r.pace100S), fast = paces.indexOf(Math.min(...paces)), best = reps[fast]!;
  const near = Math.max(...paces) - paces[fast]! <= FADE_BAND_S;
  const ties = names.filter((_, i) => fmtPace(paces[i]!) === fmtPace(paces[fast]!));
  const split = splitFinding(best), top = reps.length === 2 ? 'faster' : 'fastest';
  const finding = one ? split
    : near ? `${reps.length === 2 ? 'Both' : `All ${reps.length}`} swims had almost the same pace, ${paceRange(paces[fast]!, Math.max(...paces))} per 100 m.`
    : ties.length > 1 ? `The ${ties.join(' and the ')} were the fastest, ${fmtPace(paces[fast]!)} per 100 m.`
    : split ? `In the ${names[fast]}, ${split.charAt(0).toLowerCase()}${split.slice(1)}`
    : `The ${names[fast]} was the ${top}, ${fmtPace(paces[fast]!)} per 100 m.`;
  const n = Math.max(...reps.map((r) => r.splits?.length ?? 0)), chart = Math.max(...reps.map((r) => fullSplits(r).length)) >= MIN_SPLIT_POINTS;
  let body: string;
  if (chart) {
    const longest = reps.find((r) => r.splits!.length === n)!, ax = paceAxis(reps.flatMap((r) => r.splits!.map((x) => x.pace100S)));
    const line = (i: number) => ({ pts: Array.from({ length: n }, (_, k) => reps[i]!.splits![k]?.pace100S ?? null),
      tips: reps[i]!.splits!.map((x, k) => `${names[i]}, ${partName(reps[i]!, k)}: ${fmtPace(x.pace100S)}`) });
    const ends = longest.splits!.reduce<number[]>((s, x) => [...s, (s[s.length - 1] ?? 0) + x.distanceM], []);
    body = lineChart({
      id: 'c-few-pace', title: 'Pace inside each swim', value: fmtPace(best.pace100S), unit: one ? 'per 100 m' : near || ties.length > 1 ? `per 100 m, the ${top} pace` : `per 100 m in the ${names[fast]}, the ${top} swim`,
      ...line(0), second: reps[1] ? line(1) : null, third: reps[2] ? line(2) : null, xLabels: spreadLabels(n, (i) => `${Math.round(ends[i]!)} m`),
      yMin: ax.yMin, yMax: ax.yMax, yTicks: ax.yTicks, tickFmt: ax.tickFmt,
      legend: reps.map((r, i) => ({ cls: SERIES[i]!, text: `${names[i]} in ${fmtPace(r.timeS)}` })), table: null,
    });
    body = withFinding(body, finding) + splitTable(one ? 'Swim' : dist, reps.map((r, i) => ({ name: one ? dist : ordinal(i + 1), r })), 'Each part shows the pace per 100 m');
  } else {
    body = tableHtml(['Swim', 'Time', 'Pace per 100 m', 'Strokes per length'], reps.map((r, i) => [names[i]!, fmtPace(r.timeS), fmtPace(r.pace100S),
      r.strokesPerLength === null ? '–' : String(round(r.strokesPerLength, 1))]), finding);
  }
  const rests = reps.slice(0, -1).filter((r) => r.restAfterS !== null).map((r) => fmtSec(r.restAfterS!));
  return `<h2>${one ? 'Longest swim' : same ? 'Main set' : 'Main swims'}</h2><p class="big"><b>${esc(head)}</b></p><div class="stackg">${body}` +
    (rests.length ? `<div class="tiles">${tile(rests.length > 1 ? 'Rests between swims' : 'Rest between swims', rests.join(' · '))}</div>` : '') + '</div>';
}

function mainSection(set: RepSet): string {
  const head = `${set.reps.length} x ${Math.round(set.distanceM)} m${strokeWord(set.stroke)}`;
  return `<h2>Main set</h2><p class="big"><b>${esc(head)}</b></p><div class="grid2">${paceChart(set)}${splChart(set)}</div>${splitsHtml(set)}` +
    '<div class="tiles">' + tile('Rest', set.restS === null ? '–' : fmtSec(set.restS)) +
    (set.cycleS === null || !samePace(set.reps) ? '' : tile('Send-off', fmtPace(set.cycleS), esc('start every'))) + '</div>';
}

/** Coach judgement: a longer list is cut, so the page stays short. */
const MAX_BLOCKS = 30;
function swamHtml(r: SessionReview): string {
  if (r.blocks.length < 2) return '';
  const row = (b: SessionReview['blocks'][number]) => `<div><dt>${b.count} x ${Math.round(b.distanceM)} m${esc(strokeWord(b.stroke))}</dt><dd>${fmtPace(b.avgPace100S)}` +
    `<small>${b.restS === null ? 'per 100 m' : `per 100 m · rest ${fmtSec(b.restS)}`}</small></dd></div>`;
  const more = r.blocks.length > MAX_BLOCKS ? `<div><dt>and ${r.blocks.length - MAX_BLOCKS} more</dt><dd></dd></div>` : '';
  return `<h2>What the watch saw</h2><article class="card info"><dl class="rows">${r.blocks.slice(0, MAX_BLOCKS).map(row).join('')}${more}</dl></article>`;
}

/** Coach judgement: the athlete's own lines are cut, so the page stays short. */
const MAX_LINES = 30, MAX_LINE_CHARS = 80;
function accountHtml(x: SessionAccount | null): string {
  if (!x) return '<p class="hint">Tell your coach what you swam</p>';
  const lines = x.done.split('\n').map((l) => l.trim()).filter(Boolean).slice(0, MAX_LINES)
    .map((l) => `<li>${esc(l.length > MAX_LINE_CHARS ? `${l.slice(0, MAX_LINE_CHARS - 1)}…` : l)}</li>`).join('');
  return `<h2>Your set</h2><article class="card info"><ul>${lines}</ul><p class="hint">${x.prescribed ? 'Planned by your coach' : 'Your own set'}</p></article>`;
}

function mixHtml(r: SessionReview): string {
  if (r.strokeMix.length < 2) return '';
  const total = r.strokeMix.reduce((s, x) => s + x.distanceM, 0);
  const rows = r.strokeMix.map((x) => `<div><dt>${esc(cap(x.stroke))}</dt><dd>${Math.round((x.distanceM / total) * 100)}%</dd></div>`).join('');
  return `<h2>Strokes</h2><article class="card info"><dl class="rows">${rows}</dl></article>`;
}

function tilesHtml(r: SessionReview): string {
  const km = r.distanceM === null ? '–' : `${round(r.distanceM / 1000, 2)} km`;
  const time = r.swimS !== null && r.restS !== null ? `Swim ${fmtDur(r.swimS)} · rest ${fmtDur(r.restS)}` : '';
  return '<div class="tiles">' + tile('Distance', km) + tile('Time', fmtDur(r.timerS), esc(time)) +
    tile('Avg pace per 100 m', r.pace100S === null ? '–' : fmtPace(r.pace100S)) +
    (r.avgHr === null ? '' : tile('Avg heart rate', `${Math.round(r.avgHr)} bpm`, esc('wrist, a guide only'))) + '</div>';
}

/** Coach judgement: a line chart of splits needs at least 3 points to show a trend. */
const MIN_OW_POINTS = 3;
const median = (v: number[]) => { const x = [...v].sort((p, q) => p - q), m = x.length >> 1; return x.length % 2 ? x[m]! : (x[m - 1]! + x[m]!) / 2; };
/** Cumulative km at the end of a split, such as "0.5" or "1". */
const kmLabel = (ow: OpenWater, i: number) => String(round(ow.splits.slice(0, i + 1).reduce((s, x) => s + x.distanceM, 0) / 1000, 1));

function owPaceChart(ow: OpenWater): string {
  const sp = ow.splits.map((x, i) => ({ i, p: x.movingPace100S })).filter((x): x is { i: number; p: number } => x.p !== null);
  if (sp.length < MIN_OW_POINTS || ow.movingPace100S === null) return '';
  const ax = paceAxis(sp.map((x) => x.p)), t = ow.thirds;
  const chip = t ? { kind: (t.paceStatus === 'fades' ? 'note' : t.paceStatus === 'faster' ? 'up' : 'ok') as ChipKind, text: t.paceStatus === 'fades' ? 'Faded' : t.paceStatus === 'faster' ? 'Faster' : 'Held' } : null;
  const at = t ? `${fmtPace(t.firstPace100S)} in the first third, ${fmtPace(t.lastPace100S)} in the last third.` : '';
  const sentence = !t ? '' : t.paceStatus === 'fades' ? `Pace faded: ${at}` : t.paceStatus === 'faster' ? `You got faster: ${at}` : `Pace held: ${at}`;
  const labels = spreadLabels(sp.length, (k) => kmLabel(ow, sp[k]!.i));
  return withFinding(lineChart({
    id: 'c-ow-pace', title: `Pace per ${ow.splitM} m`, value: fmtPace(ow.movingPace100S), unit: 'per 100 m', ...(chip ? { chip } : {}),
    pts: ax.pts, tips: sp.map((x) => `${kmLabel(ow, x.i)} km: ${fmtPace(x.p)}`), xLabels: labels,
    yMin: ax.yMin, yMax: ax.yMax, yTicks: ax.yTicks, tickFmt: ax.tickFmt,
    legend: [{ cls: 'k-line', text: `Each ${ow.splitM} m` }], table: { head: ['Km', 'Pace per 100 m'], rows: sp.map((x) => [kmLabel(ow, x.i), fmtPace(x.p)]) },
  }), sentence);
}

function owRateChart(ow: OpenWater): string {
  const sp = ow.splits.map((x, i) => ({ i, r: x.strokeRate })).filter((x): x is { i: number; r: number } => x.r !== null);
  if (sp.length < MIN_OW_POINTS) return '';
  const vals = sp.map((x) => x.r), yMin = Math.floor(Math.min(...vals)) - 1;
  let yMax = Math.ceil(Math.max(...vals)) + 1;
  if ((yMax - yMin) % 2) yMax++;
  const t = ow.thirds, at = t && t.rateFirst !== null && t.rateLast !== null ? `${round(t.rateFirst, 0)} at the start, ${round(t.rateLast, 0)} at the end.` : '';
  const sentence = !at || !t ? '' : t.rateStatus === 'drops' ? `Stroke rate dropped: ${at}` : t.rateStatus === 'rises' ? `Stroke rate went up: ${at}` : t.rateStatus === 'steady' ? `Stroke rate held: ${at}` : '';
  return withFinding(lineChart({
    id: 'c-ow-rate', title: 'Stroke rate', value: String(round(median(vals), 0)), unit: 'strokes per minute',
    pts: vals, tips: sp.map((x) => `${kmLabel(ow, x.i)} km: ${round(x.r, 0)}`), xLabels: spreadLabels(sp.length, (k) => kmLabel(ow, sp[k]!.i)),
    yMin, yMax, yTicks: [yMin, (yMin + yMax) / 2, yMax],
    legend: [{ cls: 'k-line', text: `Each ${ow.splitM} m` }], table: { head: ['Km', 'Strokes per minute'], rows: sp.map((x) => [kmLabel(ow, x.i), round(x.r, 0)]) },
  }), sentence);
}

/** Where the water temperature of a swim comes from, as the athlete reads it. */
const TEMP_NOTE: Record<OwTempSource, string> = { watch: 'wrist, a guide only', thermometer: 'your thermometer', official: 'official value', reported: 'your value' };
const waterTile = (t: { tempC: number | null; source: OwTempSource | null }) => (t.tempC === null || t.source === null ? '' : tile('Water', `${round(t.tempC, 0)} °C`, esc(TEMP_NOTE[t.source])));

function openWaterHtml(c: Ctx, a: Activity): string {
  const file = readOpenWaterFile(a.rawPath), ow = openWaterReview(file?.samples ?? []), fact = c.r.swimFact(a.id);
  const state = owWatch(fact, ow.quality), temp = owTemp(state, ow.quality, ow.water?.tempC ?? file?.watch?.waterTempC ?? null, fact);
  if (state === 'not_worn') {
    const water = waterTile(temp);
    return (water ? `<div class="tiles">${water}</div>` : '') + '<p class="hint">The watch was not on you in this swim. Time and distance are from the boat.</p>';
  }
  if (ow.quality === 'no_records') return '<p class="hint">No part-by-part data for this swim</p>';
  if (ow.quality === 'no_strokes') {
    // The athlete confirmed the watch on the wrist: the swim counts, and the wrist temperature is water.
    const water = state === 'worn' ? waterTile(temp) : '';
    return (water ? `<div class="tiles">${water}</div>` : '') + '<p class="hint">The watch counted almost no strokes</p>';
  }
  const st = ow.stops, charts = owPaceChart(ow) + owRateChart(ow);
  const stops = !st || st.count === 0 ? tile('Stops', 'None') : tile('Stops', `${st.count} · ${st.totalS < 60 ? fmtSec(st.totalS) : fmtDur(st.totalS)}`, esc('20 s or more without strokes'));
  return '<h2>Your swim, part by part</h2>' + (charts ? `<div class="grid2">${charts}</div>` : '') +
    '<div class="tiles">' + stops + (ow.movingPace100S === null ? '' : tile('Moving pace per 100 m', fmtPace(ow.movingPace100S))) +
    waterTile(temp) + '</div>';
}

export function buildReview(c: Ctx, text: Record<string, string>): { html: Record<string, string>; text: Record<string, string> } {
  const a = pickSwim(c.acts, c.r);
  if (!a) return { html: { content: emptyChart('No swim yet', 'Sync Garmin or load an export') }, text: {} };
  const r = sessionReview(a, c.a.lengths([a.id]), c.zone), pool = a.sport === 'swim_pool', few = fewReps(r.reps);
  const account = c.r.account(a.id);
  const content = `<h2>${esc(dayShort(r.day))} · ${pool ? 'Pool swim' : 'Open water swim'}</h2>` + tilesHtml(!pool && c.r.swimFact(a.id)?.watchWorn === false ? { ...r, avgHr: null } : r) +
    accountHtml(account) + (pool ? '' : openWaterHtml(c, a)) +
    swamHtml(r) + (few ? fewSection(few) : r.main ? mainSection(r.main) : '') + mixHtml(r) +
    (pool && r.confidence === 'low' ? '<p class="hint">Mixed strokes or drills: these numbers are a guide only</p>' : '') +
    (text.next_time ? `<p class="next">Next time: ${esc(text.next_time)}</p>` : '');
  return { html: { content }, text: {} };
}
