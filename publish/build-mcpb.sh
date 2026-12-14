#!/bin/sh
# Builds the release files for people who use Claude Desktop, not Claude Code:
#   release/coach.mcpb                   the MCP server as a one-click bundle
#   release/coach-skill-<name>.zip       one zip per coach skill, for Settings > Capabilities
# Usage: publish/build-mcpb.sh   (run from the repo root)
set -eu
ROOT=$(cd "$(dirname "$0")/.." && pwd)
OUT="$ROOT/release"
STAGE=$(mktemp -d)
trap 'rm -rf "$STAGE"' EXIT

# 1. Build the server. esbuild bundles every npm dependency into one file,
#    so the bundle needs no node_modules folder.
(cd "$ROOT/plugin/server" && npm ci --silent && npm run -s build)

# 2. Stage the bundle. The server finds templates/ by walking up from server/.
mkdir -p "$STAGE/server"
cp "$ROOT/publish/mcpb/manifest.json" "$STAGE/manifest.json"
cp "$ROOT/plugin/server/dist/server.mjs" "$STAGE/server/server.mjs"
cp -R "$ROOT/plugin/templates" "$STAGE/templates"
rm -f "$STAGE/templates/platform-test.html"
cp "$ROOT/LICENSE" "$ROOT/NOTICE" "$STAGE/"

# 3. Validate and pack.
npx -y @anthropic-ai/mcpb@2.1.2 validate "$STAGE/manifest.json"
rm -rf "$OUT"; mkdir -p "$OUT"
npx -y @anthropic-ai/mcpb@2.1.2 pack "$STAGE" "$OUT/coach.mcpb"

# 4. One zip per skill: a folder with SKILL.md at its top.
for dir in "$ROOT"/plugin/skills/*/; do
  name=$(basename "$dir")
  (cd "$ROOT/plugin/skills" && zip -q -r -X "$OUT/coach-skill-$name.zip" "$name" -x '*.DS_Store')
done
ls -l "$OUT"
