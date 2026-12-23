#!/bin/bash
set -euo pipefail
: "${PG_BIN:?Point to local PostgreSQL tools}"
D=$(mktemp -d /tmp/sf-ai-queue.XXXXXX)
trap '"$PG_BIN/pg_ctl" -D "$D/db" -m fast stop >/dev/null 2>&1 || true; rm -rf "$D"' EXIT
"$PG_BIN/initdb" -D "$D/db" -A trust --no-locale -E UTF8 >/dev/null
mkdir "$D/sock"
"$PG_BIN/pg_ctl" -D "$D/db" -l "$D/log" -o "-c listen_addresses='' -c unix_socket_directories=$D/sock -p 45992" start >/dev/null
P=("$PG_BIN/psql" -Xq -v ON_ERROR_STOP=1 -h "$D/sock" -p 45992 -d postgres)
"${P[@]}" <<'SQL'
CREATE ROLE snapflare_restore_owner NOLOGIN;
CREATE ROLE snapflare_ai_api LOGIN NOINHERIT;
CREATE ROLE anon NOLOGIN;
CREATE SCHEMA snapflare_ai AUTHORIZATION snapflare_restore_owner;
GRANT USAGE ON SCHEMA snapflare_ai TO snapflare_ai_api,anon;
SET ROLE snapflare_restore_owner;
CREATE TABLE snapflare_ai.tasks(pid text,project uuid,finished timestamptz,deadline timestamptz);
INSERT INTO snapflare_ai.tasks VALUES ('yes','00000000-0000-0000-0000-000000000001',null,now()+interval '1 minute'),('expired','00000000-0000-0000-0000-000000000001',null,now()-interval '1 minute'),('finished','00000000-0000-0000-0000-000000000001',now(),now()+interval '1 minute'),('other','00000000-0000-0000-0000-000000000002',null,now()+interval '1 minute');
RESET ROLE;
SQL
"${P[@]}" -f supabase/migrations/20261223120000_ai_queue_active_photos.sql
[[ $("${P[@]}" -Atc "SET ROLE snapflare_ai_api; SELECT pid FROM snapflare_ai.active_photos('00000000-0000-0000-0000-000000000001')") == yes ]]
[[ $("${P[@]}" -Atc "SELECT has_function_privilege('anon','snapflare_ai.active_photos(uuid)','EXECUTE')") == f ]]
[[ $("${P[@]}" -Atc "SELECT has_table_privilege('snapflare_ai_api','snapflare_ai.tasks','SELECT')") == f ]]
"${P[@]}" -f supabase/rollback/20261223120000_ai_queue_active_photos.sql
[[ $("${P[@]}" -Atc "SELECT to_regprocedure('snapflare_ai.active_photos(uuid)') IS NULL") == t ]]
echo 'AI queue durable lease isolation and rollback PASS'
