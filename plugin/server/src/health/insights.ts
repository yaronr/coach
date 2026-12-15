import type { RecordsStore } from '../store/records.js';
import type { Insight } from '../types.js';
import { localDay } from '../metrics/time.js';
import { zoneOf } from '../profile.js';
import { ROLES, TEAM, type Role } from '../team.js';
import { refuseIdentity } from './health.js';

export interface InsightInput { role: Role; kind?: Insight['kind']; topic: string; text: string; basis?: string; confidence?: Insight['confidence']; report_ids?: number[]; for_roles?: Role[]; replaces?: number[] }

const known = (role: string) => { if (!(ROLES as string[]).includes(role)) throw new Error(`Unknown role "${role}". The team is: ${ROLES.join(', ')}`); };

export function recordInsight(x: InsightInput | { close: number; reason: string }, r: RecordsStore, now: Date): object {
  if ('close' in x && x.close !== undefined) {
    if (!x.reason?.trim()) throw new Error('Give reason: why this insight is no longer open');
    refuseIdentity(x.reason, 'reason');
    return { closed: r.closeInsight(x.close, x.reason.trim()) };
  }
  const i = x as InsightInput;
  // A question needs no number behind it.
  const question = i.kind === 'question_for_athlete' || i.kind === 'question_for_doctor';
  for (const k of question ? (['role', 'topic', 'text'] as const) : (['role', 'topic', 'text', 'basis', 'confidence'] as const)) if (!i[k]?.trim()) throw new Error(`An insight needs ${k}`);
  known(i.role); (i.for_roles ?? []).forEach(known);
  for (const t of [i.topic, i.text, i.basis]) refuseIdentity(t, 'An insight');
  for (const id of i.report_ids ?? []) {
    const d = r.report(id);
    if (!d) throw new Error(`No health report with id ${id}`);
    if (d.status !== 'confirmed') throw new Error(`Health report ${id} is a draft. The athlete must check its values before the team uses them`);
  }
  const open = r.insights();
  if (i.role !== 'safety' && (i.replaces ?? []).some((id) => open.find((o) => o.id === id)?.role === 'safety')) throw new Error('Only the safety role replaces an insight of the safety role');
  return r.tx(() => {
    const insight = r.addInsight({ role: i.role, kind: i.kind ?? 'insight', day: localDay(now.toISOString(), null, zoneOf(r)), topic: i.topic.trim(), text: i.text.trim(), basis: i.basis?.trim() ?? '',
      confidence: i.confidence ?? 'guess', reportIds: i.report_ids ?? [], forRoles: i.for_roles ?? [] });
    for (const id of i.replaces ?? []) r.closeInsight(id, `Replaced by insight ${insight.id}`);
    return { insight };
  });
}

/** The team board: who is on the team and what each one wrote that is still open. */
export function teamNotes(x: { role?: Role; include_closed?: boolean }, r: RecordsStore): object {
  if (x.role !== undefined) known(x.role);
  const all = r.insights(x.include_closed);
  return {
    team: TEAM.map((t) => ({ ...t, open: all.filter((i) => i.role === t.role && i.closedAt === null).length })),
    // For one role: what it wrote and what the others wrote for it.
    insights: x.role === undefined ? all : all.filter((i) => i.role === x.role || i.forRoles.includes(x.role!)),
    notes: ['An insight was true on its day. Check it against newer data before you use it.', 'When two professionals disagree, the safety officer wins. Else the head coach tells the athlete both views.'],
  };
}
