"""Clean engine adapter isolating the HTTP/CLI shell from `retouch_v3` internals.

Upgrading the engine (e.g. V4.4 -> V5.0 or adding new JSON presets / LUTs / ML predictors)
only touches `retouch_v3/` or this adapter — the HTTP API contract stays 100% stable.
"""
from __future__ import annotations

import io
from contextlib import nullcontext
import threading
import time
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any

import numpy as np
from PIL import ExifTags, Image, ImageCms, ImageOps

from retouch_v3 import (
    BrandColorSpec,
    BrandProfile,
    SceneSyncSession,
    apply_conservative_crop,
    default_dji_enterprise_profile,
    default_vivo_mwc_profile,
    extract_exif_metrics,
    predict_v3_params,
    quality_control_check,
    render_v3,
)
from retouch_v3.engine import PRESET_RECIPES


SRGB_PROFILE = ImageCms.createProfile("sRGB")


@dataclass
class RetouchRequestOptions:
    max_edge: int = 1920
    jpeg_quality: int = 90
    preset: str = "clean_tech_cool"
    preset_strength: float = 1.0
    intensity: float = 1.0
    skin_smooth_strength: float = 0.54
    skin_texture_preserve: float = 0.68
    beard_conservative: bool = True
    enable_crop_2a: bool = True
    enable_screen_moire: bool = True
    screen_moire_strength: float = 0.85
    lut_path: str | None = None
    lut_strength: float = 0.0
    xmp_path: str | None = None
    xmp_strength: float = 0.75
    brand_preset: str | None = None  # "none" | "dji" | "vivo"
    brand_profile_dict: dict[str, Any] | None = None
    session_id: str | None = None
    timestamp: float | None = None


@dataclass
class RetouchResult:
    jpeg_bytes: bytes
    width: int
    height: int
    params: dict[str, Any]
    qc: dict[str, Any]
    timing_ms: dict[str, float]
    brand_meta: dict[str, Any] = field(default_factory=dict)
    skin_retouch_meta: dict[str, Any] = field(default_factory=dict)
    screen_moire_meta: dict[str, Any] = field(default_factory=dict)


def decode_bytes_to_srgb(image_bytes: bytes, max_edge: int) -> tuple[np.ndarray, dict[str, Any]]:
    """Decodes camera JPEG/PNG bytes into sRGB uint8 resized to `max_edge`, preserving EXIF orientation
    and converting embedded ICC profiles cleanly to sRGB. Also extracts physical EXIF metering (`ev_100`,
    `iso`, `flash_fired`, `f_number`, `exposure_time`) when present.
    """
    with Image.open(io.BytesIO(image_bytes)) as im:
        exif_meta = extract_exif_metrics(im)
        # Zero requests native resolution for production retouches.
        if max_edge > 0:
            im.draft("RGB", (max_edge, max_edge))
        im = ImageOps.exif_transpose(im)
        if max_edge > 0:
            im.thumbnail((max_edge, max_edge), Image.Resampling.LANCZOS)
        icc = im.info.get("icc_profile")
        if icc:
            try:
                im = ImageCms.profileToProfile(im, io.BytesIO(icc), SRGB_PROFILE, outputMode="RGB")
            except Exception:
                im = im.convert("RGB")
        else:
            im = im.convert("RGB")
        arr = np.asarray(im, dtype=np.uint8).copy()
    return arr, exif_meta


def resolve_brand_profile(opts: RetouchRequestOptions, default_vivo_logo: Path | None = None) -> BrandProfile | None:
    if isinstance(opts.brand_profile_dict, dict):
        d = opts.brand_profile_dict
        colors = [
            BrandColorSpec(
                name=str(c.get("name", "brand_color")),
                lab=(float(c["lab"][0]), float(c["lab"][1]), float(c["lab"][2])),
                radius_l=float(c.get("radius_l", 26.0)),
                radius_ab=float(c.get("radius_ab", 24.0)),
                mode=str(c.get("mode", "preserve_hue")),
            )
            for c in d.get("protected_colors", [])
            if isinstance(c, dict) and len(c.get("lab", [])) == 3
        ]
        return BrandProfile(
            brand_name=str(d.get("brand_name", "Custom Brand")),
            kv_paths=[str(p) for p in d.get("kv_paths", [])],
            logo_paths=[str(p) for p in d.get("logo_paths", [])],
            protected_colors=colors,
            strategy=str(d.get("strategy", "preserve")),
            preserve_strength=float(d.get("preserve_strength", 0.65)),
            match_kv_strength=float(d.get("match_kv_strength", 0.0)),
        )
    bp = (opts.brand_preset or "").strip().lower()
    if bp == "dji":
        return default_dji_enterprise_profile()
    if bp == "vivo":
        return default_vivo_mwc_profile(logo_path=default_vivo_logo)
    return None


class RetouchEngineAdapter:
    """Thread-safe production engine wrapper managing per-album SceneSyncSession caches."""

    def __init__(
        self,
        yunet_path: str | Path,
        vivo_logo_path: str | Path | None = None,
        max_sessions: int = 64,
    ) -> None:
        self.yunet_path = Path(yunet_path)
        if not self.yunet_path.exists():
            raise FileNotFoundError(f"YuNet model not found: {self.yunet_path}")
        self.vivo_logo_path = Path(vivo_logo_path) if vivo_logo_path else None
        self.max_sessions = max_sessions
        self._lock = threading.Lock()
        self._sessions: dict[str, SceneSyncSession] = {}

    @property
    def available_presets(self) -> dict[str, dict[str, float]]:
        return PRESET_RECIPES

    def active_session_count(self) -> int:
        with self._lock:
            return len(self._sessions)

    def clear_session(self, session_id: str) -> bool:
        with self._lock:
            return self._sessions.pop(session_id, None) is not None

    def _get_session(self, session_id: str) -> SceneSyncSession:
        with self._lock:
            sess = self._sessions.get(session_id)
            if sess is None:
                if len(self._sessions) >= self.max_sessions:
                    oldest_key = next(iter(self._sessions))
                    self._sessions.pop(oldest_key, None)
                sess = SceneSyncSession()
                self._sessions[session_id] = sess
            return sess

    def process_bytes(self, image_bytes: bytes, opts: RetouchRequestOptions | None = None, *, sync_turn: Any = None) -> RetouchResult:
        opts = opts or RetouchRequestOptions()
        t0 = time.perf_counter()
        rgb_u8, exif_meta = decode_bytes_to_srgb(image_bytes, max_edge=opts.max_edge)
        t1 = time.perf_counter()

        brand_profile = resolve_brand_profile(opts, default_vivo_logo=self.vivo_logo_path)
        params = predict_v3_params(
            rgb_u8,
            yunet_path=self.yunet_path,
            preset_name=opts.preset,
            preset_strength=opts.preset_strength,
            intensity=opts.intensity,
            lut_path=opts.lut_path,
            lut_strength=opts.lut_strength,
            xmp_path=opts.xmp_path,
            xmp_strength=opts.xmp_strength,
            iso=exif_meta.get("iso"),
            exif_meta=exif_meta,
            brand_profile=brand_profile,
            enable_crop_2a=opts.enable_crop_2a,
            enable_screen_moire=opts.enable_screen_moire,
            screen_moire_strength=opts.screen_moire_strength,
            skin_smooth_strength=opts.skin_smooth_strength,
            skin_texture_preserve=opts.skin_texture_preserve,
            beard_conservative=opts.beard_conservative,
        )
        t2 = time.perf_counter()

        # Multiple independent retouches can decode/analyze/render concurrently,
        # but SceneSyncSession must observe the original claim order.
        with sync_turn if sync_turn is not None else nullcontext():
            if opts.session_id:
                sess = self._get_session(opts.session_id)
                with self._lock:
                    params = sess.sync_params(rgb_u8, params, timestamp=opts.timestamp)
        t3 = time.perf_counter()

        crop_saved = params.get("crop")
        params_nocrop = {**params, "crop": {**(crop_saved or {}), "applied": False}}
        out_uncrop, dbg = render_v3(rgb_u8, params_nocrop, brand_profile=brand_profile, return_debug=False)
        t4 = time.perf_counter()

        qc = quality_control_check(rgb_u8, out_uncrop)
        if not qc["passed"] and qc.get("clip_increase_pct", 0.0) > 5.5:
            params["global"]["exposure_ev"] = round(params["global"]["exposure_ev"] - 0.14, 3)
            params["global"]["highlights"] = round(max(-55.0, params["global"]["highlights"] - 14.0), 1)
            params["qc_fallback_applied"] = True
            params_nocrop = {**params, "crop": {**(crop_saved or {}), "applied": False}}
            out_uncrop, dbg = render_v3(rgb_u8, params_nocrop, brand_profile=brand_profile, return_debug=False)
            qc = quality_control_check(rgb_u8, out_uncrop)

        out_final = (
            apply_conservative_crop(out_uncrop, crop_saved)
            if (crop_saved and crop_saved.get("applied"))
            else out_uncrop
        )
        # Straightening trims the edges. Keep the delivery canvas at camera size.
        if opts.max_edge == 0 and out_final.shape[:2] != rgb_u8.shape[:2]:
            out_final = np.asarray(Image.fromarray(out_final).resize(
                (rgb_u8.shape[1], rgb_u8.shape[0]), Image.Resampling.LANCZOS
            ))
        t5 = time.perf_counter()

        buf = io.BytesIO()
        Image.fromarray(out_final).save(buf, format="JPEG", quality=int(np.clip(opts.jpeg_quality, 70, 98)))
        jpg_bytes = buf.getvalue()
        t6 = time.perf_counter()

        return RetouchResult(
            jpeg_bytes=jpg_bytes,
            width=int(out_final.shape[1]),
            height=int(out_final.shape[0]),
            params=params,
            qc=qc,
            timing_ms={
                "decode": round((t1 - t0) * 1000.0, 1),
                "analyze": round((t2 - t1) * 1000.0, 1),
                "sync": round((t3 - t2) * 1000.0, 1),
                "render": round((t4 - t3) * 1000.0, 1),
                "qc_crop": round((t5 - t4) * 1000.0, 1),
                "encode": round((t6 - t5) * 1000.0, 1),
                "total": round((t6 - t0) * 1000.0, 1),
            },
            brand_meta=dbg.get("brand_meta", {}),
            skin_retouch_meta=dbg.get("skin_retouch_meta", {}),
            screen_moire_meta=dbg.get("screen_moire_meta", {}),
        )
