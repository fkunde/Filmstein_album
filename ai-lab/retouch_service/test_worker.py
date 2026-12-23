"""Integration child for scripts/test/ai-worker-fixture.cjs. No sockets or real data."""
import contextlib
import hashlib
import io
import json
from pathlib import Path
import sys
import types
from PIL import Image

sys.path.insert(0, str(Path(__file__).resolve().parents[2] / "tests" / "python"))
from test_worker_bounded import worker  # stub ML import only

# Simulate independent storage: IPC carries metadata and file IDs only. No
# image or credentials are passed to Next via these test doubles.
root = Path(sys.argv[1])


def call(message):
    sys.__stdout__.write(json.dumps(message) + "\n")
    sys.__stdout__.flush()
    return json.loads(sys.stdin.readline())


class Response(io.BytesIO):
    status = 200

    @property
    def headers(self):
        return {"Content-Length": str(len(self.getbuffer()))}


class FakeNetwork:
    def open(self, request, timeout):
        headers = {k.lower(): v for k, v in request.header_items()}
        if request.method == 'POST':
            assert request.full_url == 'https://web.invalid/api/retouch-worker/prepare'
            return Response(json.dumps(call({"prepare": json.loads(request.data), "headers": headers})).encode())
        assert 'x-snapflare-worker-key' not in headers
        url = worker.require_signed_r2_url(request.full_url)
        if request.method == 'GET':
            assert call({"get": url})
            return Response((root / "source.jpg").read_bytes())
        assert request.method == 'PUT' and headers['if-none-match'] == '*'
        digest = hashlib.sha256(request.data).hexdigest()
        assert digest == headers['x-amz-meta-sha256']
        (root / digest).write_bytes(request.data)
        assert call({"put": url, "headers": headers, "digest": digest})
        return Response()


class FakeEngine:
    yunet_path = None

    def process_bytes(self, data, opts):
        with Image.open(io.BytesIO(data)) as original:
            out = io.BytesIO()
            original.transpose(Image.Transpose.FLIP_LEFT_RIGHT).save(out, "JPEG", quality=94)
        return types.SimpleNamespace(jpeg_bytes=out.getvalue(), params={}, timing_ms={"total": 10},
                                     qc={"passed": True}, screen_moire_meta={})


if __name__ == "__main__":
    worker._image_opener = FakeNetwork
    job = json.loads(sys.stdin.readline())
    with contextlib.redirect_stdout(sys.stderr):
        result = worker.process_claimed_job(job, 'https://web.invalid', 'fixture-key', FakeEngine(), lambda: None, 'fixture')
        assert not result["failedPhotoIds"]
        call({"complete": worker.completion_metadata(result, 'fixture')})
