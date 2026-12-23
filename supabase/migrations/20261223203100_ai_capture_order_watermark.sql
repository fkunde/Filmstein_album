-- A durable, read-only capture boundary for already committed cull decisions.
-- Source EXIF authority stays in photo_files; chronological jobs persist the
-- exact capture clock in the server queue/spec, never use upload time as EXIF.
BEGIN;
SET LOCAL lock_timeout='3s';
SET LOCAL ROLE snapflare_restore_owner;
SET LOCAL search_path=pg_catalog,snapflare_ai;
CREATE INDEX ai_capture_boundary_idx ON tasks(project,(spec->>'folderId'),(spec->>'runId'),
  (spec#>>'{captureOrder,clock}'),((spec->>'timestamp')::double precision) DESC,pid COLLATE "C" DESC)
  WHERE spec->>'action'='cull' AND jsonb_typeof(spec->'timestamp')='number' AND jsonb_typeof(receipt->'decision')='object';
CREATE FUNCTION snapflare_ai.capture_boundary(p uuid,f text,r text,c text)
 RETURNS TABLE(capture_time double precision,pid text,closed_at timestamptz)
 LANGUAGE sql SECURITY DEFINER SET search_path=pg_catalog,snapflare_ai AS $$
 SELECT (t.spec->>'timestamp')::double precision,t.pid,t.finished
 FROM tasks t
 WHERE t.project=p AND t.spec->>'folderId' IS NOT DISTINCT FROM f AND t.spec->>'runId' IS NOT DISTINCT FROM r
 AND c IN ('wall','absolute') AND t.spec#>>'{captureOrder,clock}'=c
 AND t.spec->>'action'='cull' AND jsonb_typeof(t.spec->'timestamp')='number'
 AND jsonb_typeof(t.receipt->'decision')='object' AND t.finished IS NOT NULL
 ORDER BY (t.spec->>'timestamp')::double precision DESC,t.pid COLLATE "C" DESC LIMIT 1
$$;
REVOKE ALL ON FUNCTION snapflare_ai.capture_boundary(uuid,text,text,text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION snapflare_ai.capture_boundary(uuid,text,text,text) TO snapflare_ai_api;
COMMIT;
