import { chip, esc, f1, type ChipKind } from './svg.js';
import { sparkline } from './spark.js';

const CX = 60, CY = 58, R = 46;

function pt(f: number): [number, number] {
  const a = Math.PI * (1 - Math.max(0, Math.min(1, f)));
  return [CX + R * Math.cos(a), CY - R * Math.sin(a)];
}

function arc(a: number, b: number, cls: string): string {
  const [x1, y1] = pt(a), [x2, y2] = pt(b);
  return `<path class="${cls}" d="M${f1(x1)} ${f1(y1)} A${R} ${R} 0 0 1 ${f1(x2)} ${f1(y2)}"/>`;
}

export interface GaugeOpts {
  label: string; value: string; unit: string; min: number; max: number;
  v: number | null;                       // null: track only, no marker, no verdict
  band?: [number, number] | null;         // normal range
  fill?: boolean;                         // goal gauge: filled arc instead of marker
  status?: { kind: ChipKind | 'none'; text: string };
  spark?: (number | null)[];              // last days, drawn with the band
  hint?: string; aria: string;
}

/** Half-circle gauge card of mockup v2. */
export function gauge(o: GaugeOpts): string {
  const f = o.v === null ? 0 : (o.v - o.min) / (o.max - o.min);
  const s = [`<svg class="g" viewBox="0 0 120 66" role="img" aria-label="${esc(o.aria)}">`, arc(0, 1, 'trk')];
  if (o.band) s.push(arc((o.band[0] - o.min) / (o.max - o.min), (o.band[1] - o.min) / (o.max - o.min), 'band'));
  if (o.v !== null) {
    if (o.fill) s.push(arc(0, Math.max(f, 0.02), 'val'));
    else { const [x, y] = pt(f); s.push(`<circle class="mk" cx="${f1(x)}" cy="${f1(y)}" r="6.5"/>`); }
  }
  s.push(`<text class="gv${o.value.length > 4 ? ' sm' : ''}" x="60" y="56" text-anchor="middle">${esc(o.value)}</text></svg>`);
  s.push(`<p class="unit">${esc(o.unit)}</p>`);
  if (o.status) s.push(chip(o.status.kind === 'none' ? 'note' : o.status.kind, o.status.text));
  if (o.spark) s.push(sparkline(o.spark, o.band));
  if (o.hint) s.push(`<p class="hint">${esc(o.hint)}</p>`);
  return `<article class="card stat"><h3>${esc(o.label)}</h3>${s.join('')}</article>`;
}
