-- Germany PostgreSQL: ordinary deferred burst tails must not consume the
-- four-failure safety cap. Force a bounded finalization after two deferrals
-- or two minutes, while maintaining the lease's all-or-nothing publication.
BEGIN;
SET LOCAL lock_timeout='3s';
SET LOCAL ROLE snapflare_restore_owner;
SET LOCAL search_path=pg_catalog,snapflare_ai;
CREATE OR REPLACE FUNCTION snapflare_ai.reserve(l uuid,worker text,seconds int,j jsonb) RETURNS text
 LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,snapflare_ai AS $$
DECLARE p public.photos; src public.photo_files; k text:=j->>'photoId';
 failure_count bigint; deferred_count bigint; first_deferred timestamptz; force_tail boolean:=false;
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
 -- A valid, intentionally deferred burst tail is not a processing failure.
 -- Failure cap still counts missing receipts (expired leases) and explicit
 -- failed results. Deferred tails have a separate finite retry/age bound.
 SELECT count(*) FILTER (WHERE receipt IS NULL OR receipt->>'failed'='true'),
        count(*) FILTER (WHERE receipt->>'deferred'='true'),
        min(finished) FILTER (WHERE receipt->>'deferred'='true')
   INTO failure_count,deferred_count,first_deferred
   FROM tasks WHERE pid=k AND spec->>'attemptKey'=j->>'attemptKey';
 IF failure_count>=4 THEN RETURN 'exhausted'; END IF;
 force_tail:=j->>'action'='cull' AND j->>'moreFrames'='true' AND
    (deferred_count>=2 OR first_deferred<=clock_timestamp()-interval '2 minutes');
 IF force_tail THEN
   j:=j||jsonb_build_object('moreFrames',false,'forceFinalizeTail',true);
 END IF;
 INSERT INTO tasks(lease,pid,project,identity_hash,deadline,spec,snapshot,changed)
 VALUES(l,k,p.project_id,worker,clock_timestamp()+make_interval(secs=>least(seconds,600)),j,snapflare_direct.live_ids(k),p.updated_at);
 RETURN CASE WHEN force_tail THEN 'ok_finalize_tail' ELSE 'ok' END;
END $$;
COMMIT;
