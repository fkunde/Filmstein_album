#!/usr/bin/env bash
# Synthetic standalone relational fixture; does not connect to any existing DB.
set -euo pipefail
cd "$(dirname "$0")/../.."
PG_BIN="${PG_BIN:-/usr/lib/postgresql/17/bin}"
D="$(mktemp -d /tmp/sf-ai-tail.XXXXXX)"
cleanup() {
  "$PG_BIN/pg_ctl" -D "$D/data" stop -m immediate >/dev/null 2>&1 || true
  rm -rf "$D"
}
trap cleanup EXIT
"$PG_BIN/initdb" -A trust --no-locale -D "$D/data" >/dev/null
"$PG_BIN/pg_ctl" -D "$D/data" -l "$D/log" -o "-h '' -k '$D'" start -w >/dev/null
P=("$PG_BIN/psql" -X -v ON_ERROR_STOP=1 -h "$D" -d postgres)
"${P[@]}" <<'SQL'
CREATE ROLE snapflare_restore_owner NOLOGIN;
CREATE ROLE snapflare_ai_api NOLOGIN;
CREATE ROLE anon NOLOGIN;
GRANT CREATE ON SCHEMA public TO snapflare_restore_owner;
CREATE SCHEMA snapflare_ai AUTHORIZATION snapflare_restore_owner;
CREATE SCHEMA snapflare_direct AUTHORIZATION snapflare_restore_owner;
CREATE SCHEMA snapflare_watermark AUTHORIZATION snapflare_restore_owner;
SET ROLE snapflare_restore_owner;
CREATE TABLE public.photos (global_photo_id text, project_id uuid, upload_source text,metadata jsonb,original_file_id uuid,retouched_file_id uuid,updated_at timestamptz);
CREATE TABLE public.photo_files (photo_id text,id uuid,processing_meta jsonb,storage_provider text,branch_type text,object_key text,bucket_name text);
CREATE TABLE snapflare_watermark.settings(bucket text);
INSERT INTO snapflare_watermark.settings VALUES('fixture');
CREATE FUNCTION snapflare_direct.live_ids(text) RETURNS uuid[] LANGUAGE sql AS $$ SELECT ARRAY[]::uuid[] $$;
CREATE TABLE snapflare_ai.tasks (lease uuid NOT NULL,pid text NOT NULL,project uuid NOT NULL,identity_hash text NOT NULL,deadline timestamptz NOT NULL,spec jsonb NOT NULL,snapshot uuid[] NOT NULL,changed timestamptz,manifest jsonb,receipt jsonb,finished timestamptz,PRIMARY KEY(lease,pid));
CREATE UNIQUE INDEX ai_active ON snapflare_ai.tasks(pid) WHERE finished IS NULL;
CREATE INDEX ai_retries ON snapflare_ai.tasks(pid,(spec->>'attemptKey'));
SQL
for M in 20261223203000_ai_deferred_tail_retry_budget.sql 20261223203100_ai_capture_order_watermark.sql; do
 for step in migrations rollback migrations; do
  "${P[@]}" -f "supabase/$step/$M"
 done
done
"${P[@]}" <<'SQL'
SET ROLE snapflare_restore_owner;
DO $$
DECLARE l uuid; j jsonb; k text; r text; i int; p uuid:='10000000-0000-0000-0000-000000000001'; o uuid; d uuid;
BEGIN
 FOREACH k IN ARRAY ARRAY['defer','old-defers','aged','failed','busy','done'] LOOP
  o:=gen_random_uuid();d:=gen_random_uuid();
  INSERT INTO public.photos VALUES(k,p,'admin','{}',o,d,now());
  INSERT INTO public.photo_files VALUES(k,o,'{}','r2','original',k,'fixture');
  j:=jsonb_build_object('photoId',k,'projectId',p,'originalId',o,'displayId',d,'sourceId',o,'objectKey',k,
    'retouch',true,'action','cull','attemptKey',k,'moreFrames',true);
  IF k='defer' THEN
   FOR i IN 1..2 LOOP
    l:=gen_random_uuid();
    r:=snapflare_ai.reserve(l,'worker',240,j);
    IF r<>'ok' THEN RAISE EXCEPTION 'normal intentional defer %: %',i,r; END IF;
    UPDATE snapflare_ai.tasks SET finished=clock_timestamp(),receipt='{"deferred":true}' WHERE lease=l AND pid=k;
   END LOOP;
   l:=gen_random_uuid();r:=snapflare_ai.reserve(l,'worker',240,j);
   IF r<>'ok_finalize_tail' OR NOT EXISTS(SELECT FROM snapflare_ai.tasks WHERE lease=l
      AND spec->>'moreFrames'='false' AND spec->>'forceFinalizeTail'='true')
   THEN RAISE EXCEPTION 'defer cap failed: %',r; END IF;
   UPDATE snapflare_ai.tasks SET finished=clock_timestamp(),receipt='{"decision":{"status":"SELECTED_BEST"}}' WHERE lease=l;
   IF snapflare_ai.reserve(gen_random_uuid(),'worker',240,j)<>'done' THEN RAISE EXCEPTION 'success not idempotent'; END IF;
  ELSIF k='old-defers' THEN
   -- Historical rows from old logic: four deferrals and one genuine expiry;
   -- those deferrals MUST NOT produce exhausted.
   FOR i IN 1..4 LOOP
    INSERT INTO snapflare_ai.tasks VALUES(gen_random_uuid(),k,p,'worker',now()-interval '5 minutes',j,'{}',now(),NULL,'{"deferred":true}',now());
   END LOOP;
   INSERT INTO snapflare_ai.tasks VALUES(gen_random_uuid(),k,p,'worker',now()-interval '5 minutes',j,'{}',now(),NULL,NULL,now());
   IF snapflare_ai.reserve(gen_random_uuid(),'worker',240,j)<>'ok_finalize_tail' THEN RAISE EXCEPTION 'old deferrals not recovered'; END IF;
  ELSIF k='aged' THEN
   INSERT INTO snapflare_ai.tasks VALUES(gen_random_uuid(),k,p,'worker',now()-interval '5 minutes',j,'{}',now(),NULL,'{"deferred":true}',now()-interval '3 minutes');
   IF snapflare_ai.reserve(gen_random_uuid(),'worker',240,j)<>'ok_finalize_tail' THEN RAISE EXCEPTION 'old deferred age not bounded'; END IF;
  ELSIF k='failed' THEN
   FOR i IN 1..4 LOOP
    l:=gen_random_uuid();r:=snapflare_ai.reserve(l,'worker',240,j);
    IF r<>'ok' THEN RAISE EXCEPTION 'failed attempt %: %',i,r; END IF;
    UPDATE snapflare_ai.tasks SET finished=now(),receipt=CASE WHEN i % 2=0 THEN '{"failed":true}'::jsonb ELSE NULL END WHERE lease=l;
   END LOOP;
   IF snapflare_ai.reserve(gen_random_uuid(),'worker',240,j)<>'exhausted' THEN RAISE EXCEPTION 'true failure cap weakened'; END IF;
  ELSIF k='busy' THEN
   IF snapflare_ai.reserve(gen_random_uuid(),'worker',240,j)<>'ok' THEN RAISE EXCEPTION 'initial lease failed'; END IF;
   IF snapflare_ai.reserve(gen_random_uuid(),'another-worker',240,j)<>'busy' THEN RAISE EXCEPTION 'active lease duplicated'; END IF;
  ELSE
   l:=gen_random_uuid();
   IF snapflare_ai.reserve(l,'worker',240,j)<>'ok' THEN RAISE EXCEPTION 'initial lease failed'; END IF;
   UPDATE snapflare_ai.tasks SET finished=now(),receipt='{"edit":{}}' WHERE lease=l;
   IF snapflare_ai.reserve(gen_random_uuid(),'worker',240,j)<>'done' THEN RAISE EXCEPTION 'success not retained'; END IF;
  END IF;
 END LOOP;
END $$;
SELECT 'PASS: finite intentional deferrals, age cap, true failure cap, active lease and completed receipt' AS result;
DO $$
DECLARE p uuid:='10000000-0000-0000-0000-000000000001'; j jsonb; row record;
BEGIN
 j:='{"action":"cull","timestamp":1000.12,"folderId":"f","runId":"r","captureOrder":{"clock":"wall","timestamp":1000.12}}';
 INSERT INTO snapflare_ai.tasks SELECT gen_random_uuid(),k,p,'worker',now(),j,'{}',now(),null,
 '{"decision":{"status":"SELECTED_BEST"}}',now() FROM unnest(array['a','b']) k;
 -- A later deferred/failed/unknown time must not move the confirmed boundary.
 INSERT INTO snapflare_ai.tasks VALUES(gen_random_uuid(),'deferred-boundary',p,'worker',now(),
 j||'{"timestamp":2000}'::jsonb,'{}',now(),null,'{"deferred":true}',now());
 INSERT INTO snapflare_ai.tasks VALUES(gen_random_uuid(),'unknown-boundary',p,'worker',now(),
 j||'{"timestamp":null}'::jsonb,'{}',now(),null,'{"decision":{"status":"SELECTED_BEST"}}',now());
 INSERT INTO snapflare_ai.tasks VALUES(gen_random_uuid(),'other-clock',p,'worker',now(),
 j||'{"timestamp":3000,"captureOrder":{"clock":"absolute","timestamp":3000}}'::jsonb,'{}',now(),null,'{"decision":{"status":"SELECTED_BEST"}}',now());
 SELECT * INTO row FROM snapflare_ai.capture_boundary(p,'f','r','wall');
 IF row.capture_time<>1000.12 OR row.pid<>'b' THEN RAISE EXCEPTION 'capture boundary not deterministic: %',row; END IF;
 IF EXISTS(SELECT FROM snapflare_ai.capture_boundary(p,'different','r','wall')) THEN RAISE EXCEPTION 'folder scope crossed'; END IF;
 IF EXISTS(SELECT FROM snapflare_ai.capture_boundary(p,'f','different','wall')) THEN RAISE EXCEPTION 'run scope crossed'; END IF;
 IF EXISTS(SELECT FROM snapflare_ai.capture_boundary(p,'f','r','unknown')) THEN RAISE EXCEPTION 'unknown clock leaked'; END IF;
 IF has_function_privilege('anon','snapflare_ai.capture_boundary(uuid,text,text,text)','EXECUTE') THEN RAISE EXCEPTION 'public execution granted'; END IF;
 IF NOT has_function_privilege('snapflare_ai_api','snapflare_ai.capture_boundary(uuid,text,text,text)','EXECUTE') THEN RAISE EXCEPTION 'peer permission missing'; END IF;
END $$;
SELECT 'PASS: confirmed capture boundary excludes deferred and unknown; scoped clock, folder, run and peer ACL' AS result;

SQL
