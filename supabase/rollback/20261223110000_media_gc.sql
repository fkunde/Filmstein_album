-- If any delete has been armed, disable the collector and KEEP all fences.
BEGIN;
SET LOCAL lock_timeout='3s';
DO $$
DECLARE w regclass;
BEGIN
 IF NOT pg_try_advisory_xact_lock(734992145) OR EXISTS(SELECT FROM snapflare_gc.gate WHERE sealed_at IS NOT NULL)
 THEN RAISE EXCEPTION 'active worker or durable fences: keep guards, disable GC and reconcile'; END IF;
 FOR w IN SELECT rel FROM snapflare_gc.watched LOOP
   EXECUTE format('DROP TRIGGER snapflare_gc_track ON %s',w);
 END LOOP;
END $$;
DROP TRIGGER snapflare_gc_replaced ON public.photo_files;
DROP FUNCTION snapflare_gc.replaced(),snapflare_gc.plan(int),snapflare_gc.seal(jsonb,text),snapflare_gc.ack(text,text),snapflare_gc.ready(),snapflare_gc.track(),snapflare_gc.tokens(text);
DROP VIEW snapflare_gc.candidates;
DROP TABLE snapflare_gc.proof,snapflare_gc.watched,snapflare_gc.gate;
DROP SCHEMA snapflare_gc;
COMMIT;
