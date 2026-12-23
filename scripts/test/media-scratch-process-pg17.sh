#!/bin/bash
# Multi-process test using a brand-new synthetic database and private Unix socket.
set -euo pipefail
: "${PG_BIN:?Set PostgreSQL 17 binary directory}"
D=$(mktemp -d /tmp/sfsp.XXXXXX); D=$(cd "$D" && pwd -P); chmod 700 "$D"
"$PG_BIN/initdb" -D "$D/db" -A trust --no-locale >"$D/init.log"
mkdir "$D/sock"; chmod 700 "$D/sock"
"$PG_BIN/pg_ctl" -D "$D/db" -l "$D/log" -o "-c listen_addresses='' -c unix_socket_directories=$D/sock -p 45995" start >/dev/null
child=''
cleanup(){ if [ -n "$child" ] && kill -0 "$child" 2>/dev/null; then kill -KILL "$child" 2>/dev/null || true; wait "$child" 2>/dev/null || true; fi; "$PG_BIN/pg_ctl" -D "$D/db" -m fast stop >/dev/null; }
trap cleanup EXIT
export PGHOST="$D/sock" PGPORT=45995 PGDATABASE=postgres PSQL="$PG_BIN/psql" SCRATCH_ROOT="$D/scratch"
"$PSQL" -X -v ON_ERROR_STOP=1 -c 'CREATE ROLE snapflare_restore_owner NOLOGIN NOSUPERUSER NOBYPASSRLS;' >/dev/null
"$PSQL" -X -v ON_ERROR_STOP=1 -f supabase/migrations/20261223050000_media_scratch_budget.sql >/dev/null
node --experimental-strip-types --disable-warning=MODULE_TYPELESS_PACKAGE_JSON scripts/test/media-scratch-child.mjs hold >"$D/child.log" 2>&1 & child=$!
for _ in $(seq 1 60); do grep -q READY "$D/child.log" && break; kill -0 "$child" 2>/dev/null || { cat "$D/child.log"; exit 1; }; sleep 0.1; done
grep -q READY "$D/child.log" || { echo 'FAIL worker did not reserve'; exit 1; }
node --experimental-strip-types --disable-warning=MODULE_TYPELESS_PACKAGE_JSON scripts/test/media-scratch-child.mjs reject | grep -q CAPACITY
kill -KILL "$child"; wait "$child" 2>/dev/null || true; child=''
node --experimental-strip-types --disable-warning=MODULE_TYPELESS_PACKAGE_JSON scripts/test/media-scratch-child.mjs recover | grep -q 'RECOVERED 1'
[ "$("$PSQL" -XAt -c 'select count(*) from snapflare_media_scratch.reservations')" = 0 ]
[ "$(find "$SCRATCH_ROOT" -mindepth 1 -maxdepth 1 | wc -l | tr -d ' ')" = 1 ]
echo 'PASS: cross-process quota refusal and killed-owner workspace recovery (PG17 synthetic)'
