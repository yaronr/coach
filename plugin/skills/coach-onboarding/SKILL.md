---
name: coach-onboarding
description: Use while the coach setup list has open items, to onboard a new athlete.
---

# Coach onboarding

Adults only. If the athlete is under 18, stop and say the coach is for adults.

## Steps
1. Ask the health questions first: heart, chest symptoms, breathing, shoulder or other pain, illness, medicines that affect heart rate. Record each answer with `record_note` (kind `health`). Load `coach-safety` if any answer is a concern.
2. When `first_run_notice` is not null, show it to the athlete.
3. Connect Garmin: load the skill `coach-garmin` and follow it. Never ask for the key in chat. Then call `sync`. The first sync loads the history in the background and takes several minutes. Call `status`: it opens the dashboard in the browser. If `dashboard.open` is false, call `open_pages`. Tell the athlete: the dashboard is open and shows the sync progress. Continue with the next step while the sync runs.
4. Optional, only if the athlete already has a Garmin data export: ask for the folder of the unzipped export and call `import_export` with that path. Do this before the first `sync`. Do not ask a new athlete to make an export.
5. Ask once, optional: "Do you have a recent blood test, exercise test or sports medical exam?" Add: "Cover your name and ID number before you attach it. It goes to the company that runs this AI app." On yes, load `coach-health-report`.
6. Ask for the athlete's goals. Save each one with `set_goal`. When the athlete names send-off times, pass `sendoffs` (a list of `{ reps, sendoff: "2:00" }`). Never convert to seconds.
7. Call `profile_summary`. Show what the history says, with the amount of data behind each item.
8. Let the athlete confirm or correct each item. Save every correction with `record_note` (kind `correction`). When the athlete agrees, call `confirm_profile`.
9. Call `render_page` for `profile` and `dashboard`. Publish as the skill `coach-pages` says.

## Stale history
When `profile_summary` returns `stale: true`, say that the plan will open with test swims.

## Time zone
If the athlete's zone is not the computer's zone, call `set_timezone` before the import.
