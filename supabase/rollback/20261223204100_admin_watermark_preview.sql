-- Only revokes metadata lookup; no stored photos, watermark jobs or output files are changed.
BEGIN;
SET LOCAL lock_timeout='3s';
SET LOCAL ROLE snapflare_restore_owner;
DROP FUNCTION snapflare_watermark.admin_current_preview(uuid,text,text,uuid);
RESET ROLE;
COMMIT;
