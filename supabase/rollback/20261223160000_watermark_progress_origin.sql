-- Revert headline metadata only; no queued work is cancelled or changed.
BEGIN;
SET LOCAL lock_timeout='3s';
SET LOCAL ROLE snapflare_restore_owner;
CREATE OR REPLACE FUNCTION snapflare_watermark.sync_photo(p_project uuid,p_photo text)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,snapflare_watermark AS $$
DECLARE target snapflare_watermark.targets%ROWTYPE; source_id uuid; photo_active boolean; missing_logo boolean; pending_state text; next_error text;
BEGIN
 SELECT * INTO target FROM snapflare_watermark.targets WHERE project_id=p_project FOR UPDATE;
 IF NOT FOUND OR NOT target.enabled THEN RETURN; END IF;
 SELECT (p.metadata->>'bin_id') IS NULL,p.metadata->'pending_upload'->>'status' INTO photo_active,pending_state FROM public.photos p WHERE p.global_photo_id=p_photo AND p.project_id=p_project;
 IF NOT COALESCE(photo_active,false) THEN
   UPDATE snapflare_watermark.jobs SET status='obsolete',lease_token=NULL,lease_until=NULL,updated_at=now() WHERE project_id=p_project AND photo_id=p_photo AND generation=target.generation AND status<>'obsolete'; RETURN;
 END IF;
 SELECT f.id INTO source_id FROM public.photo_files f WHERE f.photo_id=p_photo AND f.branch_type='display' AND (f.processing_meta->>'bin_id') IS NULL ORDER BY f.version_no DESC,f.created_at DESC,f.id DESC LIMIT 1;
 missing_logo := COALESCE(target.config->'logo'->>'url','')='';
 next_error := CASE WHEN missing_logo THEN 'logo_unavailable' WHEN source_id IS NULL AND pending_state='failed' THEN 'upload_failed' ELSE NULL END;
 INSERT INTO snapflare_watermark.jobs(project_id,photo_id,generation,source_file_id,status,error_code)
 VALUES(p_project,p_photo,target.generation,source_id,CASE WHEN next_error IS NOT NULL THEN 'failed' WHEN source_id IS NULL THEN 'waiting_source' ELSE 'queued' END,next_error)
 ON CONFLICT(project_id,photo_id,generation) DO UPDATE SET
  source_file_id=EXCLUDED.source_file_id,
  status=CASE WHEN EXCLUDED.error_code IS NOT NULL THEN 'failed' WHEN EXCLUDED.source_file_id IS NULL THEN 'waiting_source' ELSE 'queued' END,
  error_code=EXCLUDED.error_code,attempts=0,lease_token=NULL,lease_until=NULL,updated_at=now()
 WHERE snapflare_watermark.jobs.source_file_id IS DISTINCT FROM EXCLUDED.source_file_id OR snapflare_watermark.jobs.status='obsolete' OR (EXCLUDED.source_file_id IS NULL AND snapflare_watermark.jobs.status IN ('queued','processing','completed')) OR (EXCLUDED.source_file_id IS NOT NULL AND snapflare_watermark.jobs.status='waiting_source') OR (EXCLUDED.error_code='upload_failed' AND snapflare_watermark.jobs.error_code IS DISTINCT FROM EXCLUDED.error_code) OR (snapflare_watermark.jobs.error_code='upload_failed' AND EXCLUDED.error_code IS DISTINCT FROM 'upload_failed');
END $$;
CREATE OR REPLACE FUNCTION snapflare_watermark.progress(p_project uuid)
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,snapflare_watermark AS $$
 SELECT COALESCE((SELECT jsonb_build_object('generation',t.generation,'enabled',t.enabled,'total',count(j.id),'waiting',count(j.id) FILTER(WHERE j.status='waiting_source'),'queued',count(j.id) FILTER(WHERE j.status='queued'),'processing',count(j.id) FILTER(WHERE j.status='processing'),'completed',count(j.id) FILTER(WHERE j.status='completed'),'failed',count(j.id) FILTER(WHERE j.status='failed')) FROM snapflare_watermark.targets t LEFT JOIN snapflare_watermark.jobs j ON j.project_id=t.project_id AND j.generation=t.generation AND j.status<>'obsolete' WHERE t.project_id=p_project GROUP BY t.generation,t.enabled),'{}'::jsonb)
$$;
ALTER TABLE snapflare_watermark.jobs DROP COLUMN progress_origin;
COMMIT;
