-- Fail closed if historical active sessions conflict. No data is deleted.
BEGIN;
CREATE UNIQUE INDEX IF NOT EXISTS upload_sessions_active_project_checksum_uq ON public.upload_sessions (project_id, checksum_sha256) WHERE status IN ('initiated', 'uploaded', 'processing');
CREATE UNIQUE INDEX IF NOT EXISTS upload_sessions_active_project_match_uq ON public.upload_sessions (project_id, matched_photo_id) WHERE status IN ('initiated', 'uploaded', 'processing') AND matched_photo_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS photo_files_active_checksum_idx ON public.photo_files (checksum_sha256, photo_id) WHERE (processing_meta ->> 'bin_id') IS NULL;
CREATE INDEX IF NOT EXISTS photo_files_active_original_name_idx ON public.photo_files (original_file_name, photo_id) WHERE (processing_meta ->> 'bin_id') IS NULL AND branch_type IN ('original', 'raw');
COMMIT;
