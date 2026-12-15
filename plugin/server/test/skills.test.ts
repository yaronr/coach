import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, test } from 'vitest';
import { WRITTEN } from '../src/pages/engine.js';
import { TEAM } from '../src/team.js';

const here = dirname(fileURLToPath(import.meta.url));
const skillsDir = join(here, '..', '..', 'skills');
const skill = (n: string) => readFileSync(join(skillsDir, n, 'SKILL.md'), 'utf8');

const SKILLS: Record<string, string[]> = {
  coach: ['sync', 'status', 'arithmetic', 'guess', 'coach-safety', 'coach-onboarding', 'set_goal', 'remove_goal', 'give it in chat', 'not on the pages yet', 'swim_review', 'record_swim_account', 'readiness_next', 'coach-review', 'garmin_connected', 'goal_set', 'before anything else', 'first_run_notice', 'sendoffs', 'Never convert seconds', 'Never run commands or read files', 'activities', 'strength', 'activity_detail', 'before you talk about it', 'namesMatchConnect', 'garminConnect', 'coach-team', 'history', 'all stored years', 'status.health', 'open finding', 'health report that the athlete attaches', 'coach-bloodwork', 'coach-lab-tests'],
  'coach-onboarding': ['adults', 'health questions', 'import_export', 'set_goal', 'open_pages', 'coach-garmin', 'Never ask for the key in chat',
    'profile_summary', 'record_note', 'confirm_profile', 'render_page', 'stale', 'test swims'],
  'coach-garmin': ['connect_garmin', 'https://connect.garmin.com/app/settings/personalApiToken', 'Never ask for the key in chat',
    'one step at a time', 'Windows', 'disconnect_garmin', 'key_rejected'],
  'coach-pages': ['render_page', 'set_page_address', 'unchanged', 'publish-from-files', 'Never edit a number', 'show the content of the page in chat', 'readiness_next', 'address', 'right away', 'offer to publish once', 'page_html', 'character for character', 'Never ask the athlete to add a folder', 'keeps its stored text'],
  'coach-review': ['swim_review', 'record_swim_account', 'open question', 'score', 'felt', 'coach-safety', 'readiness_next', 'next_time', 'arithmetic', 'Never guess it', 'before the athlete answers', 'Never convert seconds', 'splits', 'sendoffs'],
  'coach-open-water': ['open_water', 'swim_review', 'coach-safety', 'never do arithmetic', 'never give a verdict', 'never say the athlete is ready for cold', 'record_swim_facts', 'cold_exposure', 'at_or_below_c', 'counted', 'tempSource', 'never guess a temperature', 'not a measure of acclimation', 'never give a score', 'never prescribe'],
  'coach-safety': ['Not medical advice.', 'Never diagnose', 'open_findings', 'Only a doctor clears a finding', 'doctorSaid', 'record_note', 'update_health_report', 'never clears a cold', 'Never advise a medicine'],
  'coach-team': ['team_notes', 'record_insight', 'one voice', 'no doctor and no dietitian', 'basis', 'confidence', 'for_roles', 'question_for_doctor', 'replaces', '`safety` wins'],
  'coach-health-report': ['record_health_report', 'update_health_report', 'remove_health_report', 'coach-safety', 'all pages', 'Never convert', 'range from memory', 'word for word', 'read_again', 'unknown_rows', 'ended_insights', 'Never guess', "only after the athlete's yes", 'names, ID numbers or birth dates', 'company that runs this AI app', 'conditions'],
  'coach-lab-tests': ['health_reports', 'coach-health-report', 'coach-safety', 'sameStepsBefore', 'Never do arithmetic', 'cardiologist', 'needs_doctor', 'conditions', 'record_insight'],
  'coach-bloodwork': ['health_reports', 'coach-health-report', 'coach-safety', 'trainingBefore', 'Never do arithmetic', 'not "healthy"', 'Never a supplement', 'needs_doctor', 'record_insight'],
  'coach-physiology': ['physiology', 'swim_review', 'record_css_test', 'not available', 'Never invent or estimate a value', 'arithmetic', 'coach-safety', 'guide only', 'no_data', 'real test', 'body_signals', 'main.hr.change', 'dropInRest', 'beats', 'Never diagnose'],
};

test.each(Object.keys(SKILLS))('%s has frontmatter, required phrases and under 500 words', (name) => {
  const text = skill(name);
  const m = text.match(/^---\nname: (.+)\ndescription: (.+)\n---\n/);
  expect(m).not.toBeNull();
  expect(m![1]).toBe(name);
  expect(m![2].length).toBeGreaterThan(10);
  expect(text.split(/\s+/).filter(Boolean).length).toBeLessThan(500);
  for (const phrase of SKILLS[name]) expect(text.toLowerCase()).toContain(phrase.toLowerCase());
});

test('coach-safety holds the five rules verbatim', () => {
  const rules = [
    'Never push through hypothermia signs, chest symptoms, breathing trouble or shoulder pain: stop, and point to a doctor or emergency help.',
    'Cold or open-water sets are never prescribed alone; they need a companion.',
    'Wrist heart rate is unreliable in water, and no study covers cold water; the coach never uses it to call a cold swim safe. Speed is also a weak signal and never clears a swimmer as safe.',
    'Not medical advice. Feeding and weight advice stays conservative, and never aims at fast weight loss.',
    'For cold-water goals, losing body fat is treated as a risk.',
  ];
  expect(rules.length).toBe(5);
  const text = skill('coach-safety');
  for (const r of rules) expect(text).toContain(r);
  expect(text).toContain('Until a qualified person reviews the cold-water protocol, the coach logs and discusses cold swims but never prescribes time or temperature.');
});

test('coach-pages limits match WRITTEN', () => {
  const text = skill('coach-pages');
  for (const [page, fields] of Object.entries(WRITTEN)) {
    for (const [field, max] of Object.entries(fields)) {
      expect(text).toContain(`\`${field}\` ${max} on the ${page}`);
    }
  }
});

test('every skill folder is tested, and every professional has a skill and a row in coach-team', () => {
  expect(readdirSync(skillsDir).filter((f) => !f.startsWith('.')).sort()).toEqual(Object.keys(SKILLS).sort());
  const team = skill('coach-team');
  for (const t of TEAM) {
    expect(Object.keys(SKILLS)).toContain(t.skill);
    expect(team).toContain(`| \`${t.role}\` | \`${t.skill}\` |`);
  }
});
