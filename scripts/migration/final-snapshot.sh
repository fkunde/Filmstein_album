#!/bin/bash
# Operator-run, read-only source export. Does not freeze writers or perform cutover.
set -euo pipefail
umask 077
[ "${SNAPFLARE_FREEZE_ACK:-}" = YES_ALL_WRITERS_FROZEN ] || { echo 'STOP: freeze and independently verify every writer first.'; exit 1; }
[ -n "${PGSERVICE:-}${PGHOST:-}" ] || { echo 'STOP: configure the existing authorized source connection privately first.'; exit 1; }
if [ -z "${PGSERVICE:-}" ]; then : "${PGUSER:?Set the authorized source user privately}" "${PGDATABASE:?Set the authorized source database privately}"; fi
: "${PG_BIN:?Set PG_BIN to the verified pg_dump/pg_restore directory}"
[ -x "$PG_BIN/pg_dump" ] && [ -x "$PG_BIN/pg_restore" ] || exit 1
case "$("$PG_BIN/pg_dump" --version)" in *' 17.'*|*' 18.'*) ;; *) echo 'STOP: expected PostgreSQL 17/18 tools'; exit 1;; esac
[ -d "$HOME/Documents" ] || { echo 'STOP: private Documents destination not available'; exit 1; }
D=$(mktemp -d "$HOME/Documents/Snapflare-final.XXXXXX"); chmod 700 "$D"
echo 'Writer freeze and source project identity are operator responsibilities; this script cannot verify either.'
if ! "$PG_BIN/pg_dump" --no-password --format=custom --file="$D/final.dump" 2>"$D/backup.log"; then echo "Backup failed. Protected diagnostic log: $D/backup.log" >&2; exit 1; fi
chmod 600 "$D/final.dump"
if ! "$PG_BIN/pg_restore" --list "$D/final.dump" > "$D/final.toc" 2>"$D/toc.log"; then echo "Archive inspection failed; stop. Protected diagnostics: $D/toc.log" >&2; exit 1; fi
N=$(awk '/^[0-9]+;/ && / TABLE DATA public / {n++} END {print n+0}' "$D/final.toc")
[ "$N" -gt 0 ] || { echo 'No public table data entries; stop and inspect.'; exit 1; }
if command -v sha256sum >/dev/null 2>&1; then (cd "$D" && sha256sum final.dump > final.sha256 && sha256sum -c final.sha256); else (cd "$D" && shasum -a 256 final.dump > final.sha256 && shasum -a 256 -c final.sha256); fi
echo "Private final archive: $D/final.dump"
echo "Public table-data TOC entries: $N; compare against the approved catalog before restore. Storage object bytes are not included."
