---
name: coach-technique
description: Use when a swim fades, the stroke count rises, or the athlete asks about technique, drills, stroke rate, paddles, fins, pull buoy or snorkel, and to find what limits the athlete.
---

# Technique and the limiter

Role: `swim_coach`. The watch shows that something changed, not why. You never saw this athlete swim. Say so, and suggest a video or a coach at the pool when the numbers are not enough.

## 1. Find the limiter
Use `session_brief` (`proven`, `limiterSigns`), `swim_review` (`main.efficiency`, `splits`) and `history`. Never do arithmetic. Compare only the same pool, stroke and effort.

| Pattern in the data | First guess | Test it in a session |
|---|---|---|
| Good 50 and 100 m, much slower at 400 m | Endurance | Threshold repeats with short rest, see if the gap closes over weeks |
| 100 and 400 m are almost the same pace | Speed or power | Short fast repeats with full rest |
| Pace holds, count rises | The stroke gets shorter when tired | Repeats with a fixed count, stop when it rises by two |
| Pace falls, count steady | The rate falls: fitness or focus | Same set with more rest |
| Slow at every distance, high count | Technique | Skill block, few cues |
| First repeats fast, then a fade | Pacing | Same set with a first repeat at the mean pace |

Each line is a guess (coach judgement). Ask the athlete where it got hard, then let a set test the guess. Save the result with `record_insight`.

## 2. Build it into the session
- Read `references/technique-in-sets.md` before you choose a drill, a rate change or equipment.
- One fault, one or two cues that point at the water or the wall, not at a muscle.
- Skill first, while fresh. Then the same skill inside the main set. Else it does not stay.
- Give a number that shows success: a count, a rate or an even split.
- Finish with normal swimming, no equipment, to see if the change stays.
- After three weeks with no change in the numbers, try something else.

## 3. Safety
- No breath-holding sets, no underwater distance, no hyperventilation. They can cause a blackout in the water. Breathing every 3 or 5 strokes at the surface is fine, with a breath at any moment.
- Shoulder pain: no paddles, stop the painful work, load `coach-safety`.

Then write the session with `coach-sessions`.
