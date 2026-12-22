#!/usr/bin/env python3
"""Private input/output only. Prepare restore SQL and dynamic table-count assertions."""
import collections, pathlib, re, sys
base_schema,final_schema,toc,raw,out=map(pathlib.Path,sys.argv[1:])
def canonical(p):
 return '\n'.join(x.rstrip() for x in p.read_text().splitlines() if x.strip() and not x.startswith('--') and not x.startswith('\\restrict ') and not x.startswith('\\unrestrict '))
if canonical(base_schema)!=canonical(final_schema):raise SystemExit('Public schema or ACL changed since initial snapshot; stop for review')
owners=re.findall(r'\bOWNER TO\s+([^;\s]+)',final_schema.read_text(),re.I)
if not owners or any(x!='postgres' for x in owners):raise SystemExit('Unexpected source public object owner; stop for review')
lines=toc.read_text().splitlines(); expected=[]; kinds=collections.Counter()
for l in lines:
 if not re.match(r'^\d+;',l):continue
 for kind in ('TABLE DATA','FK CONSTRAINT','CONSTRAINT','FUNCTION','TRIGGER','POLICY','SEQUENCE SET','SEQUENCE'):
  m=re.search(r'\b'+kind+r' public\b',l)
  if m:
   kinds[kind]+=1
   if kind=='TABLE DATA':
    n=l[m.end():].strip().split()[0]
    if not re.fullmatch(r'[A-Za-z_][A-Za-z0-9_]*',n):raise SystemExit('Unsupported table identifier; stop')
    expected.append(n)
   break
if not expected or len(expected)!=len(set(expected)):raise SystemExit('Invalid table-data TOC')
if kinds['SEQUENCE'] or kinds['SEQUENCE SET']:raise SystemExit('Sequences present: explicit sequence verification required')
counts={}; defaults=[];copy=None;outf=out.open('w')
outf.write('''CREATE SCHEMA extensions AUTHORIZATION snapflare_restore_owner;
CREATE EXTENSION pgcrypto WITH SCHEMA extensions;
CREATE EXTENSION "uuid-ossp" WITH SCHEMA extensions;
GRANT USAGE ON SCHEMA extensions TO anon, authenticated, service_role;
SET ROLE snapflare_restore_owner;
''')
with raw.open() as f:
 for line in f:
  if copy is not None:
   if line.rstrip('\r\n')==r'\.':copy=None
   else:counts[copy]+=1
  else:
   m=re.match(r'^COPY public\.(?:"([A-Za-z_][A-Za-z0-9_]*)"|([A-Za-z_][A-Za-z0-9_]*)) \(.*\) FROM stdin;\s*$',line)
   if m:
    copy=m[1] or m[2]
    if copy in counts:raise SystemExit('Duplicate table COPY')
    counts[copy]=0
   elif line.startswith('COPY public.'):
    raise SystemExit('Unsupported COPY syntax')
  if line.startswith('ALTER DEFAULT PRIVILEGES FOR ROLE '):
   if not re.match(r'^ALTER DEFAULT PRIVILEGES FOR ROLE (postgres|supabase_admin) IN SCHEMA public ',line):raise SystemExit('Unexpected default privilege owner or scope')
   defaults.append(line.replace('FOR ROLE postgres IN SCHEMA public','FOR ROLE snapflare_restore_owner IN SCHEMA public').replace(' TO postgres;', ' TO snapflare_restore_owner;'))
  else:outf.write(line)
if copy is not None or set(counts)!=set(expected) or len(defaults)!=24:raise SystemExit('Incomplete data stream or unsupported ACL')
outf.write('\nRESET ROLE;\n');outf.writelines(defaults)
outf.write('''
GRANT USAGE ON SCHEMA public TO snapflare_blink_worker, snapflare_photo_actions;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.blink_projects, public.blink_checks TO snapflare_blink_worker;
GRANT SELECT ON public.blink_inputs TO snapflare_blink_worker;
GRANT SELECT (project_id, global_photo_id, upload_source, metadata) ON public.photos TO snapflare_blink_worker;
GRANT SELECT (id, photo_id, object_key, bucket_name, original_file_name, version_no, checksum_sha256, processing_meta, branch_type, storage_provider, created_at) ON public.photo_files TO snapflare_blink_worker;
GRANT EXECUTE ON FUNCTION public.blink_claim(text,integer), public.blink_finish(text,jsonb), public.blink_enqueue(uuid,uuid) TO snapflare_blink_worker;
CREATE POLICY snapflare_blink_worker_projects ON public.blink_projects TO snapflare_blink_worker USING (true) WITH CHECK (true);
CREATE POLICY snapflare_blink_worker_checks ON public.blink_checks TO snapflare_blink_worker USING (true) WITH CHECK (true);
GRANT SELECT, UPDATE ON public.photos, public.photo_files TO snapflare_photo_actions;
GRANT SELECT ON public.project_folders TO snapflare_photo_actions;
GRANT SELECT, INSERT, UPDATE ON public.project_events TO snapflare_photo_actions;
GRANT EXECUTE ON FUNCTION public.project_photo_action(uuid,text,text,jsonb,uuid) TO snapflare_photo_actions;
CREATE POLICY snapflare_photo_actions_events ON public.project_events TO snapflare_photo_actions USING (true) WITH CHECK (true);
GRANT CONNECT ON DATABASE snapflare_final TO snapflare_bridge_login, snapflare_blink_worker, snapflare_photo_actions;
''')
outf.write('CREATE TEMP TABLE restore_expected_counts (name text primary key, n bigint not null) ON COMMIT DROP;\n')
for name,count in sorted(counts.items()):outf.write("INSERT INTO restore_expected_counts VALUES ('%s',%d);\n"%(name,count))
outf.write('''DO $verify$
DECLARE tbl record; n bigint;
BEGIN
 IF (SELECT count(*) FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname='public' AND c.relkind='r') <> (SELECT count(*) FROM restore_expected_counts) THEN RAISE EXCEPTION 'table count mismatch'; END IF;
 FOR tbl IN SELECT * FROM restore_expected_counts LOOP
  EXECUTE format('SELECT count(*) FROM public.%I',tbl.name) INTO n;
  IF n<>tbl.n THEN RAISE EXCEPTION 'per-table row count mismatch'; END IF;
 END LOOP;
 IF EXISTS (SELECT 1 FROM pg_constraint c JOIN pg_namespace n ON n.oid=c.connamespace WHERE n.nspname='public' AND NOT c.convalidated) THEN RAISE EXCEPTION 'unvalidated constraint'; END IF;
 IF EXISTS (SELECT 1 FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname='public' AND c.relkind IN ('r','p','v','m','S') AND pg_get_userbyid(c.relowner)<>'snapflare_restore_owner') THEN RAISE EXCEPTION 'relation owner mismatch'; END IF;
 IF EXISTS (SELECT 1 FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace WHERE n.nspname='public' AND pg_get_userbyid(p.proowner)<>'snapflare_restore_owner') THEN RAISE EXCEPTION 'function owner mismatch'; END IF;
 IF pg_has_role('anon','snapflare_blink_worker','MEMBER') OR pg_has_role('anon','snapflare_photo_actions','MEMBER') THEN RAISE EXCEPTION 'unsafe anonymous role membership'; END IF;
''')
for k,query in [('FUNCTION',"SELECT count(*) FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace WHERE n.nspname='public' AND p.prokind='f'"),('FK CONSTRAINT',"SELECT count(*) FROM pg_constraint c JOIN pg_namespace n ON n.oid=c.connamespace WHERE n.nspname='public' AND c.contype='f' AND c.convalidated"),('TRIGGER',"SELECT count(*) FROM pg_trigger t JOIN pg_class c ON c.oid=t.tgrelid JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname='public' AND NOT t.tgisinternal")]:outf.write(" IF (%s)<>%d THEN RAISE EXCEPTION 'object count mismatch'; END IF;\n"%(query,kinds[k]))
outf.write(" IF (SELECT count(*) FROM pg_policy p JOIN pg_class c ON c.oid=p.polrelid JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname='public')<>%d THEN RAISE EXCEPTION 'policy count mismatch'; END IF;\n"%(kinds['POLICY']+3))
outf.write(" IF EXISTS (SELECT 1 FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname='public' AND c.relkind='S') THEN RAISE EXCEPTION 'unexpected sequence'; END IF;\nEND $verify$;\n")
outf.close();print('Private restore SQL prepared for',len(counts),'tables; source schema and TOC checked.')
