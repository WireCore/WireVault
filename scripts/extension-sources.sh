#!/bin/sh
# Sources zip for Mozilla's review: tracked files of HEAD only (git archive),
# so untracked or ignored local files (secrets/, overrides) can never be in it.
# Run on the host, from a clean checkout, after `npm run zip -w @wirevault/extension`.
set -eu
cd "$(dirname "$0")/.."
git diff --quiet HEAD -- || { echo "uncommitted changes: commit first" >&2; exit 1; }
version=$(git show HEAD:apps/extension/package.json | sed -n 's/^[[:space:]]*"version":[[:space:]]*"\([^"]*\)".*$/\1/p' | head -n1)
[ -n "$version" ] || { echo "no version in apps/extension/package.json at HEAD" >&2; exit 1; }
out="apps/extension/.output/wirevault-extension-$version-sources.zip"
mkdir -p apps/extension/.output
git archive --format=zip -o "$out" HEAD -- . \
	':(exclude).superpowers' ':(exclude)docs/superpowers' \
	':(exclude)CLAUDE.md' ':(exclude)BAUPLAN.md'
echo "$out"
