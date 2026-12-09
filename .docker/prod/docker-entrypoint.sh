#!/bin/sh
# Image entrypoint: migrate the database, then start the server. Any other
# command (e.g. `node apps/server/dist/scripts/reset-2fa.js <email>`) runs as is.
# DATABASE_URL_FILE needs no handling here: prisma.config.ts reads it itself.
set -eu

cd /app

case "${1:-}" in
'' | -*) ;;
*) exec "$@" ;;
esac

if [ "${MIGRATE_ON_START:-true}" != false ]; then
	# Prisma's output goes to stderr (no secrets in it); the config is only
	# found from the server's directory.
	(cd apps/server && npx prisma migrate deploy) >&2 || {
		echo "wirevault: migration failed, not starting the server" >&2
		exit 1
	}
fi

exec node apps/server/dist/server.js "$@"
