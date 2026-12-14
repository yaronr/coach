#!/bin/sh
# Builds the public commit: the tree of a ref without the private paths below.
# Usage: publish/public-commit.sh [ref] [parent-commit]
# Prints the new commit id. It changes no branch and no working file.
set -eu
REF=${1:-HEAD}
PARENT=${2:-}

# Paths that stay out of the public repo.
PRIVATE="docs scripts plugin/server/test/real-export.test.ts"

TMP_INDEX=$(mktemp)
trap 'rm -f "$TMP_INDEX"' EXIT
export GIT_INDEX_FILE="$TMP_INDEX"
git read-tree "$REF"
# shellcheck disable=SC2086
git rm --cached -r -q --ignore-unmatch $PRIVATE
TREE=$(git write-tree)

MSG="Public snapshot of $(git rev-parse --short "$REF")"
if [ -n "$PARENT" ]; then
  git commit-tree "$TREE" -p "$PARENT" -m "$MSG"
else
  git commit-tree "$TREE" -m "$MSG"
fi
