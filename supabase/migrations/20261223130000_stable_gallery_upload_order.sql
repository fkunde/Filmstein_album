-- PG17+: keep an upload's original placeholder timestamp after asynchronous
-- publication removes pending_upload. No data backfill or additional queries.
BEGIN;
SET LOCAL lock_timeout='3s';
CREATE FUNCTION public.snapflare_preserve_gallery_upload_order() RETURNS trigger
 LANGUAGE plpgsql SET search_path=pg_catalog AS $$
DECLARE stamp jsonb;
BEGIN
  stamp := OLD.metadata->'gallery_uploaded_at';
  IF jsonb_typeof(stamp) IS DISTINCT FROM 'string' THEN
    stamp := OLD.metadata#>'{pending_upload,created_at}';
  END IF;
  IF jsonb_typeof(stamp) = 'string' AND jsonb_typeof(NEW.metadata) = 'object'
    AND NEW.metadata->'gallery_uploaded_at' IS DISTINCT FROM stamp THEN
    NEW.metadata := NEW.metadata || jsonb_build_object('gallery_uploaded_at',stamp);
  END IF;
  RETURN NEW;
END $$;
ALTER FUNCTION public.snapflare_preserve_gallery_upload_order() OWNER TO snapflare_restore_owner;
REVOKE ALL ON FUNCTION public.snapflare_preserve_gallery_upload_order() FROM PUBLIC;
CREATE TRIGGER snapflare_preserve_gallery_upload_order
 BEFORE UPDATE OF metadata ON public.photos FOR EACH ROW
 WHEN (OLD.metadata ? 'gallery_uploaded_at' OR OLD.metadata ? 'pending_upload')
 EXECUTE FUNCTION public.snapflare_preserve_gallery_upload_order();
COMMIT;
