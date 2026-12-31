import { chartCard, esc, f1, grid, key, scale, xlab, xs, type ChartHead } from './svg.js';

export interface StackOpts extends ChartHead {
  /** Segments go from the bottom up. `cls` is the fill class of the segment. */
  bars: { label: string; segs: { cls: string; v: number; tip: string }[] }[];
  /** Bar width in pixels, 7 by default. */
  barW?: number;
  yMax: number; yTicks: number[]; tickFmt?: (t: number) => string;
  legend: { cls: string; text: string }[];
  table: { head: string[]; rows: (string | number)[][] };
}

/** The surface gap between two segments, in pixels. */
const GAP = 2;

/** Stacked bars. A segment with value 0 draws nothing. A gap of 2 px in the card colour separates the segments. */
export function stackChart(o: StackOpts): string {
  const y = scale(0, o.yMax), x = xs(o.bars.length), bw = o.barW ?? 7;
  let bars = '';
  o.bars.forEach((b, i) => {
    let base = 0;
    for (const s of b.segs) {
      if (s.v <= 0) continue;
      const top = y(base + s.v), bottom = y(base);
      const h = Math.max(1, bottom - top - (base > 0 ? GAP : 0));
      bars += `<rect class="${s.cls}" x="${f1(x(i) - bw / 2)}" y="${f1(bottom - h)}" width="${bw}" height="${f1(h)}"><title>${esc(s.tip)}</title></rect>`;
      base += s.v;
    }
  });
  const inner = grid(y, o.yTicks, o.tickFmt ?? String) + bars + xlab(x, o.bars.map((b) => b.label));
  return chartCard(o, inner, o.legend.map((k) => key(k.cls, k.text)).join(''), o.table);
}
