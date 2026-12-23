SELECT 'relation',relname,relkind::text,pg_get_userbyid(relowner),relrowsecurity,relforcerowsecurity,relacl::text FROM pg_class WHERE relnamespace='public'::regnamespace
UNION ALL SELECT 'function',oid::regprocedure::text,'',pg_get_userbyid(proowner),prosecdef,false,proacl::text FROM pg_proc WHERE pronamespace='public'::regnamespace
UNION ALL SELECT 'constraint',conrelid::regclass::text,contype::text,conname,convalidated,condeferrable,pg_get_constraintdef(oid) FROM pg_constraint WHERE connamespace='public'::regnamespace
UNION ALL SELECT 'policy',tablename,cmd,policyname,false,false,concat(roles,qual,with_check) FROM pg_policies WHERE schemaname='public'
UNION ALL SELECT 'role',rolname,'','',rolcanlogin,rolinherit,concat(rolbypassrls,rolsuper,rolcreaterole,rolcreatedb,rolreplication) FROM pg_roles WHERE rolname NOT LIKE 'pg_%'
UNION ALL SELECT 'trigger',tgrelid::regclass::text,tgenabled::text,tgname,false,false,pg_get_triggerdef(oid) FROM pg_trigger WHERE NOT tgisinternal AND tgrelid IN (SELECT oid FROM pg_class WHERE relnamespace='public'::regnamespace)
UNION ALL SELECT 'schema',nspname,'',pg_get_userbyid(nspowner),false,false,nspacl::text FROM pg_namespace WHERE nspname IN ('extensions','public')
UNION ALL SELECT 'database',datname,datlocale,pg_get_userbyid(datdba),false,false,datacl::text FROM pg_database WHERE datname=current_database()
UNION ALL SELECT 'membership',r.rolname,'',m.rolname,a.inherit_option,a.set_option,a.admin_option::text FROM pg_auth_members a JOIN pg_roles r ON r.oid=a.roleid JOIN pg_roles m ON m.oid=a.member WHERE m.rolname NOT LIKE 'pg_%';
SELECT 'index',indexname,indexdef FROM pg_indexes WHERE schemaname='public';
SELECT 'default',defaclrole::regrole,defaclnamespace::regnamespace,defaclobjtype,defaclacl FROM pg_default_acl;
SELECT 'column',table_name,column_name,udt_name,column_default,is_nullable FROM information_schema.columns WHERE table_schema='public';
