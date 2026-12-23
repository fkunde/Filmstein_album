#!/bin/bash
set -euo pipefail
: "${PG_BIN:?Point to isolated PostgreSQL 17 tools}"
"$PG_BIN/postgres" --version | grep -q ' 17\.'
umask 077
D=$(mktemp -d /tmp/sf-direct.XXXXXX); D=$(cd "$D" && pwd -P)
"$PG_BIN/initdb" -D "$D/db" -A trust --no-locale -E UTF8 >"$D/init.log"
mkdir "$D/sock"
"$PG_BIN/pg_ctl" -D "$D/db" -l "$D/log" -o "-c listen_addresses='' -c unix_socket_directories=$D/sock -p 45991" start >/dev/null
trap '"$PG_BIN/pg_ctl" -D "$D/db" -m fast stop >/dev/null' EXIT
export PGHOST="$D/sock" PGPORT=45991 PGDATABASE=postgres
unset PGUSER PGHOSTADDR PGOPTIONS PGSERVICE PGPASSWORD
P=("$PG_BIN/psql" -Xq -v ON_ERROR_STOP=1)
"${P[@]}" <<'SQL'
CREATE ROLE snapflare_restore_owner NOLOGIN NOSUPERUSER NOBYPASSRLS;
CREATE ROLE anon NOLOGIN;

GRANT CREATE ON SCHEMA public TO snapflare_restore_owner;
SET ROLE snapflare_restore_owner;
CREATE TABLE projects(id uuid PRIMARY KEY,visual_settings jsonb,project_assets jsonb);
CREATE TABLE admin_users(id uuid PRIMARY KEY,username text NOT NULL,password text NOT NULL);
CREATE TABLE project_folders(id uuid PRIMARY KEY);
CREATE TABLE photos(global_photo_id text PRIMARY KEY,upload_source text,folder_id uuid,project_id uuid REFERENCES projects(id),metadata jsonb DEFAULT '{}',is_published boolean DEFAULT false,original_file_id uuid,retouched_file_id uuid,updated_at timestamptz);
CREATE TABLE photo_files(id uuid PRIMARY KEY DEFAULT gen_random_uuid(),photo_id text REFERENCES photos(global_photo_id),branch_type text,version_no int,variant_type smallint DEFAULT 1,file_name text,original_file_name text,storage_provider text,bucket_name text,object_key text,mime_type text,file_size_bytes bigint,width int,height int,checksum_sha256 text,created_at timestamptz DEFAULT now(),updated_at timestamptz DEFAULT now(),processing_meta jsonb DEFAULT '{}',exif jsonb,UNIQUE(photo_id,branch_type,version_no,variant_type),UNIQUE(storage_provider,bucket_name,object_key));
CREATE TABLE photo_file_copies(id uuid PRIMARY KEY DEFAULT gen_random_uuid(),storage_key text,storage_provider text NOT NULL,photo_file_id uuid REFERENCES photo_files(id));
CREATE TABLE project_events(id uuid PRIMARY KEY,project_id uuid,actor text,action text,photo_id text,file_name text);
\i supabase/migrations/20260513033000_upload_sessions_direct_to_r2.sql
ALTER TABLE upload_sessions ADD COLUMN upload_source text, ADD COLUMN customer_public_consent boolean;
RESET ROLE;
SQL
for migration in supabase/migrations/202612230[1-8]0000*.sql; do "${P[@]}" -f "$migration"; done
"${P[@]}" -c "INSERT INTO snapflare_watermark.settings(bucket) VALUES ('fixture-bucket');"
"${P[@]}" -f supabase/rollback/20261223080000_direct_media_worker.sql
"${P[@]}" -f supabase/migrations/20261223080000_direct_media_worker.sql
for dir in migrations rollback migrations; do "${P[@]}" -f supabase/$dir/20261223090000_ai_worker_publish.sql; done
for dir in migrations rollback migrations; do "${P[@]}" -f supabase/$dir/20261223100000_upload_display_1600.sql; done
for dir in migrations rollback migrations; do "${P[@]}" -f supabase/$dir/20261223110000_media_gc.sql; done
for version in 20261223120000_ai_queue_active_photos 20261223140000_direct_canonical_intake 20261223150000_ai_worker_active_capacity 20261223160000_watermark_progress_origin 20261223203000_ai_deferred_tail_retry_budget 20261223203100_ai_capture_order_watermark; do
 for dir in migrations rollback migrations; do "${P[@]}" -f supabase/$dir/$version.sql; done
done
"${P[@]}" -f supabase/migrations/20261223170000_watermark_alpha_generation.sql
"${P[@]}" -f supabase/migrations/20261223180000_large_watermark_queue.sql
node scripts/build-media-worker.mjs
env -i USER="$(id -un)" PATH="$PATH" PGHOST="$PGHOST" PGPORT="$PGPORT" PGDATABASE=postgres SNAPFLARE_MEDIA_WORKER=enabled SNAPFLARE_DATABASE_MODE=postgres SNAPFLARE_MEDIA_DB_SOCKET_DIR="$PGHOST" SNAPFLARE_MEDIA_DB_PORT="$PGPORT" SNAPFLARE_MEDIA_DB_NAME=postgres SNAPFLARE_MEDIA_SCRATCH_ROOT="$D/scratch" R2_BUCKET_NAME=fixture-bucket R2_ACCOUNT_ID=fake R2_ACCESS_KEY_ID=fake R2_SECRET_ACCESS_KEY=fake node scripts/test/direct-worker-fixture.cjs
env -i USER="$(id -un)" PATH="$PATH" PGHOST="$PGHOST" PGPORT="$PGPORT" PGDATABASE=postgres SNAPFLARE_MEDIA_WORKER=enabled SNAPFLARE_DATABASE_MODE=postgres SNAPFLARE_MEDIA_DB_SOCKET_DIR="$PGHOST" SNAPFLARE_MEDIA_DB_PORT="$PGPORT" SNAPFLARE_MEDIA_DB_NAME=postgres SNAPFLARE_MEDIA_SCRATCH_ROOT="$D/scratch" R2_BUCKET_NAME=fixture-bucket R2_ACCOUNT_ID=fake R2_ACCESS_KEY_ID=fake R2_SECRET_ACCESS_KEY=fake SNAPFLARE_PHOTO_JOBS_DIR="$D/ai" SNAPFLARE_WORKER_KEY=fixture-key SNAPFLARE_PARTIAL_REPORTER_FIXTURE="${SNAPFLARE_PARTIAL_REPORTER_FIXTURE:-}" node scripts/test/ai-worker-fixture.cjs

if "${P[@]}" -f supabase/rollback/20261223140000_direct_canonical_intake.sql >"$D/canonical-rollback.log" 2>&1; then echo 'FAIL unsafe canonical rollback'; exit 1; fi
grep -q 'durable bindings' "$D/canonical-rollback.log"
if "${P[@]}" -f supabase/rollback/20261223110000_media_gc.sql >"$D/gc-rollback.log" 2>&1; then echo 'FAIL unsafe GC rollback'; exit 1; fi
grep -q 'durable fences' "$D/gc-rollback.log"
if "${P[@]}" -f supabase/rollback/20261223080000_direct_media_worker.sql >"$D/rollback.log" 2>&1; then echo 'FAIL unsafe rollback'; exit 1; fi
grep -q 'reconcile and archive' "$D/rollback.log"
