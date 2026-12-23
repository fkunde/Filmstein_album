-- PG17, after 01..10. Drain writers during installation/backfill. GC is opt-in.
BEGIN;
SET LOCAL lock_timeout='3s';
CREATE SCHEMA snapflare_gc AUTHORIZATION snapflare_restore_owner;
REVOKE ALL ON SCHEMA snapflare_gc FROM PUBLIC;
SET LOCAL ROLE snapflare_restore_owner;
SET LOCAL search_path=pg_catalog,snapflare_gc;

-- A token is the immutable generated suffix, or the whole upload session
-- namespace (not a user filename). Even references in the bin count.
CREATE TABLE snapflare_gc.gate(
 token text PRIMARY KEY, refs bigint NOT NULL CHECK(refs>=0),
 sealed_at timestamptz, etag text, victim text, removed_at timestamptz,
 CHECK(sealed_at IS NULL OR (refs=0 AND victim IS NOT NULL AND etag IS NOT NULL))
);
-- Only attested, previously committed previews. No guessing at old R2 keys.
CREATE TABLE snapflare_gc.proof(
 job uuid PRIMARY KEY, victim text NOT NULL, bytes bigint NOT NULL, sha text NOT NULL
);
CREATE FUNCTION snapflare_gc.replaced() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER
 SET search_path=pg_catalog,snapflare_gc AS $$
BEGIN
 IF OLD.branch_type='client_preview' AND NEW.branch_type='client_preview' AND OLD.object_key<>NEW.object_key
    AND OLD.storage_provider='r2' AND OLD.processing_meta->>'bin_id' IS NULL
    AND OLD.checksum_sha256 ~ '^[0-9a-f]{64}$' AND OLD.file_size_bytes>0 THEN
   INSERT INTO proof SELECT g.origin_job_id,OLD.object_key,OLD.file_size_bytes,OLD.checksum_sha256
     FROM snapflare_watermark.garbage g WHERE g.reason='superseded_generated' AND g.origin_job_id IS NOT NULL
     AND g.bucket=OLD.bucket_name AND g.object_key=OLD.object_key ON CONFLICT DO NOTHING;
 END IF;
 RETURN NULL;
END $$;
CREATE TRIGGER snapflare_gc_replaced AFTER UPDATE OF object_key ON public.photo_files
 FOR EACH ROW EXECUTE FUNCTION snapflare_gc.replaced();

CREATE TABLE snapflare_gc.watched(rel regclass PRIMARY KEY);
CREATE FUNCTION snapflare_gc.tokens(doc text) RETURNS SETOF text
 LANGUAGE plpgsql IMMUTABLE STRICT SET search_path=pg_catalog AS $$
DECLARE m text[]; i int;
BEGIN
 IF strpos(doc,'uploads')=0 AND strpos(doc,'client-preview')=0 AND strpos(doc,'%')=0 THEN RETURN; END IF;
 -- Normalize URL-encoded ASCII components in CDN URLs (including nested URLs).
 FOR i IN 1..3 LOOP
   EXIT WHEN strpos(doc,'%')=0;
   FOR m IN SELECT DISTINCT x FROM regexp_matches(doc,'%([2-7][[:xdigit:]])','g') x LOOP
     doc:=replace(doc,'%'||m[1],chr(get_byte(decode(m[1],'hex'),0)));
   END LOOP;
 END LOOP;
 RETURN QUERY SELECT DISTINCT x[1] FROM regexp_matches(doc,
  '(uploads/[a-f0-9-]{36}/[a-f0-9-]{36}|client-preview/[a-f0-9-]{36}/[a-f0-9-]{36}-[a-f0-9-]{36}[.]jpg)','g') x;
END $$;

CREATE FUNCTION snapflare_gc.track() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER
 SET search_path=pg_catalog,snapflare_gc AS $$
DECLARE before_keys text[]:='{}'; after_keys text[]:='{}'; k text;
BEGIN
 IF TG_OP<>'INSERT' THEN before_keys:=ARRAY(SELECT tokens(to_jsonb(OLD)::text)); END IF;
 IF TG_OP<>'DELETE' THEN after_keys:=ARRAY(SELECT tokens(to_jsonb(NEW)::text)); END IF;
 FOREACH k IN ARRAY before_keys LOOP
   IF NOT k=ANY(after_keys) THEN
     UPDATE gate SET refs=refs-1 WHERE token=k AND refs>0;
     IF NOT FOUND THEN RAISE EXCEPTION 'inconsistent media reference ledger'; END IF;
   END IF;
 END LOOP;
 FOREACH k IN ARRAY after_keys LOOP
   IF NOT k=ANY(before_keys) THEN
     INSERT INTO gate AS g(token,refs) VALUES(k,1)
       ON CONFLICT(token) DO UPDATE SET refs=g.refs+1 WHERE g.sealed_at IS NULL;
     IF NOT FOUND THEN RAISE EXCEPTION 'retired media namespace'; END IF;
   END IF;
 END LOOP;
 RETURN NULL;
END $$;

-- Build counts exactly once, with triggers and locks in the same transaction.
DO $$
DECLARE rel regclass; name text;
BEGIN
 FOREACH name IN ARRAY ARRAY['projects','project_folders','photos','photo_files','photo_file_copies','upload_sessions',
   'print_queue_items','project_storage_operations','project_storage_state','ftp_ingest_import_jobs','blink_checks','blink_projects'] LOOP
   rel:=to_regclass('public.'||name);
   IF rel IS NULL AND name IN ('projects','project_folders','photos','photo_files','photo_file_copies','upload_sessions') THEN RAISE EXCEPTION 'required table missing'; END IF;
   IF rel IS NULL THEN CONTINUE; END IF;
   IF row_security_active(rel) THEN RAISE EXCEPTION 'incomplete reference visibility'; END IF;
   EXECUTE format('LOCK TABLE %s IN SHARE ROW EXCLUSIVE MODE',rel);
   INSERT INTO watched VALUES(rel);
   EXECUTE format('CREATE TRIGGER snapflare_gc_track AFTER INSERT OR UPDATE OR DELETE ON %s FOR EACH ROW EXECUTE FUNCTION snapflare_gc.track()',rel);
   EXECUTE format('ALTER TABLE %s ENABLE ALWAYS TRIGGER snapflare_gc_track',rel);
   EXECUTE format('INSERT INTO gate AS g(token,refs)
      SELECT k,count(*) FROM %s r CROSS JOIN LATERAL tokens(to_jsonb(r)::text) k GROUP BY k
      ON CONFLICT(token) DO UPDATE SET refs=g.refs+EXCLUDED.refs',rel);
 END LOOP;
END $$;

-- No bucket listing, prefix-only selection, legacy markers or failed uploads.
CREATE VIEW snapflare_gc.candidates AS
 SELECT 'preview'::text kind,g.id ticket,g.bucket,g.object_key victim,g.created_at aged,
   f.object_key replacement,f.file_size_bytes bytes,f.checksum_sha256 sha,h.token,h.etag,a.bytes old_bytes,a.sha old_sha
 FROM snapflare_watermark.garbage g
 JOIN snapflare_gc.proof a ON a.job=g.origin_job_id AND a.victim=g.object_key
 JOIN snapflare_watermark.settings cfg ON cfg.bucket=g.bucket
 JOIN snapflare_watermark.jobs old ON old.id=g.origin_job_id AND old.output_key=g.object_key AND old.status='completed'
 JOIN snapflare_watermark.targets t ON t.project_id=old.project_id AND t.enabled AND t.generation<>old.generation
 JOIN snapflare_watermark.jobs fresh ON fresh.project_id=t.project_id AND fresh.photo_id=old.photo_id
   AND fresh.generation=t.generation AND fresh.status='completed' AND fresh.source_file_id=old.source_file_id
 JOIN public.photos p ON p.global_photo_id=old.photo_id AND p.project_id=t.project_id AND p.metadata->>'bin_id' IS NULL
 JOIN public.photo_files d ON d.id=old.source_file_id AND d.branch_type='display' AND d.photo_id=old.photo_id AND d.processing_meta->>'bin_id' IS NULL
 JOIN public.photo_files f ON f.photo_id=old.photo_id AND f.branch_type='client_preview' AND f.version_no=d.version_no AND f.variant_type=1
   AND f.storage_provider='r2' AND f.bucket_name=g.bucket AND f.object_key=fresh.output_key AND f.processing_meta->>'bin_id' IS NULL
   AND f.processing_meta->>'watermark_generation'=t.generation::text
 JOIN snapflare_gc.gate h ON h.token='client-preview/'||old.generation||'/'||old.source_file_id||'-'||old.id||'.jpg'
 WHERE g.reason='superseded_generated' AND g.not_before<=now() AND g.created_at<=now()-interval '1 hour'
   AND old.photo_id ~ '^[A-Za-z0-9_-]+$' AND g.object_key=old.project_id::text||'/'||old.photo_id||'/'||h.token
   AND fresh.output_key=fresh.project_id::text||'/'||fresh.photo_id||'/client-preview/'||fresh.generation||'/'||fresh.source_file_id||'-'||fresh.id||'.jpg'
   AND h.refs=0 AND h.removed_at IS NULL AND (h.victim IS NULL OR h.victim=g.object_key)
 UNION ALL
 SELECT 'stage',r.session_id,r.source_bucket,r.source_key,r.committed_at,
   f.object_key,f.file_size_bytes,f.checksum_sha256,h.token,h.etag,f.file_size_bytes,f.checksum_sha256
 FROM snapflare_direct.receipts r
 JOIN snapflare_watermark.settings cfg ON cfg.bucket=r.source_bucket
 JOIN public.upload_sessions u ON u.id=r.session_id AND u.project_id=r.project_id AND u.status='completed'
   AND u.result_original_file_id=r.original_id AND u.result_photo_id=r.photo_id AND u.source_bucket_name=r.source_bucket
   AND u.completed_at<=now()-interval '24 hours' AND u.upload_source IN ('admin','customer_qr')
 JOIN public.photos p ON p.global_photo_id=r.photo_id AND p.project_id=r.project_id AND p.metadata->>'bin_id' IS NULL
 JOIN public.photo_files f ON f.id=r.original_id AND f.photo_id=r.photo_id AND f.version_no=r.version_no
   AND f.storage_provider='r2' AND f.bucket_name=r.source_bucket AND f.branch_type IN ('original','raw')
   AND f.processing_meta->>'session_id'=r.session_id::text AND f.processing_meta->>'bin_id' IS NULL
   AND f.checksum_sha256=u.checksum_sha256 AND f.file_size_bytes=u.file_size_bytes
 JOIN snapflare_gc.gate h ON h.token='uploads/'||r.project_id||'/'||r.session_id
 WHERE r.staged_removed_at IS NULL AND r.committed_at<=now()-interval '24 hours'
   AND r.photo_id ~ '^[A-Za-z0-9_-]+$'
   AND f.object_key ~ ('^'||r.project_id||'/'||r.photo_id||'/'||f.branch_type||'/[a-f0-9-]{36}[.]bin$')
   AND r.source_key=h.token||'/'||regexp_replace(u.file_name,'[^a-zA-Z0-9._-]+','_','g')
   AND split_part(r.source_key,'/',4) NOT IN ('','.','..')
   AND NOT EXISTS(SELECT FROM snapflare_direct.work w WHERE w.session_id=r.session_id)
   AND h.removed_at IS NULL AND
    ((h.sealed_at IS NULL AND h.refs=1 AND u.source_object_key=r.source_key)
     OR (h.victim=r.source_key AND h.refs=0 AND u.source_object_key IS NULL AND u.source_public_url IS NULL));

CREATE FUNCTION snapflare_gc.ready() RETURNS void LANGUAGE plpgsql SECURITY DEFINER
 SET search_path=pg_catalog,snapflare_gc AS $$
BEGIN
 IF (SELECT count(*) FROM watched)<6 OR EXISTS(
   SELECT FROM watched w WHERE NOT EXISTS(SELECT FROM pg_trigger tr WHERE tr.tgrelid=w.rel
     AND tr.tgfoid='snapflare_gc.track()'::regprocedure AND tr.tgenabled='A' AND tr.tgtype=29))
 THEN RAISE EXCEPTION 'reference guards unavailable'; END IF;
END $$;
CREATE FUNCTION snapflare_gc.plan(n int) RETURNS SETOF jsonb LANGUAGE plpgsql SECURITY DEFINER
 SET search_path=pg_catalog,snapflare_gc AS $$
BEGIN
 PERFORM ready();
 IF n IS NULL OR n NOT BETWEEN 1 AND 5 THEN RAISE EXCEPTION 'invalid GC limit'; END IF;
 RETURN QUERY SELECT to_jsonb(c) FROM candidates c ORDER BY aged,ticket LIMIT n;
END $$;

-- Seal before network I/O, in its own committed transaction. Any late reference
-- races the same gate row. A lost ACK leaves a durable, immutable retry fence.
CREATE FUNCTION snapflare_gc.seal(item jsonb,tag text) RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER
 SET search_path=pg_catalog,snapflare_gc SET lock_timeout='1s' AS $$
DECLARE c candidates;
BEGIN
 PERFORM snapflare_direct.assert_worker(); PERFORM ready();
 PERFORM 1 FROM snapflare_watermark.worker_slot WHERE singleton AND job_id IS NULL FOR UPDATE;
 IF NOT FOUND OR tag IS NULL OR tag !~ '^"[a-fA-F0-9]{32}"$' THEN RETURN false; END IF;
 PERFORM 1 FROM gate WHERE token=item->>'token' FOR UPDATE;
 SELECT * INTO c FROM candidates v WHERE v.ticket=(item->>'ticket')::uuid AND to_jsonb(v)=item;
 IF NOT FOUND THEN RETURN false; END IF;
 IF c.etag IS NOT NULL THEN RETURN c.etag=tag; END IF;
 IF c.kind='stage' THEN
   UPDATE public.upload_sessions SET source_object_key=NULL,source_public_url=NULL
     WHERE id=c.ticket AND status='completed' AND source_object_key=c.victim;
   IF NOT FOUND THEN RAISE EXCEPTION 'staging state changed'; END IF;
 END IF;
 UPDATE gate SET sealed_at=clock_timestamp(),etag=tag,victim=c.victim WHERE token=c.token AND refs=0 AND sealed_at IS NULL;
 IF NOT FOUND THEN RAISE EXCEPTION 'object still referenced'; END IF;
 RETURN true;
END $$;
CREATE FUNCTION snapflare_gc.ack(k text,tag text) RETURNS void LANGUAGE plpgsql SECURITY DEFINER
 SET search_path=pg_catalog,snapflare_gc AS $$
BEGIN
 PERFORM snapflare_direct.assert_worker();
 UPDATE gate SET removed_at=now() WHERE victim=k AND refs=0 AND etag=tag AND sealed_at IS NOT NULL AND removed_at IS NULL;
 IF NOT FOUND THEN RAISE EXCEPTION 'invalid deletion receipt'; END IF;
 IF k LIKE 'uploads/%' THEN
   UPDATE snapflare_direct.receipts SET staged_removed_at=now() WHERE session_id=split_part(k,'/',3)::uuid AND source_key=k;
 END IF;
END $$;
REVOKE ALL ON ALL FUNCTIONS IN SCHEMA snapflare_gc FROM PUBLIC;
REVOKE ALL ON ALL TABLES IN SCHEMA snapflare_gc FROM PUBLIC;
GRANT USAGE ON SCHEMA snapflare_gc TO snapflare_media_worker;
GRANT EXECUTE ON FUNCTION snapflare_gc.plan(int),snapflare_gc.seal(jsonb,text),snapflare_gc.ack(text,text) TO snapflare_media_worker;
COMMIT;
