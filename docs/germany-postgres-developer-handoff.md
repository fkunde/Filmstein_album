# Snapflare PostgreSQL developer handoff

The operator reports that on 2026-12-22 Germany switched to PostgreSQL 17 and
PostgREST 16.8 on private Unix sockets. This note does not independently verify
the live configuration. GitHub main fetched for this branch was `a650a6c`;
this optimization branch is not production-ready and must not be deployed.

## Local development

Use `.env.example` with fictional local-only credentials and an isolated local
schema. Its default `SNAPFLARE_DATABASE_MODE=legacy` intentionally cannot switch
production on deployment. For an explicitly prepared PostgreSQL test environment
use `SNAPFLARE_DATABASE_MODE=postgres`, `SNAPFLARE_POSTGREST_SOCKET` and a private
`SNAPFLARE_POSTGREST_JWT_SECRET`. Blink and project actions additionally use the
`SNAPFLARE_BLINK_DB_SOCKET_DIR`, `_NAME`, `_PORT` and corresponding
`SNAPFLARE_ACTION_DB_SOCKET_DIR`, `_NAME`, `_PORT` variables. A DATABASE_URL
alone is not the application's complete configuration. Never put real secrets
in source control or expose PostgreSQL or the bridge publicly. A successful
login smoke test does not provide a complete business schema or prove upload,
worker, permission, and watermark functionality.

## Migrations and recovery

The tracked deployer does not apply SQL migrations. Maintain a separately
reviewed migration ledger and explicit ordering; never infer production schema
from Git history alone. Back up, verify restoration in isolation, record the
current schema and role/ACL/RLS state, then apply only reviewed migrations in
order and verify both schema and application behaviour. Supply a tested
rollback and handle new writes before restoring an older snapshot; rollback of
code alone cannot reverse database writes. The optimization migrations numbered
20261223010000–070000 are candidates and must not be applied until their
individual dependencies and end-to-end acceptance have been completed. The
050000–070000 media and watermark changes in particular are incomplete.

The canonical production environment is `/etc/filmstein_album/filmstein.env`;
release packaging must preserve it rather than copying stale release settings.
Preserve the existing `ADMIN_SESSION_SECRET`, webhook and R2 credentials and
session semantics; never log their values. Verify runtime environment sources
and any build-time `NEXT_PUBLIC_*` inlining during a simulated deployment before
release. Consult `docs/postgres-transition.md` for the existing transition details.
