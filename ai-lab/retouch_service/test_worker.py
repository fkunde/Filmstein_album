"""E2E test for Snapflare Mac Pull Worker (`retouch_service.worker`).

Spins up a lightweight mock Snapflare server on localhost, verifies:
  1. Authenticated download via `/api/retouch-worker/file`
  2. Local burst culling + V5.1.2 retouch via `process_claimed_job`
  3. Valid full-resolution JPEG base64 + explainable params + QC pass returned
"""
from __future__ import annotations

import base64
import io
import threading
from http import HTTPStatus
from http.server import BaseHTTPRequestHandler, HTTPServer
from pathlib import Path

from PIL import Image, ImageOps

from retouch_service.pipeline import RetouchEngineAdapter
from retouch_service.worker import process_claimed_job

SAMPLE_IMG = Path("/Users/yuki/Desktop/PhotoRetouchTest/Original/CRX_7460.JPG")


def main() -> None:
    if not SAMPLE_IMG.exists():
        # Synthesize a fallback test JPEG if Desktop sample isn't mounted
        buf = io.BytesIO()
        Image.new("RGB", (2400, 1600), (140, 128, 118)).save(buf, format="JPEG", quality=92)
        sample_bytes = buf.getvalue()
    else:
        sample_bytes = SAMPLE_IMG.read_bytes()

    secret = "sfwk_test_pull_worker_secret"

    class MockServer(BaseHTTPRequestHandler):
        def log_message(self, fmt: str, *args: object) -> None:
            return

        def do_GET(self) -> None:
            if self.headers.get("X-Snapflare-Worker-Key") != secret:
                self.send_response(HTTPStatus.UNAUTHORIZED)
                self.end_headers()
                return
            self.send_response(HTTPStatus.OK)
            self.send_header("Content-Type", "image/jpeg")
            self.send_header("Content-Length", str(len(sample_bytes)))
            self.end_headers()
            self.wfile.write(sample_bytes)

    srv = HTTPServer(("127.0.0.1", 0), MockServer)
    port = srv.server_address[1]
    t = threading.Thread(target=srv.serve_forever, daemon=True)
    t.start()

    try:
        adapter = RetouchEngineAdapter(yunet_path=Path("ai-lab/retouch_service/models/yunet.onnx"))
        lm_path = Path("scripts/blink/face_landmarker.task")
        from realtime_pipeline.quality_cull import create_face_landmarker

        lm = create_face_landmarker(lm_path, num_faces=16)

        job = {
            "leaseId": "lease-test-001",
            "projectId": "proj-test",
            "sessionId": "project-proj-test",
            "cull": True,
            "retouch": True,
            "config": {
                "preset": "clean_tech_cool",
                "intensity": 1.0,
                "skin_smooth_strength": 0.54,
                "enable_crop_2a": True,
                "enable_screen_moire": True,
            },
            "items": [
                {
                    "photoId": "p1",
                    "action": "cull",
                    "downloadUrl": "/api/retouch-worker/file?projectId=proj-test&photoId=p1",
                    "requiresWorkerAuth": True,
                    "timestamp": 1000.0,
                    "fileName": "CRX_7490_a.JPG",
                },
                {
                    "photoId": "p2",
                    "action": "cull",
                    "downloadUrl": "/api/retouch-worker/file?projectId=proj-test&photoId=p2",
                    "requiresWorkerAuth": True,
                    "timestamp": 1000.5,
                    "fileName": "CRX_7490_b.JPG",
                },
            ],
        }

        result = process_claimed_job(
            job=job,
            server_url=f"http://127.0.0.1:{port}",
            worker_key=secret,
            adapter=adapter,
            get_landmarker=lambda: lm,
        )

        assert result["leaseId"] == "lease-test-001"
        assert len(result["cullDecisions"]) == 2, result["cullDecisions"]
        assert len(result["retouchedPhotos"]) == 1, f"Expected 1 winner retouched, got {len(result['retouchedPhotos'])}"
        assert len(result["failedPhotoIds"]) == 0, result["failedPhotoIds"]

        payload = result["retouchedPhotos"][0]["payload"]
        assert payload["engine_version"] == "v5.1.2"
        assert payload["qc"]["passed"] is True
        jpg = base64.b64decode(payload["image_base64"])
        with Image.open(io.BytesIO(jpg)) as im:
            with Image.open(io.BytesIO(sample_bytes)) as source:
                assert im.size == ImageOps.exif_transpose(source).size, im.size

        print(
            f"PASS PULL WORKER E2E: 2 burst frames -> 1 winner retouched "
            f"({len(jpg) // 1024} KB, {payload['timing_ms']['total']:.0f} ms, QC=OK)"
        )
    finally:
        srv.shutdown()
        srv.server_close()


if __name__ == "__main__":
    main()
