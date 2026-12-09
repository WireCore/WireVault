#!/bin/sh
# Regenerates the SSH import fixtures and expected.json. Run inside the dev container:
#   docker compose exec wirevault_dev sh -c 'cd /workspace/crates/core/tests/fixtures/ssh && ./generate.sh'
# All keys are throw-away test keys; encrypted ones use the passphrase "wirevault-test".
#
# The FIDO fixtures ed25519_sk1 and ecdsa_sk1 (+ .pub) are NOT generated. They are copied from
# OpenSSH portable, regress/unittests/sshkey/testdata/ (BSD license, (c) the OpenSSH authors):
#   https://github.com/openssh/openssh-portable/tree/master/regress/unittests/sshkey/testdata
# They are fetched below only if missing, so the committed copies stay the reference.
set -eu
cd "$(dirname "$0")"
PASS=wirevault-test
umask 077

for f in ed25519_sk1 ed25519_sk1.pub ecdsa_sk1 ecdsa_sk1.pub; do
	[ -f "$f" ] || curl -sfL -o "$f" "https://raw.githubusercontent.com/openssh/openssh-portable/master/regress/unittests/sshkey/testdata/$f"
done

# Drop everything generated earlier (keep script, sk fixtures).
find . -type f ! -name generate.sh ! -name ed25519_sk1 ! -name ed25519_sk1.pub ! -name ecdsa_sk1 ! -name ecdsa_sk1.pub -delete

# --- OpenSSH private keys (unencrypted + encrypted) and public keys ---
gen() { # name type [bits]
	if [ $# -eq 3 ]; then B="-b $3"; else B=""; fi
	# shellcheck disable=SC2086
	ssh-keygen -q -t "$2" $B -N "" -C "wirevault-$1" -f "$1"
	cp "$1" "$1_enc"
	ssh-keygen -q -p -a 4 -P "" -N "$PASS" -C "wirevault-$1" -f "$1_enc" >/dev/null
	ssh-keygen -q -y -P "$PASS" -f "$1_enc" >/dev/null 2>&1 || true
}
gen openssh_ed25519 ed25519
gen openssh_rsa3072 rsa 3072
gen openssh_ecdsa256 ecdsa 256
gen openssh_ecdsa384 ecdsa 384
gen openssh_ecdsa521 ecdsa 521
gen openssh_dsa dsa
rm -f ./*_enc.pub

# --- PKCS#1 / PKCS#8 / SEC1 derived from the OpenSSH keys ---
cp openssh_rsa3072 pkcs1_rsa.pem
ssh-keygen -q -p -m PEM -N "" -P "" -f pkcs1_rsa.pem >/dev/null
for k in rsa:rsa3072 ec256:ecdsa256 ec384:ecdsa384 ec521:ecdsa521; do
	n=${k%%:*}; src=openssh_${k##*:}
	cp "$src" "tmp_$n.pem"
	ssh-keygen -q -p -m PEM -N "" -P "" -f "tmp_$n.pem" >/dev/null
	openssl pkcs8 -topk8 -nocrypt -in "tmp_$n.pem" -out "pkcs8_$n.pem"
	openssl pkcs8 -topk8 -v2 aes-256-cbc -passout "pass:$PASS" -in "tmp_$n.pem" -out "pkcs8_${n}_enc.pem"
	rm "tmp_$n.pem"
done
openssl genpkey -algorithm ed25519 -out pkcs8_ed25519.pem
openssl pkcs8 -topk8 -v2 aes-256-cbc -passout "pass:$PASS" -in pkcs8_ed25519.pem -out pkcs8_ed25519_enc.pem
# Negative fixtures (not in expected.json): unsupported curve, unsupported key type, unsupported PBES1.
openssl ecparam -genkey -name secp256k1 -noout | openssl pkcs8 -topk8 -nocrypt -out pkcs8_secp256k1.pem
openssl ecparam -genkey -name secp256k1 -noout -out sec1_secp256k1.pem
openssl genpkey -algorithm ed448 | openssl pkcs8 -topk8 -v2 aes-256-cbc -passout "pass:$PASS" -out pkcs8_ed448_enc.pem
openssl pkcs8 -topk8 -v1 PBE-SHA1-3DES -passout "pass:$PASS" -in pkcs8_ed25519.pem -out pkcs8_ed25519_pbes1.pem
# SEC1: the first one keeps the "EC PARAMETERS" block that openssl emits by default.
openssl ecparam -genkey -name prime256v1 -out sec1_ec256.pem
openssl ecparam -genkey -name secp384r1 -noout -out sec1_ec384.pem
openssl ecparam -genkey -name secp521r1 -noout -out sec1_ec521.pem

# --- Legacy encrypted PEM (DEK-Info), DSA PEM ---
openssl rsa -traditional -aes128 -passout "pass:$PASS" -in pkcs1_rsa.pem -out legacy_rsa_aes128.pem
openssl rsa -traditional -aes192 -passout "pass:$PASS" -in pkcs1_rsa.pem -out legacy_rsa_aes192.pem
openssl rsa -traditional -aes256 -passout "pass:$PASS" -in pkcs1_rsa.pem -out legacy_rsa_aes256.pem
openssl rsa -traditional -des3 -passout "pass:$PASS" -in pkcs1_rsa.pem -out legacy_rsa_des3.pem
openssl ec -aes128 -passout "pass:$PASS" -in sec1_ec256.pem -out legacy_ec256_aes128.pem 2>/dev/null
# OpenSSL 3 writes PKCS#8 for dsaparam -genkey; `openssl dsa` converts to the traditional "DSA PRIVATE KEY" form.
openssl dsaparam -genkey -out tmp_dsa.pem 1024
openssl dsa -in tmp_dsa.pem -out dsa.pem 2>/dev/null
openssl dsa -aes256 -passout "pass:$PASS" -in tmp_dsa.pem -out dsa_enc.pem 2>/dev/null
rm tmp_dsa.pem
# Negative fixture (not in expected.json): a cipher we do not support.
openssl rsa -traditional -camellia128 -passout "pass:$PASS" -in pkcs1_rsa.pem -out legacy_rsa_camellia.pem

# --- PuTTY PPK v2/v3 from the OpenSSH keys; encrypted ones use the same passphrase ---
printf '%s' "$PASS" > .pass
for v in 2 3; do
	for k in ed25519 rsa3072 ecdsa256 dsa; do
		puttygen "openssh_$k" -o "ppk${v}_$k.ppk" --ppk-param "version=$v" -C "wirevault-$k"
		puttygen "openssh_$k" -o "ppk${v}_${k}_enc.ppk" --ppk-param "version=$v" -C "wirevault-$k" --new-passphrase .pass
	done
done
rm .pass

# --- Public keys: RFC 4716 and SPKI ---
ssh-keygen -e -m RFC4716 -f openssh_ed25519.pub > rfc4716_ed25519.pub
ssh-keygen -e -m RFC4716 -f openssh_rsa3072.pub > rfc4716_rsa.pub
ssh-keygen -e -m RFC4716 -f openssh_ecdsa256.pub > rfc4716_ec256.pub
ssh-keygen -e -m PKCS8 -f openssh_rsa3072.pub > spki_rsa.pem
ssh-keygen -e -m PKCS8 -f openssh_ecdsa256.pub > spki_ec256.pem
openssl pkey -in pkcs8_ed25519.pem -pubout -out spki_ed25519.pem

# --- Certificate (ed25519 user key signed by a throw-away CA) ---
ssh-keygen -q -t ed25519 -N "" -C ca -f tmp_ca
ssh-keygen -q -s tmp_ca -I wirevault-test-cert -n tester -V +52w openssh_ed25519.pub
mv openssh_ed25519-cert.pub cert_ed25519-cert.pub
rm tmp_ca tmp_ca.pub

# --- Reference public keys used to compute the expected fingerprints ---
mkdir -p .ref
cp openssh_ed25519.pub .ref/ed25519.pub
cp openssh_rsa3072.pub .ref/rsa.pub
cp openssh_ecdsa256.pub .ref/ec256.pub
cp openssh_ecdsa384.pub .ref/ec384.pub
cp openssh_ecdsa521.pub .ref/ec521.pub
# ssh-keygen 9.2 cannot read ed25519 PKCS#8, so build the SSH wire blob (type + 32 byte key) by hand.
{ printf "ssh-ed25519 "; { printf '\000\000\000\013ssh-ed25519\000\000\000\040'; openssl pkey -in pkcs8_ed25519.pem -pubout -outform DER | tail -c 32; } | base64 -w0; echo; } > .ref/pkcs8_ed25519.pub
ssh-keygen -y -f dsa.pem > .ref/dsa.pub
for v in 2 3; do
	for k in ed25519 rsa3072 ecdsa256 dsa; do
		puttygen -O public-openssh "ppk${v}_$k.ppk" > ".ref/ppk${v}_$k.pub"
		puttygen -O public-openssh "ppk${v}_${k}_enc.ppk" > ".ref/ppk${v}_${k}_enc.pub"
	done
done
ssh-keygen -y -f sec1_ec256.pem > .ref/sec1_ec256.pub
ssh-keygen -y -f sec1_ec384.pem > .ref/sec1_ec384.pub
ssh-keygen -y -f sec1_ec521.pem > .ref/sec1_ec521.pub

# --- Variants: CRLF line endings and UTF-8 BOM ---
for f in $(ls | grep -v -e generate.sh -e expected.json); do
	sed 's/$/\r/' "$f" > "$f.crlf"
	{ printf '\357\273\277'; cat "$f"; } > "$f.bom"
done

# --- expected.json ---
OUT=expected.json
echo '[' > $OUT
FIRST=1
entry() { # file format kind ref [enc]
	file=$1; format=$2; kind=$3; ref=$4; enc=${5:-false}
	line=$(ssh-keygen -lf "$ref")
	bits=$(echo "$line" | awk '{print $1}')
	sha=$(echo "$line" | awk '{print $2}')
	md5=$(ssh-keygen -E md5 -lf "$ref" | awk '{print $2}')
	algo=$(awk '{print $1}' "$ref" | head -n1 | sed 's/-cert-v01@openssh.com$//')
	[ $FIRST -eq 1 ] || echo ',' >> $OUT
	FIRST=0
	printf '  {"file":"%s","format":"%s","kind":"%s","algorithm":"%s","bits":%s,"encrypted":%s,"fingerprintSha256":"%s","fingerprintMd5":"%s"}' \
		"$file" "$format" "$kind" "$algo" "$bits" "$enc" "$sha" "$md5" >> $OUT
}
variants() { # base format kind ref enc
	entry "$1" "$2" "$3" "$4" "$5"
	entry "$1.crlf" "$2" "$3" "$4" "$5"
	entry "$1.bom" "$2" "$3" "$4" "$5"
}
for k in ed25519 rsa3072 ecdsa256 ecdsa384 ecdsa521; do
	variants openssh_$k openSsh private openssh_$k.pub false
	variants openssh_${k}_enc openSsh private openssh_$k.pub true
	variants openssh_$k.pub openSshPublic public openssh_$k.pub false
done
variants pkcs1_rsa.pem pkcs1 private .ref/rsa.pub false
variants pkcs8_rsa.pem pkcs8 private .ref/rsa.pub false
variants pkcs8_rsa_enc.pem pkcs8 private .ref/rsa.pub true
variants pkcs8_ec256.pem pkcs8 private .ref/ec256.pub false
variants pkcs8_ec256_enc.pem pkcs8 private .ref/ec256.pub true
variants pkcs8_ec384.pem pkcs8 private .ref/ec384.pub false
variants pkcs8_ec384_enc.pem pkcs8 private .ref/ec384.pub true
variants pkcs8_ec521.pem pkcs8 private .ref/ec521.pub false
variants pkcs8_ec521_enc.pem pkcs8 private .ref/ec521.pub true
variants pkcs8_ed25519.pem pkcs8 private .ref/pkcs8_ed25519.pub false
variants pkcs8_ed25519_enc.pem pkcs8 private .ref/pkcs8_ed25519.pub true
variants sec1_ec256.pem sec1 private .ref/sec1_ec256.pub false
variants sec1_ec384.pem sec1 private .ref/sec1_ec384.pub false
variants sec1_ec521.pem sec1 private .ref/sec1_ec521.pub false
variants legacy_rsa_aes128.pem pkcs1 private .ref/rsa.pub true
variants legacy_rsa_aes192.pem pkcs1 private .ref/rsa.pub true
variants legacy_rsa_aes256.pem pkcs1 private .ref/rsa.pub true
variants legacy_rsa_des3.pem pkcs1 private .ref/rsa.pub true
variants legacy_ec256_aes128.pem sec1 private .ref/sec1_ec256.pub true
variants dsa.pem pemDsa private .ref/dsa.pub false
variants dsa_enc.pem pemDsa private .ref/dsa.pub true
variants openssh_dsa openSsh private openssh_dsa.pub false
variants openssh_dsa_enc openSsh private openssh_dsa.pub true
variants openssh_dsa.pub openSshPublic public openssh_dsa.pub false
for v in 2 3; do
	fmt=puttyV$v
	for k in ed25519 rsa3072 ecdsa256 dsa; do
		variants "ppk${v}_$k.ppk" $fmt private ".ref/ppk${v}_$k.pub" false
		variants "ppk${v}_${k}_enc.ppk" $fmt private ".ref/ppk${v}_${k}_enc.pub" true
	done
done
variants rfc4716_ed25519.pub rfc4716Public public .ref/ed25519.pub false
variants rfc4716_rsa.pub rfc4716Public public .ref/rsa.pub false
variants rfc4716_ec256.pub rfc4716Public public .ref/ec256.pub false
variants spki_rsa.pem spkiPublic public .ref/rsa.pub false
variants spki_ec256.pem spkiPublic public .ref/ec256.pub false
variants spki_ed25519.pem spkiPublic public .ref/pkcs8_ed25519.pub false
variants cert_ed25519-cert.pub openSshCertificate certificate cert_ed25519-cert.pub false
variants ed25519_sk1 openSsh private ed25519_sk1.pub false
variants ed25519_sk1.pub openSshPublic public ed25519_sk1.pub false
variants ecdsa_sk1 openSsh private ecdsa_sk1.pub false
variants ecdsa_sk1.pub openSshPublic public ecdsa_sk1.pub false
printf '\n]\n' >> $OUT
rm -rf .ref
