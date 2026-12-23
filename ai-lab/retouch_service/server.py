"""Standalone HTTP service for Snapflare photo processing.

Dependencies are locked for the Linux worker in requirements.txt.

Endpoints:
  GET  /health                     -> liveness, engine version, loaded presets, active sync sessions
  GET  /presets                    -> list built-in JSON preset recipes & default options
  POST image APIs retired; use the outbound R2 worker.
  DELETE /v1/sessions/<session_id> -> clear an event's SceneSyncSession anchor cache
"""
from __future__ import annotations

import argparse
import hmac
import json
import os
import threading
from http import HTTPStatus
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from typing import Any
from urllib.parse import urlparse

from retouch_v3.version import ENGINE_VERSION
from .pipeline import RetouchEngineAdapter


def create_server(
    adapter: RetouchEngineAdapter,
    host: str = "127.0.0.1",
    port: int = 8787,
    max_upload_bytes: int = 120 * 1024 * 1024,
    face_landmarker_path: str | Path | None = None,
    secret: str | None = None,
) -> ThreadingHTTPServer:
    expected_secret = (
        os.environ.get("SNAPFLARE_RETOUCH_SECRET", "") if secret is None else secret
    ).strip()
    landmarker_lock = threading.Lock()
    landmarker_state: dict[str, Any] = {"instance": None}
    lm_path = Path(
        face_landmarker_path
        or os.environ.get("SNAPFLARE_LANDMARKER_PATH", "scripts/blink/face_landmarker.task")
    )

    def _get_landmarker() -> Any:
        with landmarker_lock:
            if landmarker_state["instance"] is None:
                if not lm_path.exists():
                    raise FileNotFoundError(f"FaceLandmarker model not found: {lm_path}")
                from realtime_pipeline.quality_cull import create_face_landmarker

                landmarker_state["instance"] = create_face_landmarker(lm_path, num_faces=16)
            return landmarker_state["instance"]

    # Do expensive work serially while keeping /health responsive. Initialize
    # the production landmark model before advertising readiness.
    if os.environ.get("SNAPFLARE_REQUIRE_MODELS") == "1":
        import cv2
        cv2.setNumThreads(1)
        _get_landmarker()

    class Handler(BaseHTTPRequestHandler):
        def log_message(self, fmt: str, *args: Any) -> None:
            if os.environ.get("RETOUCH_QUIET_LOGS") != "1":
                super().log_message(fmt, *args)

        def _send_json(self, code: int, payload: dict[str, Any]) -> None:
            body = json.dumps(payload, ensure_ascii=False).encode("utf-8")
            self.send_response(code)
            self.send_header("Content-Type", "application/json; charset=utf-8")
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)

        def _check_auth(self) -> bool:
            if not expected_secret:
                return True
            token = (self.headers.get("X-Snapflare-Retouch-Secret") or "").strip()
            if not token:
                auth_header = (self.headers.get("Authorization") or "").strip()
                if auth_header.lower().startswith("bearer "):
                    token = auth_header[7:].strip()
            if token and hmac.compare_digest(token, expected_secret):
                return True
            self.close_connection = True
            self._send_json(HTTPStatus.UNAUTHORIZED, {"error": "unauthorized"})
            return False

        def do_GET(self) -> None:
            if not self._check_auth():
                return
            parsed = urlparse(self.path)
            if parsed.path == "/health":
                self._send_json(
                    HTTPStatus.OK,
                    {
                        "status": "ok",
                        "engine_version": ENGINE_VERSION,
                        "yunet_model": adapter.yunet_path.name,
                        "default_preset": "clean_tech_cool",
                        "available_presets": sorted(adapter.available_presets.keys()),
                        "active_sync_sessions": adapter.active_session_count(),
                        "landmarker_loaded": landmarker_state["instance"] is not None,
                    },
                )
                return
            if parsed.path == "/presets":
                self._send_json(
                    HTTPStatus.OK,
                    {
                        "default_preset": "clean_tech_cool",
                        "defaults": {
                            "max_edge": 1920,
                            "jpeg_quality": 90,
                            "skin_smooth_strength": 0.46,
                            "skin_texture_preserve": 0.70,
                            "beard_conservative": True,
                            "enable_crop_2a": True,
                        },
                        "presets": adapter.available_presets,
                    },
                )
                return
            self._send_json(HTTPStatus.NOT_FOUND, {"error": "not_found"})

        def do_DELETE(self) -> None:
            if not self._check_auth():
                return
            parsed = urlparse(self.path)
            if parsed.path.startswith("/v1/sessions/"):
                sid = parsed.path[len("/v1/sessions/") :].strip("/")
                removed = adapter.clear_session(sid)
                self._send_json(HTTPStatus.OK, {"session_id": sid, "cleared": removed})
                return
            self._send_json(HTTPStatus.NOT_FOUND, {"error": "not_found"})

        def do_POST(self) -> None:
            self.close_connection = True
            self._send_json(HTTPStatus.GONE, {"error": "use_r2_pull_worker_v2"})


    return ThreadingHTTPServer((host, port), Handler)


def main() -> None:
    parser = argparse.ArgumentParser(description="Snapflare Standalone AI Retouch HTTP Worker")
    parser.add_argument("--host", default=os.environ.get("HOST", "127.0.0.1"))
    parser.add_argument("--port", type=int, default=int(os.environ.get("PORT", "8787")))
    default_yunet = (
        Path("ai-lab/retouch_service/models/yunet.onnx")
        if Path("ai-lab/retouch_service/models/yunet.onnx").exists()
        else Path("ai-lab/private/yunet.onnx")
    )
    parser.add_argument(
        "--yunet",
        type=Path,
        default=Path(os.environ.get("YUNET_PATH", str(default_yunet))),
    )
    parser.add_argument(
        "--vivo-logo",
        type=Path,
        default=Path(os.environ.get("VIVO_LOGO_PATH", "ai-lab/private/vivo_brand_logo.png")),
    )
    args = parser.parse_args()

    adapter = RetouchEngineAdapter(
        yunet_path=args.yunet,
        vivo_logo_path=args.vivo_logo if args.vivo_logo.exists() else None,
    )
    srv = create_server(adapter, host=args.host, port=args.port)
    auth_mode = "enabled (SNAPFLARE_RETOUCH_SECRET)" if os.environ.get("SNAPFLARE_RETOUCH_SECRET", "").strip() else "off (localhost only)"
    print(f"Snapflare Retouch Service {ENGINE_VERSION} listening on http://{args.host}:{args.port} [auth: {auth_mode}]", flush=True)
    try:
        srv.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        srv.server_close()


if __name__ == "__main__":
    main()
