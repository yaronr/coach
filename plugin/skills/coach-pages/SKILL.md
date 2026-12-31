---
name: coach-pages
description: Use to render and publish the coach dashboard, profile and review pages.
---

# Coach pages

1. Call `render_page` with `page` (`dashboard`, `profile` or `review`) and `written`. A field you do not give keeps its stored text (on `review`: only for the same swim); the result lists the fields in `written`.
2. Written fields and limits (characters): `coach_view` 120 on the dashboard, `readiness_next` 120 on the dashboard (the next step toward the goal), `coach_view` 120 on the profile, `coach_view` 120 on the review (the last swim; render_page takes an optional `activity_id`), `next_time` 120 on the review (empty hides the line). A field over its limit is refused. A missing field shows "The coach has not written this yet."
3. `status` opens the live dashboard once in each session. New numbers show by themselves, your words after `render_page`. Call `open_pages` only for a page that the athlete asks for. If the dashboard must not open by itself, pass `every_session: false`.
4. Publish to claude.ai like this. The result holds `path` and maybe `address`.
   - `address` is set (the page was published before): republish the file at `path` unchanged, with the artifact publish-from-files tool, right away.
   - No `address`: offer to publish once. Say in the offer: (a) the page is private to the athlete's own Claude account, (b) the profile page shows your last five health notes, word for word, (c) after a yes, the coach keeps that page current after each change without asking again. On yes, publish the file at `path` unchanged. Then call `set_page_address` with `page`, `slug` and `url`.
   - A yes is a standing consent for that page. When `address` is set, republish right away. If the athlete says stop, do not republish that page.
   One address per page (`dashboard`, `profile`, `review`).
   - `set_page_address` returns `render_again`, a list of pages. Render and republish those pages, so their links are current.
5. Never edit a number in a page. If a number is wrong, fix the data or call the tool again.
6. If the publish-from-files tool refuses the file because the session cannot read the pages folder:
   - Request access to the folder of `path` one time in this session with the app's folder request tool, if the session has one. Tell the athlete first: "Claude will ask for permission to read the folder with your coach pages."
   - If there is no such tool, or the request is denied, call `page_html` for that page. Publish its `html` with the artifact publish tool that takes the page content, unchanged, character for character. For a republish, pass `slug` and the live version that the artifact tool gives.
   - Never ask the athlete to add a folder or run a command.
   - If publishing still fails, show the content of the page in chat and say so.

Written fields are short and plain. They hold no heart-rate or pace lists and no name of a person, health condition or lab value.
