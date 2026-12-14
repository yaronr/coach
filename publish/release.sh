#!/bin/sh
# Makes a new coach release.
#
# Usage:
#   publish/release.sh 0.2.0      prepare: set the version, test, build, commit "Release v0.2.0" locally
#   publish/release.sh --publish  publish the prepared release: push the public commit, create the GitHub release
#
# Optional: RELEASE_NOTES=path/to/notes.md adds your own text to the release notes.
# The private history is never pushed: the public commit comes from publish/public-commit.sh.
set -eu

REMOTE=coach
REPO=yaronr/coach
ROOT=$(cd "$(dirname "$0")/.." && pwd)
cd "$ROOT"

die() { echo "release: $*" >&2; exit 1; }
# Dies when the tag exists, and also when the remote cannot be read (a network error is not "no tag").
tag_absent() {
  out=$(git ls-remote --tags "$REMOTE" "refs/tags/v$1") || die "cannot read tags on $REMOTE"
  [ -z "$out" ] || die "tag v$1 exists on $REMOTE"
}

[ -z "$(git status --porcelain)" ] || die "commit or remove your changes first"

if [ "${1:-}" != "--publish" ]; then
  VERSION=${1:-}
  echo "$VERSION" | grep -Eq '^[0-9]+\.[0-9]+\.[0-9]+$' || die "give a version like 0.2.0, or --publish"
  CURRENT=$(node -p "require('./plugin/server/package.json').version")
  node -e "
  const [a, b] = ['$VERSION', '$CURRENT'].map((v) => v.split('.').map(Number));
  const newer = a[0] - b[0] || a[1] - b[1] || a[2] - b[2];
  if (newer <= 0) { console.error('release: $VERSION is not newer than $CURRENT'); process.exit(1); }
  "
  tag_absent "$VERSION"

  # If a later step fails, say how to undo the version edits, so a rerun can start on a clean tree.
  trap 'echo "release: failed. To undo the edits, run: git checkout -- ." >&2' EXIT
  # 1. Set the version in every file that holds it. test/updatecheck.test.ts checks that they match.
  node -e "
  const fs = require('fs');
  for (const f of ['plugin/.claude-plugin/plugin.json', 'plugin/server/package.json', 'publish/mcpb/manifest.json']) {
    const text = fs.readFileSync(f, 'utf8');
    const j = JSON.parse(text);
    j.version = '$VERSION';
    fs.writeFileSync(f, (text.includes('\\n  ') ? JSON.stringify(j, null, 2) : JSON.stringify(j)) + '\\n');
  }
  const lock = 'plugin/server/package-lock.json';
  const l = JSON.parse(fs.readFileSync(lock, 'utf8'));
  l.version = '$VERSION';
  if (l.packages && l.packages['']) l.packages[''].version = '$VERSION';
  fs.writeFileSync(lock, JSON.stringify(l, null, 2) + '\\n');
  const v = 'plugin/server/src/version.ts';
  fs.writeFileSync(v, fs.readFileSync(v, 'utf8').replace(/VERSION = '[^']*'/, \"VERSION = '$VERSION'\"));
  "

  # 2. Test and build. build-mcpb.sh runs npm ci and the server build.
  sh publish/build-mcpb.sh
  (cd plugin/server && npx tsc --noEmit && npx vitest run)

  # 3. Commit locally.
  git add -A
  git commit -q -m "Release v$VERSION"
  trap - EXIT
  echo "release: committed v$VERSION locally. Check it, then run: publish/release.sh --publish"
  exit 0
fi

VERSION=$(git show HEAD:plugin/server/package.json | node -e "let s='';process.stdin.on('data',d=>s+=d).on('end',()=>console.log(JSON.parse(s).version))")
[ "$(git log -1 --format=%s)" = "Release v$VERSION" ] || die "the last commit is not \"Release v$VERSION\": run publish/release.sh <version> first"
command -v gh >/dev/null || die "install the GitHub CLI (gh) first"
gh auth status >/dev/null 2>&1 || die "log in with: gh auth login"
tag_absent "$VERSION"
# Build the release files again from this commit, so they match what is published.
sh publish/build-mcpb.sh
[ -z "$(git status --porcelain)" ] || die "the build changed tracked files: commit them in a new release"
(cd release && shasum -a 256 coach.mcpb coach-skill-*.zip > SHA256SUMS)

# 4. Public commit on top of the current public main, with UTC dates.
PARENT=$(git ls-remote "$REMOTE" refs/heads/main | cut -f1)
[ -n "$PARENT" ] || die "cannot read main on $REMOTE"
git cat-file -e "$PARENT^{commit}" 2>/dev/null || git fetch -q "$REMOTE" main
NOW=$(date -u +%Y-%m-%dT%H:%M:%S+0000)
PUBLIC=$(GIT_AUTHOR_DATE=$NOW GIT_COMMITTER_DATE=$NOW sh publish/public-commit.sh HEAD "$PARENT")
LEAKS=$(git ls-tree -r --name-only "$PUBLIC" | grep -cE '^(docs|scripts)/|real-export' || true)
[ "$LEAKS" = "0" ] || die "the public commit holds private paths"
if [ "$(git rev-parse "$PARENT^{tree}")" = "$(git rev-parse "$PUBLIC^{tree}")" ]; then
  # A rerun after a failed release step: main already has this code. Do not push an empty commit.
  PUBLIC=$PARENT
  echo "release: $REMOTE main already has this code"
else
  # Push the commit itself: no local branch to move, and a non-fast-forward fails safely.
  git push -q "$REMOTE" "$PUBLIC:refs/heads/main"
  echo "release: pushed $PUBLIC to $REMOTE main"
fi

# 5. GitHub release with the bundle, the skill zips and the checksums.
NOTES=$(mktemp)
trap 'rm -f "$NOTES"' EXIT
{
  [ -n "${RELEASE_NOTES:-}" ] && cat "$RELEASE_NOTES" && echo
  echo "**Claude Desktop:** download \`coach.mcpb\` and open it. Upload the changed \`coach-skill-*.zip\` files again in Customize > Skills."
  echo
  echo "**Claude Code:** \`/plugin marketplace update yaronr\`, then \`/plugin update coach@yaronr\`."
  echo
  echo "**Other apps:** see the [install guide](https://github.com/$REPO#update)."
  echo
  echo "\`SHA256SUMS\` lists the checksum of every file. Your data in \`.coach\` stays."
} > "$NOTES"
gh release create "v$VERSION" --repo "$REPO" --target "$PUBLIC" --title "coach $VERSION" --notes-file "$NOTES" \
  release/coach.mcpb release/coach-skill-*.zip release/SHA256SUMS
echo "release: https://github.com/$REPO/releases/tag/v$VERSION"
