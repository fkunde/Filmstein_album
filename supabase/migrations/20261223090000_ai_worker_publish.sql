-- PG17, after direct_media_worker. Dedicated peer role, never exposed by PostgREST.
BEGIN;
SET LOCAL lock_timeout='3s';
CREATE ROLE snapflare_ai_api LOGIN NOINHERIT NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS;
DO $$ BEGIN EXECUTE format('GRANT CONNECT ON DATABASE %I TO snapflare_ai_api',current_database()); END $$;
CREATE SCHEMA snapflare_ai AUTHORIZATION snapflare_restore_owner;
REVOKE ALL ON SCHEMA snapflare_ai FROM PUBLIC;
SET LOCAL ROLE snapflare_restore_owner;
SET LOCAL search_path=pg_catalog,snapflare_ai;
CREATE TABLE snapflare_ai.tasks(
 lease uuid NOT NULL, pid text NOT NULL, project uuid NOT NULL, identity_hash text NOT NULL,
 deadline timestamptz NOT NULL, spec jsonb NOT NULL, snapshot uuid[] NOT NULL,
 changed timestamptz, manifest jsonb, receipt jsonb, finished timestamptz,
 PRIMARY KEY(lease,pid)
);
CREATE UNIQUE INDEX ai_active ON tasks(pid) WHERE finished IS NULL;
CREATE INDEX ai_retries ON tasks(pid,(spec->>'attemptKey'));
-- Transactional handoff from the upload worker. Snapshot the initial policy; a later
-- opt-in is NOT permission to publish an older private upload.
CREATE TABLE snapflare_ai.inbox(id uuid PRIMARY KEY, job jsonb NOT NULL);
CREATE FUNCTION snapflare_ai.new_upload() RETURNS trigger LANGUAGE plpgsql
 SECURITY DEFINER SET search_path=pg_catalog,snapflare_ai AS $$
BEGIN
 INSERT INTO inbox SELECT NEW.session_id,jsonb_build_object('projectId',NEW.project_id,'photoId',NEW.photo_id,
 'folderId',s.folder_id,'originalId',NEW.original_id,'displayId',NEW.display_id,'category',s.upload_category,
 'settings',jsonb_build_object('ai_retouch',p.visual_settings->'ai_retouch','auto_publish',p.visual_settings->'auto_publish',
 'publish_strategy',p.visual_settings->'publish_strategy','live_state',p.visual_settings->'live_state'))
 FROM public.upload_sessions s JOIN public.projects p ON p.id=NEW.project_id
 WHERE s.id=NEW.session_id AND NEW.display_id IS NOT NULL AND NEW.version_no=1
 AND s.upload_source IN ('admin','ftp') AND s.classification='new_original' AND s.matched_photo_id IS NULL
 AND coalesce(s.upload_category,'') NOT IN ('overwrite-original','retouch');
 RETURN NEW;
END $$;
CREATE TRIGGER ai_inbox AFTER INSERT ON snapflare_direct.receipts FOR EACH ROW EXECUTE FUNCTION snapflare_ai.new_upload();
CREATE FUNCTION snapflare_ai.incoming() RETURNS SETOF jsonb LANGUAGE sql SECURITY DEFINER SET search_path=pg_catalog,snapflare_ai
 AS $$ SELECT job||jsonb_build_object('id',id) FROM inbox ORDER BY id LIMIT 32 $$;
CREATE FUNCTION snapflare_ai.delivered(ids uuid[]) RETURNS void LANGUAGE sql SECURITY DEFINER SET search_path=pg_catalog,snapflare_ai
 AS $$ DELETE FROM inbox WHERE id=ANY(ids) $$;

CREATE FUNCTION snapflare_ai.reserve(l uuid,worker text,seconds int,j jsonb) RETURNS text
 LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,snapflare_ai AS $$
DECLARE p public.photos; src public.photo_files; k text:=j->>'photoId';
BEGIN
 SELECT * INTO p FROM public.photos WHERE global_photo_id=k AND project_id=(j->>'projectId')::uuid FOR UPDATE;
 IF NOT FOUND OR k !~ '^[A-Za-z0-9_-]+$' OR p.upload_source='customer_qr' OR p.metadata->>'bin_id' IS NOT NULL
 OR p.metadata#>>'{pending_upload,status}' IN ('uploading','uploaded','processing')
 OR p.original_file_id IS DISTINCT FROM (j->>'originalId')::uuid OR p.retouched_file_id IS DISTINCT FROM (j->>'displayId')::uuid
 OR p.original_file_id IS NULL OR p.retouched_file_id IS NULL THEN RETURN 'stale'; END IF;
 SELECT * INTO src FROM public.photo_files WHERE photo_id=k AND id=(j->>'sourceId')::uuid AND processing_meta->>'bin_id' IS NULL
 AND storage_provider='r2' AND branch_type IN ('original','display') AND object_key=j->>'objectKey'
 AND bucket_name=(SELECT bucket FROM snapflare_watermark.settings);
 IF NOT FOUND OR (j->>'retouch'='true' AND src.branch_type<>'original') THEN RETURN 'stale'; END IF;
 UPDATE tasks SET finished=now() WHERE pid=k AND finished IS NULL AND deadline<=clock_timestamp();
 IF EXISTS(SELECT FROM tasks WHERE pid=k AND finished IS NULL) THEN RETURN 'busy'; END IF;
 IF EXISTS(SELECT FROM tasks WHERE pid=k AND spec->>'attemptKey'=j->>'attemptKey' AND receipt IS NOT NULL AND receipt->>'failed' IS DISTINCT FROM 'true' AND receipt->>'deferred' IS DISTINCT FROM 'true') THEN RETURN 'done'; END IF;
 IF (SELECT count(*) FROM tasks WHERE pid=k AND spec->>'attemptKey'=j->>'attemptKey')>=4 THEN RETURN 'exhausted'; END IF;
 INSERT INTO tasks(lease,pid,project,identity_hash,deadline,spec,snapshot,changed)
 VALUES(l,k,p.project_id,worker,clock_timestamp()+make_interval(secs=>least(seconds,600)),j,snapflare_direct.live_ids(k),p.updated_at);
 RETURN 'ok';
END $$;
CREATE FUNCTION snapflare_ai.prepare(l uuid,worker text,k text,files jsonb) RETURNS jsonb
 LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,snapflare_ai AS $$
DECLARE t tasks;
BEGIN
 UPDATE tasks SET manifest=files WHERE lease=l AND identity_hash=worker AND pid=k AND finished IS NULL
 AND deadline>clock_timestamp() AND spec->>'retouch'='true' AND (manifest IS NULL OR manifest=files)
 RETURNING * INTO t;
 IF NOT FOUND THEN RAISE EXCEPTION 'invalid lease or changed manifest'; END IF;
 RETURN jsonb_build_object('spec',t.spec,'ttl',floor(extract(epoch FROM t.deadline-clock_timestamp())));
END $$;
CREATE FUNCTION snapflare_ai.batch(l uuid,worker text) RETURNS SETOF jsonb
 LANGUAGE sql SECURITY DEFINER SET search_path=pg_catalog,snapflare_ai AS $$
 SELECT jsonb_build_object('spec',spec,'manifest',manifest,'receipt',receipt,'finished',finished)
 FROM tasks WHERE lease=l AND identity_hash=worker AND (deadline>clock_timestamp() OR finished>now()-interval '10 minutes')
 ORDER BY pid FOR UPDATE
$$;
CREATE FUNCTION snapflare_ai.finish(l uuid,worker text,k text,result jsonb) RETURNS void
 LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,snapflare_ai AS $$
DECLARE t tasks; p public.photos; a jsonb; b text; v int; fid uuid; disp uuid; meta jsonb; visible boolean;
 status text; prefs jsonb; bucket_name_ text; fname text; r jsonb:=result->'edit'; c jsonb:=result->'decision';
BEGIN
 SELECT * INTO STRICT t FROM tasks WHERE lease=l AND pid=k AND identity_hash=worker AND finished IS NULL AND deadline>clock_timestamp() FOR UPDATE;
 IF result->>'failed'='true' OR (result->>'deferred'='true' AND t.spec->>'moreFrames'='true' AND t.spec->>'action'='cull') THEN UPDATE tasks SET finished=now(),receipt=result WHERE lease=l AND pid=k; RETURN; END IF;
 SELECT * INTO STRICT p FROM public.photos WHERE global_photo_id=k AND project_id=t.project FOR UPDATE;
 IF p.upload_source='customer_qr' OR p.metadata->>'bin_id' IS NOT NULL OR p.metadata#>>'{pending_upload,status}' IN ('uploading','uploaded','processing')
 OR p.updated_at IS DISTINCT FROM t.changed OR p.original_file_id IS DISTINCT FROM (t.spec->>'originalId')::uuid
 OR p.retouched_file_id IS DISTINCT FROM (t.spec->>'displayId')::uuid OR snapflare_direct.live_ids(k)<>t.snapshot
 OR NOT EXISTS(SELECT FROM public.photo_files WHERE id=(t.spec->>'sourceId')::uuid AND object_key=t.spec->>'objectKey' AND photo_id=k AND storage_provider='r2')
 THEN RAISE EXCEPTION 'stale photo'; END IF;
 meta:=coalesce(p.metadata,'{}'); visible:=p.is_published; disp:=p.retouched_file_id;
 IF (t.spec->>'action'='cull') IS DISTINCT FROM (c IS NOT NULL) THEN RAISE EXCEPTION 'unexpected decision'; END IF;
 IF c IS NOT NULL THEN
   IF coalesce(c->>'status','') NOT IN ('SELECTED_BEST','SELECTED_BEST_FALLBACK','CULLED_BLINK','CULLED_BLUR','CULLED_DUPLICATE') THEN RAISE EXCEPTION 'invalid cull'; END IF;
   meta:=meta||jsonb_build_object('ai_cull',c||jsonb_build_object('run_id',t.spec->>'runId','updated_at',now()));
   IF c->>'status' LIKE 'CULLED_%' THEN visible:=false; END IF;
 END IF;
 status:=meta#>>'{ai_cull,status}';
 IF r IS NOT NULL THEN
   IF t.spec->>'retouch' IS DISTINCT FROM 'true' OR t.manifest IS NULL OR (c IS NOT NULL AND status LIKE 'CULLED_%') THEN RAISE EXCEPTION 'edit denied'; END IF;
   SELECT bucket INTO STRICT bucket_name_ FROM snapflare_watermark.settings;
   SELECT coalesce(original_file_name,file_name) INTO STRICT fname FROM public.photo_files WHERE id=(t.spec->>'sourceId')::uuid;
   SELECT max(version_no)+1 INTO v FROM public.photo_files WHERE photo_id=k;
   r:=r||jsonb_build_object('run_id',t.spec->>'runId','version_no',v,'applied_at',now(),'engine_version',t.spec->>'engine',
       'preset',t.spec->>'preset','intensity',t.spec->'intensity');
   FOREACH b IN ARRAY ARRAY['original','display','thumb'] LOOP
     a:=t.manifest->b;
     IF coalesce(a->>'sha256','') !~ '^[0-9a-f]{64}$' OR coalesce((a->>'bytes')::int,0) NOT BETWEEN 1 AND 134217728
     OR coalesce((a->>'width')::bigint*(a->>'height')::bigint,0) NOT BETWEEN 1 AND 48000000 THEN RAISE EXCEPTION 'invalid asset'; END IF;
     INSERT INTO public.photo_files(photo_id,branch_type,version_no,variant_type,file_name,original_file_name,storage_provider,bucket_name,object_key,mime_type,file_size_bytes,width,height,checksum_sha256,exif,processing_meta)
     VALUES(k,b,v,1,k||'_ai_v'||v||'.jpg',fname,'r2',bucket_name_,t.project::text||'/'||k||'/'||b||'/'||(t.spec->'keys'->>b)::uuid::text||'.jpg',
      'image/jpeg',(a->>'bytes')::int,(a->>'width')::int,(a->>'height')::int,a->>'sha256','{}',
      r||jsonb_build_object('derived_from','ai_retouch','kind',b,'display_preset',t.spec->>'edge')) RETURNING id INTO fid;
     IF b='display' THEN disp:=fid; END IF;
   END LOOP;
   meta:=meta||jsonb_build_object('ai_retouch',r);
   SELECT visual_settings INTO prefs FROM public.projects WHERE id=t.project FOR SHARE;
   IF r->'qc_passed'='true'::jsonb AND prefs->'auto_publish'='true'::jsonb AND prefs->>'live_state' IS DISTINCT FROM 'paused'
     AND prefs->>'publish_strategy'=t.spec->>'publishAfter' AND
     ((prefs->>'publish_strategy'='keepers' AND status IN ('SELECTED_BEST','SELECTED_BEST_FALLBACK')) OR
      (prefs->>'publish_strategy'='retouch' AND coalesce(status,'') NOT LIKE 'CULLED_%')) THEN visible:=true; END IF;
 END IF;
 UPDATE public.photos SET metadata=meta,is_published=visible,retouched_file_id=disp,updated_at=now() WHERE global_photo_id=k;
 UPDATE tasks SET finished=now(),receipt=result WHERE lease=l AND pid=k;
END $$;
REVOKE ALL ON ALL FUNCTIONS IN SCHEMA snapflare_ai FROM PUBLIC;
GRANT USAGE ON SCHEMA snapflare_ai TO snapflare_ai_api;
GRANT EXECUTE ON ALL FUNCTIONS IN SCHEMA snapflare_ai TO snapflare_ai_api;
REVOKE EXECUTE ON FUNCTION snapflare_ai.new_upload() FROM snapflare_ai_api;
COMMIT;
