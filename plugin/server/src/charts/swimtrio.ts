import { fmtPace } from '../metrics/reps.js';
import type { FreestyleTrend } from '../metrics/freestyle.js';
import type { SwimTrio, TrioWeek } from '../metrics/swimtrio.js';
import { median } from '../metrics/swim.js';
import { addDays, daysBetween, weekStart } from '../metrics/time.js';
import { dayLabel, dayShort } from '../pages/context.js';
import { esc } from './svg.js';

const EFFORT = '400 m';

/** Stacked panels on one date scale. Always dark, as the athlete asked; the colors stay inside `.tr`. Emit once per page. */
export const TRIO_CSS = '<style>' +
  '.tr{background:#24222c;color:#fff;border-radius:16px;padding:1rem;color-scheme:dark}' +
  '.tr h3{display:flex;align-items:center;gap:.45rem;font-size:.95rem;font-weight:600;color:#fff;margin:1rem 0 .15rem}' +
  '.tr h3:first-child{margin-top:0}' +
  '.tr h3 svg{width:16px;height:16px;fill:none;stroke:#5ce1e6;stroke-width:2;stroke-linecap:round;stroke-linejoin:round}' +
  '.tr .lg{color:#b9b7c4;margin:0 0 .3rem}' +
  '.tr .p{display:block;width:100%;height:auto}' +
  '.tr .pa{fill:#1a1a1a}.tr .g{stroke:#2f2f38;stroke-width:1}' +
  '.tr .t{font-size:9.5px;fill:#a9a7b5}.tr .em{font-size:10.5px;fill:#a9a7b5;text-anchor:middle}' +
  '.tr .b{fill:#0e5a5a;fill-opacity:.8}.tr .b.n{fill-opacity:.4}' +
  '.tr .d{fill:#0e5a5a;fill-opacity:.7;stroke:#5ce1e6;stroke-width:1.5}.tr .d.au{fill:#f5c842;fill-opacity:1;stroke:#f5c842}' +
  '.tr .l{fill:none;pointer-events:stroke;stroke:#5ce1e6;stroke-width:2;stroke-linecap:round;stroke-linejoin:round}.tr .l.h{stroke:#f7d95b}.tr .l.dd{stroke-dasharray:5 4}' +
  '.tr .d.s{fill:#5ce1e6;fill-opacity:.6;stroke:none}.tr .z{stroke:#6d6b78;stroke-width:1}' +
    '.tr .key i{border-radius:0;height:0;border-top:2px solid #5ce1e6}.tr .key i.kh{border-color:#f7d95b}.tr .key i.kdd{border-top-style:dashed}' +
  '.tr .key i.ks{width:7px;height:7px;border:0;border-radius:50%;background:#5ce1e6;opacity:.6}' +
  '.tr .key i.kb{height:10px;border:0;border-radius:2px;background:#0e5a5a}' +
  '.tr .key i.kd,.tr .key i.ka{width:9px;height:9px;border:1.5px solid #5ce1e6;border-radius:50%;background:#0e5a5a}.tr .key i.ka{background:#f5c842;border-color:#f5c842}' +
  '.tr .hint,.tr summary,.tr th{color:#b9b7c4}.tr th,.tr td{border-color:#2f2f38}' +
  '@media (max-width:40rem){.tr .t{font-size:19px}.tr .em{font-size:20px}.tr .o{display:none}}' +
  '</style>';

const VW = 560, LG = 46, RG = 40, PW = VW - LG - RG, PAD = 14;
/** Plot heights: 50, 20 and 30 % of the stack. */
const PH = [190, 76, 114] as const, XLAB = 22;
/** Plot heights of the technique set: SWOLF, distance per stroke vs stroke rate, fade. */
const TH = [100, 100, 100] as const;
const r1 = (x: number) => Math.round(x * 10) / 10;
const ICON = '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M1.5 13.5h13M2.5 10.5l3.5-4 3 2.5 4.5-6"/></svg>';

/** Ticks on a step from `steps` with at most `max` ticks; the range always holds the values and spans at least two steps. */
export function niceAxis(lo0: number, hi0: number, steps: number[], max = 8, zero = false): { lo: number; hi: number; ticks: number[] } {
  for (const step of steps) {
    let lo = zero ? 0 : Math.floor(lo0 / step) * step, hi = Math.ceil(hi0 / step) * step;
    while ((hi - lo) / step < 2) { if (zero || lo - step < 0) hi += step; else { lo -= step; if ((hi - lo) / step < 2) hi += step; } }
    const n = Math.round((hi - lo) / step) + 1;
    if (n <= max || step === steps[steps.length - 1]) return { lo, hi, ticks: Array.from({ length: n }, (_, i) => lo + i * step) };
  }
  throw new Error('no steps');
}

/** A smooth path through the points (Catmull-Rom as cubic Bézier), with no overshoot. */
export function smoothPath(p: [number, number][]): string {
  if (p.length < 2) return '';
  const k = Math.round;
  let d = `M${k(p[0]![0])} ${k(p[0]![1])}`;
  for (let i = 0; i < p.length - 1; i++) {
    const p0 = p[i - 1] ?? p[i]!, a = p[i]!, b = p[i + 1]!, p3 = p[i + 2] ?? b;
    // Clamp the control points between the two ends, so the curve never shows a value that no point has.
    const lo = Math.min(a[1], b[1]), hi = Math.max(a[1], b[1]), c = (v: number) => Math.min(hi, Math.max(lo, v));
    d += `C${k(a[0] + (b[0] - p0[0]) / 6)} ${k(c(a[1] + (b[1] - p0[1]) / 6))} ${k(b[0] - (p3[0] - a[0]) / 6)} ${k(c(b[1] - (p3[1] - a[1]) / 6))} ${k(b[0])} ${k(b[1])}`;
  }
  return d;
}

interface Axis { lo: number; hi: number; ticks: number[] }
/** Every axis grows up: a larger number is higher, a negative number is below zero. */
const yOf = (ax: Axis, h: number) => (v: number) => PAD + ((ax.hi - v) / (ax.hi - ax.lo)) * h;
const PACE_STEPS = [2, 5, 10, 15, 20, 30, 60], KM_STEPS = [2, 5, 10, 20, 50, 100], HR_STEPS = [10, 20, 50];

interface Frame { h: number; left: Axis; right?: Axis | null; lf?: (v: number) => string; rf?: (v: number) => string; xl?: string; aria: string }
function frame({ h, left, right = null, lf = fmtPace, rf = String, xl = '', aria }: Frame, inner: string): string {
  const y = yOf(left, h), yr = right ? yOf(right, h) : null;
  const H = PAD + h + (xl ? XLAB : 6);
  const grid = left.ticks.map((t) => `<line class="g" x1="${LG}" x2="${VW - RG}" y1="${r1(y(t))}" y2="${r1(y(t))}"/>` +
    `<text class="t" x="${LG - 6}" y="${r1(y(t) + 4)}" text-anchor="end">${lf(t)}</text>`).join('');
  const rt = right && yr ? right.ticks.map((t) => `<text class="t" x="${VW - RG + 6}" y="${r1(yr(t) + 4)}">${rf(t)}</text>`).join('') : '';
  return `<svg class="p" viewBox="0 0 ${VW} ${H}" role="img" aria-label="${esc(aria)}"><rect class="pa" x="${LG}" y="${PAD}" width="${PW}" height="${h}"/>` +
    grid + rt + inner + xl + '</svg>';
}

const empty = (h: number, xl: string, msg: string) => frame({ h, left: { lo: 0, hi: 1, ticks: [] }, xl, aria: msg + '.' },
  `<text class="em" x="${LG + PW / 2}" y="${PAD + h / 2 + 4}">${msg}</text>`);

/** One point per week (the last of each week, and the first point), so a 4-week mean costs few bytes and keeps its shape. */
export function perWeek<T extends { day: string }>(pts: T[]): T[] {
  return pts.filter((p, i) => i === 0 || i === pts.length - 1 || weekStart(pts[i + 1]!.day) !== weekStart(p.day));
}
const line = (pts: [number, number][], cls = 'l', tip = '') => (pts.length > 1 ? `<path class="${cls}" d="${smoothPath(pts)}">${tip ? `<title>${esc(tip)}</title>` : ''}</path>` : '');

/** Date labels every 2 weeks under a panel. Every panel has them, so each chart reads on its own. */
function dateLabels(from: string, days: number, h: number): string {
  const xw = (day: string) => LG + (daysBetween(from, day) / days) * PW;
  return Array.from({ length: Math.ceil(days / 14) }, (_, i) => addDays(from, 14 * i))
    .map((d, i) => `<text class="t${i % 2 ? ' o' : ''}" x="${r1(xw(d))}" y="${PAD + h + 17}" text-anchor="${d === from ? 'start' : 'middle'}">${dayLabel(d)}</text>`).join('');
}

const head = (title: string, keys: [string, string][]) =>
  `<h3>${ICON}${esc(title)}</h3><p class="lg">${keys.map(([c, t]) => `<span class="key"><i class="${c}"></i>${esc(t)}</span>`).join('')}</p>`;

const signed = (v: number) => (Math.abs(v) < 1e-9 ? '0' : `${v > 0 ? '+' : '−'}${Math.abs(round1(v))}`);
const round1 = (v: number) => Math.round(v * 10) / 10;

/** The stacked pace, best 100 m and 400 m, and heart rate panels. `t.swims` is in day order. */
export function trioChart(t: SwimTrio, poolLabel: string): string {
  const end = addDays(t.from, t.days);
  const x = (day: string) => LG + ((daysBetween(t.from, day) + 0.5) / t.days) * PW;
  const xw = (day: string) => LG + (daysBetween(t.from, day) / t.days) * PW;
  const s = t.swims;

  // Panel 1: weekly distance bars (right), pace dots and the 4-week pace line (left).
  const pv = s.flatMap((w) => (w.paceAvg === null ? [w.pace100S] : [w.pace100S, w.paceAvg]));
  const p1 = niceAxis(Math.min(...pv), Math.max(...pv), PACE_STEPS);
  const km = niceAxis(0, Math.max(...t.weeks.map((w) => w.km), 1), KM_STEPS, 8, true);
  const y1 = yOf(p1, PH[0]), yk = yOf(km, PH[0]);
  const bars = t.weeks.map((w) => {
    const x0 = xw(w.week) + 3, x1 = Math.min(xw(addDays(w.week, 7)), xw(end)) - 3, top = yk(w.km);
    return w.km > 0 ? `<rect class="b${w.partial ? ' n' : ''}" x="${r1(x0)}" y="${r1(top)}" width="${r1(x1 - x0)}" height="${r1(PAD + PH[0] - top)}" rx="2"><title>Week of ${dayLabel(w.week)}: ${w.km} km in the pool${w.partial ? ' so far' : ''}</title></rect>` : '';
  }).join('');
  const dots1 = s.map((w) => `<circle class="d" cx="${Math.round(x(w.day))}" cy="${Math.round(y1(w.pace100S))}" r="4"><title>${dayShort(w.day)}: ${fmtPace(w.pace100S)}/100 m, ${r1(w.km)} km${w.swims > 1 ? `, ${w.swims} swims` : ''}</title></circle>`).join('');
  const a1 = s.filter((w) => w.paceAvg !== null);
  const last = a1[a1.length - 1];
  const panel1 = head('Swim pace vs distance', [['kb', 'Weekly pool distance, km (right)'], ['kd', 'Freestyle pace of a swim (left)'], ['', '4-week average pace']]) +
    frame({ h: PH[0], left: p1, right: km, xl: dateLabels(t.from, t.days, PH[0]), aria: `Freestyle pace per 100 m for ${s.length} swim days, with weekly pool distance. ${last ? `Latest 4-week average ${fmtPace(last.paceAvg!)}.` : ''}` },
      bars + dots1 + line(perWeek(a1).map((w) => [x(w.day), y1(w.paceAvg!)])));

  // Panel 2: best 400 m and best 100 m per swim day. Only the 400 m dots carry a title; the table has the 100 m.
  const b = s.filter((w) => w.best400S !== null), sp = s.filter((w) => w.best100S !== null);
  let panel2: string;
  if (b.length || sp.length) {
    const bv = [...b.flatMap((w) => [w.best400S!, w.best400Avg ?? w.best400S!]), ...sp.flatMap((w) => [w.best100S!, w.best100Avg ?? w.best100S!])];
    const p2 = niceAxis(Math.min(...bv), Math.max(...bv), PACE_STEPS.slice(1), 6);
    const y2 = yOf(p2, PH[1]);
    const dots100 = sp.map((w) => `<circle class="d s" cx="${Math.round(x(w.day))}" cy="${Math.round(y2(w.best100S!))}" r="3"/>`).join('');
    const dots400 = b.map((w) => `<circle class="d${w.gold ? ' au' : ''}" cx="${Math.round(x(w.day))}" cy="${Math.round(y2(w.best400S!))}" r="4"><title>${dayShort(w.day)}: 400 m in ${fmtPace(w.best400S! * 4)}${w.gold ? ', fastest so far' : ''}${w.best100S !== null ? `; best 100 m ${fmtPace(w.best100S)}` : ''}</title></circle>`).join('');
    panel2 = frame({ h: PH[1], left: p2, xl: dateLabels(t.from, t.days, PH[1]), aria: `Fastest 400 m and 100 m of freestyle without a stop, in ${b.length} and ${sp.length} swim days.` },
      dots100 + dots400 +
      line(perWeek(sp.filter((w) => w.best100Avg !== null)).map((w) => [x(w.day), y2(w.best100Avg!)]), 'l dd') +
      line(perWeek(b.filter((w) => w.best400Avg !== null)).map((w) => [x(w.day), y2(w.best400Avg!)])));
  } else panel2 = empty(PH[1], dateLabels(t.from, t.days, PH[1]), 'No 100 m of freestyle without a stop yet');
  panel2 = head('Best 100 m and 400 m pace', [['kd', 'Fastest 400 m of a swim'], ['ka', 'Faster than every earlier 400 m here'], ['', '400 m, 4-week average'], ['ks', 'Fastest 100 m'], ['kdd', '100 m, 4-week average']]) + panel2;

  // Panel 3: pace and heart rate trends over the same swims. The date labels sit under this panel only.
  const xl = dateLabels(t.from, t.days, PH[2]);
  const h = s.filter((w) => w.hrAvg !== null);
  let panel3: string;
  if (h.length) {
    const p3 = niceAxis(Math.min(...h.map((w) => w.hrPaceAvg!)), Math.max(...h.map((w) => w.hrPaceAvg!)), PACE_STEPS);
    const hr = niceAxis(Math.min(...h.map((w) => w.hrAvg!)), Math.max(...h.map((w) => w.hrAvg!)), HR_STEPS, 6);
    const y3 = yOf(p3, PH[2]), yh = yOf(hr, PH[2]);
    const lh = h[h.length - 1]!, hs = perWeek(h);
    const lines = h.length > 1
      ? line(hs.map((w) => [x(w.day), y3(w.hrPaceAvg!)]), 'l', `4-week average pace, now ${fmtPace(lh.hrPaceAvg!)}/100 m`) +
        line(hs.map((w) => [x(w.day), yh(w.hrAvg!)]), 'l h', `4-week average heart rate, now ${Math.round(lh.hrAvg!)} bpm`)
      : `<circle class="d" cx="${r1(x(h[0]!.day))}" cy="${r1(y3(h[0]!.hrPaceAvg!))}" r="4"/>`;
    panel3 = frame({ h: PH[2], left: p3, right: hr, xl, aria: `4-week average pace and heart rate over ${h.length} swims with heart rate.` }, lines);
  } else {
    panel3 = empty(PH[2], xl, s.some((w) => w.hr !== null) ? 'The trend needs 3 swims with heart rate in 4 weeks' : 'No swims with heart rate from the watch yet');
  }
  panel3 = head('Swim pace vs heart rate', [['', '4-week average pace (left)'], ['kh', '4-week average heart rate, bpm (right)']]) + panel3;

  const best = (v: (number | null)[], k = 1) => { const f = v.filter((n): n is number => n !== null); return f.length ? fmtPace(Math.min(...f) * k) : '–'; };
  const rows = [...t.weeks].reverse().map((w) => {
    const ws = s.filter((x) => x.day >= w.week && x.day < addDays(w.week, 7));
    const hs = ws.filter((x) => x.hr !== null).map((x) => x.hr!);
    return `<tr><td>${dayLabel(w.week)}</td><td>${w.km}</td><td>${ws.reduce((n, x) => n + x.swims, 0)}</td><td>${ws.length ? fmtPace(median(ws.map((x) => x.pace100S))!) : '–'}</td>` +
      `<td>${best(ws.map((x) => x.best100S))}</td><td>${best(ws.map((x) => x.best400S), 4)}</td><td>${hs.length ? Math.round(median(hs)!) : '–'}</td></tr>`;
  }).join('');
  return `<article class="tr" aria-label="Swim pace, distance and heart rate">` + panel1 + panel2 + panel3 +
    `<details class="tbl"><summary>Numbers</summary><table><thead><tr><th>Week of</th><th>km</th><th>Pool swims</th><th>Pace per 100 m</th><th>Best 100 m</th><th>Best 400 m</th><th>HR</th></tr></thead><tbody>${rows}</tbody></table></details>` +
    `<p class="hint">Freestyle in the ${esc(poolLabel)} pool only. Lines are the average of the last 4 weeks. Heart rate from the wrist in water is a guide only.</p></article>`;
}

/** Weekly technique of the same freestyle lengths: SWOLF, distance per stroke against stroke rate, and fade in long swims. */
export function techniqueChart(fr: FreestyleTrend, fade: TrioWeek[] | null, from: string, days: number): string {
  const pool = fr.poolLengthM;
  const x = (week: string) => LG + ((daysBetween(from, week) + 3.5) / days) * PW;
  const wk = fr.weeks.filter((w) => w.n !== null).map((w) => ({ ...w, n: w.n! }));
  const tip = (w: { week: string }, v: string) => `<title>Week of ${dayLabel(w.week)}: ${esc(v)}</title>`;

  // Panel A: SWOLF, lower is better.
  const sv = wk.map((w) => w.n.swolf);
  const sa = niceAxis(Math.min(...sv), Math.max(...sv), [1, 2, 5, 10], 6);
  const ys = yOf(sa, TH[0]);
  const pa = head('SWOLF', [['kd', 'Seconds plus strokes for one length, weekly median']]) +
    frame({ h: TH[0], left: sa, lf: String, xl: dateLabels(from, days, TH[0]), aria: `Weekly freestyle SWOLF over ${wk.length} weeks; lower is better.` },
      line(wk.map((w) => [x(w.week), ys(w.n.swolf)])) +
      wk.map((w) => `<circle class="d" cx="${Math.round(x(w.week))}" cy="${Math.round(ys(w.n.swolf))}" r="4">${tip(w, `SWOLF ${round1(w.n.swolf)}, pace ${fmtPace(w.n.pace100S)}/100 m`)}</circle>`).join(''));

  // Panel B: distance per stroke (left) against stroke rate (right).
  const dps = (w: (typeof wk)[number]) => w.n.strokeM;
  const da = niceAxis(Math.min(...wk.map(dps)), Math.max(...wk.map(dps)), [0.05, 0.1, 0.2, 0.5], 6);
  const ra = niceAxis(Math.min(...wk.map((w) => w.n.strokeRate)), Math.max(...wk.map((w) => w.n.strokeRate)), [1, 2, 5, 10], 6);
  const yd = yOf(da, TH[1]), yr = yOf(ra, TH[1]);
  const pb = head('Distance per stroke vs stroke rate', [['', 'Metres per stroke, watch arm (left)'], ['kh', 'Strokes per minute, watch arm (right)']]) +
    frame({ h: TH[1], left: da, right: ra, lf: (v) => v.toFixed(2), xl: dateLabels(from, days, TH[1]), aria: `Weekly distance per stroke and stroke rate over ${wk.length} weeks.` },
      line(wk.map((w) => [x(w.week), yd(dps(w))])) + line(wk.map((w) => [x(w.week), yr(w.n.strokeRate)]), 'l h'));

  // Panel C: fade in the longest swim without a stop. Above zero, the swim slowed down.
  const xl = dateLabels(from, days, TH[2]);
  const fw = (fade ?? []).filter((w) => w.fadeS !== null);
  let pc: string;
  if (fw.length) {
    const fv = fw.map((w) => w.fadeS!);
    const fa = niceAxis(Math.min(0, ...fv), Math.max(0, ...fv), [1, 2, 5, 10], 4);
    const yf = yOf(fa, TH[2]);
    pc = frame({ h: TH[2], left: fa, lf: signed, xl, aria: `Weekly fade in ${fw.length} weeks with a 400 m swim without a stop.` },
      `<line class="z" x1="${LG}" x2="${VW - RG}" y1="${r1(yf(0))}" y2="${r1(yf(0))}"/>` + line(fw.map((w) => [x(w.week), yf(w.fadeS!)])) +
      fw.map((w) => `<circle class="d" cx="${Math.round(x(w.week))}" cy="${Math.round(yf(w.fadeS!))}" r="4">${tip(w, `${signed(w.fadeS!)} s per 100 m from the first to the last quarter, ${w.fadeN} swim${w.fadeN > 1 ? 's' : ''}`)}</circle>`).join(''));
  } else pc = empty(TH[2], xl, fade === null ? 'Fade shows for the main pool only' : `No ${EFFORT} of freestyle without a stop yet`);
  pc = head('Fade in long swims', [['kd', 'Last quarter minus first quarter, s per 100 m']]) + pc;

  const fadeByWeek = new Map((fade ?? []).map((w) => [w.week, w]));
  const rows = [...fr.weeks].reverse().map((w) => {
    const f = fadeByWeek.get(w.week)?.fadeS ?? null;
    return `<tr><td>${dayLabel(w.week)}</td><td>${w.n ? round1(w.n.swolf) : '–'}</td><td>${w.n ? w.n.strokeM.toFixed(2) : '–'}</td><td>${w.n ? round1(w.n.strokeRate) : '–'}</td><td>${f === null ? '–' : signed(f)}</td><td>${w.lengths}</td></tr>`;
  }).join('');
  const { first, last } = fr;
  const finding = first && last ? ` SWOLF ${round1(first.swolf)} in the first 4 weeks, ${round1(last.swolf)} in the last 4 weeks, at a pace of ${fmtPace(first.pace100S)} and ${fmtPace(last.pace100S)}.` : '';
  return `<article class="tr" aria-label="Freestyle technique">` + pa + pb + pc +
    `<details class="tbl"><summary>Numbers</summary><table><thead><tr><th>Week of</th><th>SWOLF</th><th>m per stroke</th><th>Stroke rate</th><th>Fade</th><th>Lengths</th></tr></thead><tbody>${rows}</tbody></table></details>` +
    `<p class="hint">SWOLF and fade are weekly medians, distance per stroke and stroke rate weekly averages. At the same pace, a lower SWOLF is better. Strokes count the watch arm. Fade compares the last and the first quarter of the longest swim without a stop.${finding}</p></article>`;
}
