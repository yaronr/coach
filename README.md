# coach

**Not just a swim coach. A whole team that works toward your goal.
Your data stays safe on your computer.**

Coach runs inside the AI app that you already use, such as Claude or
Codex. It reads your real training from Garmin, on your own computer.
Swimming comes first.

## Your team

| Professional | What they do for you |
|---|---|
| **Head coach** | Knows your goals, joins the views of the team and talks to you |
| **Swim coach** | Reviews your swims rep by rep and gives you one thing to change next time |
| **Physiologist** | Follows your threshold pace, heart rate, HRV, sleep and recovery |
| **Test lab physiologist** | Compares your exercise tests from year to year |
| **Blood test analyst** | Follows your blood results next to your training |
| **Nutrition coach** | Helps you to fuel training and long swims, and learns what your stomach takes well |
| **Open-water specialist** | Looks at long swims, stops, stroke rate and water temperature |
| **Safety officer** | Can stop any advice, and no one on the team can overrule it |

They share what they learn. What the blood test analyst sees can change
what the swim coach suggests. You do not manage eight experts: you talk to
one head coach.

The team members are AI roles, not people. There is no doctor and no
licensed dietitian on the team.

## Why it is different

- **It writes sessions for you, not for everyone.** Each session starts from
  the sets that you really swam, your goal and your last weeks. Code checks
  every send-off, rest and total before you see it.
- **It knows your training.** A general chatbot knows only what you type.
  Coach reads your sessions, sleep and recovery, and your strength work too.
- **It sees the whole picture.** Swims, sleep, blood tests and exercise
  tests usually sit in separate apps and drawers. Here one team reads them
  together.
- **It remembers every year.** Ask for your trend since your first Garmin
  swim, for each month, quarter or year.
- **It listens first.** Before it gives a view on a swim, it asks what you
  swam and how it felt. Then it compares your words with the numbers.
- **It measures you against your goal.** It shows how your recent swims
  compare with the pace and the send-offs that your goal needs.
- **It compares you with you.** Your own history is the yardstick, not an
  average athlete.
- **It is honest.** Code does the calculations, not the AI. When
  there is not enough data, it says so.
- **It puts safety first.** It does not push you through chest symptoms or
  shoulder pain, and it does not clear a doctor's finding.
- **Your data stays safe on your computer.** Your training history and your
  saved test results are in a folder on your own computer. There is no coach
  account and no coach server in the cloud. Your AI app sees what you discuss
  in the chat: see [Privacy and limits](#privacy-and-limits).
- **It is free for personal use.** You need only your AI app and a Garmin
  account.

## Try asking

- "How was my swim today?"
- "Am I on track for my goal?"
- "How did my swimming change since 2020?"
- "Write my session for tomorrow. I have 60 minutes."
- "What should I eat and drink in a 4 hour swim?"
- "Here is my blood test. What should I ask my doctor?"
- "Here are my exercise tests from this year and last year. What changed?"
- "I slept badly this week. Should I still swim hard tomorrow?"

## Privacy and limits

- Your training data stays on your computer, in the folder `.coach` in
  your home folder. Nothing goes to a server of this project.
- What you discuss with the coach goes to the company that runs your AI
  app (for example Anthropic, OpenAI or Google), like any other chat.
- A health report that you attach to the chat also goes to that company.
  Cover your name and ID number first if you do not want that. The values
  that the coach saves stay on your computer.
- Once a day the coach asks GitHub if there is a new version. This sends
  none of your data, and you can turn it off.
- Not medical advice.

## Screenshots

The coach opens your dashboard in the browser when you start to talk about
training. It updates by itself while you talk. If you do not want this, say
"do not open the dashboard by itself". These screenshots use made-up demo
data.

**Today:** body signals, your goal and your training trends. Pool swimmers also
get two dark chart sets. The first shows pace against distance, your best 100 m
and 400 m, and pace against heart rate. The second shows freestyle technique
each week: SWOLF, distance per stroke against stroke rate, and fade in long
swims. Other strokes and drills do not count there.

![The Today page with body gauges, goal progress, training charts and freestyle charts](media/dashboard.png)

**Last swim:** a review of your newest swim, rep by rep.

![The Last swim page with pace and strokes per rep](media/review.png)

## What you install

The coach has two parts. Install both.

| Part | What it does |
|---|---|
| **Coach server** (an MCP server) | Reads your Garmin data, keeps it on your computer, and gives the AI app 42 coaching tools. |
| **Coach skills** (15 folders with a `SKILL.md` file) | Teach the AI app to work as your coaching team. |

## Blood tests and exercise tests

Attach the report (PDF, scan or photo) to the chat and say, for example,
"here is my blood test". The coach then:

1. Reads the values and shows them to you. You check them against the
   report. Nothing counts before you say that the values are right.
2. Shows what is outside the range printed on your report, and the remarks
   of your doctor. The coach never diagnoses. Only your doctor clears a
   finding.
3. Compares the values with your older reports and with your training.
4. Saves what each professional of the team concludes, so the others use it.

If the app cannot open the file, for example from a cloud folder, copy the
file to your desktop and attach that copy.

## Install

Pick your AI app:

- [Claude Desktop](#claude-desktop): no technical steps.
- [Claude Code](#claude-code)
- [Codex and the ChatGPT desktop app](#codex-and-the-chatgpt-desktop-app)
- [Gemini CLI](#gemini-cli)
- [VS Code with GitHub Copilot](#vs-code-with-github-copilot)
- [Goose](#goose)
- [Cursor](#cursor)
- [Other apps](#other-apps)

ChatGPT on the web is not supported. It runs only servers on the internet,
and the coach keeps your data on your computer.

After the install, start a new chat and say "Hi coach". The coach then
helps you to connect Garmin. You paste your Garmin key only in a page on
your own computer, never in the chat.

### Claude Desktop

Claude Desktop includes everything the coach needs. You do not install
anything else.

1. **Install the coach server.** Open the
   [latest release](https://github.com/yaronr/coach/releases/latest),
   download `coach.mcpb` and open it. Claude Desktop asks you to install
   Coach. Click **Install**.
2. **Add the coach skills.** In Claude, open **Customize > Plugins** (or
   **Plugins** in the sidebar). Select **Add > Add marketplace**, type
   `yaronr/coach` and confirm. Then add the **coach** plugin. This adds
   all the coach skills in one step. If Claude shows **Sync
   automatically** for the marketplace, turn it on to get new versions of
   the skills.
3. Start a new chat and say "Hi coach".

### Claude Code

1. Install [Node.js](https://nodejs.org) (the LTS version).
2. In Claude Code, type these two commands:

   ```
   /plugin marketplace add yaronr/coach
   /plugin install coach@yaronr
   ```

The plugin installs the server and the skills together.

### Before you start (all other apps)

The other apps need two things on your computer:

1. **Node.js.** Download the LTS version from [nodejs.org](https://nodejs.org)
   and install it. To check, open a terminal and type `node --version`.
   It must show version 22.13 or later.
2. **The coach files.** On [github.com/yaronr/coach](https://github.com/yaronr/coach),
   click **Code > Download ZIP**. Unzip the file and move the folder
   `coach-main` to your home folder. You do not need git.

You then need two paths. Replace `<you>` with your user name:

| | macOS | Windows |
|---|---|---|
| **Server** | `/Users/<you>/coach-main/plugin/server/dist/server.mjs` | `C:\Users\<you>\coach-main\plugin\server\dist\server.mjs` |
| **Skills** | `/Users/<you>/coach-main/plugin/skills/` | `C:\Users\<you>\coach-main\plugin\skills\` |

Use the full path, as in the table. A path that starts with `~` does not
work in most config files. In a JSON file on Windows, write each `\` as `\\`.

**Skills for most apps:** copy the 15 folders inside `plugin/skills/` (for
example `coach`, `coach-safety`) into the folder `.agents/skills` in your
home folder. Create the folder if it does not exist. Codex, Gemini CLI,
VS Code with Copilot and Goose read skills from there.

- macOS: `/Users/<you>/.agents/skills/`
- Windows: `C:\Users\<you>\.agents\skills\`

In the steps below, `SERVER` means your server path from the table.

### Codex and the ChatGPT desktop app

Codex (the CLI and the IDE extension) and the ChatGPT desktop app share
one configuration, so one setup covers all of them.

1. Add the server. In a terminal, type:

   ```
   codex mcp add coach -- node SERVER
   ```

   Or add this to `~/.codex/config.toml`:

   ```toml
   [mcp_servers.coach]
   command = "node"
   args = ["SERVER"]
   ```

2. Copy the skills to `~/.agents/skills/` (see [Before you start](#before-you-start-all-other-apps)).
3. Restart Codex or the ChatGPT desktop app.

### Gemini CLI

1. Add the server. In a terminal, type:

   ```
   gemini mcp add --scope user coach node SERVER
   ```

   Or add this to `~/.gemini/settings.json`:

   ```json
   { "mcpServers": { "coach": { "command": "node", "args": ["SERVER"] } } }
   ```

2. Install the skills. Copy them to `~/.agents/skills/`, or type:

   ```
   gemini skills install /Users/<you>/coach-main/plugin/skills/coach --scope user
   ```

   Do this once for each of the 15 skill folders.
3. Type `gemini mcp list` to check. Gemini CLI connects the server only in a
   folder that you trust.

### VS Code with GitHub Copilot

1. Add the server. Open the Command Palette, run **MCP: Add Server**, pick
   **Command (stdio)**, type `node SERVER`, use the id `coach`, and pick
   **Global**. Or add this to your user `mcp.json`:

   ```json
   { "servers": { "coach": { "type": "stdio", "command": "node", "args": ["SERVER"] } } }
   ```

   VS Code uses the key `servers`, not `mcpServers`.
2. Copy the skills to `~/.agents/skills/` or `~/.copilot/skills/`.
3. When VS Code asks if you trust the server, click **Trust**.

### Goose

1. Add the server. In a terminal, type `goose configure`, then pick
   **Add Extension > Command-line Extension**. Use the name `coach`, the
   command `node SERVER` and the timeout `300`.
2. Copy the skills to `~/.agents/skills/`.

### Cursor

Cursor's documentation was not available when this guide was written, so
these steps are not checked.

1. Add this to `~/.cursor/mcp.json` (Windows: `C:\Users\<you>\.cursor\mcp.json`):

   ```json
   { "mcpServers": { "coach": { "command": "node", "args": ["SERVER"] } } }
   ```

2. Copy the skills to `~/.cursor/skills/`.
3. Restart Cursor, or turn the server on in **Settings > MCP**.

### Other apps

Most apps that support local MCP servers accept this configuration.
Find "MCP" in your app's documentation.

```json
{ "mcpServers": { "coach": { "command": "node", "args": ["SERVER"] } } }
```

If your app supports agent skills, copy the skill folders to the skills
folder of your app. Many apps read `~/.agents/skills/`.

## Update

The coach checks once a day for a new version. When there is one, the
coach tells you in the chat. The check asks GitHub for the newest release
and sends none of your data. To turn it off, ask the coach to turn off the
update check.

- **Claude Desktop:** update the server and the skills.
  1. Download the new `coach.mcpb` from the
     [latest release](https://github.com/yaronr/coach/releases/latest) and
     open it.
  2. Open **Customize > Plugins** and select **Check for updates** for the
     `yaronr` marketplace. With **Sync automatically** on, you can skip
     this step.
  3. Start a new chat.
- **Claude Code:** type `/plugin marketplace update yaronr`, then
  `/plugin update coach@yaronr`, then restart Claude Code.
- **Other apps:** download the ZIP file again and replace the folder
  `coach-main`. Copy the skill folders again. Restart the app.

Your data in `.coach` stays when you update.

## Remove

1. In the chat, ask the coach to delete all data, or delete the folder
   `.coach` in your home folder yourself.
2. Ask the coach to disconnect Garmin. This deletes the Garmin key from
   your computer. Delete the key on the Garmin page too.
3. Remove the server and the skills from your AI app.

## If something does not work

- **The app shows no coach tools:** restart the app. Check that the server
  path is correct and complete. Type `node --version` and check the
  version (22.13 or later).
- **Windows:** a path in a JSON file needs `\\` for each `\`.
- **The app cannot find `node`:** use the full path of node as the
  command, for example `/usr/local/bin/node` on macOS or
  `C:\\Program Files\\nodejs\\node.exe` on Windows.

## Build and test

```bash
cd plugin/server
npm install
npm test
npm run build
```

To build the Claude Desktop bundle:

```bash
sh publish/build-mcpb.sh
```

The files go to `release/`.

To make a release (maintainer only):

```bash
publish/release.sh 0.2.0
publish/release.sh --publish
```

The first command sets the version in every file, tests, builds and
commits. The second command pushes the public commit and creates the
GitHub release with the bundle and its checksum.

## License

Source-available under the [PolyForm Noncommercial License 1.0.0](LICENSE).
You may use, change and share it for non-commercial purposes. Keep the
[NOTICE](NOTICE) file in every copy and fork. Commercial use needs a
separate license from the author.
