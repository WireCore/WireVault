#!/bin/sh
# Smoke test for the production image: scripts/smoke-image.sh <image>
set -eu

image="${1:?usage: smoke-image.sh <image>}"
base=http://localhost:18080
cid=$(docker run -d --rm -e HIBP_MODE=off \
	-e PUBLIC_URL=http://localhost:18080 \
	-e BETTER_AUTH_SECRET=smoke-test-secret-0123456789abcdef0123 \
	-e DATABASE_URL=mysql://wirevault:wirevault@localhost:3306/wirevault \
	-p 18080:80 "$image")
trap 'docker rm -f "$cid" >/dev/null 2>&1 || true' EXIT

fail() {
	echo "FAIL: $1" >&2
	docker logs "$cid" >&2 || true
	exit 1
}

i=0
until curl -fsS "$base/health" >/dev/null 2>&1; do
	i=$((i + 1))
	[ "$i" -lt 30 ] || fail "no /health within 30 s"
	sleep 1
done

[ "$(curl -fsS "$base/health")" = '{"status":"ok"}' ] || fail "/health body"
echo "ok /health"

index=$(curl -fsS "$base/")
case "$index" in *'<div id="app">'*) ;; *) fail "/ without <div id=\"app\">" ;; esac
echo "ok /"

# The wasm is referenced by the worker chunk, which the entry bundle references.
entry=$(echo "$index" | grep -o '/assets/index-[^"]*\.js' | head -n 1)
[ -n "$entry" ] || fail "no entry bundle in index.html"
worker=$(curl -fsS "$base$entry" | grep -o 'assets/crypto\.worker-[A-Za-z0-9_-]*\.js' | head -n 1)
[ -n "$worker" ] || fail "no worker chunk in entry bundle"
wasm=$(curl -fsS "$base/$worker" | grep -o 'assets/[A-Za-z0-9_-]*\.wasm' | head -n 1)
[ -n "$wasm" ] || fail "no wasm in worker chunk"
type=$(curl -sS -o /dev/null -w '%{content_type}' "$base/$wasm")
[ "$type" = application/wasm ] || fail "wasm content type is '$type'"
echo "ok /$wasm is application/wasm"

code=$(curl -sS -o /dev/null -w '%{http_code}' "$base/api/v1/breach/range/5BAA6")
[ "$code" = 503 ] || fail "breach range returned $code, expected 503"
echo "ok breach range 503"

user=$(docker exec "$cid" id -un)
[ "$user" = node ] || fail "runs as '$user', expected node"
echo "ok runs as node"
