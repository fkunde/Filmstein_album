-- Stop all watermark workers and freeze writers first. This rollback never
-- removes files; preserve job/garbage metadata before clearing it explicitly.
BEGIN;
DO $$ BEGIN
 IF EXISTS(SELECT 1 FROM snapflare_watermark.garbage) OR EXISTS(SELECT 1 FROM snapflare_watermark.jobs WHERE output_key IS NOT NULL) THEN RAISE EXCEPTION 'published output metadata remains; archive and reconcile before rollback'; END IF;
END $$;
DROP FUNCTION IF EXISTS snapflare_watermark.current_preview(uuid,text,text);
DROP TRIGGER IF EXISTS snapflare_watermark_track_abandoned ON snapflare_watermark.jobs;
DROP FUNCTION IF EXISTS snapflare_watermark.track_abandoned();
DROP FUNCTION IF EXISTS snapflare_watermark.source_info(uuid,uuid);
DROP FUNCTION IF EXISTS snapflare_watermark.complete(uuid,uuid,text,text,bigint,integer,integer,text,text);
ALTER TABLE snapflare_watermark.jobs DROP COLUMN IF EXISTS output_key;
DROP TABLE snapflare_watermark.garbage;
DROP TABLE snapflare_watermark.settings;
COMMIT;
