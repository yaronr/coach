import { chartCard, esc, f1, grid, key, scale, xlab, xs, type ChartHead } from './svg.js';

export interface BarOpts extends ChartHead {
  bars: { label: string; v: number; plan?: number | null; partial?: boolean; tip: string }[];
  yMax: number; yTicks: number[]; tickFmt?: (t: number) => string;
  legend: { cls: string; text: string }[];
  table: { head: string[]; rows: (string | number)[][] };
}

/** Rounded bars; a bar with value 0 draws nothing. Plan ticks only for bars that have a plan. */
export function barChart(o: BarOpts): string {
  const y = scale(0, o.yMax), x = xs(o.bars.length);
  let bars = '';
  o.bars.forEach((b, i) => {
    if (b.v > 0) {
      const yy = y(b.v);
      bars += `<path class="${b.partial ? 'bar now' : 'bar'}" d="M${f1(x(i) - 7)} ${f1(y(0))} V${f1(yy + 3)} q0 -3 3 -3 h8 q3 0 3 3 V${f1(y(0))} Z"><title>${esc(b.tip)}</title></path>`;
    }
    if (b.plan != null) bars += `<line class="tick" x1="${f1(x(i) - 9)}" x2="${f1(x(i) + 9)}" y1="${f1(y(b.plan))}" y2="${f1(y(b.plan))}"/>`;
  });
  const inner = grid(y, o.yTicks, o.tickFmt ?? String) + bars + xlab(x, o.bars.map((b) => b.label));
  return chartCard(o, inner, o.legend.map((k) => key(k.cls, k.text)).join(''), o.table);
}
