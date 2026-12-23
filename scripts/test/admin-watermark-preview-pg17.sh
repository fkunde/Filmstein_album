#!/bin/bash
# Tiny isolated PG fixture; never connect to existing clusters.
set -euo pipefail
: "${PG_BIN:?Set PostgreSQL binary directory}"
cd "$(dirname "$0")/../.."
umask 077
D=$(mktemp -d /tmp/sfwm-admin.XXXXXX); D=$(cd "$D" && pwd -P)
"$PG_BIN/initdb" -D "$D/db" -A trust --no-locale >"$D/init.log"
mkdir "$D/sock"
"$PG_BIN/pg_ctl" -D "$D/db" -l "$D/log" -o "-c listen_addresses='' -c unix_socket_directories=$D/sock -p 45977" start >/dev/null
cleanup(){ "$PG_BIN/pg_ctl" -D "$D/db" -m fast stop >/dev/null; }
trap cleanup EXIT
export PGHOST="$D/sock" PGPORT=45977 PGDATABASE=postgres
unset PGUSER PGHOSTADDR PGOPTIONS PGSERVICE PGPASSWORD
P=("$PG_BIN/psql" -XAt -v ON_ERROR_STOP=1)
"${P[@]}" -c "CREATE ROLE snapflare_restore_owner NOLOGIN NOSUPERUSER NOBYPASSRLS; CREATE TABLE public.projects(id uuid PRIMARY KEY,visual_settings jsonb,project_assets jsonb); CREATE TABLE public.photos(global_photo_id text PRIMARY KEY,project_id uuid REFERENCES public.projects(id),metadata jsonb DEFAULT '{}',is_published boolean DEFAULT true); CREATE TABLE public.photo_files(id uuid PRIMARY KEY DEFAULT gen_random_uuid(),photo_id text REFERENCES public.photos(global_photo_id),branch_type text,version_no int,variant_type smallint DEFAULT 1,file_name text,original_file_name text,storage_provider text,bucket_name text,object_key text,mime_type text,file_size_bytes bigint,width int,height int,checksum_sha256 text,created_at timestamptz DEFAULT now(),updated_at timestamptz DEFAULT now(),processing_meta jsonb DEFAULT '{}',UNIQUE(photo_id,branch_type,version_no,variant_type)); CREATE TABLE public.photo_file_copies(id uuid PRIMARY KEY DEFAULT gen_random_uuid(),photo_file_id uuid REFERENCES public.photo_files(id)); ALTER TABLE public.photo_file_copies OWNER TO snapflare_restore_owner; ALTER TABLE public.projects OWNER TO snapflare_restore_owner; ALTER TABLE public.photos OWNER TO snapflare_restore_owner; ALTER TABLE public.photo_files OWNER TO snapflare_restore_owner;" >/dev/null
for migration in 20261223050000_media_scratch_budget 20261223060000_watermark_queue 20261223070000_watermark_publish 20261223160000_watermark_progress_origin; do
  "${P[@]}" -f "supabase/migrations/$migration.sql" >/dev/null
done
for dir in migrations rollback migrations; do
  "${P[@]}" -f "supabase/$dir/20261223204100_admin_watermark_preview.sql" >/dev/null
done
pid=00000000-0000-4000-8000-000000000001
display=00000000-0000-4000-8000-000000000002
wrong=00000000-0000-4000-8000-000000000003
"${P[@]}" -c "INSERT INTO snapflare_watermark.settings(bucket) VALUES ('fixture-bucket'); INSERT INTO projects VALUES('$pid','{}','{}'); INSERT INTO photos(global_photo_id,project_id,is_published) VALUES('private-photo','$pid',false); INSERT INTO photo_files(id,photo_id,branch_type,version_no,storage_provider,bucket_name,object_key,mime_type,file_size_bytes) VALUES('$display','private-photo','display',1,'r2','fixture-bucket','fixture/display.jpg','image/jpeg',100); UPDATE projects SET visual_settings=jsonb_build_object('watermark',jsonb_build_object('enabled',true)),project_assets=jsonb_build_object('watermark_logo',jsonb_build_object('url','https://fixture.invalid/logo')); CREATE ROLE fixture_unauthorized;" >/dev/null
result=$("${P[@]}" -c "SET ROLE snapflare_media_worker; SELECT pg_try_advisory_lock(734992145::bigint); WITH c AS (SELECT * FROM snapflare_watermark.claim()) SELECT snapflare_watermark.complete(c.job_id,c.lease_token,'fixture-bucket',c.project_id::text||'/'||c.photo_id||'/client-preview/'||c.generation::text||'/'||c.source_file_id::text||'-'||c.job_id::text||'.jpg',100,20,20,repeat('a',64),'fixture-signature') FROM c;" | tail -1)
[ "$result" = t ]
result=$("${P[@]}" -c "SET ROLE snapflare_watermark_api; SELECT (snapflare_watermark.current_preview('$pid','private-photo','fixture-signature') IS NULL)::text||':'||(snapflare_watermark.admin_current_preview('$pid','private-photo','fixture-signature','$display') IS NOT NULL)::text||':'||(snapflare_watermark.admin_current_preview('$pid','private-photo','fixture-signature','$wrong') IS NULL)::text||':'||(snapflare_watermark.admin_current_preview('$wrong','private-photo','fixture-signature','$display') IS NULL)::text||':'||(snapflare_watermark.admin_current_preview('$pid','private-photo','wrong-signature','$display') IS NULL)::text;" | tail -1)
[ "$result" = true:true:true:true:true ] || { echo "FAIL private exact source authorization lookup $result"; exit 1; }
[ "$("${P[@]}" -c "SELECT has_function_privilege('fixture_unauthorized','snapflare_watermark.admin_current_preview(uuid,text,text,uuid)','EXECUTE')")" = f ]
"${P[@]}" -c "UPDATE photos SET is_published=true WHERE global_photo_id='private-photo';" >/dev/null
[ "$("${P[@]}" -c "SET ROLE snapflare_watermark_api; SELECT snapflare_watermark.current_preview('$pid','private-photo','fixture-signature') IS NOT NULL;" | tail -1)" = t ]
"${P[@]}" -c "UPDATE projects SET project_assets=jsonb_build_object('watermark_logo',jsonb_build_object('url','https://fixture.invalid/new-logo')) WHERE id='$pid';" >/dev/null
[ "$("${P[@]}" -c "SET ROLE snapflare_watermark_api; SELECT snapflare_watermark.admin_current_preview('$pid','private-photo','fixture-signature','$display') IS NULL;" | tail -1)" = t ]
echo 'PASS private management preview lookup, stale generation, source/project equality, public publication unchanged, no public grant'
