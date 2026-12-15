/** Known measurements of blood tests, exercise tests and medical exams: names, units and wide plausibility limits. No norms: the only range the coach uses is the one printed on the report. */
export type Group = 'blood count' | 'iron' | 'vitamins' | 'sugar' | 'fats' | 'kidney' | 'minerals' | 'liver' | 'muscle' | 'inflammation' | 'hormones' | 'exercise test' | 'body' | 'lungs' | 'heart at rest' | 'other';

/** value in the base unit = value * k + (b ?? 0). */
interface Conv { k: number; b?: number }
export interface Marker { key: string; name: string; group: Group; unit: string; conv?: Record<string, Conv>;
  /** Limits in the base unit. A value outside is most often a reading or unit error, so the coach reads it again. They say nothing about health. */
  plausible?: [number, number];
  /** The report does not say how it was measured, so it is in no trend. */
  alone?: boolean;
  /** The result depends on the test mode and protocol, so a trend joins only equal tests. */
  perProtocol?: boolean; aliases: string[] }

const m = (key: string, name: string, group: Group, unit: string, plausible: [number, number] | undefined, aliases: string[], conv?: Record<string, number | Conv>): Marker =>
  ({ key, name, group, unit, plausible, aliases, perProtocol: group === 'exercise test' || undefined,
    conv: conv && Object.fromEntries(Object.entries(conv).map(([u, c]) => [u, typeof c === 'number' ? { k: c } : c])) });

export const MARKERS: Marker[] = [
  m('hemoglobin', 'Hemoglobin', 'blood count', 'g/dl', [3, 25], ['hb', 'hgb', 'haemoglobin'], { 'g/l': 0.1 }),
  m('hematocrit', 'Hematocrit', 'blood count', '%', [10, 75], ['hct', 'haematocrit', 'pcv'], { 'l/l': 100 }),
  m('rbc', 'Red blood cells', 'blood count', 'm/ul', [1, 10], ['red blood cells', 'red cells', 'erythrocytes']),
  m('mcv', 'MCV (red cell size)', 'blood count', 'fl', [40, 150], []),
  m('mch', 'MCH', 'blood count', 'pg', [10, 60], []),
  m('mchc', 'MCHC', 'blood count', 'g/dl', [20, 45], [], { 'g/l': 0.1 }),
  m('rdw', 'RDW', 'blood count', '%', [5, 40], ['rdw-cv']),
  m('wbc', 'White blood cells', 'blood count', 'k/ul', [0.1, 200], ['white blood cells', 'leukocytes', 'white cells']),
  m('neutrophils', 'Neutrophils', 'blood count', 'k/ul', undefined, ['neut', 'neutrophils abs']),
  m('lymphocytes', 'Lymphocytes', 'blood count', 'k/ul', undefined, ['lymph', 'lymphocytes abs']),
  m('platelets', 'Platelets', 'blood count', 'k/ul', [5, 2000], ['plt', 'thrombocytes']),
  m('ferritin', 'Ferritin', 'iron', 'ug/l', [0.5, 10000], [], { 'ng/ml': 1 }),
  m('iron', 'Iron', 'iron', 'ug/dl', [1, 600], ['fe', 'serum iron'], { 'umol/l': 1 / 0.1791 }),
  m('transferrin', 'Transferrin', 'iron', 'mg/dl', [50, 700], [], { 'g/l': 100 }),
  m('transferrin_saturation', 'Transferrin saturation', 'iron', '%', [0, 100], ['tsat', 'iron saturation', 'transferrin sat']),
  m('tibc', 'Iron-binding capacity', 'iron', 'ug/dl', [50, 900], ['total iron binding capacity'], { 'umol/l': 1 / 0.1791 }),
  m('vitamin_d', 'Vitamin D (25-OH)', 'vitamins', 'ng/ml', [1, 300], ['vitamin d', 'vit d', 'vitamin d 25-oh', 'vitamin d 25 oh', '25(oh)d', '25-oh vit d', '25-oh vitamin d', '25-oh-d', 'vitamin d (25-oh)', '25-hydroxyvitamin d'], { 'nmol/l': 1 / 2.496 }),
  m('vitamin_b12', 'Vitamin B12', 'vitamins', 'pg/ml', [30, 10000], ['b12', 'vit b12', 'cobalamin'], { 'pmol/l': 1 / 0.7378, 'ng/l': 1 }),
  m('folate', 'Folate', 'vitamins', 'ng/ml', [0.2, 100], ['folic acid'], { 'nmol/l': 1 / 2.266, 'ug/l': 1 }),
  m('glucose', 'Glucose', 'sugar', 'mg/dl', [20, 1000], ['blood glucose', 'fasting glucose'], { 'mmol/l': 18.016 }),
  m('hba1c', 'HbA1c (long-term sugar)', 'sugar', '%', [2, 20], ['a1c', 'hemoglobin a1c', 'haemoglobin a1c', 'glycated hemoglobin'], { 'mmol/mol': { k: 0.09148, b: 2.152 } }),
  m('insulin', 'Insulin', 'sugar', 'uiu/ml', [0.1, 1000], [], { 'mu/l': 1 }),
  m('cholesterol_total', 'Total cholesterol', 'fats', 'mg/dl', [30, 1000], ['cholesterol', 'total cholesterol'], { 'mmol/l': 38.67 }),
  m('ldl', 'LDL cholesterol', 'fats', 'mg/dl', [1, 800], ['ldl cholesterol', 'ldl-c', 'ldl-cholesterol', 'ldl calc', 'ldl direct'], { 'mmol/l': 38.67 }),
  m('hdl', 'HDL cholesterol', 'fats', 'mg/dl', [3, 250], ['hdl cholesterol', 'hdl-c', 'hdl-cholesterol'], { 'mmol/l': 38.67 }),
  m('non_hdl', 'Non-HDL cholesterol', 'fats', 'mg/dl', [5, 900], ['non-hdl', 'non hdl', 'non-hdl cholesterol'], { 'mmol/l': 38.67 }),
  m('triglycerides', 'Triglycerides', 'fats', 'mg/dl', [10, 10000], ['tg', 'trig'], { 'mmol/l': 88.57 }),
  m('apob', 'ApoB', 'fats', 'mg/dl', [5, 400], ['apolipoprotein b', 'apo b'], { 'g/l': 100 }),
  // No conversion: the size of Lp(a) particles differs, so mg/dL and nmol/L have no fixed factor.
  m('lpa', 'Lp(a)', 'fats', 'nmol/l', [0, 1000], ['lp(a)', 'lipoprotein (a)', 'lipoprotein(a)', 'lipoprotein a']),
  m('creatinine', 'Creatinine', 'kidney', 'mg/dl', [0.1, 20], ['creat'], { 'umol/l': 1 / 88.4 }),
  m('egfr', 'eGFR (kidney filter rate)', 'kidney', 'ml/min/1.73m2', [1, 200], ['gfr', 'estimated gfr'], { 'ml/min': 1 }),
  // Urea and BUN are different numbers for the same thing, so each has its own key.
  m('urea', 'Urea', 'kidney', 'mg/dl', [2, 500], [], { 'mmol/l': 6.006 }),
  m('bun', 'BUN (urea nitrogen)', 'kidney', 'mg/dl', [1, 250], ['urea nitrogen', 'blood urea nitrogen'], { 'mmol/l': 2.801 }),
  m('uric_acid', 'Uric acid', 'kidney', 'mg/dl', [0.5, 25], ['urate'], { 'umol/l': 1 / 59.48 }),
  m('sodium', 'Sodium', 'minerals', 'mmol/l', [100, 180], ['na'], { 'meq/l': 1 }),
  m('potassium', 'Potassium', 'minerals', 'mmol/l', [1.5, 10], ['k'], { 'meq/l': 1 }),
  m('calcium', 'Calcium', 'minerals', 'mg/dl', [4, 20], ['ca', 'total calcium'], { 'mmol/l': 4.008 }),
  m('magnesium', 'Magnesium', 'minerals', 'mg/dl', [0.4, 10], ['mg'], { 'mmol/l': 2.431 }),
  m('phosphate', 'Phosphate', 'minerals', 'mg/dl', [0.5, 15], ['phosphorus', 'phos'], { 'mmol/l': 3.097 }),
  m('alt', 'ALT', 'liver', 'u/l', [1, 20000], ['sgpt', 'alt (gpt)', 'gpt', 'gpt (alt)', 'alt (sgpt)']),
  m('ast', 'AST', 'liver', 'u/l', [1, 20000], ['sgot', 'ast (got)', 'got', 'got (ast)', 'ast (sgot)']),
  m('alp', 'Alkaline phosphatase', 'liver', 'u/l', [1, 5000], ['alkaline phosphatase', 'alk phos']),
  m('ggt', 'GGT', 'liver', 'u/l', [1, 5000], ['gamma gt', 'gamma-gt']),
  m('bilirubin_total', 'Total bilirubin', 'liver', 'mg/dl', [0.05, 60], ['bilirubin', 'total bilirubin', 'bilirubin total'], { 'umol/l': 1 / 17.104 }),
  m('albumin', 'Albumin', 'liver', 'g/dl', [0.5, 8], [], { 'g/l': 0.1 }),
  m('protein_total', 'Total protein', 'liver', 'g/dl', [2, 15], ['total protein', 'protein total'], { 'g/l': 0.1 }),
  m('ck', 'CK (muscle enzyme)', 'muscle', 'u/l', [5, 500000], ['cpk', 'creatine kinase', 'ck total']),
  m('ldh', 'LDH', 'muscle', 'u/l', [20, 20000], ['lactate dehydrogenase']),
  m('crp', 'CRP', 'inflammation', 'mg/l', [0, 600], ['c-reactive protein', 'hs-crp', 'hscrp', 'crp hs'], { 'mg/dl': 10 }),
  m('esr', 'ESR', 'inflammation', 'mm/h', [0, 200], ['sed rate', 'sedimentation rate'], { 'mm/hr': 1 }),
  m('tsh', 'TSH', 'hormones', 'miu/l', [0.001, 200], ['thyroid stimulating hormone'], { 'uiu/ml': 1, 'mu/l': 1 }),
  m('free_t4', 'Free T4', 'hormones', 'ng/dl', [0.05, 15], ['ft4', 't4 free', 't4-free'], { 'pmol/l': 1 / 12.87 }),
  m('free_t3', 'Free T3', 'hormones', 'pg/ml', [0.3, 40], ['ft3', 't3 free', 't3-free'], { 'pmol/l': 0.651 }),
  m('testosterone_total', 'Total testosterone', 'hormones', 'ng/dl', [1, 5000], ['testosterone', 'total testosterone', 'testosterone total'], { 'nmol/l': 28.84, 'ng/ml': 100 }),
  m('cortisol', 'Cortisol', 'hormones', 'ug/dl', [0.1, 150], ['cortisol am'], { 'nmol/l': 1 / 27.59 }),

  m('max_hr', 'Maximum heart rate in the test', 'exercise test', 'bpm', [60, 240], ['max hr', 'maximal heart rate', 'maximum heart rate', 'peak hr', 'peak heart rate'], { '/min': 1 }),
  m('max_hr_pct', 'Maximum heart rate, % of predicted', 'exercise test', '%', [30, 160], ['% of mphr', '%mphr', '% predicted max hr']),
  m('exercise_time_s', 'Exercise time', 'exercise test', 's', [10, 7200], ['exercise time', 'test duration'], { min: 60 }),
  m('peak_mets', 'Peak METs (effort against rest)', 'exercise test', 'mets', [1, 30], ['mets', 'max mets', 'peak mets'], { met: 1 }),
  m('vo2max_measured', 'VO2 max, measured with a mask', 'exercise test', 'ml/kg/min', [8, 100], ['vo2max measured', 'vo2peak measured']),
  m('vo2max_estimated', 'VO2 max, estimated', 'exercise test', 'ml/kg/min', [8, 100], ['vo2max estimated', 'estimated vo2max']),
  m('peak_power', 'Peak power', 'exercise test', 'w', [10, 2500], ['peak power', 'max power', 'max watts', 'peak watts']),
  m('peak_power_kg', 'Peak power for each kg', 'exercise test', 'w/kg', [0.2, 30], ['peak power/kg', 'watts/kg']),
  m('peak_speed', 'Peak speed', 'exercise test', 'km/h', [1, 45], ['max speed', 'peak speed'], { 'm/s': 3.6, mph: 1.60934 }),
  m('lt1_hr', 'Heart rate at the first threshold', 'exercise test', 'bpm', [50, 230], ['lt1 hr', 'vt1 hr', 'aerobic threshold hr']),
  m('lt2_hr', 'Heart rate at the second threshold', 'exercise test', 'bpm', [50, 230], ['lt2 hr', 'vt2 hr', 'anaerobic threshold hr']),
  m('lt1_power', 'Power at the first threshold', 'exercise test', 'w', [10, 1000], ['lt1 power', 'vt1 power']),
  m('lt2_power', 'Power at the second threshold', 'exercise test', 'w', [10, 1000], ['lt2 power', 'vt2 power']),
  m('peak_lactate', 'Peak lactate', 'exercise test', 'mmol/l', [0.3, 35], ['max lactate', 'peak lactate']),
  m('max_sbp', 'Highest upper blood pressure in the test', 'exercise test', 'mmhg', [60, 320], ['max sbp', 'peak sbp']),
  m('max_dbp', 'Highest lower blood pressure in the test', 'exercise test', 'mmhg', [20, 200], ['max dbp', 'peak dbp']),

  m('rest_hr_exam', 'Resting heart rate at the exam', 'heart at rest', 'bpm', [25, 160], ['resting hr', 'resting heart rate', 'rest hr'], { '/min': 1 }),
  m('rest_sbp', 'Resting upper blood pressure', 'heart at rest', 'mmhg', [50, 280], ['resting sbp', 'sbp', 'systolic']),
  m('rest_dbp', 'Resting lower blood pressure', 'heart at rest', 'mmhg', [20, 180], ['resting dbp', 'dbp', 'diastolic']),
  m('weight', 'Weight', 'body', 'kg', [25, 350], ['body weight'], { lb: 0.45359, lbs: 0.45359 }),
  m('height', 'Height', 'body', 'cm', [100, 250], [], { m: 100 }),
  m('bmi', 'BMI', 'body', 'kg/m2', [10, 80], ['body mass index']),
  // Each method gives its own number for the same body, so each has its own key. With no method the value stands alone.
  { ...m('body_fat', 'Body fat, method not known', 'body', '%', [2, 70], ['body fat', 'fat %', '% fat', 'body fat %']), alone: true },
  m('body_fat_skinfold', 'Body fat, skinfolds', 'body', '%', [2, 70], ['body fat skinfold', 'body fat skinfolds']),
  m('body_fat_dexa', 'Body fat, DXA scan', 'body', '%', [2, 70], ['body fat dexa', 'body fat dxa']),
  m('body_fat_scale', 'Body fat, scale (BIA)', 'body', '%', [2, 70], ['body fat scale', 'body fat bia']),
  m('fvc', 'FVC (full breath out)', 'lungs', 'l', [0.3, 12], []),
  m('fev1', 'FEV1 (breath out in 1 s)', 'lungs', 'l', [0.2, 10], []),
  m('fev1_fvc', 'FEV1/FVC', 'lungs', '%', [15, 100], ['fev1/fvc', 'fev1/fvc%', 'fev1/fvc %']),
  m('pef', 'Peak flow', 'lungs', 'l/s', [0.5, 25], ['peak flow'], { 'l/min': 1 / 60 }),
];

const norm = (s: string) => s.normalize('NFKC').toLowerCase().replace(/[\s_]+/g, ' ').replace(/[:;,.]+$/, '').trim();
const BY_NAME = new Map<string, Marker>();
for (const k of MARKERS) for (const n of [k.key, k.name, ...k.aliases]) {
  const had = BY_NAME.get(norm(n));
  if (had && had !== k) throw new Error(`Two markers share the name "${n}"`);
  BY_NAME.set(norm(n), k);
}

/** Words after a name that do not change what was measured. "free", "direct", "urine" or "ionized" do, so they are not here. */
const PLAIN = new Set(['serum', 'plasma', 'blood', 'total', 'fasting', 'venous', 'ckd-epi', 'mdrd', 's', 'p', 'b']);
/**
 * Exact names only: a near match could join two different tests. "Leukocytes (WBC)" and "Cholesterol, total" are read as name and addition.
 * The addition must name the same marker or be a plain word. "Hemoglobin (A1c)" and "Glucose (urine)" are not hemoglobin and blood glucose.
 */
export function findMarker(name: string): Marker | null {
  const whole = BY_NAME.get(norm(name));
  if (whole) return whole;
  const p = /^(.+?)\s*(?:\(([^()]+)\)|,\s*(.+))$/.exec(name.trim());
  if (!p) return null;
  const add = (p[2] ?? p[3])!, main = BY_NAME.get(norm(p[1]!)) ?? null, other = BY_NAME.get(norm(add)) ?? null;
  if (main && (other === main || (!other && PLAIN.has(norm(add))))) return main;
  return null;
}

/** One spelling for each unit: "x10^3/µL", "K/micl" and "10^9/L" are all "k/ul". */
export function normUnit(unit: string): string {
  const u = unit.normalize('NFKC').toLowerCase().replace(/\s+/g, '').replace(/[μµ]/g, 'u').replace(/mcg/g, 'ug').replace(/micl|mcl|mm3|cmm/g, 'ul')
    .replace(/micromol/g, 'umol').replace(/²/g, '2').replace(/\^/g, '').replace(/\*/g, '').replace(/^x/, '');
  if (['k/ul', '103/ul', '10e3/ul', '109/l', '10e9/l', 'thou/ul'].includes(u)) return 'k/ul';
  if (['m/ul', '106/ul', '10e6/ul', '1012/l', '10e12/l', 'mil/ul'].includes(u)) return 'm/ul';
  if (u === 'iu/l') return 'u/l';
  if (u === 'watt' || u === 'watts') return 'w';
  if (u === 'sec' || u === 'seconds') return 's';
  if (u === 'minutes') return 'min';
  if (u === 'ml/min/1.73m' || u === 'ml/min/1.73') return 'ml/min/1.73m2';
  return u;
}

/** The value in the marker's base unit, or null when this unit has no known fixed conversion. */
export function toBase(k: Marker, value: number, unit: string): number | null {
  const u = normUnit(unit);
  if (u === normUnit(k.unit)) return value;
  const c = k.conv?.[u];
  return c ? value * c.k + (c.b ?? 0) : null;
}
/** The reverse of toBase. */
export function fromBase(k: Marker, base: number, unit: string): number | null {
  const u = normUnit(unit);
  if (u === normUnit(k.unit)) return base;
  const c = k.conv?.[u];
  return c ? (base - (c.b ?? 0)) / c.k : null;
}
