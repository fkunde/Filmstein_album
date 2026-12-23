-- Restore the prior reserve contract only after stopping all AI leases and
-- rolling back the Web release. The prior version counted deferrals as failure
-- attempts, so returning to it is not suitable for continued combined jobs.
BEGIN;
SET LOCAL lock_timeout='3s';
SET LOCAL ROLE snapflare_restore_owner;
SET LOCAL search_path=pg_catalog,snapflare_ai;
CREATE OR REPLACE FUNCTION snapflare_ai.reserve(l uuid,worker text,seconds int,j jsonb) RETURNS text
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
COMMIT;
