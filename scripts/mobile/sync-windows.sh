#!/bin/sh
# Copies the mobile app to the Windows folder where Gradle builds it
# (docs/spikes/mobile.md). Runs in WSL, not in a container. Usage:
# scripts/mobile/sync-windows.sh [app dir, default apps/mobile]
# node_modules, the generated android/ and ios/ and the Windows lockfile stay
# on Windows; the workspace packages (@wirevault/*, workspace: specs) are left
# out of package.json there: only Metro in the container needs them, Gradle
# does not.
set -eu
cd "$(dirname "$0")/../.."
app=${1:-apps/mobile}
win=${WIN_DIR:-/mnt/c/Projekte/Wirecore/WireVault-mobile}
mkdir -p "$win"
rsync -rt --delete --exclude=node_modules/ --exclude=/android/ --exclude=/ios/ \
	--exclude=.expo/ --exclude=target/ --exclude=/modules/*/rust/ \
	--exclude=/package.json --exclude=/package-lock.json "$app/" "$win/"
jq 'with_entries(if (.key | test("^(dev|peer)?[dD]ependencies$")) then .value |= with_entries(select((.key | startswith("@wirevault/") | not) and (.value | startswith("workspace:") | not))) else . end)' \
	"$app/package.json" >"$win/package.json"
echo "synced $app to $win"
