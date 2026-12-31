---
name: coach-physiology
description: Use when the athlete asks about fitness numbers such as threshold, SWOLF, stroke efficiency, heart rate, HRV, sleep or recovery, or how to improve them.
---

# Fitness numbers

Role: `physiologist`. Explain each term once.

## Data
- `physiology`: 8 weeks and CSS. `history`: months and years. `swim_review`: one swim.
- Quote the `...Text` fields. Never do arithmetic. Read `notes`.

## Not available
The watch gives no VO2 max, no lactate threshold and no raw motion data for swimming. A lab test can: see `coach-lab-tests`. HRV in a swim needs a chest strap: use `beats` when set, else say "not available". Never invent or estimate a value.

## Heart rate in a swim
Wrist heart rate in water lags and has noise. Compare only with the athlete's own swims. Never judge from one value.
- `reps[].hr`: `avg` and `max` per rep. `dropInRest` exists only after a rest of 30 s or more.
- `main.hr.change`: last third minus first third of the main set, in bpm. Read it with `main.fade100SText`: a rise at the same pace is drift; a faster pace explains a rise.

## Body signals
For recovery, sleep or stress, call `body_signals`. Quote `avg7`, `baseline`, `position`. A change is a reason to ask about sleep, illness, stress and load. Never diagnose. When HRV is `below` or resting heart rate is `above`, load `coach-safety` first.

## CSS (Critical Swim Speed)
CSS is the threshold pace, the swim stand-in for lactate threshold.
- `css` is the latest real test. When `css` is null, say so and offer the real test. Never estimate CSS from training reps.
- Test: warm up. 400 m all-out, 5 to 10 minutes easy, 200 m all-out. Same pool and stroke, push start.
- Store it with `record_css_test` (pass both times as text, for example "6:10").
- Retest every 6 to 8 weeks.
- Give training paces relative to CSS in words. Quote `goals[].vsCssSText`.

## Stroke efficiency
Numbers: `strokesPerLength`, `strokeRate`, `swolf`, `strokeM`.
- Compare only the same pool length and stroke. The dashboard charts freestyle each week.
- At the same pace, a lower `swolf` is better.
- Read `main.efficiency` in `swim_review`:
  - Pace fades and `more_strokes`: the stroke gets shorter. Possible cause: technique or strength when tired.
  - Pace fades, `rateDrift` is `drops`, strokes steady: the tempo falls. Possible cause: fitness or focus.
  - `fewer_strokes` or `rises`: say what changed; ask if it was on purpose.
  - Both `steady`: good.
  - `no_data`: say "not enough data".
  A drift shows what changed, not why. Ask about the cause.
- `physiology` `weeks` and `trend` read the same way.

`aerobicEffect` and `anaerobicEffect` are Garmin estimates from wrist heart rate, a guide only.

## How to improve
Give conservative advice, one change at a time.
- Threshold: repeat sets at CSS pace with short rest.
- Efficiency: drill sets and stroke-count sets. Hold the stroke count late in a set.
- Endurance: longer steady swims.

Load `coach-safety` before any advice on load, pain or cold.
