---
name: coach-garmin
description: Use to connect, reconnect or disconnect the athlete's Garmin account, or when sync reports a key problem.
---

# Connect Garmin
The athlete is not technical. Give one step at a time, in plain words, and wait for "done" after each step. Never use the words API, token, file or terminal. The same steps work on Windows, macOS and Linux.

1. Say: "Open this page in your browser and log in to Garmin Connect: https://connect.garmin.com/app/settings/personalApiToken". The page is named "Personal API Key".
2. Say: "Select Create Key. Read the terms. Accept them only if you agree."
3. Say: "Choose how long the key is valid. One year is the least work." The choices are 30 days, 90 days, 180 days and one year.
4. Say: "Select Create. Garmin shows the key one time only. Copy it. Do not select Done yet."
5. Call `connect_garmin`. A page named "Connect Garmin" opens in the athlete's browser. If it does not open, give the athlete the `address` from the result to open by hand.
6. Say: "Paste the key in the page that opened and select Save key. Then select Done on the Garmin page."
7. Call `status`. When `garmin_connected` is true, say that Garmin is connected.

Rules:
- Never ask for the key in chat. If the athlete pastes the key in chat, do not repeat or use it. Tell the athlete to delete that key on the Garmin page, to create a new one, and to paste it only in the "Connect Garmin" page.
- The page closes after 10 minutes. If the athlete was too slow, call `connect_garmin` again.
- If the page says Garmin did not accept the key, the athlete copies the whole key again. If the key is lost, the athlete deletes it on the Garmin page and creates a new one.
- Garmin sends an email about one week before the key expires. When `status` or `sync` reports `key_rejected`, do these steps again.
- To disconnect, call `disconnect_garmin` and tell the athlete to delete the key on the Garmin page.
