#!/bin/sh
# Smoke test for the production image: scripts/smoke-image.sh <image>
# Starts its own network with MariaDB, migrates, starts the server and checks it.
set -eu

image="${1:?usage: smoke-image.sh <image>}"
base=http://localhost:18080
suffix=$$
net="wirevault-smoke-$suffix"
db="wirevault-smoke-db-$suffix"
app="wirevault-smoke-app-$suffix"
url="mysql://wirevault:wirevault@$db:3306/wirevault"
secret=smoke-test-secret-0123456789abcdef0123

cleanup() {
	docker rm -f "$app" "$db" >/dev/null 2>&1 || true
	docker network rm "$net" >/dev/null 2>&1 || true
}
trap cleanup EXIT

fail() {
	echo "FAIL: $1" >&2
	docker logs "$app" >&2 || true
	exit 1
}

docker network create "$net" >/dev/null
docker run -d --name "$db" --network "$net" \
	-e MYSQL_ROOT_PASSWORD=smoke -e MYSQL_DATABASE=wirevault \
	-e MYSQL_USER=wirevault -e MYSQL_PASSWORD=wirevault \
	mariadb:11.4 >/dev/null

i=0
until docker exec "$db" healthcheck.sh --connect --innodb_initialized >/dev/null 2>&1; do
	i=$((i + 1))
	[ "$i" -lt 60 ] || fail "database not ready within 60 s"
	sleep 1
done
echo "ok database"

docker run --rm --network "$net" -e DATABASE_URL="$url" -w /app/apps/server \
	"$image" npx prisma migrate deploy >/dev/null 2>&1 ||
	fail "prisma migrate deploy"
echo "ok migrate deploy"

docker run -d --name "$app" --network "$net" -p 18080:80 \
	-e HIBP_MODE=off \
	-e PUBLIC_URL="$base" \
	-e BETTER_AUTH_SECRET="$secret" \
	-e DATABASE_URL="$url" \
	"$image" >/dev/null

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

# An empty database: the instance waits for its first account.
[ "$(curl -fsS "$base/api/v1/instance" | grep -o '"registration":"[a-z]*"')" = '"registration":"setup"' ] ||
	fail "/api/v1/instance does not report registration setup"
echo "ok instance registration setup"

code=$(curl -sS -o /dev/null -w '%{http_code}' "$base/api/v1/breach/range/5BAA6")
[ "$code" = 401 ] || fail "breach range without session returned $code, expected 401"
echo "ok breach range without session 401"

user=$(docker exec "$app" id -un)
[ "$user" = node ] || fail "runs as '$user', expected node"
echo "ok runs as node"

# The emergency script ships in the image (WORKDIR /app): unknown email, exit 1, one line.
status=0
out=$(docker exec "$app" node apps/server/dist/scripts/reset-2fa.js nobody@example.invalid 2>&1) || status=$?
[ "$status" = 1 ] || fail "reset-2fa exited with $status, expected 1"
[ "$(printf '%s\n' "$out" | wc -l)" = 1 ] || fail "reset-2fa printed more than one line: $out"
echo "ok reset-2fa unknown email exits 1"
