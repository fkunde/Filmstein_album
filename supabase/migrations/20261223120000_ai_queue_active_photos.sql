-- Private peer read of active leases; no photo, object or manifest data.
BEGIN;
SET LOCAL ROLE snapflare_restore_owner;
CREATE FUNCTION snapflare_ai.active_photos(p uuid) RETURNS TABLE(pid text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,snapflare_ai AS $$
 SELECT DISTINCT tasks.pid FROM tasks WHERE project=p AND finished IS NULL AND deadline>clock_timestamp()
$$;
REVOKE ALL ON FUNCTION snapflare_ai.active_photos(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION snapflare_ai.active_photos(uuid) TO snapflare_ai_api;
COMMIT;
