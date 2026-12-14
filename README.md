# coach

A personal AI coach that runs in your own AI app. It reads your Garmin
data on your own computer, reviews your sessions and plans your training.
Swimming comes first.

- Your training data stays on your computer, in the folder `.coach` in
  your home folder. Nothing goes to a server of this project.
- What you discuss with the coach goes to the company that runs your AI
  app (for example Anthropic, OpenAI or Google), like any other chat.
- Once a day the coach asks GitHub if there is a new version. This sends
  none of your data, and you can turn it off.
- Not medical advice.

## Screenshots

The coach writes pages that you open in your browser. These screenshots
use made-up demo data.

**Today:** body signals, your goal and your training trends.

![The Today page with body gauges, goal progress and training charts](media/dashboard.png)

**Last swim:** a review of your newest swim, rep by rep.

![The Last swim page with pace and strokes per rep](media/review.png)

## What you install

The coach has two parts. Install both.

| Part | What it does |
|---|---|
| **Coach server** (an MCP server) | Reads your Garmin data, keeps it on your computer, and gives the AI app 29 coaching tools. |
| **Coach skills** (8 folders with a `SKILL.md` file) | Teach the AI app how to coach: reviews, plans, open water and safety rules. |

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
   all the coach skills in one step, and they update by themselves.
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

**Skills for most apps:** copy the 8 folders inside `plugin/skills/` (for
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

   Do this once for each of the 8 skill folders.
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

- **Claude Desktop:** download the new `coach.mcpb` from the
  [latest release](https://github.com/yaronr/coach/releases/latest) and
  open it. The skills update by themselves.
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
