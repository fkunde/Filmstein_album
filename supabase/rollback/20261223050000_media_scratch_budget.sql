-- Only after stopping every media process, verifying all reservations are empty,
-- and removing this role's reviewed HBA/ident mapping. Does not delete files.
BEGIN;
DO $$ BEGIN IF EXISTS(SELECT 1 FROM snapflare_media_scratch.reservations) THEN RAISE EXCEPTION 'scratch reservations remain'; END IF; END $$;
DROP SCHEMA snapflare_media_scratch CASCADE;
DO $$ BEGIN EXECUTE format('REVOKE CONNECT ON DATABASE %I FROM snapflare_media_worker',current_database()); END $$;
DROP ROLE snapflare_media_worker;
COMMIT;
