# Snapflare album usage (measurement only)

The authenticated existing GET /api/projects?includeUsage=1 also returns
a usage object for the caller. The existing data array is unchanged. Without
the flag, no additional data is requested or returned. No migration, new key,
scheduled job, upload trigger, new screen, or quota enforcement is required.

- albumCount: existing albums that this account created, including empty ones.
  Albums the account only collaborates on never count toward its own usage.
- uploadedBytes: registered Original/RAW versions still in those albums,
  including uploads by registered collaborators, QR intake and FTP. This is
  retained source media, not cumulative network traffic or a lifetime upload ledger.
- estimatedStoredBytes: includes registered derivatives such as display,
  thumbnail and AI outputs, in addition to the originals. This follows the
  album listing's live-photo scope and is not the final storage provider invoice.
- unknownSizeFileCount: legacy rows without a valid recorded size; their
  bytes are omitted rather than fetched from R2.
- albums: the same three byte/coverage fields for every owned album, keyed by album ID.

The estimate uses the existing listing's non-trash photos and recorded file
sizes. It excludes historical/permanently deleted data, fully trashed photos,
bucket orphans, extra physical copies and assets outside the photo-file index.
It does not scan objects or add a background poll. Only use the opt-in flag when
someone explicitly needs usage, never on a short timer.
