# Upload processing boundaries (development draft; not deployment-ready)

The keyed upload scheduler is currently a tested library only, not wired to UploadPanel. Do not enable parallel uploads until cross-client atomic deduplication, idempotent init/complete, conflict ordering, timeouts and recovery have been proven against the PostgreSQL mode. Browser-only locks cannot guarantee cross-client correctness.

| Module | Current boundary | Safe disabled behavior / remaining work |
| --- | --- | --- |
| Upload transport | Browser-to-R2 direct transport; currently serial | Five-slot transport integration, finite retries and verified durable complete response remain required. |
| Exact deduplication | Existing per-file SHA-256 and analysis | Streaming browser hashing, batched API, suitable indices and atomic cross-client claim remain required. Disabling checks must not silently accept duplicates. |
| Derivatives | Existing image processing | Independent bounded worker, shared disk budget, retries and recovery remain required. No extra Next server process. |
| Watermark rebuild | Existing client-render; bounded process-local caches | Persistent versioned jobs, priority, generation progress and verified safe old-derived cleanup remain required. Failure must not reveal an unwatermarked source. |
| AI pull worker | Existing pull protocol | On this branch legacy web processing and unsafe result publication are intentionally disabled; AI results cannot currently publish. Worker must upload all derivatives directly and publication must validate ownership, lease and object integrity. Offline must remain queued or report unavailable, never fall back to web image processing. |

No new runtime switch in this draft is implemented or safe to rely on. Configuration defaults, startup, migrations, recovery and rollback instructions must be documented and tested alongside each implemented module, before enabling it in production. Existing PostgreSQL mode and authorization boundaries must remain intact.
