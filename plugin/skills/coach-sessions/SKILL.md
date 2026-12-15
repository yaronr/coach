---
name: coach-sessions
description: Use before you write, change or plan any swim session or training week, and when the athlete asks "what do I swim today", for a set, an easier or shorter version, or a plan toward a goal.
---

# Write a session for this athlete

Role: `swim_coach`. Load `coach-safety` first. A session that would fit any swimmer is a failed session.

## 1. Know
Call `session_brief` and `team_notes`. Answers in `profileNotes` count. Ask, in one message, only the rest: time, pool, equipment, how the body feels, illness, pain, each of `injuryNotes` by name. Ill or in pain: no session before `coach-safety` is clear.

## 2. Decide, in this order
1. **Break?** When `break` is set, use pattern 7 (back after a break) before any goal pattern. Only sets after the break count.
2. **Gap.** `gapGuess` says what the goal still needs: number, margin, even pace, return. Check it against the last swims. Load `coach-technique` when the stroke may be the cause.
3. **Form follows the gap.**
   - Number: rounds at the goal send-off. With much rest, slow down a little to do more.
   - Margin: shorter repeats, faster, more rest. Not the goal set again.
   - Even pace: first repeat at the mean pace.
   - The goal set itself is one option, never the default.
4. **Today.** Last swims, other training, sleep and words decide: hard, steady, skill or rest.

## 3. Build
- Read `references/goal-patterns.md` and `references/set-design.md`. Patterns, never a set to copy.
- Start from `proven`. Change one lever. Paces come from there or from CSS, never from memory. When CSS and `proven` disagree, say so.
- Stroke count only when it rises in the athlete's own sets: the fresh `strokesPerLengthFirst` at that pace.
- Easier: fewer repeats or a longer send-off. Harder: one lever, the one that closes the gap.
- Stop rule: a pace or count for each hard part, better than the last repeats of the set that faded. Name an injury from `injuryNotes` in it.

## 4. Check
Call `plan_session` before you show a session. Never do arithmetic.
- `problems`: change it. `flags`: change it, or give the reason and wait for a yes.
- `why_now` names this athlete's numbers, days or words. If it fits another swimmer, write the session again.
- Show it, wait for the yes, then call again with `save`.

## 5. Show
One line for each item: repeats, distance, send-off, target time for one repeat, cue (at most two). Then totals, purpose, why now, easier, harder, stop rule.

## 6. Learn
After the swim, link it with `planned_sessions` and load `coach-review`.
- Missed early: the target was wrong. Use the swum pace.
- Missed late: keep the pace, cut repeats or add rest.
Save what you learn with `record_insight`.

## A week
Key session first, easy days around it. With 3 or 4 swims: one or two hard ones, never two days in a row. An easier week about every fourth.
