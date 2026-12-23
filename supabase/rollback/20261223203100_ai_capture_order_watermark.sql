BEGIN;
SET LOCAL lock_timeout='3s';
SET LOCAL ROLE snapflare_restore_owner;
SET LOCAL search_path=pg_catalog,snapflare_ai;
DROP FUNCTION snapflare_ai.capture_boundary(uuid,text,text,text);
DROP INDEX snapflare_ai.ai_capture_boundary_idx;
COMMIT;
