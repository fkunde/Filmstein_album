-- Roll back only after stopping new partial-capable Web instances.
BEGIN;
SET LOCAL ROLE snapflare_restore_owner;
DROP FUNCTION snapflare_ai.worker_active(text);
DROP INDEX snapflare_ai.ai_worker_active_identity;
COMMIT;
