# Direct-to-canonical original intake (candidate, off by default)

## Why not CopyObject

The Germany R2 account was tested on 2026-12-23 with two tiny randomized
disposable objects only. Presigned single-part create-only PUT returned 200,
a repeat PUT 412 with unchanged content, provider HeadObject SHA-256 and ETag
matched, browser CORS preflight from the actual Snapflare origin returned 204
and allowed PUT, Content-Type, If-None-Match and x-amz-checksum-sha256.
Wrong CopySource ETag returned 412; concurrent create-only server copy gave
one 200 and one 412; target full GET SHA matched but target provider
HeadObject **did not retain SHA-256**. Copy optimization was not enabled.
Both exact probe objects were conditionally deleted and HEAD404. This
candidate avoids copying entirely.

Read-only actual R2 lifecycle audit: one enabled rule across all objects,
only aborts incomplete multipart uploads. No current/noncurrent object
expiration or transition. No credentials, policies, or production data were
changed during either test.

## Flow and safety

1. New browser advertises `directCanonicalOriginal:true`. Web flag
   `SNAPFLARE_R2_DIRECT_CANONICAL=disabled` by default. Existing browser,
   iOS and customer QR clients keep legacy temporary upload/stream PUT.
2. Authorized init creates the existing durable upload session/work and
   placeholder/target. A new purpose-specific JWT scope
   `sf_canonical_intake` (session, project, authenticated administrator)
   is minted only for the exact private PostgREST RPC endpoint.
   Migration 20261223140000 binds the already allocated private random
   `work.orig_key` to project/photo/branch/UUID.bin, validates owner,
   target, bucket, initiated state, and existing canonical key uniqueness.
   Generic anon access cannot acquire the binding. The session's immutable
   identity/size/hash/source key are frozen by an always-enabled trigger.
   A private durable intake ledger tracks issued URL lifetime and registration.
3. Presign immutable single-part browser PUT directly at that final R2 key:
   required signed If-None-Match:*, SHA-256 and application/octet-stream.
   No public object URL is returned or stored by the canonical init path.
   A failed binding ACK never falls back to mutable storage; same-session
   replay checks the binding even after the flag is disabled. ACK requires
   provider HEAD size and SHA. A retry or stale browser URL cannot overwrite
   an existing object.
4. The worker claims the exact existing durable lease; for a final-key source
   it checks the private binding and exact expected key. Download the source
   **once** for scratch/EXIF, verify local SHA and actual GET ETag against
   provider HEAD SHA/length/ETag, then return the already-existing canonical
   key as original output. No CopyObject, no original PUT. Derive thumbnail
   and display exactly as before. Missing checksum, ETag or mismatched bytes
   fail closed, never replace/re-upload the original. Legacy path remains
   the existing safe conditional stream PUT. Worker understands canonical
   sources even if new intake is disabled.
5. Existing transactional publish validates the canonical key and writes
   photo_files, receipt, status, and releases work atomically. A receipt
   trigger verifies the binding and file identity inside that transaction,
   then registers the permanent original provenance. Lost commit ACK is
   safely reconciled by the existing receipt. Nothing exposes a canonical
   original as a formal photo before registration.
6. Existing stage GC candidates require `uploads/...`, so a final-key
   source never qualifies. An immutable intake ledger retains permanent
   registered provenance, even on eventual project/account/photo deletion.
   The owner-only recovery audit view lists never-registered, expired
   failed/removed sessions only after the signed-URL period plus a minimum
   24 h grace, with no active lease or known formal references. Failed
   uploads may be the photographer's only original; this is intentionally
   **read-only**, not a delete queue, and never an unattended object delete.
   A separate audited recovery/deletion decision is required for these
   objects. Registered originals remain covered by existing photo lifecycle,
   not the temporary-stage collector. No presigned URL may be minted for a
   completed session. The ledger conservatively tracks at least 20 minutes
   from each preparation, longer than the 15 minute PUT signature.

## Rollout and validation

- Merge with stream-hash candidate by using its writer-verified scratch
  SHA attestation in the canonical branch to avoid a second local hash;
  retain identity checks and time the canonical verification separately.
  The standalone candidate verifies the pinned private scratch file directly.
- Before enabling: deploy a compatible worker and web build with flag OFF;
  install 20261223140000 after a tested backup/restore; ensure private
  role grants and schema cache refreshed; verify the **actual signed scoped
  RPC through the private bridge** and baseline service health. Do not select
  canonical intake with an older worker or a missing migration.
- Isolated PG17 worker fixture and fake storage prove zero original PUT on
  a direct canonical job, original bytes retained, exact key persisted in
  photo_files and receipt, lossless commit ACK retry, freeze guard,
  stage-GC exclusion for registered and abandoned canonical sources,
  recovery-only audit and rollback refusal after bindings.
- Start a private isolated end-to-end synthetic upload using the compatible
  release, authorized account and dedicated empty project; make opt-in
  temporary. Verify signed create-only PUT and actual provider SHA, preview
  versions and original downloads byte-for-byte, session status and receipt,
  no original re-PUT in worker timing/network instrumentation, no public
  visibility before commit, same-key retry and GC dry-run. Verify original
  camera RAW and JPEG, version replacement and old client path. Only then
  enable feature and repeat a measured upload test.
- On regression, disable web flag to stop new canonical bindings, keep
  compatible worker and migration to drain/recover already bound sessions.
  Never roll back the binary while outstanding canonical sessions exist.
  Migration rollback refuses once any canonical ledger row exists. Never
  restore an older DB snapshot over newer photo/session writes.
- User-facing speed measurement compares direct output phases and total
  transmitted bytes; no claimed improvement until end-to-end measurement.



## Isolated production canary gate

Keep `SNAPFLARE_R2_DIRECT_CANONICAL=disabled`. Only on an explicit
operator-approved synthetic test, set the server-side (never NEXT_PUBLIC)
`SNAPFLARE_R2_DIRECT_CANONICAL_TEST_PROJECT_ID` to the canonical lowercase
UUIDv4 of a brand-new private synthetic project created through
`POST /api/projects`. Do not reuse a customer album or set the global flag
during the test. The gate requires an exact project match, valid UUIDv4,
client opt-in and normal authentication/project management permission. It
does not bypass the scoped RPC. Empty/malformed/mismatched values fail closed
to the legacy transport; existing authorized bound sessions remain immutable
on retries with the gate removed. Remove the test-project setting once the
synthetic verification has finished, keeping the global flag disabled until
approval of the entire gate.

Use synthetic JPEGs only. Poll the session to completion, compare exact
receipt/canonical ledger and registered source keys, provider SHA and
downloaded SHA, compare old client behavior, and ensure the stage GC never
selects the final key. Cleanup only the exact disposable project using its
normal authorized delete API after verifying every referenced storage key
belongs to that project and no other references exist. Verify deletion and
HEAD of the exact objects, never perform a broad R2 prefix delete. Keep
the immutable provenance ledger; never remove a failed/unregistered source
automatically. Do not copy tokens or presigned URLs into logs.
