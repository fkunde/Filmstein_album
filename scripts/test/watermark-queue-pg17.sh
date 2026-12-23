#!/bin/bash
# Synthetic-only PG17, no TCP or existing data.
set -euo pipefail
: "${PG_BIN:?Set PostgreSQL 17 binary directory}"
D=$(mktemp -d /tmp/sfwm.XXXXXX); D=$(cd "$D" && pwd -P); chmod 700 "$D"
"$PG_BIN/initdb" -D "$D/db" -A trust --no-locale >"$D/init.log"
mkdir "$D/sock";chmod 700 "$D/sock"
"$PG_BIN/pg_ctl" -D "$D/db" -l "$D/log" -o "-c listen_addresses='' -c unix_socket_directories=$D/sock -p 45996" start >/dev/null
child='';cleanup(){ if [ -n "$child" ] && kill -0 "$child" 2>/dev/null; then kill "$child" 2>/dev/null || true; wait "$child" 2>/dev/null || true; fi; "$PG_BIN/pg_ctl" -D "$D/db" -m fast stop >/dev/null; };trap cleanup EXIT
export PGHOST="$D/sock" PGPORT=45996 PGDATABASE=postgres
P=("$PG_BIN/psql" -XAt -v ON_ERROR_STOP=1)
"${P[@]}" -c "CREATE ROLE snapflare_restore_owner NOLOGIN NOSUPERUSER NOBYPASSRLS; CREATE TABLE public.projects(id uuid PRIMARY KEY,visual_settings jsonb,project_assets jsonb); CREATE TABLE public.photos(global_photo_id text PRIMARY KEY,project_id uuid REFERENCES public.projects(id),metadata jsonb DEFAULT '{}',is_published boolean DEFAULT true); CREATE TABLE public.photo_files(id uuid PRIMARY KEY DEFAULT gen_random_uuid(),photo_id text REFERENCES public.photos(global_photo_id),branch_type text,version_no int,variant_type smallint DEFAULT 1,file_name text,original_file_name text,storage_provider text,bucket_name text,object_key text,mime_type text,file_size_bytes bigint,width int,height int,checksum_sha256 text,created_at timestamptz DEFAULT now(),updated_at timestamptz DEFAULT now(),processing_meta jsonb DEFAULT '{}',UNIQUE(photo_id,branch_type,version_no,variant_type)); CREATE TABLE public.photo_file_copies(id uuid PRIMARY KEY DEFAULT gen_random_uuid(),photo_file_id uuid REFERENCES public.photo_files(id)); ALTER TABLE public.photo_file_copies OWNER TO snapflare_restore_owner; ALTER TABLE public.projects OWNER TO snapflare_restore_owner; ALTER TABLE public.photos OWNER TO snapflare_restore_owner; ALTER TABLE public.photo_files OWNER TO snapflare_restore_owner;" >/dev/null
"${P[@]}" -f supabase/migrations/20261223050000_media_scratch_budget.sql >/dev/null
"${P[@]}" -f supabase/migrations/20261223060000_watermark_queue.sql >/dev/null
"${P[@]}" -f supabase/migrations/20261223070000_watermark_publish.sql >/dev/null
"${P[@]}" -f supabase/migrations/20261223160000_watermark_progress_origin.sql >/dev/null
"${P[@]}" -c "INSERT INTO snapflare_watermark.settings(bucket) VALUES ('fixture-bucket');" >/dev/null
"${P[@]}" -c "INSERT INTO projects VALUES('00000000-0000-4000-8000-000000000001','{}','{}'); INSERT INTO photos(global_photo_id,project_id) SELECT 'p'||lpad(n::text,4,'0'),'00000000-0000-4000-8000-000000000001' FROM generate_series(1,500) n; INSERT INTO photo_files(photo_id,branch_type,version_no) SELECT 'p'||lpad(n::text,4,'0'),'display',1 FROM generate_series(1,495) n; UPDATE projects SET visual_settings=jsonb_build_object('watermark',jsonb_build_object('enabled',true)),project_assets=jsonb_build_object('watermark_logo',jsonb_build_object('url','https://fixture.invalid/logo'));" >/dev/null
# Simulate a project predating queue installation; initialize without editing project settings.
"${P[@]}" -c "INSERT INTO projects VALUES('00000000-0000-4000-8000-000000000002',jsonb_build_object('watermark',jsonb_build_object('enabled',true)),jsonb_build_object('watermark_logo',jsonb_build_object('url','fixture'))); DELETE FROM snapflare_watermark.targets WHERE project_id='00000000-0000-4000-8000-000000000002'; INSERT INTO photos(global_photo_id,project_id) VALUES('existing-photo','00000000-0000-4000-8000-000000000002');" >/dev/null
boot=$("${P[@]}" -c "SET ROLE snapflare_watermark_api; SELECT snapflare_watermark.initialize_existing('00000000-0000-4000-8000-000000000002'); SELECT snapflare_watermark.initialize_existing('00000000-0000-4000-8000-000000000002'); SELECT (snapflare_watermark.progress('00000000-0000-4000-8000-000000000002')->>'total');" | tail -3 | tr '\n' ':')
[ "$boot" = 't:f:1:' ] || { echo 'FAIL existing album bootstrap'; exit 1; }
check=$("${P[@]}" -c "SET ROLE snapflare_watermark_api; SELECT (snapflare_watermark.progress('00000000-0000-4000-8000-000000000001')->>'total')||':'||(snapflare_watermark.progress('00000000-0000-4000-8000-000000000001')->>'queued')||':'||(snapflare_watermark.progress('00000000-0000-4000-8000-000000000001')->>'waiting');" | tail -1)
[ "$check" = '500:495:5' ] || { echo "FAIL counts $check"; exit 1; }
"${P[@]}" -c "UPDATE photos SET metadata=jsonb_build_object('pending_upload',jsonb_build_object('status','failed')) WHERE global_photo_id='p0500';" >/dev/null
check=$("${P[@]}" -c "SET ROLE snapflare_watermark_api; SELECT (snapflare_watermark.progress('00000000-0000-4000-8000-000000000001')->>'waiting')||':'||(snapflare_watermark.progress('00000000-0000-4000-8000-000000000001')->>'failed');" | tail -1)
[ "$check" = '4:1' ] || { echo 'FAIL source failure status'; exit 1; }
"${P[@]}" -c "UPDATE photos SET metadata=jsonb_build_object('pending_upload',jsonb_build_object('status','uploaded')) WHERE global_photo_id='p0500';" >/dev/null
check=$("${P[@]}" -c "SET ROLE snapflare_watermark_api; SELECT (snapflare_watermark.progress('00000000-0000-4000-8000-000000000001')->>'waiting')||':'||(snapflare_watermark.progress('00000000-0000-4000-8000-000000000001')->>'failed');" | tail -1)
[ "$check" = '5:0' ] || { echo 'FAIL source recovery status'; exit 1; }

"${P[@]}" -c "UPDATE photo_files SET storage_provider='r2',bucket_name='fixture-bucket',object_key='fixture/p0495.jpg',file_size_bytes=100,mime_type='image/jpeg' WHERE photo_id='p0495' AND branch_type='display';" >/dev/null
"${P[@]}" -c "SET ROLE snapflare_watermark_api; SELECT snapflare_watermark.prioritize('00000000-0000-4000-8000-000000000001','p0495');" >/dev/null
if "${P[@]}" -c 'SET ROLE snapflare_media_worker; SELECT * FROM snapflare_watermark.claim();' >"$D/unlocked.log" 2>&1; then echo 'FAIL unlocked claim'; exit 1; fi
grep -q 'worker singleton lock required' "$D/unlocked.log"
"${P[@]}" -c 'SET ROLE snapflare_media_worker; SELECT pg_try_advisory_lock(734992145::bigint); SELECT pg_sleep(1);' >"$D/lock-holder.log" 2>&1 & child=$!
sleep 0.2
[ "$("${P[@]}" -c 'SET ROLE snapflare_media_worker; SELECT pg_try_advisory_lock(734992145::bigint);' | tail -1)" = f ] || { echo 'FAIL second worker lock'; exit 1; }
wait "$child"; child=''
selected=$("${P[@]}" -c 'SET ROLE snapflare_media_worker; SELECT pg_try_advisory_lock(734992145::bigint); SELECT photo_id FROM snapflare_watermark.claim();' | tail -1)
[ "$selected" = p0495 ] || { echo 'FAIL priority'; exit 1; }
"${P[@]}" -c "INSERT INTO photo_files(photo_id,branch_type,version_no) VALUES('p0500','display',1);" >/dev/null
check=$("${P[@]}" -c "SET ROLE snapflare_watermark_api; SELECT (snapflare_watermark.progress('00000000-0000-4000-8000-000000000001')->>'waiting');" | tail -1)
[ "$check" = 4 ] || { echo 'FAIL waiting source'; exit 1; }
"${P[@]}" -c "DELETE FROM photo_files WHERE photo_id='p0500' AND branch_type='display';" >/dev/null
check=$("${P[@]}" -c "SET ROLE snapflare_watermark_api; SELECT (snapflare_watermark.progress('00000000-0000-4000-8000-000000000001')->>'waiting');" | tail -1)
[ "$check" = 5 ] || { echo 'FAIL deleted source remains queued'; exit 1; }
# First claim is p0495; invalid lease must not alter it, valid failure requeues.
job=$("${P[@]}" -c "SELECT id FROM snapflare_watermark.jobs WHERE photo_id='p0495' AND status='processing';")
lease=$("${P[@]}" -c "SELECT lease_token FROM snapflare_watermark.jobs WHERE id='$job';")
source_info=$("${P[@]}" -c "SET ROLE snapflare_media_worker; SELECT count(*) FROM snapflare_watermark.source_info('$job','00000000-0000-4000-8000-000000000099'); SELECT count(*) FROM snapflare_watermark.source_info('$job','$lease');" | tail -2 | tr '\n' ':')
[ "$source_info" = '0:1:' ] || { echo 'FAIL source reference lease isolation'; exit 1; }
wrong=$("${P[@]}" -c "SET ROLE snapflare_media_worker; SELECT pg_try_advisory_lock(734992145::bigint); SELECT snapflare_watermark.fail('$job','00000000-0000-4000-8000-000000000099','render_failed');" | tail -1)
[ "$wrong" = f ] || { echo 'FAIL wrong lease accepted'; exit 1; }
correct=$("${P[@]}" -c "SET ROLE snapflare_media_worker; SELECT pg_try_advisory_lock(734992145::bigint); SELECT snapflare_watermark.fail('$job','$lease','render_failed');" | tail -1)
[ "$correct" = t ] || { echo 'FAIL valid failure'; exit 1; }
for attempt in 2 3; do
 "${P[@]}" -c "UPDATE snapflare_watermark.jobs SET available_at=now() WHERE id='$job';" >/dev/null
 outcome=$("${P[@]}" -c "SET ROLE snapflare_media_worker; SELECT pg_try_advisory_lock(734992145::bigint); WITH c AS (SELECT * FROM snapflare_watermark.claim()) SELECT snapflare_watermark.fail(c.job_id,c.lease_token,'render_failed') FROM c;" | tail -1)
 [ "$outcome" = t ] || { echo 'FAIL bounded retry'; exit 1; }
done
check=$("${P[@]}" -c "SET ROLE snapflare_watermark_api; SELECT (snapflare_watermark.progress('00000000-0000-4000-8000-000000000001')->>'failed');" | tail -1)
[ "$check" = 1 ] || { echo 'FAIL terminal failure'; exit 1; }
[ "$("${P[@]}" -c "SET ROLE snapflare_watermark_api; SELECT snapflare_watermark.retry_failed('00000000-0000-4000-8000-000000000001','p0495');" | tail -1)" = t ] || { echo 'FAIL explicit retry'; exit 1; }
# Complete a synthetic already-uploaded object under the held singleton lock.
published=$("${P[@]}" -c "SET ROLE snapflare_media_worker; SELECT pg_try_advisory_lock(734992145::bigint); WITH c AS (SELECT * FROM snapflare_watermark.claim()) SELECT snapflare_watermark.complete(c.job_id,c.lease_token,'fixture-bucket',c.project_id::text||'/'||c.photo_id||'/client-preview/'||c.generation::text||'/'||c.source_file_id::text||'-'||c.job_id::text||'.jpg',100,20,20,repeat('a',64),'fixture-signature-v1') FROM c;" | tail -1)
[ "$published" = t ] || { echo 'FAIL publication'; exit 1; }
check=$("${P[@]}" -c "SET ROLE snapflare_watermark_api; SELECT (snapflare_watermark.progress('00000000-0000-4000-8000-000000000001')->>'completed');" | tail -1)
[ "$check" = 1 ] || { echo 'FAIL completed progress'; exit 1; }
[ "$("${P[@]}" -c "SELECT count(*) FROM snapflare_watermark.garbage g JOIN snapflare_watermark.jobs j ON j.output_key=g.object_key WHERE j.status='completed';")" = 0 ] || { echo 'FAIL current output scheduled for deletion'; exit 1; }
if "${P[@]}" -f supabase/rollback/20261223070000_watermark_publish.sql >"$D/rollback-publish.log" 2>&1; then echo 'FAIL rollback discarded output tracking'; exit 1; fi
if "${P[@]}" -f supabase/rollback/20261223060000_watermark_queue.sql >"$D/rollback-queue.log" 2>&1; then echo 'FAIL rollback discarded jobs'; exit 1; fi

# A later configuration change must invalidate an already claimed older job.
"${P[@]}" -c "SET ROLE snapflare_watermark_api; SELECT snapflare_watermark.prioritize('00000000-0000-4000-8000-000000000001','p0494');" >/dev/null
old_claim=$("${P[@]}" -c "SET ROLE snapflare_media_worker; SELECT pg_try_advisory_lock(734992145::bigint); SELECT job_id::text||'|'||lease_token::text||'|'||project_id::text||'/'||photo_id||'/client-preview/'||generation::text||'/'||source_file_id::text||'-'||job_id::text||'.jpg' FROM snapflare_watermark.claim();" | tail -1)
IFS='|' read -r old_job old_lease old_key <<<"$old_claim"
[ -n "$old_job" ] && [ -n "$old_lease" ] && [ -n "$old_key" ] || { echo 'FAIL stale fixture'; exit 1; }



"${P[@]}" -c "UPDATE projects SET project_assets=jsonb_build_object('watermark_logo',jsonb_build_object('url','https://fixture.invalid/logo2'));" >/dev/null
check=$("${P[@]}" -c "SET ROLE snapflare_watermark_api; SELECT (snapflare_watermark.progress('00000000-0000-4000-8000-000000000001')->>'total')||':'||(snapflare_watermark.progress('00000000-0000-4000-8000-000000000001')->>'processing');" | tail -1)
[ "$check" = '500:0' ] || { echo 'FAIL generation replacement'; exit 1; }
# A new generation cannot start while the obsolete worker still owns the slot.
[ "$("${P[@]}" -c 'SET ROLE snapflare_media_worker; SELECT pg_try_advisory_lock(734992145::bigint); SELECT count(*) FROM snapflare_watermark.claim();' | tail -1)" = 0 ] || { echo 'FAIL obsolete worker slot bypass'; exit 1; }

stale=$("${P[@]}" -c "SET ROLE snapflare_media_worker; SELECT pg_try_advisory_lock(734992145::bigint); SELECT snapflare_watermark.complete('$old_job','$old_lease','fixture-bucket','$old_key',100,20,20,repeat('c',64),'stale-signature');" | tail -1)
[ "$stale" = f ] || { echo 'FAIL stale publication accepted'; exit 1; }
[ "$("${P[@]}" -c "SELECT count(*) FROM photo_files WHERE photo_id='p0494' AND branch_type='client_preview';")" = 0 ] || { echo 'FAIL stale row created'; exit 1; }

# Publish same photo for new generation; prior generated key becomes GC candidate.
"${P[@]}" -c "SET ROLE snapflare_watermark_api; SELECT snapflare_watermark.prioritize('00000000-0000-4000-8000-000000000001','p0495');" >/dev/null
published=$("${P[@]}" -c "SET ROLE snapflare_media_worker; SELECT pg_try_advisory_lock(734992145::bigint); WITH c AS (SELECT * FROM snapflare_watermark.claim()) SELECT snapflare_watermark.complete(c.job_id,c.lease_token,'fixture-bucket',c.project_id::text||'/'||c.photo_id||'/client-preview/'||c.generation::text||'/'||c.source_file_id::text||'-'||c.job_id::text||'.jpg',100,20,20,repeat('b',64),'fixture-signature-v2') FROM c;" | tail -1)
[ "$published" = t ] || { echo 'FAIL newer publication'; exit 1; }
[ "$("${P[@]}" -c "SELECT count(*) FROM snapflare_watermark.garbage WHERE reason='superseded_generated';")" = 1 ] || { echo 'FAIL old output tracking'; exit 1; }
# Existing derived copies must not be deleted or silently overwritten.
"${P[@]}" -c "INSERT INTO photo_file_copies(photo_file_id) SELECT id FROM photo_files WHERE photo_id='p0495' AND branch_type='client_preview'; UPDATE projects SET project_assets=jsonb_build_object('watermark_logo',jsonb_build_object('url','https://fixture.invalid/logo3'));" >/dev/null
"${P[@]}" -c "SET ROLE snapflare_watermark_api; SELECT snapflare_watermark.prioritize('00000000-0000-4000-8000-000000000001','p0495');" >/dev/null
if "${P[@]}" -c "SET ROLE snapflare_media_worker; SELECT pg_try_advisory_lock(734992145::bigint); WITH c AS (SELECT * FROM snapflare_watermark.claim()) SELECT snapflare_watermark.complete(c.job_id,c.lease_token,'fixture-bucket',c.project_id::text||'/'||c.photo_id||'/client-preview/'||c.generation::text||'/'||c.source_file_id::text||'-'||c.job_id::text||'.jpg',100,20,20,repeat('d',64),'fixture-signature-v3') FROM c;" >"$D/copies.log" 2>&1; then echo 'FAIL existing copies overwritten'; exit 1; fi
grep -q 'existing preview copies require manual review' "$D/copies.log"
[ "$("${P[@]}" -c "SELECT count(*) FROM photo_file_copies;")" = 1 ] || { echo 'FAIL derived copy removed'; exit 1; }
# An expired lease cannot publish and must leave an explicit failure, not a stuck job.
expired_claim=$("${P[@]}" -c "SET ROLE snapflare_media_worker; SELECT pg_try_advisory_lock(734992145::bigint); SELECT job_id::text||'|'||lease_token::text||'|'||project_id::text||'/'||photo_id||'/client-preview/'||generation::text||'/'||source_file_id::text||'-'||job_id::text||'.jpg' FROM snapflare_watermark.claim();" | tail -1)
IFS='|' read -r expired_job expired_lease expired_key <<<"$expired_claim"
[ -n "$expired_job" ] && [ -n "$expired_lease" ] || { echo 'FAIL expired fixture'; exit 1; }
"${P[@]}" -c "UPDATE snapflare_watermark.jobs SET lease_until=now()-interval '1 second' WHERE id='$expired_job';" >/dev/null
expired=$("${P[@]}" -c "SET ROLE snapflare_media_worker; SELECT pg_try_advisory_lock(734992145::bigint); SELECT snapflare_watermark.complete('$expired_job','$expired_lease','fixture-bucket','$expired_key',100,20,20,repeat('e',64),'expired-signature');" | tail -1)
[ "$expired" = f ] || { echo 'FAIL expired publication accepted'; exit 1; }
[ "$("${P[@]}" -c "SELECT status||':'||error_code FROM snapflare_watermark.jobs WHERE id='$expired_job';")" = 'failed:stale_lease' ] || { echo 'FAIL expired job not resolved'; exit 1; }



"${P[@]}" -c "UPDATE projects SET visual_settings=jsonb_build_object('watermark',jsonb_build_object('enabled',false));" >/dev/null
check=$("${P[@]}" -c "SET ROLE snapflare_watermark_api; SELECT (snapflare_watermark.progress('00000000-0000-4000-8000-000000000001')->>'enabled')||':'||(snapflare_watermark.progress('00000000-0000-4000-8000-000000000001')->>'total');" | tail -1)
[ "$check" = 'false:0' ] || { echo 'FAIL disable'; exit 1; }
if "${P[@]}" -c 'SET ROLE snapflare_watermark_api; SELECT * FROM snapflare_watermark.jobs;' >"$D/denied.log" 2>&1; then echo 'FAIL api table access'; exit 1; fi
echo 'PASS PG17 synthetic: 500-photo progress, source arrival, priority, singleton gate, generation change, disable and role isolation'

# Explicit origin integration: real project trigger, upload/source display trigger,
# worker claim/publication, AI-derived display metadata and generation replacement.
origin_pid='00000000-0000-4000-8000-000000000003'
"${P[@]}" -c "INSERT INTO projects VALUES('$origin_pid','{}','{}'); INSERT INTO photos(global_photo_id,project_id,metadata) VALUES('origin-completed','$origin_pid','{}'),('origin-inflight','$origin_pid','{}'),('origin-upload','$origin_pid','{\"pending_upload\":{\"status\":\"uploaded\"}}'),('origin-oldai','$origin_pid','{}'); INSERT INTO photo_files(photo_id,branch_type,version_no,storage_provider,bucket_name,object_key,file_size_bytes,mime_type,processing_meta) VALUES('origin-completed','display',1,'r2','fixture-bucket','fixture/origin-completed.jpg',100,'image/jpeg','{}'),('origin-inflight','display',1,'r2','fixture-bucket','fixture/origin-inflight.jpg',100,'image/jpeg','{}'),('origin-oldai','display',1,'r2','fixture-bucket','fixture/origin-oldai.jpg',100,'image/jpeg','{\"derived_from\":\"ai_retouch\"}'); UPDATE projects SET visual_settings='{\"watermark\":{\"enabled\":true}}',project_assets='{\"watermark_logo\":{\"url\":\"https://fixture.invalid/logo\"}}' WHERE id='$origin_pid';" >/dev/null
album_counts(){ "${P[@]}" -c "SET ROLE snapflare_watermark_api; SELECT (p->>'queued')||':'||(p->'album'->>'queued')||':'||(p->'album'->>'waiting')||':'||(p->'album'->>'completed') FROM snapflare_watermark.progress('$origin_pid') p;" | tail -1; }
[ "$(album_counts)" = '3:3:1:0' ] || { echo 'FAIL fresh album scope'; exit 1; }
"${P[@]}" -c "SET ROLE snapflare_watermark_api; SELECT snapflare_watermark.prioritize('$origin_pid','origin-completed');" >/dev/null
publish_origin(){ "${P[@]}" -c "SET ROLE snapflare_media_worker; SELECT pg_try_advisory_lock(734992145::bigint); WITH c AS (SELECT * FROM snapflare_watermark.claim()) SELECT c.photo_id||':'||snapflare_watermark.complete(c.job_id,c.lease_token,'fixture-bucket',c.project_id::text||'/'||c.photo_id||'/client-preview/'||c.generation::text||'/'||c.source_file_id::text||'-'||c.job_id::text||'.jpg',100,20,20,repeat('a',64),'origin-signature') FROM c;" | tail -1; }
[ "$(publish_origin)" = 'origin-completed:true' ] || { echo 'FAIL origin first publish'; exit 1; }
[ "$(album_counts)" = '2:2:1:1' ] || { echo 'FAIL initial completed album'; exit 1; }
# AI applied after finished album work: keep real queue job, exclude only headline.
"${P[@]}" -c "INSERT INTO photo_files(photo_id,branch_type,version_no,storage_provider,bucket_name,object_key,file_size_bytes,mime_type,processing_meta) VALUES('origin-completed','display',2,'r2','fixture-bucket','fixture/origin-completed-ai.jpg',100,'image/jpeg','{\"derived_from\":\"ai_retouch\"}');" >/dev/null
[ "$(album_counts)" = '3:2:1:0' ] || { echo 'FAIL AI requeue headline'; exit 1; }
[ "$("${P[@]}" -c "SELECT progress_origin FROM snapflare_watermark.jobs WHERE photo_id='origin-completed' AND status='queued';")" = ai_retouch ] || { echo 'FAIL AI origin recorded'; exit 1; }
# Concurrent AI change while album job unfinished does not erase real pending work.
# Clear the other fixture priority before issuing the concurrent claim.
"${P[@]}" -c "UPDATE snapflare_watermark.jobs SET priority=0 WHERE photo_id='origin-completed' AND status='queued';" >/dev/null
"${P[@]}" -c "SET ROLE snapflare_watermark_api; SELECT snapflare_watermark.prioritize('$origin_pid','origin-inflight');" >/dev/null
inflight_claim=$("${P[@]}" -c "SET ROLE snapflare_media_worker; SELECT pg_try_advisory_lock(734992145::bigint); SELECT photo_id||'|'||job_id::text||'|'||lease_token::text||'|'||project_id::text||'/'||photo_id||'/client-preview/'||generation::text||'/'||source_file_id::text||'-'||job_id::text||'.jpg' FROM snapflare_watermark.claim();" | tail -1)
IFS='|' read -r inflight_photo inflight_job inflight_lease inflight_key <<<"$inflight_claim"
[ "$inflight_photo" = origin-inflight ] || { echo 'FAIL concurrent real worker claim'; exit 1; }
[ "$("${P[@]}" -c "SELECT progress_origin||':'||status FROM snapflare_watermark.jobs WHERE id='$inflight_job';")" = 'album:processing' ] || { echo 'FAIL concurrent original scope'; exit 1; }
"${P[@]}" -c "INSERT INTO photo_files(photo_id,branch_type,version_no,storage_provider,bucket_name,object_key,file_size_bytes,mime_type,processing_meta) VALUES('origin-inflight','display',2,'r2','fixture-bucket','fixture/origin-inflight-ai.jpg',100,'image/jpeg','{\"derived_from\":\"ai_retouch\"}'),('origin-upload','display',1,'r2','fixture-bucket','fixture/origin-upload.jpg',100,'image/jpeg','{}'); UPDATE photos SET metadata='{}' WHERE global_photo_id='origin-upload';" >/dev/null
[ "$(album_counts)" = '4:3:0:0' ] || { echo 'FAIL unfinished album/normal upload scope'; exit 1; }
[ "$("${P[@]}" -c "SET ROLE snapflare_media_worker; SELECT pg_try_advisory_lock(734992145::bigint); SELECT snapflare_watermark.complete('$inflight_job','$inflight_lease','fixture-bucket','$inflight_key',100,20,20,repeat('c',64),'stale-origin-signature');" | tail -1)" = f ] || { echo 'FAIL stale concurrent publication'; exit 1; }
[ "$("${P[@]}" -c "SELECT progress_origin||':'||status FROM snapflare_watermark.jobs WHERE id='$inflight_job';")" = 'album:queued' ] || { echo 'FAIL concurrent replacement no longer visible'; exit 1; }
# Clear fixture-only priority so the following independent hidden-job claim is deterministic.
"${P[@]}" -c "UPDATE snapflare_watermark.jobs SET priority=0 WHERE id='$inflight_job';" >/dev/null

"${P[@]}" -c "SET ROLE snapflare_watermark_api; SELECT snapflare_watermark.prioritize('$origin_pid','origin-completed');" >/dev/null
[ "$(publish_origin)" = 'origin-completed:true' ] || { echo 'FAIL hidden job actual publish'; exit 1; }
[ "$(album_counts)" = '3:3:0:0' ] || { echo 'FAIL AI completed leaked into album ETA'; exit 1; }
# Requeue AI again then user changes settings: new generation must count every
# photo, including AI sources/currently queued incidental tasks.
"${P[@]}" -c "INSERT INTO photo_files(photo_id,branch_type,version_no,storage_provider,bucket_name,object_key,file_size_bytes,mime_type,processing_meta) VALUES('origin-completed','display',3,'r2','fixture-bucket','fixture/origin-completed-ai3.jpg',100,'image/jpeg','{\"derived_from\":\"ai_retouch\"}'); UPDATE projects SET visual_settings='{\"watermark\":{\"enabled\":true,\"opacity\":0.6}}' WHERE id='$origin_pid';" >/dev/null
[ "$(album_counts)" = '4:4:0:0' ] || { echo 'FAIL new settings generation scope'; exit 1; }
# Rollback and reapply preserve all queued work and restore legacy API behavior.
"${P[@]}" -f supabase/rollback/20261223160000_watermark_progress_origin.sql >/dev/null
[ "$("${P[@]}" -c "SET ROLE snapflare_watermark_api; SELECT (p->>'queued')||':'||(p ? 'album')::text FROM snapflare_watermark.progress('$origin_pid') p;" | tail -1)" = '4:false' ] || { echo 'FAIL rollback counts'; exit 1; }
"${P[@]}" -f supabase/migrations/20261223160000_watermark_progress_origin.sql >/dev/null
[ "$(album_counts)" = '4:4:0:0' ] || { echo 'FAIL reapply conservative counts'; exit 1; }
echo 'PASS actual PostgreSQL watermark progress origin: source trigger, AI requeue, worker publication, concurrent album scope, generation, rollback'

# Renderer signature v8 requires a fresh immutable generation, not merely a
# signature change (sync_photo would otherwise keep completed v7 unchanged).
alpha_pid='00000000-0000-4000-8000-000000000008'
alpha_sql=supabase/migrations/20261223170000_watermark_alpha_generation.sql
"${P[@]}" -c "INSERT INTO projects VALUES('$alpha_pid','{\"watermark\":{\"enabled\":true,\"opacity\":0.3}}','{\"watermark_logo\":{\"url\":\"fixture\"}}'); INSERT INTO photos(global_photo_id,project_id) VALUES('alpha-published','$alpha_pid'),('alpha-pending','$alpha_pid'); INSERT INTO photo_files(photo_id,branch_type,version_no,storage_provider,bucket_name,object_key,file_size_bytes,mime_type) VALUES('alpha-published','display',1,'r2','fixture-bucket','fixture/alpha.jpg',100,'image/jpeg'); UPDATE snapflare_watermark.jobs SET priority=0 WHERE status='queued';" >/dev/null
"${P[@]}" -c "SET ROLE snapflare_watermark_api; SELECT snapflare_watermark.prioritize('$alpha_pid','alpha-published');" >/dev/null
alpha_claim=$("${P[@]}" -c "SET ROLE snapflare_media_worker; SELECT pg_try_advisory_lock(734992145::bigint); SELECT photo_id||'|'||job_id::text||'|'||lease_token::text||'|'||project_id::text||'/'||photo_id||'/client-preview/'||generation::text||'/'||source_file_id::text||'-'||job_id::text||'.jpg' FROM snapflare_watermark.claim();" | tail -1)
IFS='|' read -r alpha_photo alpha_job alpha_lease alpha_old_key <<<"$alpha_claim"
[ "$alpha_photo" = alpha-published ] || { echo 'FAIL alpha fixture claim'; exit 1; }
if "${P[@]}" -f "$alpha_sql" >"$D/alpha-occupied.log" 2>&1; then echo 'FAIL alpha migration accepted occupied lease'; exit 1; fi
grep -q 'Watermark lease still occupied' "$D/alpha-occupied.log"
[ "$("${P[@]}" -c "SET ROLE snapflare_media_worker; SELECT pg_try_advisory_lock(734992145::bigint); SELECT snapflare_watermark.complete('$alpha_job','$alpha_lease','fixture-bucket','$alpha_old_key',100,20,20,repeat('a',64),'v7|fixture');" | tail -1)" = t ] || { echo 'FAIL v7 fixture publication'; exit 1; }
alpha_old_generation=$("${P[@]}" -c "SELECT generation FROM snapflare_watermark.targets WHERE project_id='$alpha_pid';")
[ "$("${P[@]}" -c "SET ROLE snapflare_watermark_api; SELECT snapflare_watermark.current_preview('$alpha_pid','alpha-published','v7|fixture');" | tail -1)" = "$alpha_old_key" ] || { echo 'FAIL old current preview'; exit 1; }
"${P[@]}" -f "$alpha_sql" >/dev/null
alpha_new_generation=$("${P[@]}" -c "SELECT generation FROM snapflare_watermark.targets WHERE project_id='$alpha_pid';")
[ "$alpha_new_generation" != "$alpha_old_generation" ] || { echo 'FAIL alpha generation did not change'; exit 1; }
[ "$("${P[@]}" -c "SELECT count(*) FROM photo_files WHERE photo_id='alpha-published' AND branch_type='client_preview' AND object_key='$alpha_old_key';")" = 1 ] || { echo 'FAIL old object reference prematurely deleted'; exit 1; }
[ -z "$("${P[@]}" -c "SET ROLE snapflare_watermark_api; SELECT coalesce(snapflare_watermark.current_preview('$alpha_pid','alpha-published','v7|fixture'),'');" | tail -1)" ] || { echo 'FAIL stale v7 object reachable'; exit 1; }
[ "$("${P[@]}" -c "SELECT string_agg(photo_id||':'||status||':'||progress_origin,',' ORDER BY photo_id) FROM snapflare_watermark.jobs WHERE project_id='$alpha_pid' AND generation='$alpha_new_generation';")" = 'alpha-pending:waiting_source:album,alpha-published:queued:album' ] || { echo 'FAIL alpha queue metadata'; exit 1; }
"${P[@]}" -f "$alpha_sql" >/dev/null
[ "$("${P[@]}" -c "SELECT generation FROM snapflare_watermark.targets WHERE project_id='$alpha_pid';")" = "$alpha_new_generation" ] || { echo 'FAIL alpha migration not idempotent'; exit 1; }
"${P[@]}" -c "SET ROLE snapflare_watermark_api; SELECT snapflare_watermark.prioritize('$alpha_pid','alpha-published');" >/dev/null
alpha_published=$("${P[@]}" -c "SET ROLE snapflare_media_worker; SELECT pg_try_advisory_lock(734992145::bigint); WITH c AS (SELECT * FROM snapflare_watermark.claim()) SELECT c.photo_id||':'||snapflare_watermark.complete(c.job_id,c.lease_token,'fixture-bucket',c.project_id::text||'/'||c.photo_id||'/client-preview/'||c.generation::text||'/'||c.source_file_id::text||'-'||c.job_id::text||'.jpg',100,20,20,repeat('b',64),'v8|fixture') FROM c;" | tail -1)
[ "$alpha_published" = 'alpha-published:true' ] || { echo 'FAIL v8 replacement publish'; exit 1; }
alpha_new_key=$("${P[@]}" -c "SET ROLE snapflare_watermark_api; SELECT snapflare_watermark.current_preview('$alpha_pid','alpha-published','v8|fixture');" | tail -1)
[ -n "$alpha_new_key" ] && [ "$alpha_new_key" != "$alpha_old_key" ] || { echo 'FAIL v8 immutable current output'; exit 1; }
[ "$("${P[@]}" -c "SELECT count(*) FROM snapflare_watermark.garbage WHERE object_key='$alpha_old_key' AND reason='superseded_generated';")" = 1 ] || { echo 'FAIL old preview cleanup was not queued on successful publish'; exit 1; }
# Normally display_changed updates the generation job; deliberately make
# stale job metadata using disabled trigger in this disposable database only.
"${P[@]}" -c "ALTER TABLE photo_files DISABLE TRIGGER snapflare_watermark_display_changed; INSERT INTO photo_files(photo_id,branch_type,version_no,storage_provider,bucket_name,object_key,file_size_bytes,mime_type) VALUES('alpha-published','display',2,'r2','fixture-bucket','fixture/alpha-v2.jpg',100,'image/jpeg'); ALTER TABLE photo_files ENABLE TRIGGER snapflare_watermark_display_changed;" >/dev/null
[ -z "$("${P[@]}" -c "SET ROLE snapflare_watermark_api; SELECT coalesce(snapflare_watermark.current_preview('$alpha_pid','alpha-published','v8|fixture'),'');" | tail -1)" ] || { echo 'FAIL stale source preview escaped current lookup'; exit 1; }
echo 'PASS renderer v8 generation migration: occupied lease rejection, old asset retention, new queue, idempotency, immutable replacement, stale-source guard'

# Preserve newer display v2 on downgrade, then reapply v8. The renderer
# migration manages only watermark generation metadata, never photo rows.
"${P[@]}" -f supabase/rollback/20261223170000_watermark_alpha_generation.sql >/dev/null
alpha_rollback_generation=$("${P[@]}" -c "SELECT generation FROM snapflare_watermark.targets WHERE project_id='$alpha_pid' AND renderer_version=7;")
[ -n "$alpha_rollback_generation" ] && [ "$alpha_rollback_generation" != "$alpha_new_generation" ] || { echo 'FAIL alpha rollback generation'; exit 1; }
[ "$("${P[@]}" -c "SELECT f.version_no FROM snapflare_watermark.jobs j JOIN photo_files f ON j.source_file_id=f.id WHERE j.photo_id='alpha-published' AND j.generation='$alpha_rollback_generation';")" = 2 ] || { echo 'FAIL rollback lost newer source'; exit 1; }
[ "$("${P[@]}" -c "SELECT count(*) FROM photo_files WHERE photo_id='alpha-published' AND object_key='$alpha_new_key';")" = 1 ] || { echo 'FAIL alpha rollback removed v8 asset reference'; exit 1; }
"${P[@]}" -f "$alpha_sql" >/dev/null
[ "$("${P[@]}" -c "SELECT renderer_version FROM snapflare_watermark.targets WHERE project_id='$alpha_pid';")" = 8 ] || { echo 'FAIL alpha reapply'; exit 1; }
echo 'PASS source-preserving renderer v7 rollback and v8 reapply'

# Optional on-demand large watermarks: private role, one exact current
# original, coalescing, bounded pending queue, no publication of stale source.
"${P[@]}" -f supabase/migrations/20261223180000_large_watermark_queue.sql >/dev/null
large_pid='00000000-0000-4000-8000-000000000009'
"${P[@]}" -c "INSERT INTO projects VALUES('$large_pid','{\"watermark\":{\"enabled\":true,\"opacity\":0.3}}','{\"watermark_logo\":{\"url\":\"fixture\"}}'); INSERT INTO photos(global_photo_id,project_id,is_published) SELECT 'large-'||n,'$large_pid',n<>2 FROM generate_series(1,10)n; INSERT INTO photo_files(photo_id,branch_type,version_no,storage_provider,bucket_name,object_key,file_size_bytes,mime_type,width,height) SELECT 'large-'||n,branch,1,'r2','fixture-bucket','$large_pid/large-'||n||'/'||branch||'/fixture.jpg',6000000,'image/jpeg',CASE WHEN branch='original' THEN 8192 ELSE 4000 END,CASE WHEN branch='original' THEN 5464 ELSE 2668 END FROM generate_series(1,10)n CROSS JOIN unnest(ARRAY['original','display']) branch;" >/dev/null
large_request(){ "${P[@]}" -c "SET ROLE snapflare_watermark_api; SELECT snapflare_watermark.enqueue_large('$large_pid','large-$1','v8|fixture',$2);" | tail -1; }
[ "$(large_request 1 true)" = pending ] && [ "$(large_request 1 true)" = pending ] || { echo 'FAIL large enqueue'; exit 1; }
[ "$("${P[@]}" -c "SELECT count(*) FROM snapflare_watermark.large_jobs WHERE photo_id='large-1';")" = 1 ] || { echo 'FAIL large duplicate queue'; exit 1; }
[ "$(large_request 2 true)" = unavailable ] && [ "$(large_request 2 false)" = pending ] || { echo 'FAIL large publication scoping'; exit 1; }
for n in 3 4 5 6 7 8; do [ "$(large_request "$n" true)" = pending ] || { echo 'FAIL large capacity fill'; exit 1; };done
[ "$(large_request 9 true)" = busy ] || { echo 'FAIL large capacity'; exit 1; }
large_claim(){ "${P[@]}" -c "SET ROLE snapflare_media_worker; SELECT pg_try_advisory_lock(734992145::bigint); SELECT photo_id||'|'||job_id||'|'||lease_token||'|'||project_id::text||'/'||photo_id||'/client-large/'||generation::text||'/'||source_file_id::text||'-'||job_id::text||'.jpg' FROM snapflare_watermark.claim_large();" | tail -1; }
large_fixture=$(large_claim)
IFS='|' read -r large_photo large_job large_lease large_key <<<"$large_fixture"
[ "$large_photo" = large-1 ] || { echo "FAIL large claim: $large_fixture"; exit 1; }
large_stage(){ "${P[@]}" -c "SET ROLE snapflare_media_worker; SELECT pg_try_advisory_lock(734992145::bigint); SELECT snapflare_watermark.stage_large('$large_job','$large_lease','$large_key',6000000,repeat('a',64));" | tail -1; }
large_publish(){ "${P[@]}" -c "SET ROLE snapflare_media_worker; SELECT pg_try_advisory_lock(734992145::bigint); SELECT snapflare_watermark.complete_large('$large_job','$large_lease','$large_key',6000000,repeat('a',64),8192,5464,'v8|fixture');" | tail -1; }
[ "$(large_stage)" = t ] && [ "$(large_publish)" = t ] || { echo 'FAIL large stage/publish'; exit 1; }
[ "$(large_request 1 true)" = ready ] || { echo 'FAIL large repeated ready'; exit 1; }
large_lookup(){ "${P[@]}" -c "SET ROLE snapflare_watermark_api; SELECT coalesce(snapflare_watermark.current_large('$large_pid','large-$1','v8|fixture',$2)->>'key','');" | tail -1; }
[ "$(large_lookup 1 true)" = "$large_key" ] || { echo 'FAIL ready large lookup'; exit 1; }
large_first_job="$large_job";large_first_key="$large_key"
large_fixture=$(large_claim)
IFS='|' read -r large_photo large_job large_lease large_key <<<"$large_fixture"
[ "$large_photo" = large-2 ] || { echo 'FAIL admin unpublished claim'; exit 1; }
[ "$(large_stage)" = t ] && [ "$(large_publish)" = t ] || { echo 'FAIL unpublished admin large publish'; exit 1; }
[ -z "$(large_lookup 2 true)" ] && [ "$(large_lookup 2 false)" = "$large_key" ] || { echo 'FAIL unpublished large leaked'; exit 1; }
large_fixture=$(large_claim)
IFS='|' read -r large_photo large_job large_lease large_key <<<"$large_fixture"
[ "$large_photo" = large-3 ] && [ "$(large_stage)" = t ] || { echo 'FAIL stale fixture stage'; exit 1; }
"${P[@]}" -c "INSERT INTO photo_files(photo_id,branch_type,version_no,storage_provider,bucket_name,object_key,file_size_bytes,mime_type,width,height) VALUES('large-3','original',2,'r2','fixture-bucket','fixture/new-original',6000000,'image/jpeg',8192,5464),('large-3','display',2,'r2','fixture-bucket','fixture/new-display',6000000,'image/jpeg',4000,2668);" >/dev/null
[ "$(large_request 3 true)" = pending ] && [ "$(large_publish)" = f ] && [ -z "$(large_lookup 3 true)" ] || { echo 'FAIL old large source publication'; exit 1; }
[ "$("${P[@]}" -c "SELECT status FROM snapflare_watermark.large_jobs WHERE id='$large_job';")" = retired ] || { echo 'FAIL stale large receipt'; exit 1; }
# Expired v8 derivative may be recreated with a new immutable key; old job
# stays recorded and no source photo is touched.
"${P[@]}" -c "UPDATE snapflare_watermark.large_jobs SET expires_at=now()-interval '1 hour' WHERE id='$large_first_job';" >/dev/null
[ -z "$(large_lookup 1 true)" ] || { echo 'FAIL expired large reachable'; exit 1; }
[ "$(large_request 1 true)" = pending ] || { echo 'FAIL expired large request'; exit 1; }
[ "$("${P[@]}" -c "SELECT count(*) FROM snapflare_watermark.large_jobs WHERE photo_id='large-1' AND status='retired' AND output_key='$large_first_key';")" = 1 ] || { echo 'FAIL expired identity retirement'; exit 1; }
"${P[@]}" -c "UPDATE snapflare_watermark.large_jobs SET retire_after=now()-interval '1 hour' WHERE id='$large_first_job';" >/dev/null
gc_key=$("${P[@]}" -c "SET ROLE snapflare_media_worker; SELECT pg_try_advisory_lock(734992145::bigint); SELECT snapflare_watermark.large_gc_candidate()->>'key';" | tail -1)
[ "$gc_key" = "$large_first_key" ] || { echo "FAIL exact large GC receipt: $gc_key"; exit 1; }
[ "$("${P[@]}" -c "SET ROLE snapflare_media_worker; SELECT pg_try_advisory_lock(734992145::bigint); SELECT snapflare_watermark.large_gc_ack('$large_first_job','$large_first_key');" | tail -1)" = t ] || { echo 'FAIL expired large GC acknowledgement'; exit 1; }
echo 'PASS on-demand large watermark queue: bounded dedupe, publication ACL, exact stage, stale source rejection, expiry and GC'
