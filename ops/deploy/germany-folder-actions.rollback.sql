-- Roll back app release first; retain public tree functions and all photo data.
BEGIN;
SET LOCAL lock_timeout='3s';
DROP FUNCTION IF EXISTS snapflare_folder_actions.reparent(uuid,uuid,uuid);
DROP FUNCTION IF EXISTS snapflare_folder_actions.remove(uuid,uuid[]);
DROP SCHEMA IF EXISTS snapflare_folder_actions RESTRICT;
COMMIT;
