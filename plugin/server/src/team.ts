/** The team behind the coach. A new professional is one row here and one skill folder with the same name. */
export interface Professional { role: string; title: string; skill: string; covers: string }
export const TEAM = [
  { role: 'head_coach', title: 'Head coach', skill: 'coach', covers: 'Talks to the athlete, owns goals and the plan, and joins the views of the team' },
  { role: 'swim_coach', title: 'Swim coach', skill: 'coach-sessions', covers: 'Writes and adapts sessions, reviews swims, finds the limiter. Also the skills coach-review and coach-technique' },
  { role: 'physiologist', title: 'Physiologist', skill: 'coach-physiology', covers: 'Fitness numbers from the watch, thresholds, heart rate, HRV, sleep, recovery' },
  { role: 'lab_physiologist', title: 'Test lab physiologist', skill: 'coach-lab-tests', covers: 'Exercise tests and sports medical exams' },
  { role: 'blood_analyst', title: 'Blood test analyst', skill: 'coach-bloodwork', covers: 'Blood test results and their trends' },
  { role: 'nutrition_coach', title: 'Nutrition coach', skill: 'coach-nutrition', covers: 'Food and drink for training, feeds in long swims, stomach practice. Not a licensed dietitian' },
  { role: 'open_water', title: 'Open-water specialist', skill: 'coach-open-water', covers: 'Open water, long swims, cold-water records, feeds and stops' },
  { role: 'safety', title: 'Safety officer', skill: 'coach-safety', covers: 'Can stop any advice of the team. No other role overrules it' },
] as const satisfies readonly Professional[];
export type Role = (typeof TEAM)[number]['role'];
export const ROLES = TEAM.map((t) => t.role) as [Role, ...Role[]];
