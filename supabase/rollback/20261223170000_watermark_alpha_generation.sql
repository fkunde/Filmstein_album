-- Germany PostgreSQL only. Rollback to a v7 binary while web/media worker
-- are stopped and all active tasks drained. Preserve all newer source photos
-- and edits: regenerate previews under fresh v7 generations, never restore
-- an obsolete photo snapshot. The stricter current-preview lookup is kept.
BEGIN;
SET LOCAL lock_timeout='3s';
SET LOCAL statement_timeout='60s';
SET LOCAL ROLE snapflare_restore_owner;
ALTER TABLE snapflare_watermark.targets ALTER COLUMN renderer_version SET DEFAULT 7;

DO $$
DECLARE photo_count bigint; refreshed_projects uuid[];
BEGIN
  IF EXISTS(SELECT 1 FROM snapflare_watermark.targets WHERE renderer_version>=8 AND enabled) THEN
    -- Fail closed instead of letting an v8 worker publish v8 alpha after
    -- rollback. Operator stops v8 worker and recovers expired lease first.
    IF NOT pg_try_advisory_xact_lock(734992145::bigint) THEN RAISE EXCEPTION 'Stop v8 media worker before alpha rollback'; END IF;
    IF EXISTS(SELECT 1 FROM snapflare_watermark.worker_slot WHERE job_id IS NOT NULL) THEN
      RAISE EXCEPTION 'Watermark lease still occupied; recover/finish before alpha rollback';
    END IF;
    SELECT count(*) INTO photo_count FROM public.photos p
      JOIN snapflare_watermark.targets t ON t.project_id=p.project_id
      WHERE t.renderer_version>=8 AND t.enabled AND p.metadata->>'bin_id' IS NULL;
    IF photo_count>10000 THEN RAISE EXCEPTION 'More than 10000 photos require staged renderer-generation rollback'; END IF;

    -- The existing generation/key immutability and publication checks abort
    -- old leases; only the new generation can become current. Completed rows
    -- and old objects are retained until a new preview publishes normally.
    WITH refreshed AS (
      UPDATE snapflare_watermark.targets SET generation=gen_random_uuid(),renderer_version=7,updated_at=now()
      WHERE enabled AND renderer_version>=8 RETURNING project_id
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
  UPDATE snapflare_watermark.targets SET renderer_version=7 WHERE NOT enabled AND renderer_version>=8;
END $$;
RESET ROLE;
COMMIT;
