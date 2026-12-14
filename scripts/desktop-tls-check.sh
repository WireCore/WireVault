#!/bin/sh
# The desktop app's HTTP runs on rustls with ring: no aws-lc and no OpenSSL in
# its tree, for any target (docs/spikes/desktop.md). Needs no GTK, runs in
# either container.
set -e
# On its own line, so `set -e` ends the script when cargo tree fails.
tree=$(cargo tree -p wirevault-desktop --target all --prefix none -e normal,build)
found=$(printf '%s\n' "$tree" | grep -E '^(aws-lc-sys|aws-lc-rs|openssl-sys|native-tls) ' || true)
if [ -n "$found" ]; then
	echo "not allowed in the desktop app's tree:" >&2
	echo "$found" | sort -u >&2
	exit 1
fi
echo "desktop TLS: rustls on ring only"
