# PostgreSQL transition candidate

The default backend remains `legacy`; setting `SNAPFLARE_DATABASE_MODE=postgres` opts into the private socket bridge and requires the related server-only configuration. Do not expose the database, bridge or tokens to browsers. Preserve existing signing and object-store secrets. This branch is not production-ready or a migration approval.

## Portable synthetic login smoke

Requirements: Node.js 24, PostgreSQL 17 tools including `initdb` and `pg_ctl`, and PostgREST 16.8. From a non-root account:

```sh
npm ci
PG_BIN=/absolute/path/to/pgsql/bin POSTGREST_BIN=/absolute/path/to/postgrest bash scripts/dev/pg-auth-smoke.sh
```

This creates a temporary cluster with TCP disabled and a private 0700 Unix-socket directory, and starts a local development app on `127.0.0.1:49664`. Local trust authentication is used solely for this throwaway synthetic cluster. It stops both processes on exit, leaving only fictional test data in the printed temporary directory. Do not point it at real databases or secrets. It checks login/session only; `pg-auth-fixture.sql` is deliberately not the complete business schema. No actual user archive, real data or object-storage credentials belong in this repository. A complete independently reproducible application schema and full integration suite are still required.

`.env.example` contains fictional placeholders and defaults to legacy mode. Its commented PostgreSQL variables are an opt-in inventory, not a fully validated deployment configuration. Production configuration remains in a private environment file, and `NEXT_PUBLIC_` values may be embedded during build. Do not use CI build placeholders as runtime credentials.

## Deployment constraints

The currently installed production artifact pipeline refuses a changed package lock and reuses the previous release's `node_modules`. This branch proposes schema-2 CI-built standalone artifacts with their own traced Linux dependencies and a candidate deployer that validates the manifest, source lock, embedded lock, bounded extraction and safe links. Schema-1 artifacts retain the existing old-lock check. The candidate deployer has only been simulated and is not installed; until its Linux CI artifact and staging rollout pass, do not merge or deploy. Do not build on the 1 GiB server or mutate shared dependencies in place. Storage migration, backend/worker least-privilege ACLs, peer mappings, backups, write freeze, final synchronization, backward compatibility, and rollback remain separate release gates.

## Restricted runtime role preparation

`scripts/db/postgres-runtime-roles.sql` is a reviewed-test candidate for a restored isolated `snapflare_stage`, not a migration to run automatically. An authorized operator must execute it manually only after validating the restored database. It creates separate non-superuser/no-bypass bridge, Blink, and photo-action logins, grants them database connect, and adds service-role-specific RLS policies; it does not add table or function privileges to `anon`. The Blink and photo-action roles still act across projects, so backend authorization and access to their peer socket must be secured. Local peer maps and PostgreSQL socket permissions must be reviewed separately; the SQL does not configure operating-system authentication.

The local deployment patch under `ops/deploy` is informational; the existing production launcher is external to this repository. A canonical server-side ENV must not be copied from an old release. Build-time `NEXT_PUBLIC_*` inlining, shared dependency artifacts, old clients, and session/share secret continuity are mandatory release gates.

## Final consistent snapshot (operator-run)

Freeze and verify **all** writers, including any external direct Supabase access, before taking the final snapshot. Validate the exact source project in the source console and use the previously authorized private connection configuration; the script cannot identify the project or prove the freeze. With `PG_BIN` pointing to PostgreSQL 17/18 client tools and `PGHOST` or `PGSERVICE` set through private configuration, the authorized operator can run:

```sh
SNAPFLARE_FREEZE_ACK=YES_ALL_WRITERS_FROZEN PG_BIN=/absolute/path/to/pgsql/bin bash scripts/migration/final-snapshot.sh
```

The script creates a 0700 directory under `~/Documents`, performs a custom-format `pg_dump`, writes the TOC privately and verifies SHA-256. It does not copy Storage object bytes, restore anything or switch production. Do not put credentials in the command line, shell history, logs or chat; use an authorized password file or other preconfigured credential mechanism. The script uses `--no-password` and fails rather than prompting invisibly. Resume writers only under the cutover/rollback plan. The initial stage restore script refuses a nonempty target and is **not** a final incremental sync mechanism; a separately rehearsed final restore into a fresh isolated database and subsequent validation remain required.

## Isolated final restore candidate

`scripts/migration/restore-final-isolated.sh` is a user-executed candidate, tested on a private Mac PG17 ICU restored archive. It requires the already-reviewed stage roles, validates source archive checksums and source PG17, refuses changed public schema/ACL/owners or newly introduced sequences, creates a **new** `snapflare_final` without replacing stage, restores rows and original mapped ACL, derives per-table counts from the final archive, adds the three pre-reviewed role policies/grants, and compares public ACL after commit. Source freeze and source identity cannot be proved by the script. It does not configure HBA, point applications at the new DB, start services, migrate Storage objects, or perform a cutover. `CREATE DATABASE` is not transactional: after any error an empty or restored isolated final DB may remain; stop and inspect before attempting anything else. An ACL audit failure after commit does not roll back data. No automatic drop/cleanup is performed.

The `prepare-final-restore.py` helper is required next to the shell script. Real dump content and diagnostics must stay in a private directory. Tests use synthetic inputs and a local real-archive rehearsal only; PG17 client restore on Debian and an independently generated final archive still require staging verification. Do not execute against production without the verified freeze and final-sync gates.
