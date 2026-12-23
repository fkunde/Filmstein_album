#!/bin/bash
# Synthetic database and private Unix socket only.
set -euo pipefail
: "${PG_BIN:?Set PostgreSQL 17 binary directory}"
D=$(mktemp -d "${TMPDIR:-/tmp}/snapflare-scratch-pg.XXXXXX"); chmod 700 "$D"
"$PG_BIN/initdb" -D "$D/db" -A trust --no-locale >"$D/init.log"
mkdir "$D/sock"; chmod 700 "$D/sock"
"$PG_BIN/pg_ctl" -D "$D/db" -l "$D/log" -o "-c listen_addresses='' -c unix_socket_directories=$D/sock -p 45994" start >/dev/null
trap '"$PG_BIN/pg_ctl" -D "$D/db" -m fast stop >/dev/null' EXIT
export PGHOST="$D/sock" PGPORT=45994 PGDATABASE=postgres
P=("$PG_BIN/psql" -XAt -v ON_ERROR_STOP=1)
"${P[@]}" -c 'CREATE ROLE snapflare_restore_owner NOLOGIN NOSUPERUSER NOBYPASSRLS;' >/dev/null
"${P[@]}" -f supabase/migrations/20261223050000_media_scratch_budget.sql >/dev/null
"${P[@]}" -c "BEGIN; SET ROLE snapflare_media_worker; SELECT snapflare_media_scratch.reserve('00000000-0000-4000-8000-000000000001','00000000-0000-4000-8000-000000000002',1,'test-pid-ns','job-aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',419430400,52428800); SELECT pg_sleep(1); COMMIT;" >"$D/first.log" 2>&1 & first=$!
sleep 0.2
second=$("${P[@]}" -c "SET ROLE snapflare_media_worker; SELECT snapflare_media_scratch.reserve('00000000-0000-4000-8000-000000000003','00000000-0000-4000-8000-000000000004',2,'test-pid-ns','job-bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb',419430400,52428800);" | tail -1)
wait "$first"
[ "$second" = f ] || { echo 'FAIL concurrent soft limit'; exit 1; }
[ "$("${P[@]}" -c "SET ROLE snapflare_media_worker; SELECT snapflare_media_scratch.release('00000000-0000-4000-8000-000000000001','00000000-0000-4000-8000-000000000099');" | tail -1)" = f ] || { echo 'FAIL incorrect owner token'; exit 1; }
if "${P[@]}" -c 'SET ROLE snapflare_media_worker; SELECT * FROM snapflare_media_scratch.reservations;' >"$D/denied.log" 2>&1; then echo 'FAIL table directly exposed'; exit 1; fi
"${P[@]}" -f supabase/rollback/20261223050000_media_scratch_budget.sql >"$D/nonempty.log" 2>&1 && { echo 'FAIL rollback with live reservation'; exit 1; }
[ "$("${P[@]}" -c "SET ROLE snapflare_media_worker; SELECT snapflare_media_scratch.release('00000000-0000-4000-8000-000000000001','00000000-0000-4000-8000-000000000002');" | tail -1)" = t ] || { echo 'FAIL release'; exit 1; }
[ "$("${P[@]}" -c "SET ROLE snapflare_media_worker; SELECT snapflare_media_scratch.reserve('00000000-0000-4000-8000-000000000007','00000000-0000-4000-8000-000000000008',4,'test-pid-ns','job-dddddddddddddddddddddddddddddddd',838860800,0);" | tail -1)" = t ] || { echo 'FAIL exclusive large reservation'; exit 1; }
[ "$("${P[@]}" -c "SET ROLE snapflare_media_worker; SELECT snapflare_media_scratch.reserve('00000000-0000-4000-8000-000000000009','00000000-0000-4000-8000-000000000010',5,'test-pid-ns','job-eeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee',1,0);" | tail -1)" = f ] || { echo 'FAIL large job not exclusive'; exit 1; }
[ "$("${P[@]}" -c "SET ROLE snapflare_media_worker; SELECT snapflare_media_scratch.release('00000000-0000-4000-8000-000000000007','00000000-0000-4000-8000-000000000008');" | tail -1)" = t ] || { echo 'FAIL large release'; exit 1; }
[ "$("${P[@]}" -c "SET ROLE snapflare_media_worker; SELECT snapflare_media_scratch.reserve('00000000-0000-4000-8000-000000000005','00000000-0000-4000-8000-000000000006',3,'test-pid-ns','job-cccccccccccccccccccccccccccccccc',900000000,200000000);" | tail -1)" = f ] || { echo 'FAIL hard limit'; exit 1; }
"${P[@]}" -f supabase/rollback/20261223050000_media_scratch_budget.sql >/dev/null
printf 'PASS PG17: concurrent soft limit, hard limit, owner token, role isolation and guarded rollback\n'
