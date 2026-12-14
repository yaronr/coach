/** Beat intervals in ms from the hrv messages of a decoded FIT file. The SDK gives seconds; a value that is null or 65.535 s or more is invalid and dropped. */
export function readBeatIntervals(messages: any): number[] {
  const out: number[] = [];
  for (const m of messages?.hrvMesgs ?? []) {
    for (const t of [].concat(m?.time ?? [])) if (typeof t === 'number' && Number.isFinite(t) && t > 0 && t < 65.535) out.push(Math.round(t * 1000));
  }
  return out;
}
