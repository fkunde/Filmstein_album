BEGIN;
DROP POLICY IF EXISTS sf_private_bridge_selection_read ON public.client_selections;
DROP POLICY IF EXISTS sf_private_bridge_selection_insert ON public.client_selections;
DROP POLICY IF EXISTS sf_private_bridge_selection_update ON public.client_selections;
REVOKE SELECT, INSERT, UPDATE ON public.client_selections FROM anon;
COMMIT;
NOTIFY pgrst,'reload schema';
