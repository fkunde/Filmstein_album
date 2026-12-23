-- Isolated candidate: 050000 must be installed first. Do not enable a worker
-- until atomic output publication and guarded cleanup have also been deployed.
BEGIN;
DO $$ BEGIN
 IF EXISTS (SELECT 1 FROM pg_namespace WHERE nspname='snapflare_watermark') THEN RAISE EXCEPTION 'watermark schema exists; inspect before retry'; END IF;
 IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname='snapflare_watermark_api') THEN RAISE EXCEPTION 'watermark API role exists; inspect before retry'; END IF;
 IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname='snapflare_media_worker' AND rolcanlogin AND NOT rolsuper AND NOT rolbypassrls) THEN RAISE EXCEPTION 'media worker role unavailable'; END IF;
END $$;
CREATE ROLE snapflare_watermark_api LOGIN NOINHERIT NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS;
CREATE SCHEMA snapflare_watermark AUTHORIZATION snapflare_restore_owner;
REVOKE ALL ON SCHEMA snapflare_watermark FROM PUBLIC;
SET LOCAL ROLE snapflare_restore_owner;
CREATE TABLE snapflare_watermark.targets (
 project_id uuid PRIMARY KEY REFERENCES public.projects(id) ON DELETE CASCADE,
 generation uuid NOT NULL, config jsonb NOT NULL, enabled boolean NOT NULL,
 updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE snapflare_watermark.jobs (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 project_id uuid NOT NULL REFERENCES public.projects(id) ON DELETE CASCADE,
 photo_id text NOT NULL REFERENCES public.photos(global_photo_id) ON DELETE CASCADE,
 generation uuid NOT NULL, source_file_id uuid REFERENCES public.photo_files(id) ON DELETE SET NULL,
 status text NOT NULL CHECK(status IN ('waiting_source','queued','processing','completed','failed','obsolete')),
 priority integer NOT NULL DEFAULT 0, attempts integer NOT NULL DEFAULT 0 CHECK(attempts BETWEEN 0 AND 3),
 lease_token uuid, lease_until timestamptz, error_code text, available_at timestamptz NOT NULL DEFAULT now(),
 created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now(),
 UNIQUE(project_id,photo_id,generation)
);
CREATE INDEX watermark_jobs_claim_idx ON snapflare_watermark.jobs(status,priority DESC,created_at) WHERE status='queued';
-- This durable singleton remains occupied even if a configuration change marks
-- its job obsolete, until that exact worker finishes or its lease is recovered.
CREATE TABLE snapflare_watermark.worker_slot (
 singleton boolean PRIMARY KEY DEFAULT true CHECK(singleton),
 job_id uuid, lease_token uuid, lease_until timestamptz,
 CHECK ((job_id IS NULL AND lease_token IS NULL AND lease_until IS NULL) OR (job_id IS NOT NULL AND lease_token IS NOT NULL AND lease_until IS NOT NULL))
);
INSERT INTO snapflare_watermark.worker_slot(singleton) VALUES(true);

CREATE FUNCTION snapflare_watermark.sync_photo(p_project uuid,p_photo text)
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
CREATE FUNCTION snapflare_watermark.project_changed()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,snapflare_watermark AS $$
DECLARE generation_id uuid; config_value jsonb; is_enabled boolean; photo record;
BEGIN
 IF TG_OP='UPDATE' AND (OLD.visual_settings->'watermark') IS NOT DISTINCT FROM (NEW.visual_settings->'watermark') AND (OLD.project_assets->'watermark_logo') IS NOT DISTINCT FROM (NEW.project_assets->'watermark_logo') THEN RETURN NEW; END IF;
 config_value:=jsonb_build_object('watermark',COALESCE(NEW.visual_settings->'watermark','{}'::jsonb),'logo',COALESCE(NEW.project_assets->'watermark_logo','{}'::jsonb));
 is_enabled:=COALESCE((config_value->'watermark'->>'enabled')::boolean,false);
 generation_id:=gen_random_uuid();
 INSERT INTO snapflare_watermark.targets(project_id,generation,config,enabled) VALUES(NEW.id,generation_id,config_value,is_enabled)
 ON CONFLICT(project_id) DO UPDATE SET generation=EXCLUDED.generation,config=EXCLUDED.config,enabled=EXCLUDED.enabled,updated_at=now();
 UPDATE snapflare_watermark.jobs SET status='obsolete',lease_token=NULL,lease_until=NULL,updated_at=now() WHERE project_id=NEW.id AND generation<>generation_id AND status IN ('waiting_source','queued','processing','failed');
 IF is_enabled THEN
  FOR photo IN SELECT p.global_photo_id FROM public.photos p WHERE p.project_id=NEW.id AND (p.metadata->>'bin_id') IS NULL LOOP PERFORM snapflare_watermark.sync_photo(NEW.id,photo.global_photo_id); END LOOP;
 END IF;
 RETURN NEW;
END $$;
-- Called only after project-level authorization. Initialize an existing project
-- without changing the project's settings or triggering unrelated update hooks.
CREATE FUNCTION snapflare_watermark.initialize_existing(p_project uuid)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,snapflare_watermark AS $$
DECLARE v_config jsonb; v_enabled boolean; photo record;
BEGIN
 SELECT jsonb_build_object('watermark',COALESCE(p.visual_settings->'watermark','{}'::jsonb),'logo',COALESCE(p.project_assets->'watermark_logo','{}'::jsonb))
 INTO v_config FROM public.projects p WHERE p.id=p_project FOR UPDATE;
 IF NOT FOUND THEN RETURN false; END IF;
 IF EXISTS(SELECT 1 FROM snapflare_watermark.targets WHERE project_id=p_project) THEN RETURN false; END IF;
 v_enabled:=COALESCE((v_config->'watermark'->>'enabled')::boolean,false);
 INSERT INTO snapflare_watermark.targets(project_id,generation,config,enabled) VALUES(p_project,gen_random_uuid(),v_config,v_enabled);
 IF v_enabled THEN
   FOR photo IN SELECT p.global_photo_id FROM public.photos p WHERE p.project_id=p_project AND (p.metadata->>'bin_id') IS NULL LOOP
     PERFORM snapflare_watermark.sync_photo(p_project,photo.global_photo_id);
   END LOOP;
 END IF;
 RETURN true;
END $$;
CREATE FUNCTION snapflare_watermark.photo_changed()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,snapflare_watermark AS $$
BEGIN
 IF TG_OP='UPDATE' AND OLD.project_id=NEW.project_id AND (OLD.metadata->>'bin_id') IS NOT DISTINCT FROM (NEW.metadata->>'bin_id') AND (OLD.metadata->'pending_upload'->>'status') IS NOT DISTINCT FROM (NEW.metadata->'pending_upload'->>'status') THEN RETURN NEW; END IF;
 IF TG_OP='UPDATE' AND OLD.project_id<>NEW.project_id THEN
   UPDATE snapflare_watermark.jobs SET status='obsolete',lease_token=NULL,lease_until=NULL,updated_at=now() WHERE project_id=OLD.project_id AND photo_id=OLD.global_photo_id AND status<>'obsolete';
 END IF;
 PERFORM snapflare_watermark.sync_photo(NEW.project_id,NEW.global_photo_id);
 RETURN NEW;
END $$;
CREATE FUNCTION snapflare_watermark.display_changed()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,snapflare_watermark AS $$
DECLARE project uuid; photo text;
BEGIN
 IF TG_OP='INSERT' AND NEW.branch_type<>'display' THEN RETURN NULL; END IF;
 IF TG_OP='DELETE' AND OLD.branch_type<>'display' THEN RETURN NULL; END IF;
 IF TG_OP='UPDATE' AND OLD.branch_type<>'display' AND NEW.branch_type<>'display' THEN RETURN NULL; END IF;
 IF TG_OP='UPDATE' AND OLD.photo_id IS DISTINCT FROM NEW.photo_id THEN
   SELECT p.project_id INTO project FROM public.photos p WHERE p.global_photo_id=OLD.photo_id;
   IF project IS NOT NULL THEN PERFORM snapflare_watermark.sync_photo(project,OLD.photo_id); END IF;
 END IF;
 IF TG_OP='DELETE' THEN photo:=OLD.photo_id; ELSE photo:=NEW.photo_id; END IF;
 SELECT p.project_id INTO project FROM public.photos p WHERE p.global_photo_id=photo;
 IF project IS NOT NULL THEN PERFORM snapflare_watermark.sync_photo(project,photo); END IF;
 RETURN NULL;
END $$;
CREATE FUNCTION snapflare_watermark.progress(p_project uuid)
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,snapflare_watermark AS $$
 SELECT COALESCE((SELECT jsonb_build_object('generation',t.generation,'enabled',t.enabled,'total',count(j.id),'waiting',count(j.id) FILTER(WHERE j.status='waiting_source'),'queued',count(j.id) FILTER(WHERE j.status='queued'),'processing',count(j.id) FILTER(WHERE j.status='processing'),'completed',count(j.id) FILTER(WHERE j.status='completed'),'failed',count(j.id) FILTER(WHERE j.status='failed')) FROM snapflare_watermark.targets t LEFT JOIN snapflare_watermark.jobs j ON j.project_id=t.project_id AND j.generation=t.generation AND j.status<>'obsolete' WHERE t.project_id=p_project GROUP BY t.generation,t.enabled),'{}'::jsonb)
$$;
CREATE FUNCTION snapflare_watermark.prioritize(p_project uuid,p_photo text)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,snapflare_watermark AS $$
DECLARE changed integer;
BEGIN
 IF NOT EXISTS(SELECT 1 FROM public.photos p WHERE p.global_photo_id=p_photo AND p.project_id=p_project AND p.is_published=true AND (p.metadata->>'bin_id') IS NULL) THEN RETURN false; END IF;
 PERFORM snapflare_watermark.sync_photo(p_project,p_photo);
 UPDATE snapflare_watermark.jobs j SET priority=1,updated_at=now() FROM snapflare_watermark.targets t WHERE t.project_id=p_project AND t.enabled AND j.project_id=t.project_id AND j.generation=t.generation AND j.photo_id=p_photo AND j.status='queued';
 GET DIAGNOSTICS changed=ROW_COUNT; RETURN changed=1;
END $$;
CREATE FUNCTION snapflare_watermark.claim()
RETURNS TABLE(job_id uuid,project_id uuid,photo_id text,generation uuid,source_file_id uuid,lease_token uuid,config jsonb)
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,snapflare_watermark AS $$
DECLARE slot snapflare_watermark.worker_slot%ROWTYPE; picked snapflare_watermark.jobs%ROWTYPE; token uuid;
BEGIN
 IF NOT EXISTS(SELECT 1 FROM pg_locks WHERE pid=pg_backend_pid() AND locktype='advisory' AND classid=0 AND objid=734992145 AND objsubid=1 AND mode='ExclusiveLock' AND granted) THEN RAISE EXCEPTION 'worker singleton lock required'; END IF;
 SELECT * INTO slot FROM snapflare_watermark.worker_slot WHERE singleton=true FOR UPDATE;
 IF slot.job_id IS NOT NULL THEN RETURN; END IF;
 SELECT j.* INTO picked FROM snapflare_watermark.jobs j JOIN snapflare_watermark.targets t ON t.project_id=j.project_id AND t.generation=j.generation AND t.enabled
  WHERE j.status='queued' AND j.attempts<3 AND j.available_at<=now() ORDER BY j.priority DESC,j.created_at,j.id FOR UPDATE OF j SKIP LOCKED LIMIT 1;
 IF NOT FOUND THEN RETURN; END IF;
 token:=gen_random_uuid();
 UPDATE snapflare_watermark.jobs j SET status='processing',attempts=j.attempts+1,lease_token=token,lease_until=now()+interval '10 minutes',updated_at=now() WHERE j.id=picked.id;
 UPDATE snapflare_watermark.worker_slot SET job_id=picked.id,lease_token=token,lease_until=now()+interval '10 minutes' WHERE singleton=true;
 RETURN QUERY SELECT picked.id,picked.project_id,picked.photo_id,picked.generation,picked.source_file_id,token,t.config FROM snapflare_watermark.targets t WHERE t.project_id=picked.project_id AND t.generation=picked.generation;
END $$;
CREATE FUNCTION snapflare_watermark.fail(p_job uuid,p_lease uuid,p_code text)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,snapflare_watermark AS $$
DECLARE changed integer; slot snapflare_watermark.worker_slot%ROWTYPE;
BEGIN
 IF p_code NOT IN ('source_unavailable','render_failed','storage_unavailable') THEN RAISE EXCEPTION 'invalid error code'; END IF;
 IF NOT EXISTS(SELECT 1 FROM pg_locks WHERE pid=pg_backend_pid() AND locktype='advisory' AND classid=0 AND objid=734992145 AND objsubid=1 AND mode='ExclusiveLock' AND granted) THEN RAISE EXCEPTION 'worker singleton lock required'; END IF;
 SELECT * INTO slot FROM snapflare_watermark.worker_slot WHERE singleton=true FOR UPDATE;
 IF slot.job_id IS DISTINCT FROM p_job OR slot.lease_token IS DISTINCT FROM p_lease THEN RETURN false; END IF;
 UPDATE snapflare_watermark.jobs j SET status=CASE WHEN j.attempts>=3 THEN 'failed' ELSE 'queued' END,error_code=p_code,lease_token=NULL,lease_until=NULL,available_at=now()+make_interval(secs=>j.attempts*5),updated_at=now()
 FROM snapflare_watermark.targets t WHERE j.id=p_job AND j.status='processing' AND j.lease_token=p_lease AND t.project_id=j.project_id AND t.generation=j.generation AND t.enabled;
 GET DIAGNOSTICS changed=ROW_COUNT;
 UPDATE snapflare_watermark.worker_slot SET job_id=NULL,lease_token=NULL,lease_until=NULL WHERE singleton=true;
 RETURN changed=1;
END $$;
CREATE FUNCTION snapflare_watermark.recover_expired()
RETURNS integer LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,snapflare_watermark AS $$
DECLARE changed integer; slot snapflare_watermark.worker_slot%ROWTYPE;
BEGIN
 IF NOT EXISTS(SELECT 1 FROM pg_locks WHERE pid=pg_backend_pid() AND locktype='advisory' AND classid=0 AND objid=734992145 AND objsubid=1 AND mode='ExclusiveLock' AND granted) THEN RAISE EXCEPTION 'worker singleton lock required'; END IF;
 SELECT * INTO slot FROM snapflare_watermark.worker_slot WHERE singleton=true FOR UPDATE;
 IF slot.job_id IS NULL OR slot.lease_until>=now() THEN RETURN 0; END IF;
 UPDATE snapflare_watermark.jobs j SET status=CASE WHEN j.attempts>=3 THEN 'failed' ELSE 'queued' END,error_code='lease_expired',lease_token=NULL,lease_until=NULL,available_at=now()+make_interval(secs=>j.attempts*5),updated_at=now()
 FROM snapflare_watermark.targets t WHERE j.id=slot.job_id AND j.lease_token=slot.lease_token AND j.status='processing' AND t.project_id=j.project_id AND t.generation=j.generation AND t.enabled;
 GET DIAGNOSTICS changed=ROW_COUNT;
 UPDATE snapflare_watermark.worker_slot SET job_id=NULL,lease_token=NULL,lease_until=NULL WHERE singleton=true;
 RETURN changed;
END $$;
CREATE FUNCTION snapflare_watermark.retry_failed(p_project uuid,p_photo text)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,snapflare_watermark AS $$
DECLARE changed integer;
BEGIN
 UPDATE snapflare_watermark.jobs j SET status='queued',attempts=0,error_code=NULL,available_at=now(),updated_at=now()
 FROM snapflare_watermark.targets t WHERE t.project_id=p_project AND t.enabled AND j.project_id=t.project_id AND j.generation=t.generation AND j.photo_id=p_photo AND j.status='failed' AND j.error_code NOT IN ('logo_unavailable','upload_failed') AND j.source_file_id IS NOT NULL;
 GET DIAGNOSTICS changed=ROW_COUNT;RETURN changed=1;
END $$;
REVOKE ALL ON ALL TABLES IN SCHEMA snapflare_watermark FROM PUBLIC;
REVOKE ALL ON ALL FUNCTIONS IN SCHEMA snapflare_watermark FROM PUBLIC;
RESET ROLE;
CREATE TRIGGER snapflare_watermark_project_changed AFTER INSERT OR UPDATE OF visual_settings,project_assets ON public.projects FOR EACH ROW EXECUTE FUNCTION snapflare_watermark.project_changed();
CREATE TRIGGER snapflare_watermark_photo_changed AFTER INSERT OR UPDATE OF metadata,project_id ON public.photos FOR EACH ROW EXECUTE FUNCTION snapflare_watermark.photo_changed();
CREATE TRIGGER snapflare_watermark_display_changed AFTER INSERT OR UPDATE OR DELETE ON public.photo_files FOR EACH ROW EXECUTE FUNCTION snapflare_watermark.display_changed();
GRANT USAGE ON SCHEMA snapflare_watermark TO snapflare_watermark_api,snapflare_media_worker;
GRANT EXECUTE ON FUNCTION snapflare_watermark.progress(uuid),snapflare_watermark.prioritize(uuid,text),snapflare_watermark.retry_failed(uuid,text),snapflare_watermark.initialize_existing(uuid) TO snapflare_watermark_api;
GRANT EXECUTE ON FUNCTION snapflare_watermark.claim(),snapflare_watermark.fail(uuid,uuid,text),snapflare_watermark.recover_expired() TO snapflare_media_worker;
DO $$ BEGIN EXECUTE format('GRANT CONNECT ON DATABASE %I TO snapflare_watermark_api',current_database()); END $$;
COMMIT;
