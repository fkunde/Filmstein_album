# Stable asynchronous gallery ordering

The album uses upload date descending by default. A placeholder previously
used its pending upload's creation timestamp, while after preview rendering
the same logical photo used the new display file's creation timestamp. This
made completed images jump to the beginning of the gallery even though the
photo ID did not change. Rendering new versions could cause the same effect.

New placeholders record their upload time as `photos.metadata.gallery_uploaded_at`.
Migration `20261223130000_stable_gallery_upload_order.sql` protects that date
when rendering removes `pending_upload` and also adopts the original pending
creation time for already existing placeholders on their next update. It does
not backfill or scan the database. Later metadata updates cannot replace the
stored timestamp. Apply the migration before releasing the application changes;
the rollback drops only the trigger and function, leaving recorded dates intact.

Historical completed photos without the field use the earliest currently
available original/RAW creation time, calculated from file rows the gallery
already loads. No extra DB reads or R2 calls. If no source timestamp is
available, the existing display/row timestamp fallbacks still apply. The
shared response exposes only the upload date, not the private metadata.
Existing historical dates cannot be reconstructed if their old source files
are no longer present.

Explicit date and name sorting remain available, including both directions.
Name ordering uses the stable original filename rather than the auto-generated
display filename; identical dates/names use the photo ID as a deterministic
tie-breaker. New uploads can appear according to the selected sort, while the
transition of an existing placeholder to a completed image does not reorder it.

Synthetic checks: vitest mapping/sorting (including public response), isolated
PostgreSQL 18 migration/trigger/rollback test, TypeScript. No live database
changes are performed by the tests.
