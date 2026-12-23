-- Candidate; requires 050000 and 060000. Upload must be verified before calling.
BEGIN;
SET LOCAL ROLE snapflare_restore_owner;
CREATE TABLE snapflare_watermark.settings (
 singleton boolean PRIMARY KEY DEFAULT true CHECK(singleton),
 bucket text NOT NULL CHECK(length(bucket) BETWEEN 1 AND 255)
);
CREATE TABLE snapflare_watermark.garbage (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),bucket text NOT NULL,object_key text NOT NULL,
 origin_job_id uuid REFERENCES snapflare_watermark.jobs(id) ON DELETE SET NULL,
 reason text NOT NULL CHECK(reason IN ('superseded_generated','abandoned_generated','legacy_review')),
 not_before timestamptz NOT NULL DEFAULT now()+interval '20 minutes',
 created_at timestamptz NOT NULL DEFAULT now(), UNIQUE(bucket,object_key)
);
ALTER TABLE snapflare_watermark.jobs ADD COLUMN output_key text;
CREATE FUNCTION snapflare_watermark.complete(p_job uuid,p_lease uuid,p_bucket text,p_key text,p_bytes bigint,p_width integer,p_height integer,p_checksum text,p_signature text)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,snapflare_watermark SET lock_timeout='3s' AS $$
DECLARE j snapflare_watermark.jobs%ROWTYPE; t snapflare_watermark.targets%ROWTYPE; source public.photo_files%ROWTYPE; existing public.photo_files%ROWTYPE; expected_key text; allowed_bucket text; photo_project uuid; slot snapflare_watermark.worker_slot%ROWTYPE; old_job uuid;
BEGIN
 IF NOT EXISTS(SELECT 1 FROM pg_locks WHERE pid=pg_backend_pid() AND locktype='advisory' AND classid=0 AND objid=734992145 AND objsubid=1 AND mode='ExclusiveLock' AND granted) THEN RAISE EXCEPTION 'worker singleton lock required'; END IF;
 IF p_job IS NULL OR p_lease IS NULL OR p_bucket IS NULL OR p_key IS NULL OR p_bytes IS NULL OR p_bytes<=0 OR p_bytes>1073741824 OR p_width IS NULL OR p_height IS NULL OR p_width<=0 OR p_height<=0 OR p_width::bigint*p_height::bigint>48000000 OR p_checksum IS NULL OR p_checksum !~ '^[a-f0-9]{64}$' OR p_signature IS NULL OR length(p_signature)=0 OR length(p_signature)>4096 THEN RAISE EXCEPTION 'invalid output metadata'; END IF;
 SELECT bucket INTO allowed_bucket FROM snapflare_watermark.settings WHERE singleton=true;
 IF allowed_bucket IS NULL OR p_bucket<>allowed_bucket THEN RAISE EXCEPTION 'output bucket unavailable'; END IF;
 SELECT * INTO slot FROM snapflare_watermark.worker_slot WHERE singleton=true FOR UPDATE;
 IF slot.job_id IS DISTINCT FROM p_job OR slot.lease_token IS DISTINCT FROM p_lease THEN RETURN false; END IF;
 -- Discover IDs without locks, then lock in project -> target -> photo -> job order.
 SELECT * INTO j FROM snapflare_watermark.jobs WHERE id=p_job;
 IF NOT FOUND THEN UPDATE snapflare_watermark.worker_slot SET job_id=NULL,lease_token=NULL,lease_until=NULL WHERE singleton=true; RETURN false; END IF;
 PERFORM 1 FROM public.projects WHERE id=j.project_id FOR UPDATE;
 SELECT * INTO t FROM snapflare_watermark.targets WHERE project_id=j.project_id FOR UPDATE;
 SELECT project_id INTO photo_project FROM public.photos WHERE global_photo_id=j.photo_id AND (metadata->>'bin_id') IS NULL FOR UPDATE;
 SELECT * INTO j FROM snapflare_watermark.jobs WHERE id=p_job FOR UPDATE;
 IF NOT FOUND OR photo_project IS DISTINCT FROM j.project_id OR NOT t.enabled OR t.generation IS DISTINCT FROM j.generation OR j.status<>'processing' OR j.lease_token IS DISTINCT FROM p_lease OR j.lease_until IS NULL OR j.lease_until<=now() THEN
  UPDATE snapflare_watermark.jobs SET status='failed',error_code='stale_lease',lease_token=NULL,lease_until=NULL,updated_at=now() WHERE id=p_job AND status='processing' AND lease_token=p_lease;
  UPDATE snapflare_watermark.worker_slot SET job_id=NULL,lease_token=NULL,lease_until=NULL WHERE singleton=true; RETURN false;
 END IF;
 IF j.photo_id !~ '^[A-Za-z0-9_-]+$' THEN RAISE EXCEPTION 'unsupported photo identifier'; END IF;
 expected_key:=j.project_id::text||'/'||j.photo_id||'/client-preview/'||j.generation::text||'/'||j.source_file_id::text||'-'||j.id::text||'.jpg';
 IF p_key<>expected_key THEN RAISE EXCEPTION 'output key mismatch'; END IF;
 -- A retried job may previously have scheduled this key for cleanup. Remove
 -- that marker atomically before making the object current. GC must hold the
 -- same worker slot and recheck all references before deleting any key.
 DELETE FROM snapflare_watermark.garbage WHERE bucket=p_bucket AND object_key=p_key;
 SELECT * INTO source FROM public.photo_files f WHERE f.photo_id=j.photo_id AND f.branch_type='display' AND (f.processing_meta->>'bin_id') IS NULL ORDER BY f.version_no DESC,f.created_at DESC,f.id DESC LIMIT 1 FOR SHARE;
 IF NOT FOUND OR source.id IS DISTINCT FROM j.source_file_id THEN
  UPDATE snapflare_watermark.jobs SET status='failed',error_code='source_changed',lease_token=NULL,lease_until=NULL,updated_at=now() WHERE id=p_job AND status='processing' AND lease_token=p_lease;
  UPDATE snapflare_watermark.worker_slot SET job_id=NULL,lease_token=NULL,lease_until=NULL WHERE singleton=true; RETURN false;
 END IF;
 SELECT * INTO existing FROM public.photo_files f WHERE f.photo_id=j.photo_id AND f.branch_type='client_preview' AND f.version_no=source.version_no AND f.variant_type=1 FOR UPDATE;
 IF FOUND THEN
   IF EXISTS(SELECT 1 FROM public.photo_file_copies c WHERE c.photo_file_id=existing.id) THEN RAISE EXCEPTION 'existing preview copies require manual review'; END IF;
   IF existing.storage_provider='r2' AND existing.bucket_name IS NOT NULL AND existing.object_key IS NOT NULL AND existing.object_key<>p_key THEN
     SELECT old.id INTO old_job FROM snapflare_watermark.jobs old WHERE old.status='completed' AND old.output_key=existing.object_key AND existing.bucket_name=p_bucket LIMIT 1;
     INSERT INTO snapflare_watermark.garbage(bucket,object_key,origin_job_id,reason)
       VALUES(existing.bucket_name,existing.object_key,old_job,CASE WHEN old_job IS NOT NULL THEN 'superseded_generated' ELSE 'legacy_review' END)
       ON CONFLICT(bucket,object_key) DO NOTHING;
   END IF;
   UPDATE public.photo_files SET storage_provider='r2',bucket_name=p_bucket,object_key=p_key,mime_type='image/jpeg',file_size_bytes=p_bytes,width=p_width,height=p_height,checksum_sha256=p_checksum,
    processing_meta=jsonb_build_object('derived_from','display','watermark_signature',p_signature,'watermark_generation',j.generation::text),updated_at=now()
    WHERE id=existing.id;
 ELSE
   INSERT INTO public.photo_files(photo_id,branch_type,version_no,variant_type,file_name,original_file_name,storage_provider,bucket_name,object_key,mime_type,file_size_bytes,width,height,checksum_sha256,processing_meta)
   VALUES(j.photo_id,'client_preview',source.version_no,1,j.id::text||'.jpg',source.original_file_name,'r2',p_bucket,p_key,'image/jpeg',p_bytes,p_width,p_height,p_checksum,
    jsonb_build_object('derived_from','display','watermark_signature',p_signature,'watermark_generation',j.generation::text));
 END IF;
 UPDATE snapflare_watermark.jobs SET status='completed',output_key=p_key,lease_token=NULL,lease_until=NULL,error_code=NULL,updated_at=now() WHERE id=j.id;
 UPDATE snapflare_watermark.worker_slot SET job_id=NULL,lease_token=NULL,lease_until=NULL WHERE singleton=true;
 RETURN true;
END $$;
-- Only the active singleton lease may read the source reference. The worker
-- still rejects sources outside its explicitly configured R2 bucket.
CREATE FUNCTION snapflare_watermark.source_info(p_job uuid,p_lease uuid)
RETURNS TABLE(bucket text,object_key text,bytes bigint,mime text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,snapflare_watermark AS $$
 SELECT f.bucket_name,f.object_key,f.file_size_bytes,f.mime_type
 FROM snapflare_watermark.worker_slot s
 JOIN snapflare_watermark.jobs j ON j.id=s.job_id AND j.lease_token=s.lease_token
 JOIN snapflare_watermark.targets t ON t.project_id=j.project_id AND t.generation=j.generation AND t.enabled
 JOIN public.photo_files f ON f.id=j.source_file_id AND f.photo_id=j.photo_id AND f.branch_type='display'
 WHERE s.singleton AND s.job_id=p_job AND s.lease_token=p_lease AND s.lease_until>now()
   AND j.status='processing' AND j.lease_until>now() AND f.storage_provider='r2'
   AND f.bucket_name IS NOT NULL AND f.object_key IS NOT NULL AND f.file_size_bytes>0
   AND (f.processing_meta->>'bin_id') IS NULL
$$;
-- Record possible uploaded-but-uncommitted artifacts before obsolete/terminal
-- jobs lose their lease. Nothing is deleted by this trigger.
CREATE FUNCTION snapflare_watermark.track_abandoned()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,snapflare_watermark AS $$
DECLARE configured_bucket text; v_key text;
BEGIN
 IF NEW.status IN ('obsolete','failed') AND OLD.source_file_id IS NOT NULL AND OLD.attempts>0 AND OLD.status IN ('processing','queued') AND OLD.photo_id ~ '^[A-Za-z0-9_-]+$' THEN
   SELECT bucket INTO configured_bucket FROM snapflare_watermark.settings WHERE singleton=true;
   IF configured_bucket IS NOT NULL THEN
     v_key:=OLD.project_id::text||'/'||OLD.photo_id||'/client-preview/'||OLD.generation::text||'/'||OLD.source_file_id::text||'-'||OLD.id::text||'.jpg';
     INSERT INTO snapflare_watermark.garbage(bucket,object_key,origin_job_id,reason) VALUES(configured_bucket,v_key,OLD.id,'abandoned_generated') ON CONFLICT(bucket,object_key) DO NOTHING;
   END IF;
 END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER snapflare_watermark_track_abandoned AFTER UPDATE OF status ON snapflare_watermark.jobs FOR EACH ROW WHEN (OLD.status IS DISTINCT FROM NEW.status) EXECUTE FUNCTION snapflare_watermark.track_abandoned();
-- Metadata only. A preview is ready only for the current display, config and publication.
CREATE FUNCTION snapflare_watermark.current_preview(pid uuid,photo text,signature text)
RETURNS text LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,snapflare_watermark AS $$
 SELECT j.output_key FROM targets t JOIN jobs j ON j.project_id=t.project_id AND j.generation=t.generation
 JOIN public.photos p ON p.global_photo_id=j.photo_id AND p.project_id=t.project_id
 JOIN public.photo_files d ON d.id=j.source_file_id AND d.branch_type='display' AND d.photo_id=p.global_photo_id
 JOIN public.photo_files f ON f.photo_id=p.global_photo_id AND f.branch_type='client_preview' AND f.version_no=d.version_no
 JOIN settings c ON c.singleton AND c.bucket=f.bucket_name
 WHERE t.enabled AND t.project_id=pid AND j.photo_id=photo AND j.status='completed' AND p.is_published IS TRUE
   AND p.metadata->>'bin_id' IS NULL AND f.processing_meta->>'bin_id' IS NULL AND d.processing_meta->>'bin_id' IS NULL
   AND f.storage_provider='r2' AND f.object_key=j.output_key AND f.processing_meta->>'watermark_signature'=signature
   AND f.processing_meta->>'watermark_generation'=t.generation::text
$$;
REVOKE ALL ON FUNCTION snapflare_watermark.current_preview(uuid,text,text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION snapflare_watermark.current_preview(uuid,text,text) TO snapflare_watermark_api;
REVOKE ALL ON ALL TABLES IN SCHEMA snapflare_watermark FROM PUBLIC;
REVOKE ALL ON FUNCTION snapflare_watermark.complete(uuid,uuid,text,text,bigint,integer,integer,text,text),snapflare_watermark.track_abandoned(),snapflare_watermark.source_info(uuid,uuid) FROM PUBLIC;
RESET ROLE;
GRANT EXECUTE ON FUNCTION snapflare_watermark.complete(uuid,uuid,text,text,bigint,integer,integer,text,text) TO snapflare_media_worker;
GRANT EXECUTE ON FUNCTION snapflare_watermark.source_info(uuid,uuid) TO snapflare_media_worker;
COMMIT;
