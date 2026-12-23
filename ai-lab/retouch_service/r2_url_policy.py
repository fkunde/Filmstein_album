"""Strictly limit image transfers to signed Cloudflare R2 HTTPS endpoints."""
from urllib.parse import parse_qs, urlsplit


def require_signed_r2_url(url: str) -> str:
    parsed = urlsplit(url)
    host = (parsed.hostname or '').lower()
    if (parsed.scheme != 'https' or not host.endswith('.r2.cloudflarestorage.com')
            or host == '.r2.cloudflarestorage.com' or parsed.username or parsed.password
            or parsed.port not in (None, 443) or parsed.fragment):
        raise ValueError('A signed R2 HTTPS URL is required')
    query = {key.lower(): value for key, value in parse_qs(parsed.query).items()}
    if not all(query.get(key) for key in ('x-amz-algorithm', 'x-amz-credential', 'x-amz-signature')):
        raise ValueError('A signed R2 HTTPS URL is required')
    return url
