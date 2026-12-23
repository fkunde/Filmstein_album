-- Candidate for isolated tests only. Requires snapflare_restore_owner and a
-- separately reviewed peer/HBA mapping; no public network listener is added.
BEGIN;
DO $$ BEGIN
 IF EXISTS (SELECT 1 FROM pg_namespace WHERE nspname='snapflare_media_scratch') THEN RAISE EXCEPTION 'scratch schema already exists; inspect before retry'; END IF;
 IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname='snapflare_media_worker') THEN RAISE EXCEPTION 'media worker role already exists; inspect before retry'; END IF;
END $$;
CREATE ROLE snapflare_media_worker LOGIN NOINHERIT NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS;
CREATE SCHEMA snapflare_media_scratch AUTHORIZATION snapflare_restore_owner;
REVOKE ALL ON SCHEMA snapflare_media_scratch FROM PUBLIC;
SET LOCAL ROLE snapflare_restore_owner;
CREATE TABLE snapflare_media_scratch.reservations (
 job_id uuid PRIMARY KEY, owner_token uuid NOT NULL UNIQUE,
 owner_pid integer NOT NULL CHECK (owner_pid>0), pid_namespace text NOT NULL CHECK (length(pid_namespace) BETWEEN 1 AND 128), workspace text NOT NULL UNIQUE CHECK (workspace ~ '^job-[A-Za-z0-9]+$'),
 source_bytes bigint NOT NULL CHECK (source_bytes>0), output_bytes bigint NOT NULL CHECK (output_bytes>=0),
 created_at timestamptz NOT NULL DEFAULT now(),
 CHECK (source_bytes+output_bytes+1048576<=1073741824)
);
CREATE FUNCTION snapflare_media_scratch.reserve(p_job uuid,p_token uuid,p_pid integer,p_namespace text,p_workspace text,p_source bigint,p_output bigint)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,snapflare_media_scratch AS $$
DECLARE used bigint; requested bigint;
BEGIN
 IF p_job IS NULL OR p_token IS NULL OR p_pid IS NULL OR p_pid<=0 OR p_namespace IS NULL OR length(p_namespace) NOT BETWEEN 1 AND 128 OR p_workspace IS NULL OR p_workspace !~ '^job-[A-Za-z0-9]+$' OR p_source IS NULL OR p_source<=0 OR p_output IS NULL OR p_output<0 OR p_source>1073741824 OR p_output>1073741824 THEN RAISE EXCEPTION 'invalid scratch reservation'; END IF;
 requested:=p_source+p_output+1048576;
 IF requested>1073741824 THEN RETURN false; END IF;
 PERFORM pg_advisory_xact_lock(736327385149::bigint);
 SELECT COALESCE(sum(source_bytes+output_bytes+1048576),0) INTO used FROM snapflare_media_scratch.reservations;
 IF used+requested>1073741824 OR (used>0 AND used+requested>524288000) THEN RETURN false; END IF;
 INSERT INTO snapflare_media_scratch.reservations(job_id,owner_token,owner_pid,pid_namespace,workspace,source_bytes,output_bytes) VALUES(p_job,p_token,p_pid,p_namespace,p_workspace,p_source,p_output);
 RETURN true;
END $$;
CREATE FUNCTION snapflare_media_scratch.release(p_job uuid,p_token uuid)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,snapflare_media_scratch AS $$
DECLARE removed integer;
BEGIN
 PERFORM pg_advisory_xact_lock(736327385149::bigint);
 DELETE FROM snapflare_media_scratch.reservations WHERE job_id=p_job AND owner_token=p_token;
 GET DIAGNOSTICS removed=ROW_COUNT;
 RETURN removed=1;
END $$;
CREATE FUNCTION snapflare_media_scratch.list_reservations()
RETURNS TABLE(job_id uuid,owner_token uuid,owner_pid integer,pid_namespace text,workspace text,source_bytes bigint,output_bytes bigint)
LANGUAGE sql SECURITY DEFINER SET search_path=pg_catalog,snapflare_media_scratch AS $$
 SELECT r.job_id,r.owner_token,r.owner_pid,r.pid_namespace,r.workspace,r.source_bytes,r.output_bytes FROM snapflare_media_scratch.reservations r
$$;
REVOKE ALL ON ALL FUNCTIONS IN SCHEMA snapflare_media_scratch FROM PUBLIC;
REVOKE ALL ON ALL TABLES IN SCHEMA snapflare_media_scratch FROM PUBLIC;
RESET ROLE;
GRANT USAGE ON SCHEMA snapflare_media_scratch TO snapflare_media_worker;
GRANT EXECUTE ON FUNCTION snapflare_media_scratch.reserve(uuid,uuid,integer,text,text,bigint,bigint), snapflare_media_scratch.release(uuid,uuid), snapflare_media_scratch.list_reservations() TO snapflare_media_worker;
DO $$ BEGIN EXECUTE format('GRANT CONNECT ON DATABASE %I TO snapflare_media_worker',current_database()); END $$;
COMMIT;
