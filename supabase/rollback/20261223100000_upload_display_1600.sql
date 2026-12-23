-- Fails atomically when any historical or active session needs 1600.
BEGIN;
SET LOCAL lock_timeout='3s';
ALTER TABLE public.upload_sessions DROP CONSTRAINT upload_sessions_display_preset_check,
 ADD CONSTRAINT upload_sessions_display_preset_check CHECK (display_preset IN ('original','4000','6000'));
COMMIT;
