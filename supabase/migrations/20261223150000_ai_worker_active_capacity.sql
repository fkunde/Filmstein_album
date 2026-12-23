-- Private peer-only active capacity, not PostgREST-facing.
BEGIN;
SET LOCAL ROLE snapflare_restore_owner;
CREATE INDEX ai_worker_active_identity ON snapflare_ai.tasks(identity_hash,deadline) WHERE finished IS NULL;
CREATE FUNCTION snapflare_ai.worker_active(worker text)
RETURNS TABLE(pid text,project_id uuid,original_id text,cull boolean)
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,snapflare_ai AS $$
BEGIN
 IF coalesce(worker,'') !~ '^[0-9a-f]{64}$' THEN RAISE EXCEPTION 'invalid worker identity'; END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended(worker,743821));
 RETURN QUERY SELECT t.pid,t.project,t.spec->>'originalId',coalesce(t.spec->>'cull'='true',false)
 FROM tasks t WHERE t.identity_hash=worker AND t.finished IS NULL AND t.deadline>clock_timestamp()
 LIMIT 15;
END $$;
REVOKE ALL ON FUNCTION snapflare_ai.worker_active(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION snapflare_ai.worker_active(text) TO snapflare_ai_api;
COMMIT;
