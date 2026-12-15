"""Snapflare End-to-End Real-Time Workflow Prototype (`ai-lab/realtime_pipeline/`).

Pipeline:
  Camera Tethered Stream -> Stage 1 (MediaPipe Blink + Sharpness + Expression)
                         -> Stage 2 (Streaming Burst Grouping & Best-Shot Culling)
                         -> Stage 3 (Engine V5.1.2 Auto-Retouch + SceneSync, winners ONLY)
                         -> Stage 4 (Subtle Watermark & Instant Client Gallery Preview)
"""
from .quality_cull import (
    BurstCullerSession,
    FrameQualityReport,
    analyze_frame_quality,
    create_face_landmarker,
)
from .runner import RealtimePipelineResult, SnapflareRealtimePipeline, apply_preview_watermark

__all__ = [
    "BurstCullerSession",
    "FrameQualityReport",
    "RealtimePipelineResult",
    "SnapflareRealtimePipeline",
    "analyze_frame_quality",
    "apply_preview_watermark",
    "create_face_landmarker",
]
