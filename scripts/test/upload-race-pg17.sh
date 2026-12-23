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
"${PSQL[@]}" -c "CREATE TABLE public.photos(global_photo_id text primary key, project_id uuid); CREATE TABLE public.upload_sessions(id uuid DEFAULT gen_random_uuid(),project_id uuid,checksum_sha256 text,matched_photo_id text,status text); CREATE TABLE public.photo_files(checksum_sha256 text,photo_id text,original_file_name text,processing_meta jsonb,branch_type text);" >/dev/null
"${PSQL[@]}" -f supabase/migrations/20261223010000_upload_active_race_guards.sql >/dev/null
"${PSQL[@]}" -f supabase/migrations/20261223020000_upload_atomic_claim.sql >/dev/null
"${PSQL[@]}" -c "BEGIN; INSERT INTO upload_sessions(project_id,checksum_sha256,matched_photo_id,status) VALUES ('00000000-0000-0000-0000-000000000001','abc','p1','initiated'); SELECT pg_sleep(1); COMMIT;" >"$D/first.log" 2>&1 & first=$!
sleep 0.2
if "${PSQL[@]}" -c "INSERT INTO upload_sessions(project_id,checksum_sha256,matched_photo_id,status) VALUES ('00000000-0000-0000-0000-000000000001','abc','p2','processing');" >"$D/second.log" 2>&1; then echo 'FAIL: concurrent duplicate accepted'; wait "$first"; exit 1; fi
wait "$first"
grep -Eq 'upload_sessions_active_project_checksum_uq|active upload already exists' "$D/second.log"
if "${PSQL[@]}" -c "INSERT INTO upload_sessions(project_id,checksum_sha256,matched_photo_id,status) VALUES ('00000000-0000-0000-0000-000000000001','def','p1','uploaded');" >"$D/target.log" 2>&1; then echo 'FAIL: matching photo accepted'; exit 1; fi
grep -q upload_sessions_active_project_match_uq "$D/target.log"
"${PSQL[@]}" -c "INSERT INTO upload_sessions(project_id,checksum_sha256,matched_photo_id,status) VALUES ('00000000-0000-0000-0000-000000000001','abc','p1','completed');" >/dev/null
"${PSQL[@]}" -c "UPDATE upload_sessions SET status='completed'; INSERT INTO photos VALUES ('p1','00000000-0000-0000-0000-000000000001'); INSERT INTO photo_files(checksum_sha256,photo_id,processing_meta) VALUES ('abc','p1','{}');" >/dev/null
if "${PSQL[@]}" -c "INSERT INTO upload_sessions(project_id,checksum_sha256,matched_photo_id,status) VALUES ('00000000-0000-0000-0000-000000000001','abc','p3','initiated');" >"$D/canonical.log" 2>&1; then echo 'FAIL canonical file'; exit 1; fi
grep -q 'checksum already exists' "$D/canonical.log"
"${PSQL[@]}" -c "UPDATE photo_files SET processing_meta='{\"bin_id\":\"discarded\"}'; INSERT INTO upload_sessions(project_id,checksum_sha256,matched_photo_id,status) VALUES ('00000000-0000-0000-0000-000000000001','abc','p3','initiated');" >/dev/null
# Simulate a canonical insert and status transition not yet committed. The
# incoming claim must still see the prior active session and fail closed.
"${PSQL[@]}" -c "INSERT INTO upload_sessions(project_id,checksum_sha256,matched_photo_id,status) VALUES ('00000000-0000-0000-0000-000000000001','race','p4','processing');" >/dev/null
"${PSQL[@]}" -c "BEGIN; INSERT INTO photos VALUES ('p4','00000000-0000-0000-0000-000000000001'); INSERT INTO photo_files(checksum_sha256,photo_id,processing_meta) VALUES ('race','p4','{}'); UPDATE upload_sessions SET status='completed' WHERE checksum_sha256='race'; SELECT pg_sleep(1); COMMIT;" >"$D/completing.log" 2>&1 & finishing=$!
sleep 0.2
if "${PSQL[@]}" -c "INSERT INTO upload_sessions(project_id,checksum_sha256,matched_photo_id,status) VALUES ('00000000-0000-0000-0000-000000000001','race','p5','initiated');" >"$D/during-completion.log" 2>&1; then echo 'FAIL: admitted during completion'; wait "$finishing"; exit 1; fi
wait "$finishing"
if "${PSQL[@]}" -c "INSERT INTO upload_sessions(project_id,checksum_sha256,matched_photo_id,status) VALUES ('00000000-0000-0000-0000-000000000001','race','p5','initiated');" >"$D/after-completion.log" 2>&1; then echo 'FAIL: admitted after completion'; exit 1; fi
grep -q 'checksum already exists' "$D/after-completion.log"
"${PSQL[@]}" -c "INSERT INTO upload_sessions(project_id,checksum_sha256,matched_photo_id,status) VALUES ('00000000-0000-0000-0000-000000000002','race','p5','initiated');" >/dev/null
echo 'PASS: concurrent checksum conflict and target conflict rejected, completed history retained (PG17 synthetic)'
