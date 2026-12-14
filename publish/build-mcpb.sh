#!/bin/sh
# Builds release/coach.mcpb: the MCP server as a one-click bundle for Claude Desktop.
# The skills reach Claude Desktop through the plugin marketplace (yaronr/coach), not through this bundle.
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

ls -l "$OUT"
