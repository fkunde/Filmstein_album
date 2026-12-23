# Watermark queue — isolated candidate, not deployment-ready

Default off; no production installation. The direct media CLI alternates
uploads and watermark work when SNAPFLARE_WATERMARK_QUEUE_ENABLED=true.
The API and worker both need this flag, separate peer identities and the
same authorized R2_PUBLIC_BASE_URL. The API reads progress from PG; projects
predating installation require an authorized initialize_existing(uuid)
call. Uninitialized is not complete. Only same-project managed logos and
same-photo R2 displays are accepted. Generated keys include generation,
source-file ID and job ID. Upload and watermark share the same session lock
and scratch budget. On a missing inline preview, client-render checks access,
raises queue priority, shares a finite wait by photo/signature and redirects
only to a current derivative. Timeout returns 503/no-store; no raw fallback.
Run scripts/test/direct-worker-pg17.sh for a real Sharp+PG17 render against
fake S3, supersession, disable, permission checks and a second idle pass.

Still outstanding: existing-project bootstrap procedure, authenticated
attachment/full-resolution coordination, UI timeout recovery, immutable
logo uploads, and reference-checked R2 garbage collection. Old generated
keys enter a manifest, not an automatic deletion process. Existing copies
require manual review. Keep production off this candidate.

The 060000 migration depends on 050000. The separate 070000 migration adds
conditional publication metadata and a garbage manifest, not object deletion.
On an isolated synthetic PG17 only, run:

```sh
PG_BIN=/path/to/postgresql17/bin bash scripts/test/watermark-queue-pg17.sh
npx vitest run tests/ui/watermarkProgress.test.tsx
```

The API role can execute only the named security-definer functions and must
use a dedicated Unix-socket peer mapping to the app OS account. Database TCP,
password fallback, additional public grants and enabling this example against
production are not part of this candidate. The worker must hold its singleton
advisory lock on one dedicated connection while doing work, abort on connection
loss and use bounded timeouts. Its verified R2 write must happen before the
transactional publication; database metadata alone cannot verify R2 content.

Rollback scripts fail closed while jobs, active work or publication metadata
exist. Stop an isolated worker and explicitly reconcile its objects first;
never erase production data to force rollback. The synthetic test does not
establish real R2 interoperability, web permission parity or deployment safety.

### Headline progress origin (`20261223160000_watermark_progress_origin.sql`)

The existing generation identifies album watermark settings, not why a photo's source changed. A committed AI edit inserts an explicitly marked `display` file (`processing_meta.derived_from = 'ai_retouch'`), which requeues that photo in the same generation. The migration records `jobs.progress_origin` (`album` by default, `ai_retouch` only when an AI-derived display supersedes a completed album job or another AI-origin job). A still-unfinished album job remains album work if AI replaces its source; a new generation (user saves watermark settings/logo), a new upload or a non-AI source update is visible album work. Worker leases, retry logic, R2 publishing and cleanup are unchanged. Existing rows keep the safe `album` default: historical source metadata alone cannot identify origin without risking hiding a real album job.

`progress(project_id)` performs the existing aggregate and also returns `album` (same count fields, generation, enabled) filtered by `progress_origin='album'` in the same scan. The inline album headline uses only `album`; an older backend without this field falls back to the original aggregate. Malformed projections fail closed. The separate AI queue retains its own display. Rollback restores the old function definitions and drops only the metadata field; queued processing is untouched. Apply SQL before publishing the web candidate, and record the usual migration check.
