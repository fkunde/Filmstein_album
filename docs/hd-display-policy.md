# HD display and large-image policy (2026-12-23)

All newly submitted direct admin/iOS uploads, public QR uploads and legacy FTP
uploads now bind the fixed HD preset `4000`, including new retouched versions.
All newly issued AI leases also use 4000 instead of inheriting old display-size
preferences. The upload UI no longer offers the previous preset alternatives.

| Incoming image | Display branch | Large branch |
| --- | --- | --- |
| JPEG, max edge ≤ 4000 px **and** ≤ 5 MiB (5,242,880 bytes), safe to reuse | Preserve encoded pixel data; remove private metadata/APP/COM/trailers, no lossy re-encode | Original remains private and independently available to authorized administrators; no redundant Large control |
| Max edge > 4000 px, regardless of bytes | Downscale to max edge 4000 without enlarging, JPEG | Keep untouched original (or newest full-resolution retouch) |
| Max edge ≤ 4000 px, bytes > 5 MiB | Re-encode JPEG at unchanged dimensions | Same-resolution original/retouch remains separately available as Large |
| Profile, EXIF orientation, unsupported JPEG coding/color or other accepted image formats | Normalize color/orientation and re-encode to JPEG even if already within thresholds | Original is retained but Large is not advertised merely for internal normalization |

No derivative reuses the unsanitized private original: server-side JPEG codec
marker/entropy copying (and the equivalent local Mac worker policy) strips
APP/COM, thumbnails, and bytes after EOI; metadata/profile/Adobe transform/
orientation conditions prevent unsafe reuse. The original branch is unchanged.
Thumbnails continue to be generated separately and watermarked displays are
separate render products: neither modifies the private source.

For the ordinary HD branch, quality is selected once using source-byte density
and target size, with **at most one** adaptive lower-quality retry if the first
encoding exceeds 5 MiB. The result is a best-effort 5 MiB size target, not a
hard upload rejection limit: extreme high-entropy 16 MP content may remain
over the target even on the retry. Preserve dimensions and use the bounded
second result rather than looping, reducing the actual dimensions, or failing
a legitimate original. Do not promise that watermarked JPEGs have the same
compressed size. The original > 5 MiB classification is before stripping
metadata and always triggers the requested re-encode.

Already-bound non-HD upload sessions and issued worker leases keep their
immutable existing preset and remain replayable; the old session and object
keys/permissions are not modified. No database migration or bulk legacy-file
reprocessing is required. Existing rows whose actual HD is historically smaller
still expose the genuinely larger rendition. Existing photos below both
thresholds with same-resolution historical compression get only HD in the
public download menu; authorized management can always fetch the camera
original. This is intentional: new rules do not retroactively restore old HD
data or delete old versions.

## Client API and UI

`GET /api/projects/[id]` already returns `photos[].sizes.display`,
`photos[].sizes.full`, and `photos[].sizes.source`, each with `width`,
`height`, `bytes` (nullable/omitted if no size is available). The full fields
represent the *latest* version's original (AI edits included); source identifies
the first camera original. The API additionally returns authoritative `photos[].hasLargeImage` calculated
from database sizes; the web prefers this flag (older response fallback is
`hasLargeImage(sizes)`): a genuinely
larger dimension or a distinct byte size when the full source exceeds either HD
threshold, not a dimension-only comparison. Missing size metadata does not
invent a large asset. Native iOS should use the authoritative flag and these server fields for both
original/retouch version state and the large button (including same-resolution
>5 MiB), without probing a whole JPEG over the network. The iOS upload path
uses the fixed server policy even if an old client sends a legacy preset.
"Large image" / "大图" is the Web term for view/download, not "全尺寸".

The local Mac worker builds a clean display from its fresh retouch JPEG under
the same policy and generates the thumbnail only. It still publishes the
original, display, and thumb separately via the existing verified R2 capability
and manifest contract. The new Python source must be packaged into the local
Mac application and installed before that client benefits; a server-only
release does not update a running local worker. No raw image upload or existing
raw branch behavior was changed.
