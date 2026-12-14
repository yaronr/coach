const dayFmt = (zone: string) =>
  new Intl.DateTimeFormat('en-CA', { timeZone: zone, year: 'numeric', month: '2-digit', day: '2-digit' });

/** Local calendar day 'YYYY-MM-DD'. The activity's own offset wins; the zone is used when it is null. */
export function localDay(utcIso: string, offsetMin: number | null, zone: string): string {
  const t = new Date(utcIso);
  if (offsetMin !== null) return new Date(t.getTime() + offsetMin * 60000).toISOString().slice(0, 10);
  return dayFmt(zone).format(t);
}

export function addDays(day: string, n: number): string {
  const d = new Date(`${day}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

export function daysBetween(from: string, to: string): number {
  return Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86400000);
}

/** Monday of the ISO week. */
export function weekStart(day: string): string {
  const dow = new Date(`${day}T00:00:00Z`).getUTCDay(); // 0 = Sunday
  return addDays(day, -((dow + 6) % 7));
}
