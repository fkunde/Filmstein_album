-- Stop pollers first. Never remove published versions, artifacts or the task manifest.
BEGIN;
DO $$ BEGIN
 IF EXISTS(SELECT FROM snapflare_ai.tasks) OR EXISTS(SELECT FROM snapflare_ai.inbox) THEN
   RAISE EXCEPTION 'reconcile and archive AI tasks and inbox before rollback';
 END IF;
 EXECUTE format('REVOKE CONNECT ON DATABASE %I FROM snapflare_ai_api',current_database());
END $$;
DROP TRIGGER ai_inbox ON snapflare_direct.receipts;
DROP SCHEMA snapflare_ai CASCADE;
DROP ROLE snapflare_ai_api;
COMMIT;
