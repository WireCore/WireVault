#!/bin/sh
# Smoke test for docker-compose.prod.yml: WIREVAULT_IMAGE=wirevault:smoke scripts/smoke-compose.sh
# Runs in a temporary copy of the deployment files under its own project name,
# so ./secrets and ./.env of the repository are never touched. The functions
# `up`, `backup`, `restore` and `update` hold the exact commands of
# docs/self-hosting.md.
set -eu

image="${WIREVAULT_IMAGE:?usage: WIREVAULT_IMAGE=<image> smoke-compose.sh}"
unset WIREVAULT_IMAGE # the shell would win over .env, which the update step edits
root=$(cd "$(dirname "$0")/.." && pwd)
project="wirevault-smoke-$$"
work=$(mktemp -d)
base=https://localhost:18443
next=wirevault:smoke-next
email=first@example.com
password=$(openssl rand -hex 16)

cleanup() {
	status=$?
	trap - EXIT INT TERM
	(cd "$work" && docker compose -p "$project" down -v >/dev/null 2>&1) || true
	docker rmi "$next" >/dev/null 2>&1 || true
	rm -rf "$work"
	exit "$status"
}
trap cleanup EXIT INT TERM

fail() {
	echo "FAIL: $1" >&2
	(cd "$work" && docker compose -p "$project" logs --tail 30 >&2) || true
	exit 1
}

# --- the documented commands (run in the directory with docker-compose.prod.yml;
# the mode, COMPOSE_FILE and COMPOSE_PROFILES, comes from .env) ---
dc() { docker compose -p "$project" "$@"; }
up() { dc up -d --wait; }
backup() {
	dc exec -T mariadb sh -c 'MYSQL_PWD="$(cat /run/secrets/db_root_password)" mariadb-dump --single-transaction --routines --triggers -uroot wirevault' >backup.sql
	tar -czf backup-config.tgz secrets .env
	dc exec -T wirevault tar -czf - -C /data/files . >backup-files.tgz
}
restore() {
	tar -xzf backup-config.tgz
	dc up -d --wait mariadb
	dc exec -T mariadb sh -c 'MYSQL_PWD="$(cat /run/secrets/db_root_password)" mariadb -uroot wirevault' <backup.sql
	dc up -d --wait wirevault
	dc exec -T wirevault tar -xzf - -C /data/files <backup-files.tgz
}
pull_images() { dc pull; }
update() { # after setting WIREVAULT_VERSION in .env
	pull_images
	dc up -d --wait
}
# ---

[ -f "$root/docker-compose.prod.yml" ] || fail "docker-compose.prod.yml missing"
mkdir "$work/secrets" "$work/deploy"
cp "$root/docker-compose.prod.yml" "$root/docker-compose.direct.yml" "$root/.env.example" "$work/"
cp -r "$root/deploy/caddy" "$work/deploy/"
cd "$work"

# Secrets: database_url carries the same password as db_password. Readable for
# the container users (mariadb, node), the directory stays private.
chmod 700 secrets
db_password=$(openssl rand -hex 16)
printf '%s' "$db_password" >secrets/db_password
openssl rand -hex 16 >secrets/db_root_password
printf 'mysql://wirevault:%s@mariadb:3306/wirevault' "$db_password" >secrets/database_url
openssl rand -hex 32 >secrets/auth_secret
chmod 644 secrets/*

# Test settings on top of .env.example (the last value wins). Loopback ports
# only; the rate limit is low enough for the forged-header check at the end.
cp .env.example .env
cat >>.env <<ENV
WIREVAULT_IMAGE=$image
PUBLIC_URL=$base
HIBP_MODE=off
RATE_LIMIT_MAX=60
ENV
# Mode 1, without Caddy.
cat >>.env <<ENV
COMPOSE_FILE=docker-compose.prod.yml:docker-compose.direct.yml
COMPOSE_PROFILES=
WIREVAULT_PORT=18080
ENV

up || fail "up --wait (direct)"
echo "ok up --wait without Caddy (only DATABASE_URL_FILE set, entrypoint migrated)"
env=$(dc exec -T wirevault env)
case "$env" in *DATABASE_URL=*) fail "plain DATABASE_URL in the container" ;; esac
case "$env" in *DATABASE_URL_FILE=*) ;; *) fail "DATABASE_URL_FILE not set" ;; esac
echo "ok container has DATABASE_URL_FILE and no DATABASE_URL"
[ "$(curl -fsS http://127.0.0.1:18080/health)" = '{"status":"ok"}' ] || fail "/health on 127.0.0.1:18080"
echo "ok WireVault answers on 127.0.0.1:18080"
published=$(docker port "$(dc ps -q mariadb)")
[ -z "$published" ] || fail "mariadb publishes ports: $published"
echo "ok mariadb publishes no port"
printf '%s\n' "$env" | grep -qx 'TRUST_PROXY=' || fail "TRUST_PROXY is not empty without Caddy"
echo "ok TRUST_PROXY empty without Caddy"

# Mode 2, with Caddy (the database volume stays).
dc down || fail "down"
sed -i '/^COMPOSE_FILE=/d; /^COMPOSE_PROFILES=/d; /^WIREVAULT_PORT=/d' .env
# The default (acme) Caddyfile must parse; no network needed. CADDY_TLS is unset here.
WIREVAULT_DOMAIN=vault.example.com dc -f docker-compose.prod.yml --profile caddy run --rm --no-deps caddy caddy adapt --config /etc/caddy/Caddyfile >/dev/null ||
	fail "Caddyfile does not parse with the default CADDY_TLS"
echo "ok Caddyfile parses with the default CADDY_TLS"
cat >>.env <<ENV
COMPOSE_FILE=docker-compose.prod.yml
COMPOSE_PROFILES=caddy
WIREVAULT_DOMAIN=localhost
CADDY_TLS=internal
CADDY_BIND=127.0.0.1
CADDY_HTTP_PORT=18088
CADDY_HTTPS_PORT=18443
ENV
up || fail "up --wait (caddy)"
echo "ok up --wait with Caddy"
[ -z "$(docker port "$(dc ps -q wirevault)")" ] || fail "wirevault publishes a port with Caddy"
echo "ok wirevault publishes no port with Caddy"

[ "$(curl -fsSk "$base/health")" = '{"status":"ok"}' ] || fail "/health via caddy"
echo "ok /health via https"
headers=$(curl -fsSk -D - -o /dev/null "$base/")
case "$headers" in *[Cc]ontent-[Ss]ecurity-[Pp]olicy:*"default-src 'self'"*) ;; *) fail "no server CSP on /: $headers" ;; esac
curl -fsSk "$base/" | grep -q '<div id="app">' || fail "/ without <div id=\"app\">"
echo "ok setup page is HTML with the server's CSP"
registration() { curl -fsSk "$base/api/v1/instance" | grep -o '"registration":"[a-z]*"'; }
[ "$(registration)" = '"registration":"setup"' ] || fail "registration is not setup"
echo "ok registration setup"

code=$(curl -sk -o signup.json -w '%{http_code}' -H "Origin: $base" -H 'Content-Type: application/json' \
	-d "{\"email\":\"$email\",\"password\":\"$password\",\"name\":\"First\"}" "$base/api/auth/sign-up/email")
[ "$code" = 200 ] || fail "sign-up returned $code: $(cat signup.json)"
[ "$(registration)" = '"registration":"invite"' ] || fail "registration is not invite after the first account"
echo "ok first account via API, registration invite"

signin() {
	curl -sk -c jar -H "Origin: $base" -H 'Content-Type: application/json' \
		-d "{\"email\":\"$email\",\"password\":\"$password\"}" -o /dev/null -w '%{http_code}' "$base/api/auth/sign-in/email"
}
admin() { curl -sk -b jar "$base/api/v1/admin/users" | grep -o "\"email\":\"$email\"[^}]*\"instanceRole\":\"[a-z]*\"" ; }
[ "$(signin)" = 200 ] || fail "sign-in before backup"
case "$(admin)" in *'"instanceRole":"admin"'*) ;; *) fail "first account is not admin before backup" ;; esac
echo "ok sign-in works, first account is admin"

backup || fail "backup"
[ -s backup.sql ] && grep -q 'CREATE TABLE' backup.sql || fail "backup.sql empty or without tables"
tar -tzf backup-config.tgz | grep -q '^secrets/auth_secret$' || fail "backup-config.tgz without secrets"
tar -tzf backup-files.tgz >/dev/null || fail "backup-files.tgz unreadable"
echo "ok backup ($(wc -c <backup.sql) bytes dump, secrets, .env and files archived)"
dc down -v || fail "down -v"
[ -z "$(docker volume ls -q --filter "label=com.docker.compose.project=$project")" ] || fail "volumes remain after down -v"
rm -rf secrets .env # a new machine: only the backup files are left
restore || fail "restore"
[ -f .env ] && [ -f secrets/auth_secret ] || fail "config not restored"
up || fail "up after restore"
[ "$(signin)" = 200 ] || fail "sign-in after restore"
case "$(admin)" in *'"instanceRole":"admin"'*) ;; *) fail "account is not admin after restore" ;; esac
echo "ok restore from dump + config archive: sign-in works, account is admin"

# Update with a real migration: the next image is the current one plus an
# empty migration (test build context only, the repository stays untouched).
docker build -q -t "$next" - >/dev/null <<DOCKERFILE || fail "building $next"
FROM $image
USER root
RUN mkdir -p apps/server/prisma/migrations/99990101000000_smoke_noop \
 && echo 'SELECT 1;' > apps/server/prisma/migrations/99990101000000_smoke_noop/migration.sql
USER node
DOCKERFILE
sed -i "s|^WIREVAULT_IMAGE=.*|WIREVAULT_IMAGE=$next|" .env
# The local-only test image cannot be pulled, and pulling mariadb and caddy
# here would move the shared tags (mariadb:11.4) that other containers on the
# machine run: the update step pulls nothing and starts what is there.
pull_images() { :; }
update || fail "update"
dc logs wirevault 2>&1 | grep -q '99990101000000_smoke_noop' || fail "test migration did not run"
rows=$(dc exec -T mariadb sh -c 'MYSQL_PWD="$(cat /run/secrets/db_root_password)" mariadb -uroot wirevault -N -e "select count(*) from _prisma_migrations where migration_name like \"99990101%\" and finished_at is not null"')
[ "$rows" = 1 ] || fail "test migration not recorded (count=$rows)"
[ "$(signin)" = 200 ] || fail "sign-in after update"
echo "ok update: new migration ran at start, data kept"

# Last, because it uses up the rate limit: a client cannot choose its own
# address for the limit with X-Forwarded-For. If Caddy passed the forged values
# on and the server trusted them, every request would get its own bucket.
limited=0
i=0
while [ "$i" -lt 100 ]; do
	i=$((i + 1))
	code=$(curl -sk -o /dev/null -w '%{http_code}' -H "X-Forwarded-For: 10.9.$i.1" "$base/api/v1/instance")
	[ "$code" != 429 ] || limited=$((limited + 1))
done
[ "$limited" -gt 0 ] || fail "forged X-Forwarded-For got around the rate limit"
echo "ok forged X-Forwarded-For does not change the rate-limit address ($limited of 100 limited)"
