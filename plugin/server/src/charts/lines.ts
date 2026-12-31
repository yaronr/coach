import { chartCard, dots, endDot, grid, key, L, polylines, RT, scale, W, xlab, xs, f1, type ChartHead } from './svg.js';

export interface LineOpts extends ChartHead {
  pts: (number | null)[]; tips: string[]; xLabels: string[];
  yMin: number; yMax: number; yTicks: number[]; tickFmt?: (t: number) => string;
  band?: [number, number] | null;
  goal?: { v: number; label: string } | null;
  /** An optional second series on the same axis, drawn in the second colour. */
  second?: { pts: (number | null)[]; tips: string[] } | null;
  /** An optional third series, drawn as a dashed grey line. */
  third?: { pts: (number | null)[]; tips: string[] } | null;
  legend: { cls: string; text: string }[];
  /** Null when the page shows the same numbers in its own table. */
  table: { head: string[]; rows: (string | number)[][] } | null;
}

/** One series (or two on the same axis), right-side axis, optional normal band and goal line. A null point breaks the line. */
export function lineChart(o: LineOpts): string {
  const y = scale(o.yMin, o.yMax), x = xs(o.pts.length);
  let inner = '';
  if (o.band) inner += `<rect class="bandf" x="${L}" width="${W - RT - L}" y="${f1(y(o.band[1]))}" height="${f1(y(o.band[0]) - y(o.band[1]))}" rx="3"/>`;
  inner += grid(y, o.yTicks, o.tickFmt ?? String);
  if (o.goal) {
    inner += `<line class="goal" x1="${L}" x2="${W - RT}" y1="${f1(y(o.goal.v))}" y2="${f1(y(o.goal.v))}"/>` +
      `<text class="ax strong" x="${W - RT + 6}" y="${f1(y(o.goal.v) + 3.5)}">${o.goal.label.replace(/&/g, '&amp;').replace(/</g, '&lt;')}</text>`;
  }
  // A point with no neighbour has no line, so it gets a dot. The last point has its own dot.
  const lastI = o.pts.reduce((m: number, v, i) => (v === null ? m : i), -1);
  o.pts.forEach((v, i) => {
    if (v !== null && i !== lastI && (o.pts[i - 1] ?? null) === null && (o.pts[i + 1] ?? null) === null) inner += `<circle class="dot" cx="${f1(x(i))}" cy="${f1(y(v))}" r="4"/>`;
  });
  inner += polylines(x, y, o.pts) + dots(x, y, o.pts, o.tips) + endDot(x, y, o.pts);
  const extra = (s: { pts: (number | null)[]; tips: string[] }, n: 2 | 3) => {
    const p = s.pts, last = p.reduce((m: number, v, i) => (v === null ? m : i), -1);
    return polylines(x, y, p, `ln${n}`) + p.map((v, i) => (v === null || (i !== last && ((p[i - 1] ?? null) !== null || (p[i + 1] ?? null) !== null)) ? ''
      : `<circle class="dot${n}" cx="${f1(x(i))}" cy="${f1(y(v))}" r="${i === last ? 4.5 : 4}"/>`)).join('') + dots(x, y, p, s.tips);
  };
  if (o.second) inner += extra(o.second, 2);
  if (o.third) inner += extra(o.third, 3);
  inner += xlab(x, o.xLabels);
  return chartCard(o, inner, o.legend.map((k) => key(k.cls, k.text)).join(''), o.table);
}
