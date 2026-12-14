#!/bin/sh
# The CLI's HTTP runs on rustls with aws-lc-rs: no OpenSSL and no native-tls
# in its tree, for any target (docs/spikes/cli.md). Runs in wirevault_dev.
set -e
found=$(cargo tree -p wirevault-cli --target all --prefix none -e normal,build |
	grep -E '^(openssl-sys|native-tls) ' || true)
if [ -n "$found" ]; then
	echo "not allowed in the CLI's tree:" >&2
	echo "$found" | sort -u >&2
	exit 1
fi
echo "CLI TLS: rustls without OpenSSL"
