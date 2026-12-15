import type { AnalyzedStore } from './store/analyzed.js';
import type { RecordsStore } from './store/records.js';
import type { Fueling } from './types.js';
import { zoneOf } from './profile.js';
import { activityType } from './activities.js';
import { addDays, daysBetween, localDay } from './metrics/time.js';
import { fmtDuration } from './swimreview.js';
import { findMarker, toBase } from './health/markers.js';
import { refuseIdentity } from './health/health.js';

/** With one of these, general sports ranges can harm. The guide gives no numbers, and the athlete goes to a licensed dietitian or a doctor. */
export const CLINICIAN_CONDITIONS = ['diabetes_or_glucose_medicine', 'kidney_disease', 'liver_disease', 'pregnancy_or_breastfeeding', 'eating_disorder_now_or_before', 'stomach_or_bowel_surgery', 'weight_loss_medicine',
  'low_blood_sodium_before', 'fluid_or_salt_limit_from_doctor', 'other_medical_diet'] as const;
export type Condition = (typeof CLINICIAN_CONDITIONS)[number];
export interface FoodProfile { conditions: Condition[]; allergies: string | null; eating: string | null; gut: string | null; savedDay: string }

export const FUEL_NOTE = 'Nutrition: an AI role, not a licensed dietitian and not medical advice. Never give a calorie target, a weight or body-fat target, a deficit, a fasting plan, a fixed amount of fluid, or a supplement, salt or caffeine dose. '
  + 'For cold-water goals, losing body fat is a risk. Signs of eating too little, or worry about food or weight: stop the numbers and point to a doctor. Check every food idea against the saved allergies.';

export const FUEL_NOTES = {
  ranges: 'The ranges come from sports nutrition studies, mostly on runners and cyclists. They are a place to start a talk, not a prescription. The athlete\'s own log wins.',
  practice: 'Change one thing at a time, and try it in training before an event. The gut gets used to carbohydrate over some weeks. Above 60 g an hour, use two kinds of sugar (glucose and fructose).',
  fluid: 'There is no amount of fluid that fits all. Drink to thirst. To drink much more than thirst is dangerous in long events, and salt does not prevent that danger.',
  after: 'afterSession matters when the next hard session is less than 8 hours away. Else normal meals are enough.',
  day: 'The range for the day follows the training time of the last 7 days. Walks are not counted. A session with no watch is missing: ask the athlete.',
  weightOld: 'The stored weight is more than 180 days old. Ask the athlete if it is still right.',
  noWeight: 'No weight is known, so there are no numbers for each kg. Ask once if the athlete wants to give it. It is optional. Never comment on it.',
  noLog: 'No fueling is saved yet. Ask what the athlete ate and drank in the last long sessions and save it with record_fueling.',
};

export const FUEL_SOURCES = [
  'Daily, session and recovery ranges: ACSM, Academy of Nutrition and Dietetics and Dietitians of Canada, Nutrition and Athletic Performance, 2016, doi:10.1249/MSS.0000000000000852',
  'More sources for long swims: references/endurance-swim-nutrition.md in the skill coach-nutrition',
];

const clean = (s?: string | null) => s?.trim() || null;

export function foodProfile(r: RecordsStore): FoodProfile | null {
  const s = r.setting('food_profile');
  return s === null ? null : (JSON.parse(s) as FoodProfile);
}
export interface FoodProfileInput { conditions?: Condition[]; remove_condition?: Condition; professional_said?: string; allergies?: string; eating?: string; gut?: string }
export function recordFoodProfile(x: FoodProfileInput, r: RecordsStore, now: Date): object {
  const old = foodProfile(r);
  if (!old && (x.conditions === undefined || x.allergies === undefined)) throw new Error('Ask the health questions first: give conditions ([] when the athlete says none) and allergies ("none" when there are none)');
  for (const c of x.conditions ?? []) if (!CLINICIAN_CONDITIONS.includes(c)) throw new Error(`Unknown condition "${c}"`);
  for (const t of [x.allergies, x.eating, x.gut, x.professional_said]) refuseIdentity(t, 'The food profile');
  if (x.remove_condition && !clean(x.professional_said)) throw new Error('Give professional_said: only a doctor or a licensed dietitian can say that general ranges are fine again');
  // A condition stays until a professional answered: an empty list in a later chat must not switch the numbers on.
  const conditions = [...new Set([...(old?.conditions ?? []), ...(x.conditions ?? [])])].filter((c) => c !== x.remove_condition);
  const p: FoodProfile = { conditions, allergies: x.allergies === undefined ? old?.allergies ?? null : clean(x.allergies), eating: x.eating === undefined ? old?.eating ?? null : clean(x.eating),
    gut: x.gut === undefined ? old?.gut ?? null : clean(x.gut), savedDay: localDay(now.toISOString(), null, zoneOf(r)) };
  r.setSetting('food_profile', JSON.stringify(p));
  return { food_profile: p, numbers: p.conditions.length ? 'off' : 'on', ...(p.conditions.length ? { next: 'General ranges do not fit this athlete. Point to a licensed dietitian or a doctor, and stay with what they said.' } : {}) };
}

export interface FuelingInput { activity_id: string; before?: string; during?: string; after?: string; carbs_during_g?: number; gut?: Fueling['gut']; note?: string }
export function recordFueling(x: FuelingInput, a: AnalyzedStore, r: RecordsStore): object {
  const act = a.activities({}).find((y) => y.id === x.activity_id && !y.deletedAt);
  if (!act) throw new Error('Unknown activity');
  const old = r.fueling(x.activity_id);
  for (const t of [x.before, x.during, x.after, x.note]) refuseIdentity(t, 'The fueling');
  const pick = (k: 'before' | 'during' | 'after' | 'note') => (x[k] === undefined ? old?.[k] ?? null : clean(x[k]));
  const f: Fueling = { activityId: x.activity_id, before: pick('before'), during: pick('during'), after: pick('after'), note: pick('note'), carbsDuringG: x.carbs_during_g ?? old?.carbsDuringG ?? null, gut: x.gut ?? old?.gut ?? null };
  if (Object.entries(f).every(([k, v]) => k === 'activityId' || v === null)) throw new Error('Give what the athlete ate or drank, or how the stomach felt');
  const perHour = rate(f.carbsDuringG, Math.max(act.timerS, act.elapsedS));
  if (perHour !== null && perHour > MAX_LOG_RATE) throw new Error(`${perHour} g of carbohydrate an hour is not possible for most people. Ask the athlete to read the packs again: the total for the whole session, in grams of carbohydrate, not of powder or fluid`);
  r.saveFueling(f);
  return { fueling: rowOf(f, a, r) };
}

/** Above this a log is almost surely a reading error. */
const MAX_LOG_RATE = 150;
/** Carbohydrate an hour over the elapsed time: feed stops are part of the session. */
const rate = (carbs: number | null, elapsedS: number) => (carbs === null || elapsedS < 1800 ? null : Math.round(carbs / (elapsedS / 3600)));
function rowOf(f: Fueling, a: AnalyzedStore, r: RecordsStore) {
  const act = a.activities({}).find((y) => y.id === f.activityId);
  if (!act || act.deletedAt) return null;
  const { activityId, ...rest } = f, s = Math.max(act.timerS, act.elapsedS);
  return { activityId, day: localDay(act.startUtc, act.utcOffsetMin, zoneOf(r)), type: activityType(act.sport, act.rawSport), durationS: s, durationText: fmtDuration(s), ...rest, carbsPerHourG: rate(f.carbsDuringG, s) };
}

/** Grams for each hour while training, by duration (ACSM, AND and DC 2016: 30 to 60, and up to 90 over 2.5 hours). Null: no fuel is needed in the session. */
export function duringRange(min: number): { low: number; high: number } | null {
  return min < 60 ? null : min <= 150 ? { low: 30, high: 60 } : { low: 30, high: 90 };
}
/** Grams of carbohydrate for each kg and day (ACSM, AND and DC 2016), by the mean training time of a day. The limits between the groups are a coach judgement. */
export function dayRange(minPerDay: number): { load: string; low: number; high: number } {
  return minPerDay < 45 ? { load: 'light', low: 3, high: 5 } : minPerDay < 90 ? { load: 'moderate', low: 5, high: 7 } : minPerDay < 240 ? { load: 'high', low: 6, high: 10 } : { load: 'very high', low: 8, high: 12 };
}
const PROTEIN = { low: 1.2, high: 2.0 }, PROTEIN_MEAL = { low: 0.25, high: 0.3 };
const START_RATE = 30;
const grams = (low: number, high: number, kg: number) => ({ lowG: Math.round(low * kg), highG: Math.round(high * kg), text: `${Math.round(low * kg)} to ${Math.round(high * kg)} g` });

export function fuelGuide(x: { duration_min?: number; weight_kg?: number }, a: AnalyzedStore, r: RecordsStore, now: Date): object {
  const p = foodProfile(r);
  if (!p) return { numbers: 'off', next: 'Ask the health questions of the skill coach-nutrition first and save them with record_food_profile. Give no amounts before that.' };
  const today = localDay(now.toISOString(), null, zoneOf(r));
  const log = r.fuelings().map((f) => rowOf(f, a, r)).filter((f) => f !== null).sort((m, n) => n.day.localeCompare(m.day));
  if (p.conditions.length) return { numbers: 'off', food_profile: p, log: log.slice(0, 20), next: 'General ranges do not fit this athlete. Point to a licensed dietitian or a doctor. Help only to log food, to prepare questions and to follow what they said.' };

  let weight: { kg: number; day: string; source: 'athlete' | 'report' } | null = x.weight_kg !== undefined ? { kg: x.weight_kg, day: today, source: 'athlete' } : null;
  if (!weight) {
    const k = findMarker('weight')!;
    for (const d of r.reports()) { // newest first
      const w = d.status === 'confirmed' ? d.results.find((y) => y.key === 'weight' && y.value !== null && y.unit !== null) : undefined, kg = w ? toBase(k, w.value!, w.unit!) : null;
      if (kg !== null) { weight = { kg: Math.round(kg * 10) / 10, day: d.day, source: 'report' }; break; }
    }
  }
  const from = addDays(today, -7);
  const week = a.activities({}).filter((y) => { const d = localDay(y.startUtc, y.utcOffsetMin, zoneOf(r)); return !y.deletedAt && d >= from && d < today && activityType(y.sport, y.rawSport) !== 'walk'; });
  const perDay = week.reduce((s, y) => s + y.timerS, 0) / 60 / 7, day = dayRange(perDay);
  const d = x.duration_min === undefined ? undefined : duringRange(x.duration_min), h = (x.duration_min ?? 0) / 60;
  // Never above the range of this session, never zero, and not a rate that went badly in a later session.
  const bad = (g: { carbsPerHourG: number | null; day: string }) => log.some((f) => f.gut === 'bad' && f.day > g.day && f.carbsPerHourG !== null && f.carbsPerHourG <= g.carbsPerHourG!);
  const good = d ? log.filter((f) => f.gut === 'good' && f.carbsPerHourG !== null && f.carbsPerHourG > 0 && f.durationS >= 3600 && !bad(f)).sort((m, n) => n.carbsPerHourG! - m.carbsPerHourG!)[0] : undefined;
  return {
    numbers: 'on', food_profile: p, weight,
    ...(x.duration_min !== undefined ? { session: { durationText: fmtDuration(x.duration_min * 60),
      during: d === null || d === undefined ? { text: 'No fuel is needed during a session of less than an hour after a normal meal.' }
        : { perHour: { lowG: d.low, highG: d.high, text: `${d.low} to ${d.high} g of carbohydrate an hour` }, wholeSession: grams(d.low, d.high, h),
          startFrom: good ? { perHourG: Math.min(good.carbsPerHourG!, d.high), why: `the athlete's stomach took this well on ${good.day}` } : { perHourG: START_RATE, why: 'no good session is logged yet, so start low' } },
      ...(weight && x.duration_min >= 60 ? { before: { ...grams(1, 4, weight.kg), when: '1 to 4 hours before; the closer to the start, the less' },
        afterSession: { ...grams(1, 1.2, weight.kg), when: 'each hour for the first 4 hours, only when the next hard session is less than 8 hours away' } } : {}) } } : {}),
    day: { load: day.load, trainingPerDayText: fmtDuration(perDay * 60), sessions7d: week.length, carbsPerKg: { low: day.low, high: day.high }, proteinPerKg: PROTEIN,
      ...(weight ? { carbs: grams(day.low, day.high, weight.kg), protein: grams(PROTEIN.low, PROTEIN.high, weight.kg), proteinPerMeal: grams(PROTEIN_MEAL.low, PROTEIN_MEAL.high, weight.kg) } : {}) },
    log: log.slice(0, 20), log_total: log.length,
    sources: FUEL_SOURCES,
    notes: [FUEL_NOTES.ranges, FUEL_NOTES.practice, FUEL_NOTES.fluid, FUEL_NOTES.day, ...(x.duration_min !== undefined && weight ? [FUEL_NOTES.after] : []),
      ...(!weight ? [FUEL_NOTES.noWeight] : daysBetween(weight.day, today) > 180 ? [FUEL_NOTES.weightOld] : []), ...(log.length === 0 ? [FUEL_NOTES.noLog] : [])],
  };
}
