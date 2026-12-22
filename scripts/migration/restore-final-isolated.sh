#!/bin/bash
# USER EXECUTION ONLY after verified source write freeze. No app switch.
set -euo pipefail
umask 077
[ "${SNAPFLARE_FREEZE_ACK:-}" = YES_ALL_WRITERS_FROZEN ] || { echo 'STOP: freeze all writers first'; exit 1; }
: "${BASE_ARCHIVE:?}" "${BASE_CHECKSUM:?}" "${FINAL_ARCHIVE:?}" "${FINAL_CHECKSUM:?}" "${PG_BIN:?}" "${RESTORE_BIN:?}" "${PGHOST:?}" "${PGPORT:?}" "${PGUSER:?}"
case "$PGHOST" in /*) ;; *) echo 'STOP: Unix socket required'; exit 1;; esac
if [ "$(uname -s)" = Linux ]; then [ "$(id -u)" = 0 ] && [ "$PGHOST" = /var/run/postgresql ] && [ "$PGUSER" = postgres ] || { echo 'STOP: unexpected Linux target'; exit 1; }; fi
execdb(){ if [ "$(uname -s)" = Linux ]; then runuser -u postgres -- "$@"; else "$@"; fi; }
for f in "$BASE_ARCHIVE" "$BASE_CHECKSUM" "$FINAL_ARCHIVE" "$FINAL_CHECKSUM"; do [ -f "$f" ] || { echo 'STOP: archive/checksum missing'; exit 1; }; done
(cd "$(dirname "$BASE_ARCHIVE")" && sha256sum -c "$BASE_CHECKSUM" >/dev/null) || { echo 'STOP: base checksum failed'; exit 1; }
(cd "$(dirname "$FINAL_ARCHIVE")" && sha256sum -c "$FINAL_CHECKSUM" >/dev/null) || { echo 'STOP: final checksum failed'; exit 1; }
if [ "$(uname -s)" = Linux ] && [ "$(sha256sum "$BASE_ARCHIVE" | cut -d' ' -f1)" = "$(sha256sum "$FINAL_ARCHIVE" | cut -d' ' -f1)" ]; then echo 'STOP: final archive identical to initial snapshot'; exit 1; fi
[ "${PGDATABASE:-postgres}" = postgres ] || { echo 'STOP: preflight must connect to postgres'; exit 1; }
check=$(execdb "$PG_BIN/psql" -XAt -v ON_ERROR_STOP=1 -d postgres <<'SQL'
SELECT (current_setting('server_version_num')::int/10000=17)
 AND current_setting('is_superuser')='on' AND inet_server_addr() IS NULL
 AND NOT EXISTS (SELECT 1 FROM pg_database WHERE datname='snapflare_final')
 AND EXISTS (SELECT 1 FROM pg_database d JOIN pg_roles r ON r.oid=d.datdba WHERE d.datname='snapflare_stage' AND r.rolname='snapflare_restore_owner' AND NOT r.rolcanlogin AND NOT r.rolsuper AND NOT r.rolbypassrls AND d.datlocprovider='i' AND d.datlocale='en-US' AND d.datcollate='en_US.UTF-8' AND d.datctype='en_US.UTF-8' AND pg_encoding_to_char(d.encoding)='UTF8')
 AND (SELECT count(*)=4 FROM pg_roles WHERE rolname IN ('anon','authenticated','service_role','supabase_admin') AND NOT rolcanlogin AND NOT rolsuper AND NOT rolbypassrls)
 AND (SELECT count(*)=3 FROM pg_roles WHERE rolname IN ('snapflare_bridge_login','snapflare_blink_worker','snapflare_photo_actions') AND rolcanlogin AND NOT rolsuper AND NOT rolbypassrls AND NOT rolinherit)
 AND pg_has_role('snapflare_bridge_login','anon','MEMBER') AND NOT pg_has_role('anon','snapflare_blink_worker','MEMBER') AND NOT pg_has_role('anon','snapflare_photo_actions','MEMBER');
SQL
)
[ "$check" = t ] || { echo 'STOP: target/role preflight failed; no DB created'; exit 1; }
T=$(mktemp -d "${TMPDIR:-/tmp}/snapflare-final-restore.XXXXXXXX")
trap 'echo "Private diagnostics retained at: $T" >&2' EXIT
"$RESTORE_BIN" --list "$FINAL_ARCHIVE" > "$T/final.toc"
grep -Eq '^;[[:space:]]*Dumped from database version:[[:space:]]*17\.' "$T/final.toc" || { echo 'STOP: final archive source is not PostgreSQL 17'; exit 1; }
"$RESTORE_BIN" -s -n public -f "$T/base-schema.sql" "$BASE_ARCHIVE"
"$RESTORE_BIN" -s -n public -f "$T/final-schema.sql" "$FINAL_ARCHIVE"
"$RESTORE_BIN" -n public --no-owner -f "$T/raw.sql" "$FINAL_ARCHIVE"
HERE=$(cd "$(dirname "$0")" && pwd)
python3 "$HERE/prepare-final-restore.py" "$T/base-schema.sql" "$T/final-schema.sql" "$T/final.toc" "$T/raw.sql" "$T/restore.sql"
# CREATE DATABASE cannot be transactional. If anything after this fails, stop;
# snapflare_final may exist and must be inspected manually, never auto-dropped.
execdb "$PG_BIN/psql" -X -v ON_ERROR_STOP=1 -d postgres > "$T/create.log" 2>&1 <<'SQL'
CREATE DATABASE snapflare_final OWNER snapflare_restore_owner TEMPLATE template0 ENCODING 'UTF8' LOCALE_PROVIDER icu LOCALE 'en_US.UTF-8' ICU_LOCALE 'en-US';
REVOKE ALL ON DATABASE snapflare_final FROM PUBLIC;
SQL
if ! execdb "$PG_BIN/psql" -X -1 -v ON_ERROR_STOP=1 -d snapflare_final < "$T/restore.sql" > "$T/restore.log" 2>&1; then echo 'STOP: restore transaction rolled back; empty final database may remain. Do not retry blindly.' >&2; exit 1; fi
# Post-commit audit: source ACL must be preserved; ignore only the explicit
# service-role grants added above. On mismatch, DB is committed but not approved.
if ! execdb "$PG_BIN/pg_dump" -s -n public --no-owner -d snapflare_final > "$T/restored-schema.sql" 2> "$T/acl-dump.log"; then echo 'STOP: final data committed but ACL audit dump failed' >&2; exit 1; fi
if ! python3 - "$T/final-schema.sql" "$T/restored-schema.sql" <<'PY'
import sys,re,collections
service=re.compile(r'\b(?:TO|FROM)\s+snapflare_(?:blink_worker|photo_actions|bridge_login)(?:;|\s)')
def acl(p,source):
 c=collections.Counter()
 for l in open(p):
  x=l.strip()
  if re.match(r'^(GRANT|REVOKE|ALTER DEFAULT PRIVILEGES)\b',x):
   if not source and service.search(x):continue
   if source:x=x.replace('FOR ROLE postgres IN SCHEMA public','FOR ROLE snapflare_restore_owner IN SCHEMA public').replace(' TO postgres;', ' TO snapflare_restore_owner;')
   c[x]+=1
 return c
if acl(sys.argv[1],True)!=acl(sys.argv[2],False):raise SystemExit(1)
PY
then echo 'STOP: final data committed but source ACL comparison failed; do not switch' >&2; exit 1; fi
echo 'PASS: isolated final DB restored, dynamic per-table counts/object checks and source ACL comparison passed. Application was not switched.'
