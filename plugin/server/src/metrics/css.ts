/** Labels that are not a stroke: they never become the basis of a number. */
export const NOISY = new Set(['drill', 'unknown', 'mixed']);

/** CSS pace per 100 m from a 400 m and a 200 m time; null when the 400 pace is not slower than the 200 pace. */
export function cssPace100(t400S: number, t200S: number): number | null {
  return t400S > 2 * t200S ? (t400S - t200S) / 2 : null;
}
