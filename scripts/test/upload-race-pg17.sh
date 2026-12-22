#!/bin/bash
# Synthetic database only; never use an existing cluster or network socket.
set -euo pipefail
: "${PG_BIN:?Set PG_BIN to PostgreSQL 17 binaries}"
D=$(mktemp -d "${TMPDIR:-/tmp}/snapflare-upload-race.XXXXXX"); chmod 700 "$D"
"$PG_BIN/initdb" -D "$D/db" -A trust --no-locale >"$D/init.log"
mkdir "$D/sock"; chmod 700 "$D/sock"
"$PG_BIN/pg_ctl" -D "$D/db" -l "$D/log" -o "-c listen_addresses='' -c unix_socket_directories=$D/sock -p 45993" start >/dev/null
trap '"$PG_BIN/pg_ctl" -D "$D/db" -m fast stop >/dev/null' EXIT
export PGHOST="$D/sock" PGPORT=45993 PGDATABASE=postgres
PSQL=("$PG_BIN/psql" -X -v ON_ERROR_STOP=1)
"${PSQL[@]}" -c "CREATE TABLE public.upload_sessions(project_id uuid,checksum_sha256 text,matched_photo_id text,status text); CREATE TABLE public.photo_files(checksum_sha256 text,photo_id text,original_file_name text,processing_meta jsonb,branch_type text);" >/dev/null
"${PSQL[@]}" -f supabase/migrations/20261223010000_upload_active_race_guards.sql >/dev/null
"${PSQL[@]}" -c "BEGIN; INSERT INTO upload_sessions VALUES ('00000000-0000-0000-0000-000000000001','abc','p1','initiated'); SELECT pg_sleep(1); COMMIT;" >"$D/first.log" 2>&1 & first=$!
sleep 0.2
if "${PSQL[@]}" -c "INSERT INTO upload_sessions VALUES ('00000000-0000-0000-0000-000000000001','abc','p2','processing');" >"$D/second.log" 2>&1; then echo 'FAIL: concurrent duplicate accepted'; wait "$first"; exit 1; fi
wait "$first"
grep -q upload_sessions_active_project_checksum_uq "$D/second.log"
if "${PSQL[@]}" -c "INSERT INTO upload_sessions VALUES ('00000000-0000-0000-0000-000000000001','def','p1','uploaded');" >"$D/target.log" 2>&1; then echo 'FAIL: matching photo accepted'; exit 1; fi
grep -q upload_sessions_active_project_match_uq "$D/target.log"
"${PSQL[@]}" -c "INSERT INTO upload_sessions VALUES ('00000000-0000-0000-0000-000000000001','abc','p1','completed');" >/dev/null
echo 'PASS: concurrent checksum conflict and target conflict rejected, completed history retained (PG17 synthetic)'
