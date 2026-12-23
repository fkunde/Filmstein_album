#!/bin/bash
# Trusted PG17 schema-only custom export, -Z0. No connections to an existing DB.
set -euo pipefail
umask 077
cd "$(dirname "$0")/../.."
: "${PG_BIN:?use PG17 tool directory}" "${1:?pass absolute path to private trusted schema-only archive}"
[[ "$(id -u)" != 0 && "$1" == /* && -f "$1" ]]
"$PG_BIN/postgres" --version | grep -q ' 17\.'
unset PGHOSTADDR PGOPTIONS PGSERVICE PGPASSWORD PGDATA PGUSER
D=$(mktemp -d /tmp/sf-direct.XXXXXX); D=$(cd "$D" && pwd -P)
export PGHOST="$D/sock" PGPORT=45991 PGDATABASE=snapflare_final
mkdir "$PGHOST"
cp "$1" "$D/schema"
"$PG_BIN/pg_restore" -l "$D/schema" > "$D/toc"
if grep -Eq ' TABLE DATA | SEQUENCE SET | BLOB | FOREIGN SERVER | USER MAPPING | MATERIALIZED VIEW DATA ' "$D/toc"; then echo 'Expected schema only' >&2;exit 1;fi
[[ "$(grep -c ' TABLE public ' "$D/toc")" = 28 ]]
"$PG_BIN/initdb" -U postgres -D "$D/db" -A trust --no-locale -E UTF8 > "$D/init.log"
"$PG_BIN/pg_ctl" -D "$D/db" -l "$D/log" -o "-c listen_addresses='' -c unix_socket_directories=$PGHOST -p $PGPORT -c max_connections=10 -c superuser_reserved_connections=1 -c shared_buffers=32MB -c maintenance_work_mem=16MB -c work_mem=1MB -c jit=off" start >/dev/null
trap '"$PG_BIN/pg_ctl" -D "$D/db" -m fast stop >/dev/null' EXIT
export PGUSER=postgres
P=("$PG_BIN/psql" -Xq -v ON_ERROR_STOP=1)
"${P[@]}" -d postgres -f scripts/test/schema-only-roles.sql
"$PG_BIN/pg_restore" --exit-on-error --single-transaction -d "$PGDATABASE" "$D/schema" > "$D/restore.log" 2>&1
catalog(){ "${P[@]}" -At -f scripts/test/schema-only-catalog.sql | LC_ALL=C sort; }
catalog > "$D/base"
apply(){
 for f in supabase/migrations/20261223*.sql; do "${P[@]}" -f "$f"; done
}
apply
catalog > "$D/applied"
for f in $(ls -r supabase/rollback/20261223*.sql); do "${P[@]}" -f "$f"; done
catalog > "$D/back"
cmp "$D/base" "$D/back"
apply
catalog > "$D/again"
cmp "$D/applied" "$D/again"
echo "PASS 01-11 / 11-01 / 01-11 public catalog, owners, ACL, constraints, RLS"
"${P[@]}" -c "INSERT INTO snapflare_watermark.settings(bucket) VALUES ('fixture-bucket');"
node scripts/build-media-worker.mjs
env -i USER=postgres PGUSER=postgres PATH="$PATH" PGHOST="$PGHOST" PGPORT="$PGPORT" PGDATABASE=snapflare_final SNAPFLARE_MEDIA_WORKER=enabled SNAPFLARE_DATABASE_MODE=postgres SNAPFLARE_MEDIA_DB_SOCKET_DIR="$PGHOST" SNAPFLARE_MEDIA_DB_PORT="$PGPORT" SNAPFLARE_MEDIA_DB_NAME=snapflare_final SNAPFLARE_MEDIA_SCRATCH_ROOT="$D/scratch" R2_BUCKET_NAME=fixture-bucket R2_ACCOUNT_ID=fake R2_ACCESS_KEY_ID=fake R2_SECRET_ACCESS_KEY=fake node scripts/test/direct-worker-fixture.cjs
env -i USER=postgres PGUSER=postgres PATH="$PATH" PGHOST="$PGHOST" PGPORT="$PGPORT" PGDATABASE=snapflare_final SNAPFLARE_MEDIA_WORKER=enabled SNAPFLARE_DATABASE_MODE=postgres SNAPFLARE_MEDIA_DB_SOCKET_DIR="$PGHOST" SNAPFLARE_MEDIA_DB_PORT="$PGPORT" SNAPFLARE_MEDIA_DB_NAME=snapflare_final SNAPFLARE_MEDIA_SCRATCH_ROOT="$D/scratch" R2_BUCKET_NAME=fixture-bucket R2_ACCOUNT_ID=fake R2_ACCESS_KEY_ID=fake R2_SECRET_ACCESS_KEY=fake SNAPFLARE_PHOTO_JOBS_DIR="$D/ai" SNAPFLARE_WORKER_KEY=fixture-key node scripts/test/ai-worker-fixture.cjs

if "${P[@]}" -f supabase/rollback/20261223110000_media_gc.sql >"$D/gc-rollback.log" 2>&1; then echo 'FAIL unsafe GC rollback'; exit 1; fi
grep -q 'durable fences' "$D/gc-rollback.log"
if "${P[@]}" -f supabase/rollback/20261223080000_direct_media_worker.sql >"$D/rollback.log" 2>&1; then echo 'FAIL unsafe rollback'; exit 1; fi
grep -q 'reconcile and archive' "$D/rollback.log"
