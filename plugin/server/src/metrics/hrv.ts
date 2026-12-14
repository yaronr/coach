/** Coach judgement: a beat interval outside 300-2000 ms (200 to 30 beats per minute) is a missed or false beat. */
const RR_MIN_MS = 300, RR_MAX_MS = 2000;
/** Coach judgement: a beat interval that differs by more than 20% from the previous kept one is an artifact. */
const RR_JUMP = 0.2;

/** Beat intervals without artifacts, and the share of the input that was dropped. */
export function cleanRr(rrMs: number[]): { rr: number[]; artifactShare: number } {
  const rr: number[] = [];
  for (const x of rrMs) {
    if (!(x >= RR_MIN_MS && x <= RR_MAX_MS)) continue;
    const prev = rr[rr.length - 1];
    if (prev !== undefined && Math.abs(x - prev) / prev > RR_JUMP) continue;
    rr.push(x);
  }
  return { rr, artifactShare: rrMs.length === 0 ? 0 : (rrMs.length - rr.length) / rrMs.length };
}

/** Root mean square of successive differences in ms. Null with fewer than 2 intervals. After cleaning, two kept intervals can have a dropped one between them. */
export function rmssd(rrMs: number[]): number | null {
  if (rrMs.length < 2) return null;
  let s = 0;
  for (let i = 1; i < rrMs.length; i++) s += (rrMs[i]! - rrMs[i - 1]!) ** 2;
  return Math.sqrt(s / (rrMs.length - 1));
}
