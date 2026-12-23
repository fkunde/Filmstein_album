-- PG17. Install before enabling the capable browser, with normal guards active.
-- Reuse the durable private work.orig_key. No copy, move, or delete. A receipt
-- registration tombstone survives later project/photo/account deletion.
BEGIN;
SET LOCAL lock_timeout='3s';
SET LOCAL ROLE snapflare_restore_owner;
CREATE TABLE snapflare_direct.canonical_intake (
 session_id uuid PRIMARY KEY,
 project_id uuid NOT NULL,
 photo_id text NOT NULL CHECK(photo_id ~ '^[A-Za-z0-9_-]+$'),
 actor_id uuid NOT NULL,
 bucket text NOT NULL,
 object_key text NOT NULL UNIQUE,
 file_name text NOT NULL,
 bytes bigint NOT NULL CHECK(bytes>0 AND bytes<=1073741824),
 sha text NOT NULL CHECK(sha ~ '^[a-f0-9]{64}$'),
 bound_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 signed_until timestamptz NOT NULL,
 registered_at timestamptz,
 original_id uuid,
 CHECK((registered_at IS NULL)=(original_id IS NULL))
);
REVOKE ALL ON snapflare_direct.canonical_intake FROM PUBLIC;
CREATE INDEX canonical_intake_recovery ON snapflare_direct.canonical_intake(signed_until) WHERE registered_at IS NULL;

-- Only the purpose-specific internal JWT minted after project/session auth
-- is accepted. No exposure of work.orig_key from a generic anon request.
CREATE FUNCTION public.snapflare_prepare_canonical_original(sid uuid,pid uuid,actor uuid)
RETURNS text LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,snapflare_direct SET lock_timeout='3s' AS $$
DECLARE s public.upload_sessions%ROWTYPE; w work%ROWTYPE; c canonical_intake%ROWTYPE; k text; branch text;
BEGIN
 IF sid IS NULL OR pid IS NULL OR actor IS NULL OR
    coalesce(nullif(current_setting('request.jwt.claims',true),'')::jsonb->'sf_canonical_intake','null'::jsonb)
        IS DISTINCT FROM jsonb_build_object('session_id',sid::text,'project_id',pid::text,'actor_id',actor::text)
 THEN RAISE EXCEPTION 'canonical scope refused'; END IF;
 SELECT * INTO STRICT s FROM public.upload_sessions
 WHERE id=sid AND project_id=pid AND created_by_admin_user_id=actor AND status='initiated'
   AND upload_source='admin' FOR UPDATE;
 SELECT * INTO STRICT w FROM work WHERE session_id=sid AND token IS NULL AND attempts=0 FOR UPDATE;
 IF s.target_photo_id IS NULL OR s.target_photo_id !~ '^[A-Za-z0-9_-]+$'
    OR s.checksum_sha256 !~ '^[a-f0-9]{64}$' OR s.file_size_bytes NOT BETWEEN 1 AND 1073741824
    OR s.source_bucket_name IS NULL OR s.source_bucket_name IS DISTINCT FROM (SELECT bucket FROM snapflare_watermark.settings WHERE singleton)
    OR coalesce(s.upload_category,'') LIKE 'legacy-%'
    OR s.classification NOT IN ('new_original','retouch_upload','duplicate_original')
    OR s.source_public_url IS NOT NULL
 THEN RAISE EXCEPTION 'canonical session unavailable'; END IF;
 IF NOT EXISTS(SELECT FROM public.photos p WHERE p.global_photo_id=s.target_photo_id AND p.project_id=pid AND p.metadata->>'bin_id' IS NULL
   AND (s.matched_photo_id=p.global_photo_id OR (s.matched_photo_id IS NULL AND p.metadata#>>'{pending_upload,session_id}'=sid::text))) THEN
   RAISE EXCEPTION 'canonical target unavailable'; END IF;
 branch:=CASE WHEN s.file_name ~* '\.(cr2|cr3|nef|arw|dng|raf|rw2|orf|pef|srw)$' THEN 'raw' ELSE 'original' END;
 IF branch='raw' AND s.matched_photo_id IS NOT NULL THEN RAISE EXCEPTION 'invalid canonical raw replacement'; END IF;
 k:=pid::text||'/'||s.target_photo_id||'/'||branch||'/'||w.orig_key::text||'.bin';
 SELECT * INTO c FROM canonical_intake WHERE session_id=sid FOR UPDATE;
 IF FOUND THEN
   IF c.registered_at IS NOT NULL OR c.project_id<>pid OR c.actor_id<>actor OR c.object_key<>k OR c.bucket<>s.source_bucket_name
      OR c.photo_id<>s.target_photo_id OR c.file_name<>s.file_name OR c.bytes<>s.file_size_bytes OR c.sha<>s.checksum_sha256
      OR s.source_object_key IS DISTINCT FROM k THEN RAISE EXCEPTION 'canonical binding changed'; END IF;
   UPDATE canonical_intake SET signed_until=greatest(signed_until,clock_timestamp()+interval '20 minutes') WHERE session_id=sid;
   -- Keep the initiated-session inactivity guard in sync with a fresh URL.
   UPDATE public.upload_sessions SET updated_at=clock_timestamp() WHERE id=sid;
   RETURN k;
 END IF;
 IF s.source_object_key IS NOT NULL OR EXISTS(SELECT FROM public.photo_files f WHERE f.storage_provider='r2' AND f.bucket_name=s.source_bucket_name AND f.object_key=k)
   THEN RAISE EXCEPTION 'canonical object already bound'; END IF;
 INSERT INTO canonical_intake(session_id,project_id,photo_id,actor_id,bucket,object_key,file_name,bytes,sha,signed_until)
 VALUES(sid,pid,s.target_photo_id,actor,s.source_bucket_name,k,s.file_name,s.file_size_bytes,s.checksum_sha256,clock_timestamp()+interval '20 minutes');
 -- Lifetime is deliberately longer than the 15 minute signature and 60 s API
 -- JWT. The key stays immutable even if the feature flag is disabled.
 UPDATE public.upload_sessions SET source_object_key=k,source_public_url=NULL WHERE id=sid;
 RETURN k;
END $$;
REVOKE ALL ON FUNCTION public.snapflare_prepare_canonical_original(uuid,uuid,uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.snapflare_prepare_canonical_original(uuid,uuid,uuid) TO anon;

CREATE FUNCTION snapflare_direct.freeze_canonical_intake() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,snapflare_direct AS $$
DECLARE c canonical_intake%ROWTYPE;
BEGIN
 SELECT * INTO c FROM canonical_intake WHERE session_id=OLD.id;
 IF NOT FOUND THEN RETURN NEW; END IF;
 IF NEW.id<>c.session_id OR NEW.project_id<>c.project_id
   OR NEW.target_photo_id IS DISTINCT FROM c.photo_id OR NEW.source_bucket_name IS DISTINCT FROM c.bucket
   OR NEW.source_object_key IS DISTINCT FROM c.object_key OR NEW.source_public_url IS NOT NULL
   OR NEW.file_name<>c.file_name OR NEW.file_size_bytes<>c.bytes OR NEW.checksum_sha256<>c.sha OR NEW.upload_source IS DISTINCT FROM 'admin'
 THEN RAISE EXCEPTION 'canonical source is immutable'; END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER snapflare_canonical_intake_frozen BEFORE UPDATE OF id,project_id,target_photo_id,source_bucket_name,source_object_key,source_public_url,file_name,file_size_bytes,checksum_sha256,upload_source ON public.upload_sessions
 FOR EACH ROW EXECUTE FUNCTION snapflare_direct.freeze_canonical_intake();
ALTER TABLE public.upload_sessions ENABLE ALWAYS TRIGGER snapflare_canonical_intake_frozen;

-- Called after the worker claims a session, before accessing a canonical source.
-- Legacy keys still use the existing fallback and do not call this function.
CREATE FUNCTION snapflare_direct.assert_canonical_source(sid uuid,lease uuid) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,snapflare_direct AS $$
BEGIN
 PERFORM assert_worker();
 RETURN EXISTS(SELECT FROM canonical_intake c JOIN public.upload_sessions u ON u.id=c.session_id
 JOIN work w ON w.session_id=c.session_id WHERE c.session_id=sid AND c.registered_at IS NULL
   AND w.token=lease AND w.deadline>clock_timestamp() AND u.status='processing' AND u.project_id=c.project_id
   AND u.target_photo_id=c.photo_id AND u.source_bucket_name=c.bucket AND u.source_object_key=c.object_key
   AND u.file_size_bytes=c.bytes AND u.checksum_sha256=c.sha
   AND c.object_key=c.project_id::text||'/'||c.photo_id||'/'||
       CASE WHEN c.file_name ~* '\.(cr2|cr3|nef|arw|dng|raf|rw2|orf|pef|srw)$' THEN 'raw' ELSE 'original' END||'/'||w.orig_key::text||'.bin');
END $$;
REVOKE ALL ON FUNCTION snapflare_direct.assert_canonical_source(uuid,uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION snapflare_direct.assert_canonical_source(uuid,uuid) TO snapflare_media_worker;

-- The existing publish function writes photo_files and receipts in the same
-- transaction. Register the permanent provenance here, or abort that commit.
CREATE FUNCTION snapflare_direct.register_canonical_intake() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,snapflare_direct AS $$
DECLARE c canonical_intake%ROWTYPE; f public.photo_files%ROWTYPE;
BEGIN
 SELECT * INTO STRICT f FROM public.photo_files WHERE id=NEW.original_id;
 SELECT * INTO c FROM canonical_intake WHERE session_id=NEW.session_id FOR UPDATE;
 IF NOT FOUND THEN
   IF NEW.source_key=f.object_key AND NEW.source_bucket=f.bucket_name THEN RAISE EXCEPTION 'missing canonical binding'; END IF;
   RETURN NEW;
 END IF;
 IF c.registered_at IS NOT NULL OR NEW.project_id<>c.project_id OR NEW.photo_id<>c.photo_id
   OR NEW.source_bucket<>c.bucket OR NEW.source_key<>c.object_key
   OR f.photo_id IS DISTINCT FROM c.photo_id OR f.object_key IS DISTINCT FROM c.object_key OR f.bucket_name IS DISTINCT FROM c.bucket
   OR f.checksum_sha256 IS DISTINCT FROM c.sha OR f.file_size_bytes IS DISTINCT FROM c.bytes OR f.storage_provider IS DISTINCT FROM 'r2'
   OR f.branch_type NOT IN ('raw','original') OR f.processing_meta->>'session_id' IS DISTINCT FROM c.session_id::text
 THEN RAISE EXCEPTION 'canonical publication mismatch'; END IF;
 UPDATE canonical_intake SET registered_at=clock_timestamp(),original_id=NEW.original_id WHERE session_id=NEW.session_id;
 RETURN NEW;
END $$;
CREATE TRIGGER snapflare_canonical_intake_registered AFTER INSERT ON snapflare_direct.receipts
 FOR EACH ROW EXECUTE FUNCTION snapflare_direct.register_canonical_intake();
ALTER TABLE snapflare_direct.receipts ENABLE ALWAYS TRIGGER snapflare_canonical_intake_registered;

-- Operator audit only: even a never-acknowledged R2 original may be the
-- user's only copy. No collector, delete action, or public/worker grant.
CREATE VIEW snapflare_direct.canonical_recovery_candidates AS
 SELECT c.session_id,c.project_id,c.photo_id,c.bucket,c.object_key,c.bytes,c.sha,c.bound_at,
   c.signed_until,u.status,u.processing_error,u.updated_at
 FROM snapflare_direct.canonical_intake c
 LEFT JOIN public.upload_sessions u ON u.id=c.session_id
 WHERE c.registered_at IS NULL AND c.signed_until<=clock_timestamp()-interval '24 hours'
 AND (u.id IS NULL OR (u.status='failed' AND u.updated_at<=clock_timestamp()-interval '24 hours'))
 AND NOT EXISTS(SELECT FROM snapflare_direct.receipts r WHERE r.session_id=c.session_id)
 AND NOT EXISTS(SELECT FROM snapflare_direct.work w WHERE w.session_id=c.session_id AND w.token IS NOT NULL)
 AND NOT EXISTS(SELECT FROM public.photo_files f WHERE f.storage_provider='r2' AND f.bucket_name=c.bucket AND f.object_key=c.object_key)
 AND NOT EXISTS(SELECT FROM public.photo_file_copies f WHERE f.storage_provider='r2' AND f.storage_key=c.object_key)
 AND NOT EXISTS(SELECT FROM public.upload_sessions other WHERE other.id<>c.session_id AND other.source_bucket_name=c.bucket AND other.source_object_key=c.object_key);
REVOKE ALL ON snapflare_direct.canonical_recovery_candidates FROM PUBLIC;
REVOKE ALL ON FUNCTION snapflare_direct.freeze_canonical_intake(),snapflare_direct.register_canonical_intake() FROM PUBLIC;
RESET ROLE;
COMMIT;
NOTIFY pgrst,'reload schema';
