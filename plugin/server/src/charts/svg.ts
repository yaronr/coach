// Geometry ported from scripts/mockup-dashboard.py (mockup v2). Class names match plugin/templates/base.css.
export function esc(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#x27;');
}

export type ChipKind = 'ok' | 'low' | 'high' | 'up' | 'note';
export const chip = (kind: ChipKind, text: string) => `<span class="chip ${kind}">${esc(text)}</span>`;

export const f1 = (x: number) => x.toFixed(1);

export const W = 320, H = 150, L = 8, RT = 44, T = 10, B = 22;

export function scale(ymin: number, ymax: number, invert = false): (v: number) => number {
  return (v) => {
    let f = (v - ymin) / (ymax - ymin);
    if (invert) f = 1 - f;
    return T + (H - T - B) * (1 - f);
  };
}

export const xs = (n: number) => (i: number) => L + 10 + (W - RT - L - 20) * (n === 1 ? 0.5 : i / (n - 1));

export function grid(y: (v: number) => number, ticks: number[], fmt: (t: number) => string): string {
  return ticks.map((t) => `<line class="grid" x1="${L}" x2="${W - RT}" y1="${f1(y(t))}" y2="${f1(y(t))}"/>` +
    `<text class="ax" x="${W - RT + 6}" y="${f1(y(t) + 3.5)}">${esc(fmt(t))}</text>`).join('');
}

export function xlab(x: (i: number) => number, labels: string[]): string {
  return labels.map((t, i) => (t ? `<text class="ax" x="${f1(x(i))}" y="${H - 5}" text-anchor="middle">${esc(t)}</text>` : '')).join('');
}

/** One polyline per run of non-null points: a null point breaks the line. */
export function polylines(x: (i: number) => number, y: (v: number) => number, pts: (number | null)[], cls = 'ln'): string {
  const segs: string[][] = [];
  let cur: string[] = [];
  pts.forEach((v, i) => {
    if (v === null) { if (cur.length) segs.push(cur); cur = []; } else cur.push(`${f1(x(i))},${f1(y(v))}`);
  });
  if (cur.length) segs.push(cur);
  return segs.map((s) => `<polyline class="${cls}" points="${s.join(' ')}"/>`).join('');
}

export function dots(x: (i: number) => number, y: (v: number) => number, pts: (number | null)[], tips: string[]): string {
  return pts.map((v, i) => (v === null ? '' :
    `<circle class="hit" cx="${f1(x(i))}" cy="${f1(y(v))}" r="9"><title>${esc(tips[i] ?? '')}</title></circle>`)).join('');
}

export function endDot(x: (i: number) => number, y: (v: number) => number, pts: (number | null)[]): string {
  for (let i = pts.length - 1; i >= 0; i--) {
    const v = pts[i];
    if (v !== null && v !== undefined) return `<circle class="dot" cx="${f1(x(i))}" cy="${f1(y(v))}" r="4.5"/>`;
  }
  return '';
}

export const key = (cls: string, text: string) => `<span class="key"><i class="${cls}"></i>${esc(text)}</span>`;

export interface ChartHead { id: string; title: string; chip?: { kind: ChipKind; text: string }; value: string; unit: string }

export function chartCard(h: ChartHead, inner: string, legend: string, table: { head: string[]; rows: (string | number)[][] } | null): string {
  const tb = !table ? '' : '<details class="tbl"><summary>Numbers</summary><table><thead><tr>' +
    table.head.map((c) => `<th scope="col">${esc(c)}</th>`).join('') + '</tr></thead><tbody>' +
    table.rows.map((r) => '<tr>' + r.map((c) => `<td>${esc(String(c))}</td>`).join('') + '</tr>').join('') + '</tbody></table></details>';
  return `<article class="card chart"><header><h3 id="${esc(h.id)}">${esc(h.title)}</h3>${h.chip ? chip(h.chip.kind, h.chip.text) : ''}` +
    `<p class="big"><b>${esc(h.value)}</b> <span>${esc(h.unit)}</span></p></header>` +
    `<svg viewBox="0 0 ${W} ${H}" role="img" aria-labelledby="${esc(h.id)}">${inner}</svg>` +
    `<p class="lg">${legend}</p>${tb}</article>`;
}

export function emptyChart(title: string, missing: string, nextStep?: string): string {
  return `<article class="card stat empty"><h3>${esc(title)}</h3><p class="hint">${esc(missing)}</p>${nextStep ? `<p class="hint">${esc(nextStep)}</p>` : ''}</article>`;
}
