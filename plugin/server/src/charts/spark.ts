import { f1 } from './svg.js';

/** Small line of the last days with the normal band behind it. Null points break the line. */
export function sparkline(pts: (number | null)[], band?: [number, number] | null, w = 120, h = 30): string {
  const vals = pts.filter((v): v is number => v !== null);
  if (vals.length < 2) return '';
  let lo = Math.min(...vals), hi = Math.max(...vals);
  if (band) { lo = Math.min(lo, band[0]); hi = Math.max(hi, band[1]); }
  if (hi === lo) { hi += 1; lo -= 1; }
  const pad = (hi - lo) * 0.15;
  lo -= pad; hi += pad;
  const X = (i: number) => 3 + ((w - 6) * i) / Math.max(1, pts.length - 1);
  const Y = (v: number) => 3 + (h - 6) * (1 - (v - lo) / (hi - lo));
  const segs: string[][] = [];
  let cur: string[] = [];
  pts.forEach((v, i) => {
    if (v === null) { if (cur.length) segs.push(cur); cur = []; } else cur.push(`${f1(X(i))},${f1(Y(v))}`);
  });
  if (cur.length) segs.push(cur);
  const b = band ? `<rect class="bandf" x="0" width="${w}" y="${f1(Y(band[1]))}" height="${f1(Y(band[0]) - Y(band[1]))}" rx="2"/>` : '';
  return `<svg class="sp" viewBox="0 0 ${w} ${h}" preserveAspectRatio="none" aria-hidden="true">${b}` +
    segs.filter((s) => s.length).map((s) => `<polyline class="ln" points="${s.join(' ')}"/>`).join('') + '</svg>';
}
