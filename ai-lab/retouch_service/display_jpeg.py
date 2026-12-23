"""Fixed HD display policy, with lossless removal of private JPEG metadata."""
from __future__ import annotations

import io
import math
from PIL import Image, ImageOps, ImageCms

HD_MAX_EDGE = 4000
HD_MAX_BYTES = 5 * 1024 * 1024


def sanitize_jpeg(jpeg: bytes) -> bytes | None:
    """Keep only baseline/progressive codec markers and entropy, not APP/COM.

    Mirrors the web worker allowlist. Reject ambiguous Adobe colour transform,
    alternate JPEG coding variants, truncated streams and excessive headers.
    Metadata and any bytes past EOI must never reach the display branch.
    """
    if not jpeg.startswith(b'\xff\xd8'):
        return None
    pos = 2
    keep = 0
    ranges = []
    scanning = frame = saw_scan = False
    segments = 0
    while pos < len(jpeg):
        if scanning:
            pos = jpeg.find(b'\xff', pos)
            if pos == -1:
                return None
        if jpeg[pos] != 0xff:
            return None
        marker = pos
        while pos < len(jpeg) and jpeg[pos] == 0xff:
            pos += 1
        if pos == len(jpeg):
            return None
        code = jpeg[pos]
        pos += 1
        if scanning and (code == 0 or 0xd0 <= code <= 0xd7):
            continue
        scanning = False
        if code == 0xd9:
            if not saw_scan:
                return None
            ranges.append((keep, pos))
            return b''.join(jpeg[a:b] for a, b in ranges)
        segments += 1
        if segments > 512 or pos + 2 > len(jpeg):
            return None
        size = int.from_bytes(jpeg[pos:pos+2], 'big')
        end = pos + size
        if size < 2 or end > len(jpeg):
            return None
        if code == 0xfe or 0xe0 <= code <= 0xef:
            if code == 0xee:
                return None
            if marker > keep:
                ranges.append((keep, marker))
            keep = end
        elif code in (0xc0, 0xc2):
            if frame or size != 17:
                return None
            frame = True
        elif code == 0xda:
            if not frame or size < 8:
                return None
            saw_scan = scanning = True
        elif code not in (0xdb, 0xc4, 0xdd):
            return None
        pos = end
    return None


def build_display_and_thumb(jpeg: bytes, image: Image.Image, preset: str):
    """Preserve originals, only derive HD if needed; still create thumbnail.

    Historical in-flight worker leases carry their original explicit size.
    Returns {branch: (jpeg_bytes, width, height)}; no metadata from originals.
    """
    if preset not in ('original', '1600', '4000', '6000'):
        raise ValueError('Unknown display size')
    clean = None
    if (preset == '4000' and max(image.size) <= HD_MAX_EDGE and len(jpeg) <= HD_MAX_BYTES
            and image.mode == 'RGB' and not image.info.get('icc_profile')
            and image.getexif().get(274, 1) == 1):
        clean = sanitize_jpeg(jpeg)

    results = {}
    if clean is not None:
        results['display'] = (clean, image.width, image.height)
        # Reuse the compressed JPEG; the only decoding/resize left is the small thumbnail.
        image.draft('RGB', (400, 400))

    # Do not expose EXIF or other private metadata; orientation normalization is
    # still required before rendering fallback images.
    oriented = ImageOps.exif_transpose(image)
    try:
        # Retouch engine normally emits sRGB with no profile. If a valid
        # embedded profile is supplied, normalize before removing it.
        if image.info.get('icc_profile'):
            converted = ImageCms.profileToProfile(
                oriented, ImageCms.ImageCmsProfile(io.BytesIO(image.info['icc_profile'])),
                ImageCms.createProfile('sRGB'), outputMode='RGB')
            oriented.close()
            oriented = converted
        if clean is None:
            edge = max(oriented.size) if preset == 'original' else int(preset)
            derived = oriented.copy()
            try:
                derived.thumbnail((edge, edge), Image.Resampling.LANCZOS)
                derived.info.clear()
                density = len(jpeg) / max(1, derived.width * derived.height)
                quality = (84 if density > 1.5 else 88 if density > .6 else 92) if preset == '4000' else 90

                def encode(q):
                    out = io.BytesIO()
                    derived.save(out, format='JPEG', quality=q)
                    return out.getvalue()

                data = encode(quality)
                if preset == '4000' and len(data) > HD_MAX_BYTES:
                    quality = max(20, min(quality - 12, math.floor(quality * (HD_MAX_BYTES / len(data)) ** 1.1)))
                    data = encode(quality)
                results['display'] = (data, derived.width, derived.height)
            finally:
                derived.close()

        derived = oriented.copy()
        try:
            derived.thumbnail((400, 400), Image.Resampling.LANCZOS)
            derived.info.clear()
            out = io.BytesIO()
            derived.save(out, format='JPEG', quality=76)
            results['thumb'] = (out.getvalue(), derived.width, derived.height)
        finally:
            derived.close()
    finally:
        oriented.close()
    return results
