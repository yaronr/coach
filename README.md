# coach

A personal AI coach that runs in your own Claude. It reads your Garmin
data on your own computer, reviews your sessions and plans your training.
Swimming comes first.

- `plugin/` is the Claude Code plugin: an MCP server (`plugin/server`),
  coaching skills (`plugin/skills`) and page templates.
- Your training data stays on your computer (`~/.coach`). Nothing is sent
  to a server of this project.

## Install

### Claude Desktop (no technical steps)

1. Open the [latest release](https://github.com/yaronr/coach/releases/latest).
2. Download `coach.mcpb` and open it. Claude Desktop asks you to install
   Coach. Click Install.
3. Download the `coach-skill-*.zip` files. In Claude, open the Skills
   settings and upload each zip file as a skill. Code execution must be on.
4. In a new chat, say "Hi coach".

### Claude Code

You need Claude Code and [Node.js](https://nodejs.org) (the current LTS version).
In Claude Code, type:

```
/plugin marketplace add yaronr/coach
/plugin install coach@yaronr
```

## Build and test

```bash
cd plugin/server
npm install
npm test
npm run build
```

## License

Source-available under the [PolyForm Noncommercial License 1.0.0](LICENSE).
You may use, change and share it for non-commercial purposes. Keep the
[NOTICE](NOTICE) file in every copy and fork. Commercial use needs a
separate license from the author.
