-- Private metadata read for already-authorized management downloads.
-- Unlike current_preview (public share), unpublished photos may be selected
-- by their administrator. No render, priority, new object, or public grant.
BEGIN;
SET LOCAL lock_timeout='3s';
SET LOCAL ROLE snapflare_restore_owner;
CREATE FUNCTION snapflare_watermark.admin_current_preview(pid uuid,photo text,signature text,display_id uuid)
RETURNS text LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,snapflare_watermark AS $$
 SELECT j.output_key FROM targets t JOIN jobs j ON j.project_id=t.project_id AND j.generation=t.generation
 JOIN public.photos p ON p.global_photo_id=j.photo_id AND p.project_id=t.project_id
 JOIN LATERAL (
   SELECT f.id,f.version_no FROM public.photo_files f
   WHERE f.photo_id=p.global_photo_id AND f.branch_type='display' AND f.processing_meta->>'bin_id' IS NULL
   ORDER BY f.version_no DESC,f.created_at DESC,f.id DESC LIMIT 1
 ) d ON d.id=j.source_file_id AND d.id=display_id
 JOIN public.photo_files f ON f.photo_id=p.global_photo_id AND f.branch_type='client_preview' AND f.version_no=d.version_no
 JOIN settings c ON c.singleton AND c.bucket=f.bucket_name
 WHERE t.enabled AND t.project_id=pid AND j.photo_id=photo AND j.status='completed'
   AND p.metadata->>'bin_id' IS NULL AND f.processing_meta->>'bin_id' IS NULL
   AND f.storage_provider='r2' AND f.object_key=j.output_key AND f.processing_meta->>'watermark_signature'=signature
   AND f.processing_meta->>'watermark_generation'=t.generation::text
$$;
REVOKE ALL ON FUNCTION snapflare_watermark.admin_current_preview(uuid,text,text,uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION snapflare_watermark.admin_current_preview(uuid,text,text,uuid) TO snapflare_watermark_api;
RESET ROLE;
COMMIT;
