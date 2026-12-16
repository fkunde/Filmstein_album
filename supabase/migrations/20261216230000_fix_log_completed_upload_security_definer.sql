-- Fix: log_completed_upload() ran as SECURITY INVOKER while project_events and admin_users
-- have RLS enabled and revoke privileges from anon/authenticated. When direct-upload
-- finalization updated upload_sessions.status -> 'completed', the trigger raised 401,
-- causing uploadDirect.ts to mark the session failed and skip enqueuePhoto() for AI retouch/cull.
CREATE OR REPLACE FUNCTION public.log_completed_upload()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  IF NEW.status = 'completed'
     AND OLD.status IS DISTINCT FROM NEW.status
     AND NEW.classification IS DISTINCT FROM 'duplicate_original' THEN
    INSERT INTO public.project_events (project_id, actor, action, photo_id, file_name)
    VALUES (
      NEW.project_id,
      COALESCE(
        (SELECT username FROM public.admin_users WHERE id = NEW.created_by_admin_user_id),
        NEW.upload_source::text,
        '—'
      ),
      'upload',
      NEW.result_photo_id,
      NEW.file_name
    );
  END IF;
  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.log_completed_upload() FROM public, anon, authenticated;
