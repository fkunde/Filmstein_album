-- Private PG17 worker. Install with writers drained, after 010000..070000.
BEGIN;
SET LOCAL lock_timeout='3s';
CREATE SCHEMA snapflare_direct AUTHORIZATION snapflare_restore_owner;
REVOKE ALL ON SCHEMA snapflare_direct FROM PUBLIC;
SET LOCAL ROLE snapflare_restore_owner;
CREATE TABLE snapflare_direct.work (
 session_id uuid PRIMARY KEY REFERENCES public.upload_sessions(id) ON DELETE CASCADE,
 orig_key uuid NOT NULL DEFAULT gen_random_uuid(), display_key uuid NOT NULL DEFAULT gen_random_uuid(), baseline uuid[], token uuid, deadline timestamptz, attempts int NOT NULL DEFAULT 0,
 available timestamptz NOT NULL DEFAULT now(), snapshot jsonb,
 CHECK(attempts BETWEEN 0 AND 3)
);
CREATE TABLE snapflare_direct.receipts (
 session_id uuid PRIMARY KEY, photo_id text NOT NULL, project_id uuid NOT NULL,
 version_no int NOT NULL, original_id uuid NOT NULL, display_id uuid,
 source_bucket text NOT NULL, source_key text NOT NULL, previous_event uuid,
 committed_at timestamptz NOT NULL DEFAULT now(), staged_removed_at timestamptz
);
CREATE FUNCTION snapflare_direct.live_ids(pid text) RETURNS uuid[]
LANGUAGE sql STABLE SET search_path=pg_catalog AS $$
 SELECT coalesce(array_agg(id ORDER BY id),'{}') FROM public.photo_files
 WHERE photo_id=pid AND processing_meta->>'bin_id' IS NULL
$$;
-- Capture the exact set authorized at initiation. Never silently rebase a retry.
CREATE FUNCTION snapflare_direct.capture() RETURNS trigger LANGUAGE plpgsql
SECURITY DEFINER SET search_path=pg_catalog,snapflare_direct AS $$
BEGIN
 IF coalesce(NEW.upload_source,'') NOT IN ('admin','customer_qr') OR NEW.upload_category LIKE 'legacy-%' THEN RETURN NEW; END IF;
 IF TG_OP='INSERT' THEN
   IF NEW.matched_photo_id IS NOT NULL THEN
     PERFORM 1 FROM public.photos WHERE global_photo_id=NEW.matched_photo_id AND project_id=NEW.project_id AND metadata->>'bin_id' IS NULL FOR UPDATE;
     IF NOT FOUND THEN RAISE EXCEPTION 'invalid target'; END IF;
   END IF;
   INSERT INTO work(session_id,baseline) VALUES(NEW.id,live_ids(NEW.matched_photo_id));
 ELSIF OLD.status='initiated' AND NEW.status='uploaded' AND NEW.matched_photo_id IS NULL THEN
   UPDATE public.photos SET metadata=jsonb_set(jsonb_set(metadata,'{pending_upload,status}','"uploaded"'),'{pending_upload,message}','"Waiting for previews"'),updated_at=now()
    WHERE global_photo_id=NEW.target_photo_id AND project_id=NEW.project_id AND metadata#>>'{pending_upload,session_id}'=NEW.id::text;
   IF NOT FOUND THEN RAISE EXCEPTION 'missing upload placeholder'; END IF;
 ELSIF OLD.status='failed' AND NEW.status='uploaded' THEN
   UPDATE public.photos SET metadata=jsonb_set(jsonb_set(metadata,'{pending_upload,status}','"uploaded"'),'{pending_upload,message}','"Waiting for previews"'),updated_at=now()
    WHERE global_photo_id=NEW.target_photo_id AND metadata#>>'{pending_upload,session_id}'=NEW.id::text;
   UPDATE work SET token=NULL,deadline=NULL,attempts=0,available=now() WHERE session_id=NEW.id;
 END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER snapflare_direct_capture AFTER INSERT OR UPDATE OF status ON public.upload_sessions
FOR EACH ROW EXECUTE FUNCTION snapflare_direct.capture();
DO $$ BEGIN
 IF EXISTS(SELECT 1 FROM public.upload_sessions WHERE upload_source IN ('admin','customer_qr') AND status IN ('initiated','processing','uploaded')) THEN
   RAISE EXCEPTION 'drain in-flight uploads first';
 END IF;
END $$;
CREATE FUNCTION snapflare_direct.assert_worker() RETURNS void LANGUAGE plpgsql SET search_path=pg_catalog AS $$
BEGIN
 IF NOT EXISTS(SELECT 1 FROM pg_locks WHERE pid=pg_backend_pid() AND locktype='advisory' AND classid=0 AND objid=734992145 AND objsubid=1 AND mode='ExclusiveLock' AND granted)
 THEN RAISE EXCEPTION 'singleton required'; END IF;
END $$;
CREATE FUNCTION snapflare_direct.fail(sid uuid,lease uuid,terminal boolean) RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,snapflare_direct AS $$
DECLARE n int; result text; target text;
BEGIN
 PERFORM assert_worker();
 SELECT target_photo_id INTO target FROM public.upload_sessions WHERE id=sid AND status='processing' FOR UPDATE;
 IF NOT FOUND THEN
   IF EXISTS(SELECT 1 FROM receipts WHERE session_id=sid) THEN RETURN 'completed'; END IF;
   UPDATE work SET token=NULL,deadline=NULL WHERE session_id=sid AND token=lease;
   RETURN 'stale';
 END IF;
 UPDATE work SET token=NULL,deadline=NULL,available=now()+make_interval(secs=>attempts*5)
 WHERE session_id=sid AND token=lease RETURNING attempts INTO n;
 IF NOT FOUND THEN RETURN 'stale'; END IF;
 result:=CASE WHEN terminal OR n>=3 THEN 'failed' ELSE 'uploaded' END;
 UPDATE public.upload_sessions SET status=result,processing_error=CASE WHEN result='failed' THEN 'Media processing failed' END WHERE id=sid;
 IF result='failed' THEN
  UPDATE public.photos SET metadata=jsonb_set(jsonb_set(metadata,'{pending_upload,status}','"failed"'),'{pending_upload,message}','"Media processing failed"'),updated_at=now()
   WHERE global_photo_id=target AND metadata#>>'{pending_upload,session_id}'=sid::text;
 END IF;
 RETURN result;
END $$;
CREATE FUNCTION snapflare_direct.claim(requested uuid, free_bytes bigint) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,snapflare_direct AS $$
DECLARE s public.upload_sessions%ROWTYPE; w work%ROWTYPE; lease uuid:=gen_random_uuid(); prefs jsonb;
BEGIN
 PERFORM assert_worker();
 IF NOT EXISTS(SELECT 1 FROM snapflare_watermark.settings WHERE singleton) THEN RAISE EXCEPTION 'configure bucket first'; END IF;
 -- Abandoned browser handshakes must not block a checksum forever.
 WITH expired AS (
   UPDATE public.upload_sessions SET status='failed',processing_error='Upload expired'
   WHERE id IN (SELECT u.id FROM public.upload_sessions u JOIN work j ON j.session_id=u.id
     WHERE u.status='initiated' AND u.updated_at<now()-interval '2 hours' ORDER BY u.updated_at LIMIT 8 FOR UPDATE OF u SKIP LOCKED)
   RETURNING id,target_photo_id
 )
 UPDATE public.photos p SET metadata=jsonb_set(jsonb_set(p.metadata,'{pending_upload,status}','"failed"'),'{pending_upload,message}','"Upload expired"'),updated_at=now()
 FROM expired e WHERE p.global_photo_id=e.target_photo_id AND p.metadata#>>'{pending_upload,session_id}'=e.id::text;
 FOR w IN SELECT * FROM work WHERE token IS NOT NULL AND deadline<=clock_timestamp() LIMIT 8 LOOP
   PERFORM fail(w.session_id,w.token,false);
 END LOOP;
 IF EXISTS(SELECT 1 FROM work WHERE token IS NOT NULL) THEN RETURN NULL; END IF;
 SELECT u.* INTO s FROM public.upload_sessions u JOIN work j ON j.session_id=u.id
 WHERE u.status='uploaded' AND (requested IS NULL OR u.id=requested) AND j.available<=now() AND j.attempts<3
 ORDER BY u.created_at,u.id LIMIT 1 FOR UPDATE OF u SKIP LOCKED;
 IF NOT FOUND THEN RETURN NULL; END IF;
 -- Don't spend a retry on temporary disk pressure. Oversize jobs must
 -- still reach the bounded invalid-input handler instead of blocking the FIFO.
 IF s.file_size_bytes BETWEEN 1 AND 1072693248 AND
    s.file_size_bytes + (CASE WHEN s.file_name ~* '\.(cr2|cr3|nef|arw|dng|raf|rw2|orf|pef|srw)$' THEN 0 ELSE 134217728 END) <= 1072693248 AND
    s.file_size_bytes + (CASE WHEN s.file_name ~* '\.(cr2|cr3|nef|arw|dng|raf|rw2|orf|pef|srw)$' THEN 0 ELSE 134217728 END) + 269484032 > coalesce(free_bytes,0)
 THEN RETURN jsonb_build_object('pressure',true); END IF;
 SELECT visual_settings INTO prefs FROM public.projects WHERE id=s.project_id;
 UPDATE public.upload_sessions SET status='processing',processing_error=NULL WHERE id=s.id RETURNING * INTO s;
 UPDATE work SET token=lease,deadline=now()+interval '6 minutes',attempts=attempts+1,
   snapshot=jsonb_build_object('session',to_jsonb(s),'preferences',prefs) WHERE session_id=s.id RETURNING * INTO w;
 RETURN jsonb_build_object('originalKey',w.orig_key,'displayKey',w.display_key,'session',to_jsonb(s),'lease',lease,'preferences',prefs);
END $$;
CREATE INDEX direct_inflight ON snapflare_direct.work(deadline) WHERE token IS NOT NULL;
CREATE FUNCTION snapflare_direct.publish(sid uuid,lease uuid,outputs jsonb,immediate boolean)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,snapflare_direct SET lock_timeout='3s' AS $$
DECLARE s public.upload_sessions%ROWTYPE; w work%ROWTYPE; p public.photos%ROWTYPE;
 prefs jsonb; replacing boolean; existing boolean; raw boolean; ver int; eid uuid;
 b text; a jsonb; fid uuid; orig uuid; thumb uuid; disp uuid; expected text; fname text;
BEGIN
 PERFORM assert_worker();
 SELECT * INTO STRICT s FROM public.upload_sessions WHERE id=sid AND status='processing' FOR UPDATE;
 SELECT * INTO STRICT w FROM work WHERE session_id=sid AND token=lease FOR UPDATE;
 SELECT visual_settings INTO STRICT prefs FROM public.projects WHERE id=s.project_id FOR SHARE;
 IF w.deadline<=clock_timestamp() OR w.snapshot IS DISTINCT FROM jsonb_build_object('session',to_jsonb(s),'preferences',prefs)
 OR s.source_bucket_name IS NULL OR s.source_object_key IS NULL OR s.target_photo_id !~ '^[A-Za-z0-9_-]+$'
 OR s.source_bucket_name IS DISTINCT FROM (SELECT bucket FROM snapflare_watermark.settings WHERE singleton) THEN RAISE EXCEPTION 'stale upload'; END IF;
 SELECT * INTO STRICT p FROM public.photos WHERE global_photo_id=s.target_photo_id AND project_id=s.project_id AND metadata->>'bin_id' IS NULL FOR UPDATE;
 PERFORM 1 FROM public.photo_files WHERE photo_id=p.global_photo_id ORDER BY id FOR UPDATE;
 IF w.baseline IS DISTINCT FROM live_ids(p.global_photo_id) THEN RAISE EXCEPTION 'target changed'; END IF;
 replacing:=s.upload_decision IS NOT DISTINCT FROM 'overwrite';
 existing:=replacing OR s.classification='retouch_upload';
 IF existing THEN
   IF s.upload_source IS DISTINCT FROM 'admin' OR s.matched_photo_id IS DISTINCT FROM p.global_photo_id OR cardinality(w.baseline)=0
     OR (replacing AND (s.classification IS DISTINCT FROM 'duplicate_original' OR s.upload_category IS DISTINCT FROM 'overwrite-original'))
     OR (NOT replacing AND s.upload_category IS DISTINCT FROM 'retouch') THEN RAISE EXCEPTION 'invalid replacement'; END IF;
 ELSIF s.classification IS DISTINCT FROM 'new_original' OR s.matched_photo_id IS NOT NULL OR s.upload_decision IS NOT NULL
   OR cardinality(w.baseline)<>0 OR p.metadata#>>'{pending_upload,session_id}' IS DISTINCT FROM sid::text
   THEN RAISE EXCEPTION 'placeholder changed'; END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended(s.project_id::text||':'||s.checksum_sha256,0));
 IF EXISTS(SELECT 1 FROM public.photo_files f JOIN public.photos ph ON ph.global_photo_id=f.photo_id
 WHERE ph.project_id=s.project_id AND f.checksum_sha256=s.checksum_sha256 AND f.processing_meta->>'bin_id' IS NULL
 AND NOT (replacing AND f.photo_id=p.global_photo_id)) THEN RAISE EXCEPTION 'duplicate'; END IF;
 SELECT coalesce(max(version_no),0)+1 INTO ver FROM public.photo_files WHERE photo_id=p.global_photo_id;
 raw:=s.file_name ~* '\.(cr2|cr3|nef|arw|dng|raf|rw2|orf|pef|srw)$';
 IF raw AND existing THEN RAISE EXCEPTION 'cannot replace an image with RAW only'; END IF;
 FOREACH b IN ARRAY (CASE WHEN raw THEN ARRAY['raw'] ELSE ARRAY['original','thumb','display'] END) LOOP
   a:=outputs->b;
   expected:=s.project_id::text||'/'||p.global_photo_id||'/'||b||'/'||CASE b WHEN 'thumb' THEN sid::text||'.jpg' WHEN 'display' THEN w.display_key::text||'.jpg' ELSE w.orig_key::text||'.bin' END;
   IF a IS NULL OR a->>'key' IS DISTINCT FROM expected OR coalesce(a->>'checksumSha256','') !~ '^[a-f0-9]{64}$'
     OR coalesce((a->>'bytes')::bigint,0) NOT BETWEEN 1 AND 1073741824
     OR (NOT raw AND (coalesce((a->>'width')::int,0)<=0 OR coalesce((a->>'height')::int,0)<=0 OR (a->>'width')::bigint*(a->>'height')::bigint>48000000))
     OR (b IN ('raw','original') AND ((a->>'bytes')::bigint<>s.file_size_bytes OR a->>'checksumSha256' IS DISTINCT FROM s.checksum_sha256))
     THEN RAISE EXCEPTION 'invalid output'; END IF;
   fname:=CASE WHEN b IN ('thumb','display') THEN regexp_replace(s.file_name,'\.[^.]+$','')||'_v'||ver||'.jpg' ELSE s.file_name END;
   INSERT INTO public.photo_files(photo_id,branch_type,version_no,variant_type,file_name,original_file_name,storage_provider,bucket_name,object_key,mime_type,file_size_bytes,width,height,checksum_sha256,exif,processing_meta)
   VALUES(p.global_photo_id,b,ver,1,fname,s.file_name,'r2',s.source_bucket_name,expected,
     CASE WHEN b IN ('thumb','display') THEN 'image/jpeg' ELSE a->>'mime' END,(a->>'bytes')::bigint,
     (a->>'width')::int,(a->>'height')::int,a->>'checksumSha256',coalesce(a->'exif','{}'),
     jsonb_build_object('session_id',sid,'preset',CASE WHEN b='thumb' THEN 'thumb-400px-100kb' ELSE s.display_preset END)) RETURNING id INTO fid;
   CASE b WHEN 'thumb' THEN thumb:=fid; WHEN 'display' THEN disp:=fid; ELSE orig:=fid; END CASE;
 END LOOP;
 -- Soft retirement only. Files and copy references stay registered for restore.
 IF replacing THEN
   eid:=gen_random_uuid();
   INSERT INTO public.project_events(id,project_id,actor,action,photo_id,file_name)
   VALUES(eid,s.project_id,coalesce(s.created_by_admin_user_id::text,'media-worker'),'trash',p.global_photo_id,s.file_name);
   UPDATE public.photo_files SET processing_meta=coalesce(processing_meta,'{}')||jsonb_build_object('bin_id',eid),updated_at=now()
     WHERE photo_id=p.global_photo_id AND id=ANY(w.baseline);
 END IF;
 UPDATE public.photos SET original_file_id=orig,retouched_file_id=disp,
   metadata=CASE WHEN existing THEN metadata ELSE metadata-'pending_upload' END,
   is_published=CASE WHEN existing THEN is_published WHEN s.upload_source='customer_qr' THEN s.customer_public_consent IS TRUE
     WHEN s.upload_source='admin' AND s.upload_category IN ('publish-new','publish-immediate') AND immediate IS TRUE AND disp IS NOT NULL THEN true ELSE is_published END,
   updated_at=now() WHERE global_photo_id=p.global_photo_id;
 INSERT INTO receipts(session_id,photo_id,project_id,version_no,original_id,display_id,source_bucket,source_key,previous_event)
 VALUES(sid,p.global_photo_id,s.project_id,ver,orig,disp,s.source_bucket_name,s.source_object_key,eid);
 UPDATE public.upload_sessions SET status='completed',completed_at=now(),result_photo_id=p.global_photo_id,
   result_original_file_id=orig,result_thumb_file_id=thumb,result_display_file_id=disp,next_version_no=ver WHERE id=sid;
 DELETE FROM work WHERE session_id=sid;
 RETURN jsonb_build_object('photoId',p.global_photo_id,'originalFileId',orig,'displayFileId',disp,'thumbFileId',thumb,'version',ver);
END $$;
REVOKE ALL ON ALL FUNCTIONS IN SCHEMA snapflare_direct FROM PUBLIC;
REVOKE ALL ON ALL TABLES IN SCHEMA snapflare_direct FROM PUBLIC;
RESET ROLE;
GRANT USAGE ON SCHEMA snapflare_direct TO snapflare_media_worker;
GRANT EXECUTE ON FUNCTION snapflare_direct.claim(uuid,bigint),snapflare_direct.fail(uuid,uuid,boolean),snapflare_direct.publish(uuid,uuid,jsonb,boolean) TO snapflare_media_worker;
CREATE OR REPLACE FUNCTION public.snapflare_guard_upload_claim_v1()
RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog, public AS $$
BEGIN
  IF NEW.status NOT IN ('initiated','uploaded','processing') THEN RETURN NEW; END IF;
  IF TG_OP='UPDATE' AND OLD.status IN ('initiated','uploaded','processing') THEN RETURN NEW; END IF;
  -- Same ordering for every caller; a hash collision merely serializes extra work.
  PERFORM pg_advisory_xact_lock(hashtextextended(NEW.project_id::text || ':' || NEW.checksum_sha256, 0));
  IF EXISTS (SELECT 1 FROM public.upload_sessions s WHERE s.project_id=NEW.project_id AND s.checksum_sha256=NEW.checksum_sha256 AND s.id IS DISTINCT FROM NEW.id AND s.status IN ('initiated','uploaded','processing')) THEN
    RAISE EXCEPTION 'active upload already exists' USING ERRCODE='23505', CONSTRAINT='upload_active_checksum_claim';
  END IF;
  -- Check after active sessions: completed sessions have already published their
  -- file row, so a completion occurring between the two checks is safe.
  IF NOT (coalesce(NEW.upload_source='admin' AND NEW.upload_decision='overwrite' AND NEW.upload_category='overwrite-original'
     AND NEW.classification='duplicate_original' AND NEW.target_photo_id=NEW.matched_photo_id
     AND COALESCE(NULLIF(current_setting('request.jwt.claims',true),''),'{}')::jsonb->'sf_direct_overwrite'
       =jsonb_build_object('project_id',NEW.project_id::text,'checksum',NEW.checksum_sha256,'photo_id',NEW.matched_photo_id),false)
     OR COALESCE(NEW.upload_source,'')='ftp' AND COALESCE(NEW.upload_category,'')='legacy-explicit-existing' AND COALESCE(COALESCE(NULLIF(current_setting('request.jwt.claims',true),''),'{}')::jsonb->'sf_legacy_claim' = jsonb_build_object('project_id', NEW.project_id::text, 'checksum', NEW.checksum_sha256, 'photo_id', NEW.matched_photo_id), false)) AND EXISTS (SELECT 1 FROM public.photo_files f JOIN public.photos p ON p.global_photo_id=f.photo_id WHERE p.project_id=NEW.project_id AND f.checksum_sha256=NEW.checksum_sha256 AND (f.processing_meta->>'bin_id') IS NULL) THEN
    RAISE EXCEPTION 'checksum already exists' USING ERRCODE='23505', CONSTRAINT='upload_canonical_checksum_claim';
  END IF;
  RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION public.snapflare_guard_upload_claim_v1() FROM PUBLIC;

CREATE FUNCTION public.snapflare_direct_ready() RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog AS $$
 SELECT public.snapflare_upload_claims_ready() AND EXISTS(SELECT 1 FROM pg_trigger WHERE tgrelid='public.upload_sessions'::regclass
   AND tgname='snapflare_direct_capture' AND tgenabled IN ('O','A') AND tgfoid='snapflare_direct.capture()'::regprocedure)
   AND EXISTS(SELECT 1 FROM snapflare_watermark.settings WHERE singleton)
$$;
ALTER FUNCTION public.snapflare_direct_ready() OWNER TO snapflare_restore_owner;
REVOKE ALL ON FUNCTION public.snapflare_direct_ready() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.snapflare_upload_claims_ready() TO snapflare_restore_owner;
GRANT EXECUTE ON FUNCTION public.snapflare_direct_ready() TO anon;
COMMIT;
