---
name: coach-health-report
description: Use when the athlete gives a health report (blood test, exercise test, EKG or medical exam), to read it, check it with the athlete and save it.
---

# Take in a health report

The athlete checks every value before the team uses it. Load `coach-safety` first.

## 1. Before you open it
Say once: "The report goes to the company that runs this AI app. Cover your name and ID number first if you do not want that." If the report is already in the chat, say that it went there.

## 2. Read it
- Read the attached document, all pages. Also a scan, a photo or another language.
- If the app cannot open it, ask the athlete to copy the file to the desktop and to attach that copy.
- Pages can repeat. Take each table once. Two test days are two reports.
- When a word or digit is not clear, ask. Never guess.

## 3. Ask what changes the values
Ask before the check, in one message. Save the answers in `conditions`.
- Blood test: fasting, time of day, ill in the last two weeks, supplements or medicine.
- Exercise test: medicine, sleep, why it stopped, and walking, sitting or lying after it. Ask for `mode` and `method` (protocol) when they are not printed.

## 4. Save the draft
Call `record_health_report` with `kind` `bloodwork`, `exercise_test`, or `medical_exam` for an exam with more parts.
- Values, units, marks (`flag`) and ranges as printed. Never convert. Never add a range from memory.
- `label`: the plain English name, for example "Glucose". Name what differs: "Neutrophils %", "Urine glucose", "Body fat skinfold".
- `stages`: the step table with rest and recovery rows. Times as printed in `at`. Leave out ST levels.
- `conclusion`: the doctor's words. `findings`: each sentence that is not normal, that asks for a follow-up, or that you are not sure about, word for word, with its `area`. Not sure about the area: `heart`.
- Never store names, ID numbers or birth dates.

## 5. Check it with the athlete
1. Work through `read_again`: look at those values again.
2. `unknown_rows`: link a row to a known marker with `markers` only when it is surely the same measurement.
3. Show all values and findings in a table. The athlete compares them with the report.
4. Correct with `update_health_report`. Send `confirm` only after the athlete's yes.
5. `ended_insights` after a correction: the team writes those insights again.

## 6. Hand over
Blood test: load `coach-bloodwork`. Exercise test, EKG or medical exam: load `coach-lab-tests`. Both: load both.

To delete a report, use `remove_health_report`: show what goes and wait for a yes.
