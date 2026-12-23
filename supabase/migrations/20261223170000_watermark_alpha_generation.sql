-- Germany PostgreSQL only. Apply while the old media worker/web are stopped,
-- immediately before deploying the v8 alpha renderer. No image bytes are
-- copied, replaced or deleted: only queue generations/metadata are created.
BEGIN;
SET LOCAL lock_timeout='3s';
SET LOCAL statement_timeout='60s';
SET LOCAL ROLE snapflare_restore_owner;
ALTER TABLE snapflare_watermark.targets
  ADD COLUMN IF NOT EXISTS renderer_version integer NOT NULL DEFAULT 7;
ALTER TABLE snapflare_watermark.targets ALTER COLUMN renderer_version SET DEFAULT 8;

DO $$
DECLARE photo_count bigint; refreshed_projects uuid[];
BEGIN
  IF EXISTS(SELECT 1 FROM snapflare_watermark.targets WHERE renderer_version<8 AND enabled) THEN
    -- Fail closed instead of letting an old worker publish old alpha after
    -- rollout. Operator stops old worker and recovers expired lease first.
    IF NOT pg_try_advisory_xact_lock(734992145::bigint) THEN RAISE EXCEPTION 'Stop old media worker before alpha migration'; END IF;
    IF EXISTS(SELECT 1 FROM snapflare_watermark.worker_slot WHERE job_id IS NOT NULL) THEN
      RAISE EXCEPTION 'Watermark lease still occupied; recover/finish before alpha migration';
    END IF;
    SELECT count(*) INTO photo_count FROM public.photos p
      JOIN snapflare_watermark.targets t ON t.project_id=p.project_id
      WHERE t.renderer_version<8 AND t.enabled AND p.metadata->>'bin_id' IS NULL;
    IF photo_count>10000 THEN RAISE EXCEPTION 'More than 10000 photos require staged renderer-generation migration'; END IF;

    -- The existing generation/key immutability and publication checks abort
    -- old leases; only the new generation can become current. Completed rows
    -- and old objects are retained until a new preview publishes normally.
    WITH refreshed AS (
      UPDATE snapflare_watermark.targets SET generation=gen_random_uuid(),renderer_version=8,updated_at=now()
      WHERE enabled AND renderer_version<8 RETURNING project_id
    ) SELECT array_agg(project_id) INTO refreshed_projects FROM refreshed;
    UPDATE snapflare_watermark.jobs j SET status='obsolete',lease_token=NULL,lease_until=NULL,updated_at=now()
      FROM snapflare_watermark.targets t WHERE t.project_id=j.project_id AND t.enabled
       AND t.project_id=ANY(refreshed_projects) AND t.generation<>j.generation AND j.status IN ('waiting_source','queued','processing','failed');
    -- Set-based equivalent of sync_photo for a brand new generation. This is
    -- bounded DB work, NOT image processing. No generation scan on viewer GET/HEAD.
    INSERT INTO snapflare_watermark.jobs(project_id,photo_id,generation,source_file_id,status,error_code)
      SELECT t.project_id,p.global_photo_id,t.generation,src.id,
        CASE WHEN coalesce(t.config->'logo'->>'url','')='' OR (src.id IS NULL AND p.metadata->'pending_upload'->>'status'='failed') THEN 'failed'
             WHEN src.id IS NULL THEN 'waiting_source' ELSE 'queued' END,
        CASE WHEN coalesce(t.config->'logo'->>'url','')='' THEN 'logo_unavailable'
             WHEN src.id IS NULL AND p.metadata->'pending_upload'->>'status'='failed' THEN 'upload_failed' ELSE NULL END
      FROM snapflare_watermark.targets t
      JOIN public.photos p ON p.project_id=t.project_id AND p.metadata->>'bin_id' IS NULL
      LEFT JOIN LATERAL (
        SELECT f.id FROM public.photo_files f WHERE f.photo_id=p.global_photo_id AND f.branch_type='display'
          AND f.processing_meta->>'bin_id' IS NULL
        ORDER BY f.version_no DESC,f.created_at DESC,f.id DESC LIMIT 1
      ) src ON true
      WHERE t.enabled AND t.project_id=ANY(refreshed_projects)
      ON CONFLICT(project_id,photo_id,generation) DO NOTHING;
  END IF;
  UPDATE snapflare_watermark.targets SET renderer_version=8 WHERE NOT enabled AND renderer_version<8;
END $$;
-- Explicit latest-source guard as well as generation/signature, so even an
-- unexpected missing source-change trigger cannot yield a stale attachment.
CREATE OR REPLACE FUNCTION snapflare_watermark.current_preview(pid uuid,photo text,signature text)
RETURNS text LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,snapflare_watermark AS $$
 SELECT j.output_key FROM targets t JOIN jobs j ON j.project_id=t.project_id AND j.generation=t.generation
 JOIN public.photos p ON p.global_photo_id=j.photo_id AND p.project_id=t.project_id
 JOIN public.photo_files d ON d.id=j.source_file_id AND d.branch_type='display' AND d.photo_id=p.global_photo_id
 JOIN public.photo_files f ON f.photo_id=p.global_photo_id AND f.branch_type='client_preview' AND f.version_no=d.version_no
 JOIN settings c ON c.singleton AND c.bucket=f.bucket_name
 WHERE t.enabled AND t.project_id=pid AND j.photo_id=photo AND j.status='completed' AND p.is_published IS TRUE
   AND p.metadata->>'bin_id' IS NULL AND f.processing_meta->>'bin_id' IS NULL AND d.processing_meta->>'bin_id' IS NULL
   AND d.id=(SELECT latest.id FROM public.photo_files latest WHERE latest.photo_id=p.global_photo_id AND latest.branch_type='display'
        AND latest.processing_meta->>'bin_id' IS NULL ORDER BY latest.version_no DESC,latest.created_at DESC,latest.id DESC LIMIT 1)
   AND f.storage_provider='r2' AND f.object_key=j.output_key AND f.processing_meta->>'watermark_signature'=signature
   AND f.processing_meta->>'watermark_generation'=t.generation::text
$$;
RESET ROLE;
COMMIT;
