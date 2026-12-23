#!/bin/bash
# Isolated synthetic PG17+ Unix-socket instance. Never touches live databases.
set -euo pipefail
: "${PG_BIN:?Set PostgreSQL binary directory}"
D=$(mktemp -d /tmp/sf-gallery-order.XXXXXX)
D=$(cd "$D" && pwd -P); chmod 700 "$D"; mkdir "$D/sock"; chmod 700 "$D/sock"
cleanup(){ "$PG_BIN/pg_ctl" -D "$D/db" -m fast stop >/dev/null 2>&1 || true; rm -rf "$D"; }
trap cleanup EXIT
"$PG_BIN/initdb" -D "$D/db" -A trust --no-locale -E UTF8 > "$D/init.log"
"$PG_BIN/pg_ctl" -D "$D/db" -l "$D/log" -o "-c listen_addresses='' -c unix_socket_directories=$D/sock -p 45994" start >/dev/null
P=("$PG_BIN/psql" -XAt -v ON_ERROR_STOP=1 -h "$D/sock" -p 45994 -d postgres)
"${P[@]}" <<'SQL' >/dev/null
CREATE ROLE snapflare_restore_owner NOLOGIN;
CREATE ROLE anon NOLOGIN;
CREATE TABLE public.photos(global_photo_id text PRIMARY KEY, metadata jsonb NOT NULL DEFAULT '{}',updated_at timestamptz NOT NULL DEFAULT now());
ALTER TABLE photos OWNER TO snapflare_restore_owner;
GRANT SELECT, UPDATE ON photos TO anon;
INSERT INTO photos VALUES
 ('old-pending','{"pending_upload":{"created_at":"2026-12-23T14:00:00.001Z","status":"uploaded"}}',now()),
 ('other-pending','{"pending_upload":{"created_at":"2026-12-23T14:00:00.002Z","status":"uploaded"}}',now()),
 ('new-pending','{"gallery_uploaded_at":"2026-12-23T14:00:00.003Z","pending_upload":{"created_at":"2026-12-23T14:00:00.003Z","status":"uploaded"}}',now()),
 ('legacy','{"label":"keep"}',now());
SQL
"${P[@]}" -f supabase/migrations/20261223130000_stable_gallery_upload_order.sql >/dev/null
"${P[@]}" <<'SQL' >/dev/null
SET ROLE anon;
-- Existing production placeholders have only pending metadata before rollout.
UPDATE photos SET metadata=jsonb_set(metadata,'{pending_upload,status}','"processing"') WHERE global_photo_id='old-pending';
UPDATE photos SET metadata=metadata-'pending_upload',updated_at=now() WHERE global_photo_id IN ('old-pending','other-pending','new-pending');
-- Later unrelated edits and metadata replacements preserve ordering.
UPDATE photos SET metadata='{"ai_retouch":{"engine_version":"fixture"}}' WHERE global_photo_id='other-pending';
UPDATE photos SET metadata='{"gallery_uploaded_at":"2026-12-24T00:00:00Z"}' WHERE global_photo_id='new-pending';
UPDATE photos SET metadata='{"label":"edited"}' WHERE global_photo_id='legacy';
RESET ROLE;
DO $$
BEGIN
 IF (SELECT metadata->>'gallery_uploaded_at' FROM photos WHERE global_photo_id='old-pending') IS DISTINCT FROM '2026-12-23T14:00:00.001Z' THEN RAISE EXCEPTION 'old placeholder order lost'; END IF;
 IF (SELECT metadata FROM photos WHERE global_photo_id='other-pending') IS DISTINCT FROM '{"gallery_uploaded_at":"2026-12-23T14:00:00.002Z","ai_retouch":{"engine_version":"fixture"}}'::jsonb THEN RAISE EXCEPTION 'later metadata edit lost order or content'; END IF;
 IF (SELECT metadata->>'gallery_uploaded_at' FROM photos WHERE global_photo_id='new-pending') IS DISTINCT FROM '2026-12-23T14:00:00.003Z' THEN RAISE EXCEPTION 'new placeholder order changed'; END IF;
 IF (SELECT metadata FROM photos WHERE global_photo_id='legacy') IS DISTINCT FROM '{"label":"edited"}'::jsonb THEN RAISE EXCEPTION 'historical metadata was modified'; END IF;
END $$;
SQL
"${P[@]}" -f supabase/rollback/20261223130000_stable_gallery_upload_order.sql >/dev/null
[[ $("${P[@]}" -c "SELECT metadata->>'gallery_uploaded_at' FROM photos WHERE global_photo_id='old-pending'") == "2026-12-23T14:00:00.001Z" ]]
echo "Stable gallery upload order: publication, legacy metadata, subsequent edit and rollback PASS"
