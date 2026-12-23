# Watermark queue — isolated candidate, not deployment-ready

This work is disabled by default. Do not apply either migration or enable the
feature in production yet. Existing-album initialization has only an isolated SQL test and is not wired to an authorized API. Rendering,
consumer-priority routing, single-worker supervision, crash recovery and
reference-checked object cleanup have not been integrated. Existing previews
with copies require manual review; no legacy object is automatically deleted.
The progress view reports database counts for the current generation, not an
estimate. A missing target is reported as uninitialized, never as completed.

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
