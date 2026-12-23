-- Preserve the timestamps already recorded; only remove the guard.
BEGIN;
SET LOCAL lock_timeout='3s';
DROP TRIGGER snapflare_preserve_gallery_upload_order ON public.photos;
DROP FUNCTION public.snapflare_preserve_gallery_upload_order();
COMMIT;
