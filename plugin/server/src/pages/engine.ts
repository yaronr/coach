import { esc } from '../charts/svg.js';

/** `{{key}}` inserts HTML-escaped text. `{{{key}}}` inserts a fragment that only server code builds. One pass: inserted text is never scanned again. */
export function fill(template: string, text: Record<string, string>, html: Record<string, string>): string {
  return template.replace(/\{\{\{(\w+)\}\}\}|\{\{(\w+)\}\}/g, (_m, raw: string | undefined, plain: string | undefined) => {
    if (raw !== undefined) {
      if (!(raw in html)) throw new Error(`Unfilled placeholder: {{{${raw}}}}`);
      return html[raw]!;
    }
    if (!(plain! in text)) throw new Error(`Unfilled placeholder: {{${plain}}}`);
    return esc(text[plain!]!);
  });
}

export type PageName = 'dashboard' | 'profile' | 'review';
/** Written fields of each page: field to maximum characters. */
export const WRITTEN: Record<PageName, Record<string, number>> = {
  dashboard: { coach_view: 120, readiness_next: 120 },
  profile: { coach_view: 120 },
  review: { coach_view: 120, next_time: 120 },
};
/** Shown when the coach wrote no sentence. */
export const DEFAULT_TEXT: Record<PageName, Record<string, string>> = {
  dashboard: { coach_view: "Your data is loaded. Ask your coach for today's view.", readiness_next: 'Ask your coach for the next step.' },
  profile: { coach_view: 'This is what your coach knows about you.' },
  review: { coach_view: 'Your coach has not reviewed this swim yet.', next_time: '' },
};

export function checkWritten(page: PageName, written: Record<string, string>): void {
  const limits = WRITTEN[page];
  for (const [k, v] of Object.entries(written)) {
    const max = limits[k];
    if (max === undefined) throw new Error(`Unknown written field "${k}" for page ${page}`);
    if (v.length > max) throw new Error(`Written field "${k}" is too long: limit is ${max} characters`);
  }
}
