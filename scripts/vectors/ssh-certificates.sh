#!/bin/sh
# Regenerates crates/core/tests/fixtures/ssh-cert/: OpenSSH user certificates for the SSH import
# fixtures, signed by a throw-away CA (its private key is deleted; ca.pub stays for
# `cert-authority` checks), and expected.json with what `ssh-keygen -L` reads from each.
# Run in the dev container (OpenSSH 9.2p1):
#   docker compose exec wirevault_dev sh -c 'cd /workspace && scripts/vectors/ssh-certificates.sh'
# Nonces are random: every run writes new certificates; the committed ones are the reference.
set -eu
export TZ=UTC
root=$(cd "$(dirname "$0")/../.." && pwd)
keys=$root/crates/core/tests/fixtures/ssh
out=$root/crates/core/tests/fixtures/ssh-cert
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
umask 077
mkdir -p "$out"
rm -f "$out"/*

ssh-keygen -q -t ed25519 -N "" -C wirevault-test-ca -f "$tmp/ca"
cp "$tmp/ca.pub" "$out/ca.pub"
# A key that is none of the fixtures: its certificate fits no stored key.
ssh-keygen -q -t ed25519 -N "" -C foreign -f "$tmp/other"

cert() { # name key-file id validity [extra ssh-keygen options]
	name=$1 pub=$2 id=$3 validity=$4
	shift 4
	cp "$pub" "$tmp/$name.pub"
	ssh-keygen -q -s "$tmp/ca" -I "$id" -V "$validity" "$@" "$tmp/$name.pub"
	cp "$tmp/$name-cert.pub" "$out/$name-cert.pub"
}
cert ed25519 "$keys/openssh_ed25519.pub" wirevault-ed25519 always:forever -n tester
cert ecdsa256 "$keys/openssh_ecdsa256.pub" wirevault-ecdsa256 always:forever -n tester
cert rsa3072 "$keys/openssh_rsa3072.pub" wirevault-rsa3072 always:forever -n tester
cert window "$keys/openssh_ed25519.pub" wirevault-window 20250101000000Z:20450101000000Z -n tester,admin
cert expired "$keys/openssh_ed25519.pub" wirevault-expired 20200101000000Z:20210101000000Z -n tester
cert future "$keys/openssh_ed25519.pub" wirevault-future 20990101000000Z:21000101000000Z -n tester
cert host "$keys/openssh_ed25519.pub" wirevault-host always:forever -h -n host.example
cert foreign "$tmp/other.pub" wirevault-foreign always:forever -n tester
# The rsa3072 certificate with a redundant leading zero in the key's `e` (an mpint OpenSSH
# reads, but no encoder writes): the agents must hand out these bytes, not a re-encoding.
# Its CA signature no longer fits; the core never checks it.
noncanonical() {
	perl -MMIME::Base64 -lane '
		$d = decode_base64($F[1]);
		$o = 4 + unpack("N", $d);           # the type
		$o += 4 + unpack("N", substr($d, $o));  # the nonce
		$l = unpack("N", substr($d, $o));   # e
		substr($d, $o, 4 + $l) = pack("N", $l + 1) . "\0" . substr($d, $o + 4, $l);
		print "$F[0] ", encode_base64($d, ""), " $F[2]";
	' "$1"
}
noncanonical "$out/rsa3072-cert.pub" > "$out/noncanonical-cert.pub"

# `ssh-keygen -L` as JSON. Times: seconds since 1970 (UTC), null for no bound.
secs() { date -u -d "$1" +%s; }
{
	echo '['
	first=1
	for f in ed25519 ecdsa256 rsa3072 window expired future host foreign; do
		listing=$(ssh-keygen -L -f "$out/$f-cert.pub")
		type=$(echo "$listing" | sed -n 's/^ *Type: .* \(user\|host\) certificate$/\1/p')
		id=$(echo "$listing" | sed -n 's/^ *Key ID: "\(.*\)"$/\1/p')
		valid=$(echo "$listing" | sed -n 's/^ *Valid: //p')
		after=null before=null
		case $valid in
		forever) ;;
		"from "*) set -- $valid; after=$(secs "$2"); before=$(secs "$4") ;;
		"after "*) set -- $valid; after=$(secs "$2") ;;
		"before "*) set -- $valid; before=$(secs "$2") ;;
		*) echo "unknown validity: $valid" >&2; exit 1 ;;
		esac
		principals=$(echo "$listing" | sed -n '/^ *Principals: *$/,/^ *Critical Options:/p' |
			sed '1d;$d' | sed 's/^ *\(.*\)$/"\1"/' | paste -sd, -)
		[ $first -eq 1 ] || echo ','
		first=0
		printf '  {"file":"%s-cert.pub","certType":"%s","keyId":"%s","principals":[%s],"validAfter":%s,"validBefore":%s}' \
			"$f" "$type" "$id" "$principals" "$after" "$before"
	done
	printf '\n]\n'
} > "$out/expected.json"
chmod 644 "$out"/*
