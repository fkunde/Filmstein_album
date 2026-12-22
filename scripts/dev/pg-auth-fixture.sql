-- Synthetic only; intentionally not a complete application schema.
CREATE ROLE anon NOLOGIN NOSUPERUSER NOBYPASSRLS;
CREATE ROLE snapflare_bridge_login LOGIN NOINHERIT NOSUPERUSER NOBYPASSRLS;
GRANT anon TO snapflare_bridge_login;
CREATE TABLE public.smoke_users (id uuid primary key, short_id text, username text, display_name text, password text, is_active boolean, role text);
INSERT INTO public.smoke_users VALUES ('11111111-1111-4111-8111-111111111111','TEST01','fixture','Fixture',md5('fixture-password'),true,'admin');
CREATE FUNCTION public.authenticate_admin_public_profile(input_username text, input_password text)
RETURNS TABLE(id uuid, short_id text, username text, display_name text, is_active boolean, role text)
LANGUAGE sql SECURITY DEFINER SET search_path=public,pg_temp AS $$ SELECT u.id,u.short_id,u.username,u.display_name,u.is_active,u.role FROM public.smoke_users u WHERE u.username=input_username AND u.is_active AND u.password=md5(input_password) $$;
CREATE FUNCTION public.get_admin_user_by_id(input_id uuid)
RETURNS TABLE(id uuid, short_id text, username text, display_name text, is_active boolean, role text)
LANGUAGE sql SECURITY DEFINER SET search_path=public,pg_temp AS $$ SELECT u.id,u.short_id,u.username,u.display_name,u.is_active,u.role FROM public.smoke_users u WHERE u.id=input_id $$;
REVOKE ALL ON FUNCTION public.authenticate_admin_public_profile(text,text),public.get_admin_user_by_id(uuid) FROM PUBLIC;
GRANT USAGE ON SCHEMA public TO anon;
GRANT EXECUTE ON FUNCTION public.authenticate_admin_public_profile(text,text),public.get_admin_user_by_id(uuid) TO anon;
