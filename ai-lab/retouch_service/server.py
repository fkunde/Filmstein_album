"""Standalone HTTP service for Snapflare photo processing.

Dependencies are locked for the Linux worker in requirements.txt.

Endpoints:
  GET  /health                     -> liveness, engine version, loaded presets, active sync sessions
  GET  /presets                    -> list built-in JSON preset recipes & default options
  POST /v1/retouch                 -> JSON (`image_base64` + options) OR raw JPEG (`image/jpeg` + query params)
  DELETE /v1/sessions/<session_id> -> clear an event's SceneSyncSession anchor cache
"""
from __future__ import annotations

import argparse
import base64
import hmac
import json
import os
import threading
from http import HTTPStatus
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from typing import Any
from urllib.parse import parse_qs, urlparse

from retouch_v3.version import ENGINE_VERSION
from .pipeline import RetouchEngineAdapter, RetouchRequestOptions, decode_bytes_to_srgb


def _parse_bool(val: Any, default: bool) -> bool:
    if val is None:
        return default
    if isinstance(val, bool):
        return val
    return str(val).strip().lower() in {"1", "true", "yes", "on"}


def _options_from_dict(d: dict[str, Any]) -> RetouchRequestOptions:
    return RetouchRequestOptions(
        max_edge=int(d.get("max_edge", 1920)),
        jpeg_quality=int(d.get("jpeg_quality", 90)),
        preset=str(d.get("preset", "clean_tech_cool")),
        preset_strength=float(d.get("preset_strength", 1.0)),
        intensity=float(d.get("intensity", 1.0)),
        skin_smooth_strength=float(d.get("skin_smooth_strength", 0.54)),
        skin_texture_preserve=float(d.get("skin_texture_preserve", 0.68)),
        beard_conservative=_parse_bool(d.get("beard_conservative"), True),
        enable_crop_2a=_parse_bool(d.get("enable_crop_2a"), True),
        enable_screen_moire=_parse_bool(d.get("enable_screen_moire"), True),
        screen_moire_strength=float(d.get("screen_moire_strength", 0.85)),
        lut_path=d.get("lut_path"),
        lut_strength=float(d.get("lut_strength", 0.0)),
        xmp_path=d.get("xmp_path"),
        xmp_strength=float(d.get("xmp_strength", 0.75)),
        brand_preset=d.get("brand_preset"),
        brand_profile_dict=d.get("brand_profile") if isinstance(d.get("brand_profile"), dict) else None,
        session_id=str(d["session_id"]) if d.get("session_id") else None,
        timestamp=float(d["timestamp"]) if d.get("timestamp") is not None else None,
    )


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
    processing = threading.BoundedSemaphore(1)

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
            if not self._check_auth():
                return
            if not processing.acquire(blocking=False):
                self.close_connection = True
                self._send_json(HTTPStatus.SERVICE_UNAVAILABLE, {"error": "worker_busy"})
                return
            try:
                self._process_request()
            finally:
                processing.release()

        def _process_request(self) -> None:
            parsed = urlparse(self.path)
            if parsed.path not in ("/v1/retouch", "/v1/cull-batch"):
                self._send_json(HTTPStatus.NOT_FOUND, {"error": "not_found"})
                return

            try:
                content_len = int(self.headers.get("Content-Length", "0"))
            except ValueError:
                self._send_json(HTTPStatus.BAD_REQUEST, {"error": "invalid_content_length"})
                return
            if content_len <= 0 or content_len > max_upload_bytes:
                self._send_json(HTTPStatus.REQUEST_ENTITY_TOO_LARGE, {"error": "invalid_payload_size"})
                return

            raw = self.rfile.read(content_len)

            if parsed.path == "/v1/cull-batch":
                try:
                    body = json.loads(raw.decode("utf-8"))
                    items = body.get("items")
                    if not isinstance(items, list) or len(items) == 0:
                        self._send_json(HTTPStatus.BAD_REQUEST, {"error": "missing_items"})
                        return
                    from realtime_pipeline.quality_cull import BurstCullerSession, analyze_frame_quality

                    lm = _get_landmarker()
                    culler = BurstCullerSession(
                        max_gap_sec=float(body.get("max_gap_sec", 2.5)),
                        max_burst_span_sec=float(body.get("max_burst_span_sec", 5.5)),
                        max_burst_size=int(body.get("max_burst_size", 7)),
                        burst_sim_threshold=float(body.get("burst_sim_threshold", 0.85)),
                        drop_single_blink=_parse_bool(body.get("drop_single_blink"), True),
                    )
                    bursts: list[dict[str, Any]] = []
                    for it in items:
                        pid = str(it.get("photo_id") or "")
                        b64 = it.get("image_base64")
                        if not pid or not isinstance(b64, str) or not b64:
                            continue
                        img_b = base64.b64decode(b64)
                        rgb_u8, _ = decode_bytes_to_srgb(img_b, max_edge=1600)
                        ts_val = float(it["timestamp"]) if it.get("timestamp") is not None else None
                        with landmarker_lock:
                            rep = analyze_frame_quality(
                                rgb_u8,
                                landmarker=lm,
                                photo_id=pid,
                                timestamp=ts_val,
                                yunet_path=adapter.yunet_path,
                            )
                        bursts.extend(culler.ingest(rep))
                    bursts.extend(culler.flush())
                    flat_decisions = [d for b in bursts for d in b["decisions"]]
                    self._send_json(
                        HTTPStatus.OK,
                        {
                            "engine_version": ENGINE_VERSION,
                            "total": len(flat_decisions),
                            "burst_count": len(bursts),
                            "bursts": bursts,
                            "decisions": flat_decisions,
                        },
                    )
                except Exception as exc:
                    self._send_json(HTTPStatus.BAD_REQUEST, {"error": "cull_failed", "detail": str(exc)})
                return

            ctype = (self.headers.get("Content-Type") or "").lower()
            qs = {k: v[0] for k, v in parse_qs(parsed.query).items() if v}

            try:
                if "application/json" in ctype:
                    body = json.loads(raw.decode("utf-8"))
                    b64 = body.get("image_base64")
                    if not isinstance(b64, str) or not b64:
                        self._send_json(HTTPStatus.BAD_REQUEST, {"error": "missing_image_base64"})
                        return
                    img_bytes = base64.b64decode(b64)
                    opts = _options_from_dict(body)
                    return_mode = str(body.get("return_mode", "json_b64"))
                else:
                    # Direct binary JPEG/PNG upload (`Content-Type: image/jpeg`) + options in query params
                    img_bytes = raw
                    opts = _options_from_dict(qs)
                    return_mode = str(qs.get("return_mode", "jpeg"))

                res = adapter.process_bytes(img_bytes, opts)
            except Exception as exc:
                self._send_json(HTTPStatus.BAD_REQUEST, {"error": "retouch_failed", "detail": str(exc)})
                return

            if return_mode == "jpeg":
                self.send_response(HTTPStatus.OK)
                self.send_header("Content-Type", "image/jpeg")
                self.send_header("Content-Length", str(len(res.jpeg_bytes)))
                self.send_header("X-Snapflare-Engine", str(res.params.get("engine_version", ENGINE_VERSION)))
                self.send_header("X-Snapflare-Timing-Ms", str(res.timing_ms["total"]))
                self.send_header("X-Snapflare-QC-Passed", "true" if res.qc.get("passed") else "false")
                self.end_headers()
                self.wfile.write(res.jpeg_bytes)
                return

            self._send_json(
                HTTPStatus.OK,
                {
                    "engine_version": res.params.get("engine_version", ENGINE_VERSION),
                    "width": res.width,
                    "height": res.height,
                    "jpeg_bytes": len(res.jpeg_bytes),
                    "timing_ms": res.timing_ms,
                    "qc": res.qc,
                    "brand_meta": res.brand_meta,
                    "skin_retouch_meta": res.skin_retouch_meta,
                    "screen_moire_meta": res.screen_moire_meta,
                    "params": res.params,
                    "image_base64": base64.b64encode(res.jpeg_bytes).decode("ascii"),
                },
            )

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
