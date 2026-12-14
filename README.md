# coach

A personal AI coach that runs in your own Claude. It reads your Garmin
data on your own computer, reviews your sessions and plans your training.
Swimming comes first.

- `plugin/` is the Claude Code plugin: an MCP server (`plugin/server`),
  coaching skills (`plugin/skills`) and page templates.
- Your training data stays on your computer (`~/.coach`). Nothing is sent
  to a server of this project.

## Install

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
