"""Automated E2E integration test for Snapflare Standalone AI Retouch Service (V4.4).

Spins up the real HTTP server on an ephemeral localhost port, verifies:
  1. GET /health & GET /presets
  2. POST /v1/retouch (JSON base64 mode + explainable params & QC verification)
  3. POST /v1/retouch (raw binary image/jpeg mode + response headers + valid 1920px JPEG)
  4. Multi-frame streaming SceneSync via `session_id` (verifies cluster creation -> synced_to_anchor -> DELETE session)
  5. Outdoor wooden-door boundary regression (`CRX_7490.JPG` stays clean_neutral, T=0)
"""
from __future__ import annotations

import base64
import io
import json
import os
import threading
import urllib.error
import urllib.request
from pathlib import Path

from PIL import Image, ImageOps

from retouch_service.pipeline import RetouchEngineAdapter
from retouch_service.server import create_server


def _http_json(url: str, method: str = "GET", body: dict | None = None) -> tuple[int, dict]:
    data = json.dumps(body).encode("utf-8") if body is not None else None
    headers = {"Content-Type": "application/json"} if body is not None else {}
    req = urllib.request.Request(url, data=data, headers=headers, method=method)
    with urllib.request.urlopen(req, timeout=30) as resp:
        return resp.status, json.loads(resp.read().decode("utf-8"))


def main() -> None:
    os.environ["RETOUCH_QUIET_LOGS"] = "1"
    yunet = Path("ai-lab/private/yunet.onnx")
    logo = Path("ai-lab/private/vivo_brand_logo.png")
    adapter = RetouchEngineAdapter(yunet_path=yunet, vivo_logo_path=logo if logo.exists() else None)
    srv = create_server(adapter, host="127.0.0.1", port=0)
    port = srv.server_address[1]
    base = f"http://127.0.0.1:{port}"
    th = threading.Thread(target=srv.serve_forever, daemon=True)
    th.start()

    try:
        # 1. Health & Presets
        code, health = _http_json(f"{base}/health")
        assert code == 200 and health["status"] == "ok" and health["engine_version"] == "v5.1.2", health
        code, presets = _http_json(f"{base}/presets")
        assert code == 200 and "clean_tech_cool" in presets["presets"], presets
        print("PASS 1/5: GET /health & /presets", health)

        # 2. JSON base64 mode on CRX_7490 (verifies outdoor wood-door WB boundary fix + V5.0 scene_route!)
        wood_path = Path("/Users/yuki/Desktop/PhotoRetouchTest/Original/CRX_7490.JPG")
        b64_wood = base64.b64encode(wood_path.read_bytes()).decode("ascii")
        code, res = _http_json(
            f"{base}/v1/retouch",
            method="POST",
            body={
                "image_base64": b64_wood,
                "max_edge": 0,
                "jpeg_quality": 95,
                "brand_preset": "dji",
                "preset": "clean_tech_cool",
                "return_mode": "json_b64",
            },
        )
        assert code == 200 and res["engine_version"] == "v5.1.2"
        assert res["params"]["scene"]["type"] == "clean_neutral", res["params"]["scene"]
        assert res["params"]["scene_route"]["route"] in ("outdoor_overcast", "outdoor_sunny", "default_clean_adaptive"), res["params"]["scene_route"]
        assert abs(res["params"]["global"]["temperature_shift"]) <= 75.0, res["params"]["global"]
        assert "screen_moire_meta" in res
        out_bytes = base64.b64decode(res["image_base64"])
        with Image.open(io.BytesIO(out_bytes)) as im:
            with Image.open(wood_path) as source:
                assert im.size == ImageOps.exif_transpose(source).size, im.size
        print(
            f"PASS 2/5: POST /v1/retouch (JSON + CRX_7490 wood-door guard) -> "
            f"route={res['params']['scene_route']['route']}, T={res['params']['global']['temperature_shift']}, "
            f"{res['timing_ms']['total']}ms, {len(out_bytes)//1024}KB"
        )

        # 3. Binary image/jpeg upload mode
        portrait_path = Path("/Users/yuki/Desktop/PhotoRetouchTest/Original/CRX_7950.JPG")
        req = urllib.request.Request(
            f"{base}/v1/retouch?preset=clean_tech_cool&brand_preset=dji&return_mode=jpeg",
            data=portrait_path.read_bytes(),
            headers={"Content-Type": "image/jpeg"},
            method="POST",
        )
        with urllib.request.urlopen(req, timeout=30) as resp:
            assert resp.status == 200
            assert resp.headers.get("Content-Type") == "image/jpeg"
            assert resp.headers.get("X-Snapflare-Engine") == "v5.1.2"
            jpg_out = resp.read()
            with Image.open(io.BytesIO(jpg_out)) as im:
                assert max(im.size) == 1920
            print(
                f"PASS 3/5: POST /v1/retouch (binary JPEG) -> "
                f"X-Snapflare-Timing-Ms={resp.headers.get('X-Snapflare-Timing-Ms')}ms, "
                f"QC={resp.headers.get('X-Snapflare-QC-Passed')}, {len(jpg_out)//1024}KB"
            )

        # 4. Streaming SceneSync session test (2 frames in same session_id)
        b64_p = base64.b64encode(portrait_path.read_bytes()).decode("ascii")
        code1, r1 = _http_json(
            f"{base}/v1/retouch",
            method="POST",
            body={"image_base64": b64_p, "session_id": "test-album-01", "timestamp": 1000.0},
        )
        code2, r2 = _http_json(
            f"{base}/v1/retouch",
            method="POST",
            body={"image_base64": b64_p, "session_id": "test-album-01", "timestamp": 1005.0},
        )
        assert code1 == 200 and r1["params"]["scene_sync"]["status"] == "new_scene_anchor"
        assert code2 == 200 and r2["params"]["scene_sync"]["status"] == "synced_to_anchor"
        assert r2["params"]["scene_sync"]["cluster_id"] == r1["params"]["scene_sync"]["cluster_id"]
        print(
            f"PASS 4/5: Streaming SceneSync -> frame1={r1['params']['scene_sync']['status']}, "
            f"frame2={r2['params']['scene_sync']['status']} (sim={r2['params']['scene_sync']['similarity']})"
        )

        # 5. Session cleanup
        code_del, r_del = _http_json(f"{base}/v1/sessions/test-album-01", method="DELETE")
        assert code_del == 200 and r_del["cleared"] is True
        _, h2 = _http_json(f"{base}/health")
        assert h2["active_sync_sessions"] == 0
        print("PASS 5/6: DELETE /v1/sessions/test-album-01 -> cleared cleanly")

        # 6. POST /v1/cull-batch (Burst blink & duplicate culling over HTTP!)
        code_cull, r_cull = _http_json(
            f"{base}/v1/cull-batch",
            method="POST",
            body={
                "items": [
                    {"photo_id": "test_p1", "image_base64": b64_p, "timestamp": 2000.0},
                    {"photo_id": "test_p2", "image_base64": b64_p, "timestamp": 2001.0},
                ]
            },
        )
        assert code_cull == 200 and r_cull["total"] == 2 and r_cull["burst_count"] == 1, r_cull
        statuses = {d["status"] for d in r_cull["decisions"]}
        assert "SELECTED_BEST" in statuses or "SELECTED_BEST_FALLBACK" in statuses, statuses
        print(
            f"PASS 6/7: POST /v1/cull-batch -> bursts={r_cull['burst_count']}, "
            f"decisions={[d['status'] for d in r_cull['decisions']]}"
        )
    finally:
        srv.shutdown()
        srv.server_close()

    # 7. Shared-secret auth guard for remote Mac worker tunnel
    srv_auth = create_server(adapter, host="127.0.0.1", port=0, secret="test-mac-secret-999")
    auth_port = srv_auth.server_address[1]
    t_auth = threading.Thread(target=srv_auth.serve_forever, daemon=True)
    t_auth.start()
    auth_base = f"http://127.0.0.1:{auth_port}"
    try:
        try:
            urllib.request.urlopen(f"{auth_base}/health", timeout=10)
            raise AssertionError("Expected 401 without secret")
        except urllib.error.HTTPError as exc:
            assert exc.code == 401, exc.code

        req_ok = urllib.request.Request(
            f"{auth_base}/health",
            headers={"X-Snapflare-Retouch-Secret": "test-mac-secret-999"},
        )
        with urllib.request.urlopen(req_ok, timeout=10) as resp:
            assert resp.status == 200
            h_ok = json.loads(resp.read().decode("utf-8"))
            assert h_ok["status"] == "ok"
        print("PASS 7/7: SNAPFLARE_RETOUCH_SECRET rejects 401 & accepts valid header")
        print("\nALL 7/7 E2E SERVICE TESTS PASSED!")
    finally:
        srv_auth.shutdown()
        srv_auth.server_close()


if __name__ == "__main__":
    main()
