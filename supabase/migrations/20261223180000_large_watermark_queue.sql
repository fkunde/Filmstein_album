-- Germany-only, optional bounded on-demand watermarked large JPEG queue.
BEGIN;
SET LOCAL ROLE snapflare_restore_owner;
CREATE TABLE snapflare_watermark.large_jobs (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),project_id uuid NOT NULL,photo_id text NOT NULL,
 generation uuid NOT NULL,source_file_id uuid NOT NULL,signature text NOT NULL CHECK(length(signature) BETWEEN 1 AND 4096),
 allow_unpublished boolean NOT NULL DEFAULT false,
 status text NOT NULL CHECK(status IN ('queued','processing','completed','failed','retired')),
 attempts integer NOT NULL DEFAULT 0 CHECK(attempts BETWEEN 0 AND 2),failure_code text CHECK(failure_code IN ('unsupported','render_failed')),
 lease_token uuid,lease_until timestamptz,available_at timestamptz NOT NULL DEFAULT now(),
 output_bucket text,output_key text,output_bytes bigint,checksum text,expires_at timestamptz,retire_after timestamptz,
 gc_next_at timestamptz NOT NULL DEFAULT now(),collected_at timestamptz,created_at timestamptz NOT NULL DEFAULT now()
);
-- Keep retirement receipts even if parent photo/album is deleted. This table
-- never grants source access; all delivery joins validate current photo/target.
CREATE UNIQUE INDEX large_jobs_active_identity ON snapflare_watermark.large_jobs(project_id,photo_id,generation,source_file_id,signature) WHERE status<>'retired';
CREATE INDEX large_jobs_queue ON snapflare_watermark.large_jobs(available_at,created_at) WHERE status='queued';
CREATE INDEX large_jobs_expiry ON snapflare_watermark.large_jobs(expires_at) WHERE status='completed';
CREATE INDEX large_jobs_retired_gc ON snapflare_watermark.large_jobs(retire_after,gc_next_at) WHERE status IN ('retired','failed') AND collected_at IS NULL AND checksum IS NOT NULL;
CREATE FUNCTION snapflare_watermark.large_source(pid uuid,photo text) RETURNS uuid
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,snapflare_watermark AS $$
 SELECT f.id FROM public.photo_files f JOIN public.photos p ON p.global_photo_id=f.photo_id AND p.project_id=pid
 JOIN settings c ON c.singleton AND c.bucket=f.bucket_name
 WHERE f.photo_id=photo AND p.metadata->>'bin_id' IS NULL AND f.branch_type='original' AND f.processing_meta->>'bin_id' IS NULL
 AND f.version_no=(SELECT max(d.version_no) FROM public.photo_files d WHERE d.photo_id=photo AND d.branch_type IN ('original','display') AND d.processing_meta->>'bin_id' IS NULL)
 AND EXISTS(SELECT 1 FROM public.photo_files d WHERE d.photo_id=photo AND d.branch_type='display' AND d.version_no=f.version_no AND d.processing_meta->>'bin_id' IS NULL)
 AND f.storage_provider='r2' AND f.mime_type='image/jpeg' AND f.object_key IS NOT NULL
 AND f.file_size_bytes BETWEEN 1 AND 125829120 AND f.width>0 AND f.height>0 AND f.width::bigint*f.height::bigint<=48000000
 ORDER BY f.created_at DESC,f.id DESC LIMIT 1
$$;
CREATE FUNCTION snapflare_watermark.current_large(pid uuid,photo text,signature text,require_published boolean)
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,snapflare_watermark AS $$
 SELECT jsonb_build_object('key',j.output_key,'bytes',j.output_bytes,'sourceFileId',j.source_file_id,'jobId',j.id)
 FROM large_jobs j JOIN targets t ON t.project_id=j.project_id AND t.generation=j.generation AND t.enabled
 JOIN public.photos p ON p.global_photo_id=j.photo_id AND p.project_id=j.project_id
 WHERE j.project_id=pid AND j.photo_id=photo AND j.signature=current_large.signature AND j.status='completed'
 AND j.output_bucket=(SELECT bucket FROM settings WHERE singleton) AND j.expires_at>now()+interval '35 minutes' AND p.metadata->>'bin_id' IS NULL
 AND (require_published IS FALSE OR p.is_published IS TRUE)
 AND j.source_file_id=snapflare_watermark.large_source(pid,photo)
$$;
CREATE FUNCTION snapflare_watermark.enqueue_large(pid uuid,photo text,signature text,require_published boolean)
RETURNS text LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,snapflare_watermark SET lock_timeout='3s' AS $$
DECLARE t targets%ROWTYPE;src uuid;j large_jobs%ROWTYPE;
BEGIN
 IF photo !~ '^[A-Za-z0-9_-]+$' OR signature IS NULL OR length(signature) NOT BETWEEN 1 AND 4096 OR require_published IS NULL THEN RETURN 'unavailable'; END IF;
 PERFORM pg_advisory_xact_lock(734992146::bigint);
 PERFORM 1 FROM public.projects WHERE id=pid FOR SHARE;
 SELECT * INTO t FROM targets WHERE project_id=pid AND enabled FOR SHARE;
 IF NOT FOUND OR NOT EXISTS(SELECT 1 FROM public.photos p WHERE p.global_photo_id=photo AND p.project_id=pid AND p.metadata->>'bin_id' IS NULL AND (require_published IS FALSE OR p.is_published IS TRUE)) THEN RETURN 'unavailable'; END IF;
 src:=snapflare_watermark.large_source(pid,photo);
 IF src IS NULL THEN RETURN 'unavailable'; END IF;
 UPDATE large_jobs SET status='retired',retire_after=greatest(expires_at,now()+interval '45 minutes'),lease_token=NULL,lease_until=NULL
 WHERE project_id=pid AND photo_id=photo AND status IN ('queued','completed','failed')
 AND (generation<>t.generation OR source_file_id<>src OR large_jobs.signature<>enqueue_large.signature OR (status='completed' AND expires_at<=now()+interval '35 minutes'));
 SELECT * INTO j FROM large_jobs WHERE project_id=pid AND photo_id=photo AND generation=t.generation AND source_file_id=src AND large_jobs.signature=enqueue_large.signature AND status<>'retired' FOR UPDATE;
 IF FOUND THEN
  IF require_published IS FALSE AND NOT j.allow_unpublished THEN UPDATE large_jobs SET allow_unpublished=true WHERE id=j.id; END IF;
  RETURN CASE j.status WHEN 'completed' THEN 'ready' WHEN 'failed' THEN CASE WHEN j.failure_code='unsupported' THEN 'unsupported' ELSE 'failed' END ELSE 'pending' END;
 END IF;
 IF (SELECT count(*) FROM large_jobs WHERE status IN ('queued','processing'))>=8 THEN RETURN 'busy'; END IF;
 INSERT INTO large_jobs(project_id,photo_id,generation,source_file_id,signature,allow_unpublished,status)
 VALUES(pid,photo,t.generation,src,signature,NOT require_published,'queued');
 RETURN 'pending';
END $$;
CREATE FUNCTION snapflare_watermark.claim_large()
RETURNS TABLE(job_id uuid,project_id uuid,photo_id text,generation uuid,source_file_id uuid,lease_token uuid,signature text,config jsonb,bucket text,object_key text,bytes bigint,width integer,height integer,source_checksum text)
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,snapflare_watermark SET lock_timeout='3s' AS $$
DECLARE j large_jobs%ROWTYPE;token uuid;
BEGIN
 IF NOT EXISTS(SELECT 1 FROM pg_locks WHERE pid=pg_backend_pid() AND locktype='advisory' AND classid=0 AND objid=734992145 AND objsubid=1 AND mode='ExclusiveLock' AND granted) THEN RAISE EXCEPTION 'worker singleton lock required'; END IF;
 UPDATE large_jobs l SET status=CASE WHEN attempts>=2 THEN 'failed' ELSE 'queued' END,lease_token=NULL,lease_until=NULL,available_at=now()+interval '10 seconds',retire_after=CASE WHEN attempts>=2 THEN now()+interval '45 minutes' ELSE retire_after END WHERE status='processing' AND lease_until<=now();
 -- Only the (at most eight) queued requests need current-source checks
 -- on each loop. Completed expiry retirement is indexed, in batches of five.
 UPDATE large_jobs l SET status='retired',retire_after=greatest(expires_at,now()+interval '45 minutes'),lease_token=NULL,lease_until=NULL
 WHERE l.status='queued' AND NOT EXISTS(SELECT 1 FROM targets t JOIN public.photos p ON p.project_id=t.project_id
    WHERE t.project_id=l.project_id AND t.enabled AND t.generation=l.generation AND p.global_photo_id=l.photo_id AND p.metadata->>'bin_id' IS NULL
    AND (l.allow_unpublished OR p.is_published IS TRUE) AND l.source_file_id=snapflare_watermark.large_source(l.project_id,l.photo_id));
 UPDATE large_jobs l SET status='retired',retire_after=greatest(expires_at,now()+interval '45 minutes')
 WHERE id IN (SELECT expired.id FROM large_jobs expired WHERE expired.status='completed' AND expired.expires_at<=now() ORDER BY expired.expires_at LIMIT 5);
 IF EXISTS(SELECT 1 FROM large_jobs WHERE status='processing') THEN RETURN; END IF;
 SELECT l.* INTO j FROM large_jobs l WHERE l.status='queued' AND l.available_at<=now() ORDER BY l.created_at LIMIT 1 FOR UPDATE SKIP LOCKED;
 IF NOT FOUND THEN RETURN; END IF;
 token:=gen_random_uuid();
 UPDATE large_jobs SET status='processing',attempts=attempts+1,lease_token=token,lease_until=now()+interval '4 minutes' WHERE id=j.id;
 RETURN QUERY SELECT j.id,j.project_id,j.photo_id,j.generation,j.source_file_id,token,j.signature,t.config,f.bucket_name,f.object_key,f.file_size_bytes,f.width,f.height,f.checksum_sha256 FROM targets t JOIN public.photo_files f ON f.id=j.source_file_id WHERE t.project_id=j.project_id AND t.generation=j.generation AND t.enabled;
END $$;
-- Record verified local output identity BEFORE PUT. Even an ambiguous ACK or
-- process exit leaves an exact conditional-cleanup receipt for this job key.
CREATE FUNCTION snapflare_watermark.stage_large(job uuid,lease uuid,key text,bytes bigint,sha text)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,snapflare_watermark AS $$
DECLARE j large_jobs%ROWTYPE; b text;
BEGIN
 IF NOT EXISTS(SELECT 1 FROM pg_locks WHERE pid=pg_backend_pid() AND locktype='advisory' AND classid=0 AND objid=734992145 AND objsubid=1 AND mode='ExclusiveLock' AND granted) THEN RAISE EXCEPTION 'worker singleton lock required'; END IF;
 SELECT * INTO j FROM large_jobs WHERE id=job AND status='processing' AND lease_token=lease AND lease_until>now() FOR UPDATE;
 IF NOT FOUND THEN RETURN false; END IF;
 IF key IS DISTINCT FROM (j.project_id::text||'/'||j.photo_id||'/client-large/'||j.generation::text||'/'||j.source_file_id::text||'-'||j.id::text||'.jpg') OR bytes IS NULL OR bytes NOT BETWEEN 1 AND 67108864 OR sha IS NULL OR sha !~ '^[a-f0-9]{64}$' THEN RAISE EXCEPTION 'invalid large watermark stage'; END IF;
 SELECT bucket INTO b FROM settings WHERE singleton;IF b IS NULL THEN RETURN false;END IF;
 IF j.output_key IS NOT NULL AND (j.output_bucket IS DISTINCT FROM b OR j.output_key<>key OR j.output_bytes<>bytes OR j.checksum<>sha) THEN RETURN false; END IF;
 UPDATE large_jobs SET output_bucket=b,output_key=key,output_bytes=bytes,checksum=sha WHERE id=job;
 RETURN true;
END $$;
CREATE FUNCTION snapflare_watermark.complete_large(job uuid,lease uuid,key text,bytes bigint,sha text,width integer,height integer,render_signature text)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,snapflare_watermark SET lock_timeout='3s' AS $$
DECLARE j large_jobs%ROWTYPE;valid boolean;
BEGIN
 IF NOT EXISTS(SELECT 1 FROM pg_locks WHERE pid=pg_backend_pid() AND locktype='advisory' AND classid=0 AND objid=734992145 AND objsubid=1 AND mode='ExclusiveLock' AND granted) THEN RAISE EXCEPTION 'worker singleton lock required'; END IF;
 SELECT * INTO j FROM large_jobs WHERE id=job;
 IF NOT FOUND OR j.status<>'processing' OR j.lease_token IS DISTINCT FROM lease THEN RETURN false; END IF;
 IF key IS DISTINCT FROM (j.project_id::text||'/'||j.photo_id||'/client-large/'||j.generation::text||'/'||j.source_file_id::text||'-'||j.id::text||'.jpg') OR bytes IS NULL OR bytes NOT BETWEEN 1 AND 67108864 OR sha IS NULL OR sha !~ '^[a-f0-9]{64}$' OR width IS NULL OR height IS NULL OR width<=0 OR height<=0 OR render_signature IS DISTINCT FROM j.signature OR j.output_key IS DISTINCT FROM key OR j.output_bytes IS DISTINCT FROM bytes OR j.checksum IS DISTINCT FROM sha THEN RAISE EXCEPTION 'invalid large watermark publication'; END IF;
 PERFORM 1 FROM public.projects WHERE id=j.project_id FOR SHARE;
 PERFORM 1 FROM targets WHERE project_id=j.project_id FOR SHARE;
 PERFORM 1 FROM public.photos WHERE global_photo_id=j.photo_id FOR SHARE;
 SELECT EXISTS(SELECT 1 FROM targets t JOIN public.photos p ON p.project_id=t.project_id JOIN public.photo_files f ON f.id=j.source_file_id
 WHERE t.project_id=j.project_id AND t.enabled AND t.generation=j.generation AND p.global_photo_id=j.photo_id AND p.metadata->>'bin_id' IS NULL
 AND (j.allow_unpublished OR p.is_published IS TRUE) AND j.source_file_id=snapflare_watermark.large_source(j.project_id,j.photo_id)
 AND j.output_bucket=(SELECT bucket FROM settings WHERE singleton)
 AND ((f.width=complete_large.width AND f.height=complete_large.height) OR (f.width=complete_large.height AND f.height=complete_large.width))) INTO valid;
 -- Even a stale render's uploaded exact output gets a retirement receipt.
 UPDATE large_jobs SET status=CASE WHEN valid AND status='processing' AND lease_until>now() THEN 'completed' ELSE 'retired' END,
 output_key=key,output_bytes=bytes,checksum=sha,expires_at=now()+interval '2 hours',retire_after=now()+interval '45 minutes',lease_token=NULL,lease_until=NULL
 WHERE id=job AND ((status='processing' AND lease_token=lease) OR (status='retired' AND output_key IS NULL));
 RETURN FOUND AND EXISTS(SELECT 1 FROM large_jobs WHERE id=job AND status='completed');
END $$;
CREATE FUNCTION snapflare_watermark.fail_large(job uuid,lease uuid,permanent boolean)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,snapflare_watermark AS $$
BEGIN
 IF NOT EXISTS(SELECT 1 FROM pg_locks WHERE pid=pg_backend_pid() AND locktype='advisory' AND classid=0 AND objid=734992145 AND objsubid=1 AND mode='ExclusiveLock' AND granted) THEN RAISE EXCEPTION 'worker singleton lock required'; END IF;
 UPDATE large_jobs SET status=CASE WHEN permanent OR attempts>=2 THEN 'failed' ELSE 'queued' END,failure_code=CASE WHEN permanent THEN 'unsupported' WHEN attempts>=2 THEN 'render_failed' ELSE NULL END,lease_token=NULL,lease_until=NULL,available_at=now()+interval '10 seconds',retire_after=CASE WHEN permanent OR attempts>=2 THEN now()+interval '45 minutes' ELSE retire_after END
 WHERE id=job AND status='processing' AND lease_token=lease;
END $$;
CREATE FUNCTION snapflare_watermark.large_gc_candidate() RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,snapflare_watermark AS $$
DECLARE j large_jobs%ROWTYPE; b text;
BEGIN
 IF NOT EXISTS(SELECT 1 FROM pg_locks WHERE pid=pg_backend_pid() AND locktype='advisory' AND classid=0 AND objid=734992145 AND objsubid=1 AND mode='ExclusiveLock' AND granted) THEN RAISE EXCEPTION 'worker singleton lock required'; END IF;
 SELECT * INTO j FROM large_jobs l WHERE l.status IN ('retired','failed') AND l.collected_at IS NULL AND l.checksum IS NOT NULL AND l.retire_after<=now() AND l.gc_next_at<=now() ORDER BY l.retire_after LIMIT 1 FOR UPDATE SKIP LOCKED;
 IF NOT FOUND THEN RETURN NULL; END IF;
 b:=j.output_bucket;
 UPDATE large_jobs SET gc_next_at=now()+interval '24 hours' WHERE id=j.id;
 RETURN jsonb_build_object('jobId',j.id,'projectId',j.project_id,'photoId',j.photo_id,'generation',j.generation,'sourceFileId',j.source_file_id,'bucket',b,'key',j.output_key,'bytes',j.output_bytes,'sha',j.checksum);
END $$;
CREATE FUNCTION snapflare_watermark.large_gc_ack(job uuid,key text) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,snapflare_watermark AS $$
DECLARE n integer;
BEGIN
 IF NOT EXISTS(SELECT 1 FROM pg_locks WHERE pid=pg_backend_pid() AND locktype='advisory' AND classid=0 AND objid=734992145 AND objsubid=1 AND mode='ExclusiveLock' AND granted) THEN RAISE EXCEPTION 'worker singleton lock required'; END IF;
 UPDATE large_jobs SET collected_at=now() WHERE id=job AND output_key=key AND status IN ('retired','failed') AND collected_at IS NULL;
 GET DIAGNOSTICS n=ROW_COUNT;RETURN n=1;
END $$;
REVOKE ALL ON ALL TABLES IN SCHEMA snapflare_watermark FROM PUBLIC;
REVOKE ALL ON FUNCTION snapflare_watermark.large_source(uuid,text),snapflare_watermark.current_large(uuid,text,text,boolean),snapflare_watermark.enqueue_large(uuid,text,text,boolean),snapflare_watermark.claim_large(),snapflare_watermark.stage_large(uuid,uuid,text,bigint,text),snapflare_watermark.complete_large(uuid,uuid,text,bigint,text,integer,integer,text),snapflare_watermark.fail_large(uuid,uuid,boolean),snapflare_watermark.large_gc_candidate(),snapflare_watermark.large_gc_ack(uuid,text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION snapflare_watermark.current_large(uuid,text,text,boolean),snapflare_watermark.enqueue_large(uuid,text,text,boolean) TO snapflare_watermark_api;
GRANT EXECUTE ON FUNCTION snapflare_watermark.claim_large(),snapflare_watermark.stage_large(uuid,uuid,text,bigint,text),snapflare_watermark.complete_large(uuid,uuid,text,bigint,text,integer,integer,text),snapflare_watermark.fail_large(uuid,uuid,boolean),snapflare_watermark.large_gc_candidate(),snapflare_watermark.large_gc_ack(uuid,text) TO snapflare_media_worker;
RESET ROLE;
COMMIT;
