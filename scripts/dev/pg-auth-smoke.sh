#!/bin/bash
# Synthetic data only. Requires local PG17/PostgREST 16.8, Node 24, npm ci.
set -euo pipefail
cd "$(dirname "$0")/../.."
: "${PG_BIN:?Set PG_BIN to PostgreSQL 17 bin directory}" "${POSTGREST_BIN:?Set POSTGREST_BIN to PostgREST 16.8 binary}"
[ "$(id -u)" != 0 ] || { echo 'Do not run as root'; exit 1; }
"$PG_BIN/postgres" --version | grep -q ' 17\.' || { echo 'PostgreSQL 17 required'; exit 1; }
"$POSTGREST_BIN" --version | grep -q '16.8' || { echo 'PostgREST 16.8 required'; exit 1; }
T=$(mktemp -d /tmp/sfpg.XXXXXX); chmod 700 "$T"; APP=; BRIDGE=
cleanup(){ if [ -n "$APP" ]; then kill "$APP" 2>/dev/null || true; wait "$APP" 2>/dev/null || true; fi; if [ -n "$BRIDGE" ]; then kill "$BRIDGE" 2>/dev/null || true; wait "$BRIDGE" 2>/dev/null || true; fi; "$PG_BIN/pg_ctl" -D "$T/pg" -m fast -w stop >/dev/null 2>&1 || true; echo "Synthetic-only files retained at $T"; }
trap cleanup EXIT
# Trust is limited to this synthetic cluster's private 0700 socket; TCP disabled.
"$PG_BIN/initdb" -D "$T/pg" --auth-local=trust --auth-host=scram-sha-256 --no-locale > "$T/init.log" 2>&1
"$PG_BIN/pg_ctl" -D "$T/pg" -l "$T/pg.log" -o "-c listen_addresses='' -c unix_socket_directories='$T' -p 49663" -w start >/dev/null
export PGHOST="$T" PGPORT=49663 PGUSER="$(id -un)" PGDATABASE=postgres
"$PG_BIN/createdb" snapflare_smoke
PGDATABASE=snapflare_smoke "$PG_BIN/psql" -X -v ON_ERROR_STOP=1 -f scripts/dev/pg-auth-fixture.sql > "$T/fixture.log" 2>&1
printf "%s\n" fictional-synthetic-only-at-least-32-bytes > "$T/jwt.secret"
chmod 600 "$T/jwt.secret"
cat > "$T/postgrest.conf" <<CONFIG
db-uri = "postgresql:///snapflare_smoke?host=$T&port=49663&user=snapflare_bridge_login"
db-schemas = "public"
db-pool = 3
jwt-secret = "@$T/jwt.secret"
server-unix-socket = "$T/pgrst.sock"
server-unix-socket-mode = "600"
openapi-mode = "disabled"
CONFIG
"$POSTGREST_BIN" "$T/postgrest.conf" > "$T/postgrest.log" 2>&1 & BRIDGE=$!
for i in {1..40}; do [ -S "$T/pgrst.sock" ] && break; kill -0 "$BRIDGE" 2>/dev/null || break; sleep .25; done
[ -S "$T/pgrst.sock" ] || { echo 'Bridge failed to start'; exit 1; }
if [ "${SNAPFLARE_SMOKE_PRODUCTION:-0}" = 1 ]; then
  [ -f .next/standalone/server.js ] || { echo 'Build standalone first'; exit 1; }
  NODE_MODE=production; LAUNCH=(node scripts/serve-release.cjs --hostname 127.0.0.1 --port 49664)
else
  NODE_MODE=development; LAUNCH=(node node_modules/next/dist/bin/next dev --hostname 127.0.0.1 --port 49664)
fi
env -i PATH="$PATH" HOME="$T" NODE_ENV="$NODE_MODE" NEXT_TELEMETRY_DISABLED=1 ADMIN_SESSION_SECRET=fictional-local-only SNAPFLARE_DATABASE_MODE=postgres SNAPFLARE_POSTGREST_SOCKET="$T/pgrst.sock" SNAPFLARE_POSTGREST_JWT_SECRET=fictional-synthetic-only-at-least-32-bytes SNAPFLARE_BLINK_DB_SOCKET_DIR="$T" SNAPFLARE_BLINK_DB_NAME=snapflare_smoke SNAPFLARE_BLINK_DB_PORT=49663 SNAPFLARE_ACTION_DB_SOCKET_DIR="$T" SNAPFLARE_ACTION_DB_NAME=snapflare_smoke SNAPFLARE_ACTION_DB_PORT=49663 "${LAUNCH[@]}" > "$T/next.log" 2>&1 & APP=$!
node scripts/dev/pg-auth-smoke.mjs
