"""Stage 3 & Stage 4: Snapflare End-to-End Real-Time Workflow Orchestrator (`runner.py`).

Full streaming chain (strictly inside `ai-lab/`, zero live-site edits, 100% originals untouched):
  Camera Tethered Upload (raw JPEG)
      ↓  Stage 1: Fast Decode + MediaPipe Blink / Focus / Expression / Pose Analysis (~45–70 ms)
      ↓  Stage 2: Online Burst Grouping & Best-Shot Culling (`CULLED_BLINK`, `CULLED_BLUR`, `CULLED_DUPLICATE` -> skip retouch!)
      ↓  Stage 3: Engine V5.1.2 Auto-Retouch + Streaming SceneSync (runs ONLY on `SELECTED_BEST` winners!)
      ↓  Stage 4: Optional Subtle Preview Watermark + 1920px Client Gallery Delivery + Explainable Audit JSON
"""
from __future__ import annotations

import io
import time
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any

import numpy as np
from PIL import Image, ImageDraw, ImageFont

from retouch_service.pipeline import RetouchEngineAdapter, RetouchRequestOptions, decode_bytes_to_srgb

from .quality_cull import (
    BurstCullerSession,
    FrameQualityReport,
    analyze_frame_quality,
    create_face_landmarker,
    extract_exif_timestamp,
)


def apply_preview_watermark(
    jpeg_bytes: bytes,
    text: str = "SNAPFLARE · LIVE PREVIEW",
    jpeg_quality: int = 90,
) -> bytes:
    """Applies a clean, unobtrusive bottom-right semi-transparent preview watermark."""
    with Image.open(io.BytesIO(jpeg_bytes)) as im:
        base = im.convert("RGBA")
    w, h = base.size
    overlay = Image.new("RGBA", (w, h), (0, 0, 0, 0))
    draw = ImageDraw.Draw(overlay)
    font_sz = max(16, int(round(min(w, h) * 0.020)))
    font = ImageFont.load_default()
    for fp in ("/System/Library/Fonts/Helvetica.ttc", "/System/Library/Fonts/Supplemental/Arial.ttf"):
        if Path(fp).exists():
            font = ImageFont.truetype(fp, font_sz)
            break
    bbox = draw.textbbox((0, 0), text, font=font)
    tw, th = bbox[2] - bbox[0], bbox[3] - bbox[1]
    pad_x, pad_y = int(font_sz * 0.7), int(font_sz * 0.4)
    margin = max(18, int(round(min(w, h) * 0.022)))
    rx1, ry1 = w - margin, h - margin
    rx0, ry0 = rx1 - tw - 2 * pad_x, ry1 - th - 2 * pad_y
    draw.rounded_rectangle([rx0, ry0, rx1, ry1], radius=6, fill=(10, 14, 22, 115))
    draw.text((rx0 + pad_x, ry0 + pad_y - bbox[1]), text, fill=(245, 248, 255, 215), font=font)
    merged = Image.alpha_composite(base, overlay).convert("RGB")
    buf = io.BytesIO()
    merged.save(buf, format="JPEG", quality=jpeg_quality)
    return buf.getvalue()


@dataclass
class RealtimePipelineResult:
    session_id: str
    total_ingested: int
    total_bursts: int
    selected_count: int
    culled_blink: int
    culled_blur: int
    culled_duplicate: int
    compute_saved_pct: float
    total_wall_ms: float
    avg_cull_ms_per_frame: float
    avg_retouch_ms_per_winner: float
    bursts: list[dict[str, Any]] = field(default_factory=list)
    delivered_gallery: list[dict[str, Any]] = field(default_factory=list)


class SnapflareRealtimePipeline:
    """Connects Blink/Quality Culling -> Burst Best-Shot Selection -> V5.1.2 Retouch + SceneSync -> Watermark."""

    def __init__(
        self,
        yunet_path: str | Path,
        face_landmarker_path: str | Path,
        vivo_logo_path: str | Path | None = None,
        retouch_opts: RetouchRequestOptions | None = None,
        max_burst_gap_sec: float = 2.5,
        max_burst_span_sec: float = 5.5,
        max_burst_size: int = 7,
        burst_sim_threshold: float = 0.85,
        watermark_text: str | None = "SNAPFLARE · MWC LIVE PREVIEW",
    ) -> None:
        self.adapter = RetouchEngineAdapter(
            yunet_path=yunet_path,
            vivo_logo_path=vivo_logo_path,
        )
        self.landmarker = create_face_landmarker(face_landmarker_path, num_faces=16)
        self.retouch_opts = retouch_opts or RetouchRequestOptions(
            preset="clean_tech_cool",
            intensity=1.0,
            brand_preset="vivo",
            enable_crop_2a=True,
            enable_screen_moire=True,
        )
        self.max_burst_gap_sec = max_burst_gap_sec
        self.max_burst_span_sec = max_burst_span_sec
        self.max_burst_size = max_burst_size
        self.burst_sim_threshold = burst_sim_threshold
        self.watermark_text = watermark_text

    def process_stream(
        self,
        photo_paths: list[Path],
        output_gallery_dir: Path,
        session_id: str = "live-mwc-session",
    ) -> RealtimePipelineResult:
        """Simulates real-time tethered arrival of `photo_paths` in chronological capture order."""
        t_wall0 = time.perf_counter()
        output_gallery_dir.mkdir(parents=True, exist_ok=True)
        culler = BurstCullerSession(
            max_gap_sec=self.max_burst_gap_sec,
            max_burst_span_sec=self.max_burst_span_sec,
            max_burst_size=self.max_burst_size,
            burst_sim_threshold=self.burst_sim_threshold,
            drop_single_blink=True,
        )

        # Keep raw bytes cache ONLY for frames in the currently open burst (freed immediately on flush!)
        pending_bytes: dict[str, bytes] = {}
        pending_meta: dict[str, tuple[Path, float | None]] = {}

        all_bursts: list[dict[str, Any]] = []
        delivered: list[dict[str, Any]] = []
        cull_times: list[float] = []
        retouch_times: list[float] = []

        def _handle_flushed_bursts(flushed: list[dict[str, Any]]) -> None:
            for b in flushed:
                winner_id = b.get("winner_id")
                b["retouch"] = None
                if winner_id and winner_id in pending_bytes:
                    raw_b = pending_bytes[winner_id]
                    src_path, ts = pending_meta[winner_id]
                    opts = RetouchRequestOptions(
                        max_edge=self.retouch_opts.max_edge,
                        jpeg_quality=self.retouch_opts.jpeg_quality,
                        preset=self.retouch_opts.preset,
                        preset_strength=self.retouch_opts.preset_strength,
                        intensity=self.retouch_opts.intensity,
                        skin_smooth_strength=self.retouch_opts.skin_smooth_strength,
                        skin_texture_preserve=self.retouch_opts.skin_texture_preserve,
                        beard_conservative=self.retouch_opts.beard_conservative,
                        enable_crop_2a=self.retouch_opts.enable_crop_2a,
                        enable_screen_moire=self.retouch_opts.enable_screen_moire,
                        screen_moire_strength=self.retouch_opts.screen_moire_strength,
                        brand_preset=self.retouch_opts.brand_preset,
                        session_id=session_id,
                        timestamp=ts,
                    )
                    res = self.adapter.process_bytes(raw_b, opts)
                    jpg_out = (
                        apply_preview_watermark(res.jpeg_bytes, text=self.watermark_text, jpeg_quality=opts.jpeg_quality)
                        if self.watermark_text
                        else res.jpeg_bytes
                    )
                    out_file = output_gallery_dir / f"{winner_id}_client_live.jpg"
                    out_file.write_bytes(jpg_out)
                    retouch_times.append(res.timing_ms["total"])
                    entry = {
                        "burst_id": b["burst_id"],
                        "burst_size": b["size"],
                        "photo_id": winner_id,
                        "source_path": str(src_path),
                        "client_preview_path": str(out_file),
                        "scene_route": res.params["scene_route"],
                        "scene_sync": res.params.get("scene_sync"),
                        "crop": res.params.get("crop"),
                        "screen_moire": res.screen_moire_meta,
                        "qc": res.qc,
                        "retouch_ms": res.timing_ms["total"],
                        "all_blinked_fallback": bool(b.get("all_blinked_fallback", False)),
                    }
                    b["retouch"] = entry
                    delivered.append(entry)

                # Free raw JPEG bytes for every frame in the finalized burst immediately
                for d in b["decisions"]:
                    pending_bytes.pop(d["photo_id"], None)
                    pending_meta.pop(d["photo_id"], None)
                all_bursts.append(b)

        for p in photo_paths:
            raw_bytes = p.read_bytes()
            ts = extract_exif_timestamp(io.BytesIO(raw_bytes))
            rgb_u8, _ = decode_bytes_to_srgb(raw_bytes, max_edge=1600)
            rep: FrameQualityReport = analyze_frame_quality(
                rgb_u8,
                landmarker=self.landmarker,
                photo_id=p.stem,
                source_path=str(p),
                timestamp=ts,
                yunet_path=self.adapter.yunet_path,
            )
            cull_times.append(rep.analyze_ms)
            pending_bytes[rep.photo_id] = raw_bytes
            pending_meta[rep.photo_id] = (p, ts)

            flushed = culler.ingest(rep)
            if flushed:
                _handle_flushed_bursts(flushed)

        # End of live capture burst window -> flush last active burst
        _handle_flushed_bursts(culler.flush())
        self.adapter.clear_session(session_id)

        n_total = len(photo_paths)
        n_sel = len(delivered)
        n_blink = sum(1 for b in all_bursts for d in b["decisions"] if d["status"] == "CULLED_BLINK")
        n_blur = sum(1 for b in all_bursts for d in b["decisions"] if d["status"] == "CULLED_BLUR")
        n_dup = sum(1 for b in all_bursts for d in b["decisions"] if d["status"] == "CULLED_DUPLICATE")
        saved_pct = round(100.0 * (n_total - n_sel) / max(n_total, 1), 1)
        wall_ms = round((time.perf_counter() - t_wall0) * 1000.0, 1)

        return RealtimePipelineResult(
            session_id=session_id,
            total_ingested=n_total,
            total_bursts=len(all_bursts),
            selected_count=n_sel,
            culled_blink=n_blink,
            culled_blur=n_blur,
            culled_duplicate=n_dup,
            compute_saved_pct=saved_pct,
            total_wall_ms=wall_ms,
            avg_cull_ms_per_frame=round(float(np.mean(cull_times)) if cull_times else 0.0, 1),
            avg_retouch_ms_per_winner=round(float(np.mean(retouch_times)) if retouch_times else 0.0, 1),
            bursts=all_bursts,
            delivered_gallery=delivered,
        )
