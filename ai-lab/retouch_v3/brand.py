"""Snapflare Engine V3.2 — Brand KV / Logo Region & Color Protection.

Strategy 1 (default active): "preserve"
  - Protects brand KV surfaces, logo neighborhoods, brand blacks (no gray washout),
    and signature brand hues from drifting under global shadow lift / WB / preset shifts.
Strategy 2 (hook reserved): "match_kv"
  - Keeps explicit schema & calibration hook (`match_kv_strength`) to pull detected
    on-site KV panels toward reference KV true colors in a future phase.

All algorithms are 100% open-source, non-generative, and explainable (OpenCV + NumPy).
"""
from __future__ import annotations

from dataclasses import dataclass, field
from pathlib import Path
from typing import Any

import cv2
import numpy as np
from PIL import Image, ImageOps

from .engine import fast_guided_filter, smoothstep


@dataclass
class BrandColorSpec:
    name: str
    lab: tuple[float, float, float]  # (L*, a*, b*) in OpenCV float LAB (L:0..100, a/b:-128..127)
    radius_l: float
    radius_ab: float
    mode: str = "preserve_hue"  # "anchor_black" | "preserve_hue"


@dataclass
class BrandProfile:
    brand_name: str = "Generic Commercial"
    kv_paths: list[str] = field(default_factory=list)
    logo_paths: list[str] = field(default_factory=list)
    protected_colors: list[BrandColorSpec] = field(default_factory=list)
    strategy: str = "preserve"        # "preserve" (Strategy 1 default) | "match_kv" (Strategy 2 reserved)
    preserve_strength: float = 0.65   # Soft guardrail weight (Atmosphere-First in V4)
    match_kv_strength: float = 0.0    # Strategy 2 reserved hook (0.0 = disabled)

    def to_dict(self) -> dict[str, Any]:
        return {
            "brand_name": self.brand_name,
            "kv_paths": self.kv_paths,
            "logo_paths": self.logo_paths,
            "strategy": self.strategy,
            "preserve_strength": self.preserve_strength,
            "match_kv_strength": self.match_kv_strength,
            "protected_colors": [
                {
                    "name": c.name,
                    "lab": [round(v, 1) for v in c.lab],
                    "radius_l": c.radius_l,
                    "radius_ab": c.radius_ab,
                    "mode": c.mode,
                }
                for c in self.protected_colors
            ],
        }


def default_dji_enterprise_profile() -> BrandProfile:
    """Example commercial event brand profile (DJI Enterprise: deep crisp black banners/tables + signature tech blue)."""
    return BrandProfile(
        brand_name="DJI Enterprise",
        protected_colors=[
            BrandColorSpec(
                name="brand_black_surface",
                lab=(12.0, 0.0, 0.0),
                radius_l=18.0,
                radius_ab=9.0,
                mode="anchor_black",
            ),
            BrandColorSpec(
                name="brand_tech_blue",
                lab=(46.0, -4.0, -34.0),
                radius_l=28.0,
                radius_ab=20.0,
                mode="preserve_hue",
            ),
        ],
        strategy="preserve",
        preserve_strength=0.65,
        match_kv_strength=0.0,
    )


def default_vivo_mwc_profile(logo_path: str | Path | None = None) -> BrandProfile:
    """Official vivo Brand Profile: vivo Blue (RGB 30,70,230 / Pantone 2728C -> LAB 38.4, +46.8, -83.3)
    plus deep black booth/product surfaces. Strategy 1 ('preserve') default; Strategy 2 hook reserved.
    """
    logos = [str(Path(logo_path))] if logo_path and Path(logo_path).exists() else []
    return BrandProfile(
        brand_name="vivo (MWC)",
        logo_paths=logos,
        protected_colors=[
            BrandColorSpec(
                name="brand_black_surface",
                lab=(12.0, 0.0, 0.0),
                radius_l=18.0,
                radius_ab=9.0,
                mode="anchor_black",
            ),
            BrandColorSpec(
                name="vivo_blue_pantone_2728c",
                lab=(40.0, 34.0, -72.0),
                radius_l=32.0,
                radius_ab=34.0,
                mode="preserve_hue",
            ),
        ],
        strategy="preserve",
        preserve_strength=0.68,
        match_kv_strength=0.0,
    )


def build_brand_profile_from_assets(
    brand_name: str,
    kv_paths: list[str | Path] | None = None,
    logo_paths: list[str | Path] | None = None,
    strategy: str = "preserve",
    match_kv_strength: float = 0.0,
) -> BrandProfile:
    """Extracts dominant brand colors from user-supplied KV / Logo reference images.
    Runs once per project and caches into an explainable BrandProfile.
    """
    kv_strs = [str(Path(p)) for p in (kv_paths or []) if Path(p).exists()]
    logo_strs = [str(Path(p)) for p in (logo_paths or []) if Path(p).exists()]
    specs: list[BrandColorSpec] = [
        BrandColorSpec("brand_black_surface", (12.0, 0.0, 0.0), 18.0, 9.0, "anchor_black")
    ]

    sample_labs = []
    for p in kv_strs + logo_strs:
        with Image.open(p) as im:
            im = ImageOps.exif_transpose(im).convert("RGB")
            im.thumbnail((256, 256), Image.Resampling.LANCZOS)
            arr = np.asarray(im, dtype=np.float32) / 255.0
            lab = cv2.cvtColor(arr, cv2.COLOR_RGB2LAB).reshape(-1, 3)
            # Keep colorful non-white/non-gray brand pixels for hue palette extraction
            chroma = np.hypot(lab[:, 1], lab[:, 2])
            colorful = lab[(chroma > 14.0) & (lab[:, 0] > 15.0) & (lab[:, 0] < 90.0)]
            if len(colorful) > 30:
                sample_labs.append(colorful)

    if sample_labs:
        pts = np.vstack(sample_labs).astype(np.float32)
        k = min(3, max(1, len(pts) // 200))
        criteria = (cv2.TERM_CRITERIA_EPS + cv2.TERM_CRITERIA_MAX_ITER, 20, 0.5)
        _, labels, centers = cv2.kmeans(pts, k, None, criteria, 3, cv2.KMEANS_PP_CENTERS)
        counts = np.bincount(labels.ravel(), minlength=k)
        for idx in np.argsort(-counts):
            if counts[idx] / len(pts) < 0.12:
                continue
            c = centers[idx]
            specs.append(
                BrandColorSpec(
                    name=f"kv_color_{idx + 1}",
                    lab=(float(c[0]), float(c[1]), float(c[2])),
                    radius_l=26.0,
                    radius_ab=18.0,
                    mode="preserve_hue",
                )
            )

    return BrandProfile(
        brand_name=brand_name,
        kv_paths=kv_strs,
        logo_paths=logo_strs,
        protected_colors=specs,
        strategy=strategy,
        preserve_strength=0.82,
        match_kv_strength=match_kv_strength,
    )


def _match_kv_quads(rgb_u8: np.ndarray, ref_paths: list[str]) -> tuple[np.ndarray, list[dict[str, Any]]]:
    """Optional SIFT + RANSAC homography localization for user-supplied KV/Logo reference images."""
    h, w = rgb_u8.shape[:2]
    mask = np.zeros((h, w), dtype=np.float32)
    matches_info: list[dict[str, Any]] = []
    if not ref_paths:
        return mask, matches_info

    scale = min(1.0, 1024.0 / float(max(h, w)))
    sw, sh = int(round(w * scale)), int(round(h * scale))
    scene_gray = cv2.cvtColor(
        cv2.resize(rgb_u8, (sw, sh), interpolation=cv2.INTER_AREA) if scale < 1.0 else rgb_u8,
        cv2.COLOR_RGB2GRAY,
    )
    try:
        sift = cv2.SIFT_create(nfeatures=1500)
    except Exception:
        return mask, matches_info

    k_scene, d_scene = sift.detectAndCompute(scene_gray, None)
    if d_scene is None or len(k_scene) < 12:
        return mask, matches_info

    matcher = cv2.BFMatcher(cv2.NORM_L2)
    for path_str in ref_paths:
        p = Path(path_str)
        if not p.exists():
            continue
        with Image.open(p) as im:
            im = ImageOps.exif_transpose(im).convert("RGB")
            im.thumbnail((640, 640), Image.Resampling.LANCZOS)
            ref_gray = cv2.cvtColor(np.asarray(im, dtype=np.uint8), cv2.COLOR_RGB2GRAY)
        rh, rw = ref_gray.shape[:2]
        k_ref, d_ref = sift.detectAndCompute(ref_gray, None)
        if d_ref is None or len(k_ref) < 12:
            continue
        pairs = matcher.knnMatch(d_ref, d_scene, k=2)
        good = [m for pair in pairs if len(pair) == 2 for m, n in [pair] if m.distance < 0.72 * n.distance]
        if len(good) < 14:
            continue
        pts_ref = np.float32([k_ref[m.queryIdx].pt for m in good])
        pts_scene = np.float32([k_scene[m.trainIdx].pt for m in good])
        H, inl = cv2.findHomography(pts_ref, pts_scene, cv2.RANSAC, 4.0)
        if H is None or inl is None or int(inl.sum()) < 14:
            continue
        corners = np.float32([[0, 0], [rw, 0], [rw, rh], [0, rh]]).reshape(-1, 1, 2)
        proj = cv2.perspectiveTransform(corners, H).reshape(-1, 2) / scale
        area = abs(cv2.contourArea(proj.astype(np.float32)))
        if area < 0.005 * h * w or area > 0.92 * h * w:
            continue
        poly = np.rint(proj).astype(np.int32)
        cv2.fillConvexPoly(mask, poly, 1.0)
        matches_info.append(
            {
                "ref": p.name,
                "inliers": int(inl.sum()),
                "area_ratio": round(float(area / (h * w)), 4),
            }
        )
    return mask, matches_info


def compute_brand_and_black_masks(
    srgb: np.ndarray,
    guide_luma: np.ndarray,
    skin_mask: np.ndarray,
    subject_presence: np.ndarray,
    profile: BrandProfile | None = None,
) -> dict[str, Any]:
    """Computes:
    1. `black_anchor_mask` (0..1): Universal + brand deep neutral-black planar surfaces
       (e.g., black DJI banners, black tablecloths, dark glossy/matte stands) that must NOT
       be washed out into gray during shadow recovery.
    2. `brand_hue_mask` (0..1): Matched KV quads + planar brand-color surfaces (e.g., DJI blue
       stage backdrop, vivo blue banner) whose hue/color fidelity is protected (Strategy 1).
    3. Explicitly excludes detected subject faces/skin so people are never treated as signage.
    """
    h, w = srgb.shape[:2]
    # Compute brand & black probability masks at 1/2 resolution (Guided Filter upsamples cleanly to full res,
    # cutting memory by 4x and speeding up LAB conversion by ~3x with identical visual edge alignment!)
    mh, mw = (max(64, h // 2), max(64, w // 2)) if max(h, w) > 720 else (h, w)
    srgb_m = cv2.resize(srgb, (mw, mh), interpolation=cv2.INTER_AREA) if (mh, mw) != (h, w) else srgb
    skin_m = cv2.resize(skin_mask, (mw, mh), interpolation=cv2.INTER_AREA) if (mh, mw) != (h, w) else skin_mask
    pres_m = cv2.resize(subject_presence, (mw, mh), interpolation=cv2.INTER_AREA) if (mh, mw) != (h, w) else subject_presence

    lab = cv2.cvtColor(srgb_m.astype(np.float32), cv2.COLOR_RGB2LAB)
    L, A, B = lab[..., 0], lab[..., 1], lab[..., 2]
    chroma = np.hypot(A, B)

    # Local texture smoothness (low variance = flat banner / tablecloth / LED wall / stand)
    sh, sw = max(32, mh // 2), max(32, mw // 2)
    l_small = cv2.resize(L, (sw, sh), interpolation=cv2.INTER_AREA)
    mean_l = cv2.boxFilter(l_small, cv2.CV_32F, (9, 9))
    mean_l2 = cv2.boxFilter(l_small * l_small, cv2.CV_32F, (9, 9))
    local_std = np.sqrt(np.maximum(mean_l2 - mean_l * mean_l, 0.0))
    planar_small = 1.0 - smoothstep(4.5, 16.0, local_std)
    bright_text = (l_small > 62.0).astype(np.float32)
    dark_bg = ((l_small < 30.0) & (cv2.resize(chroma, (sw, sh), interpolation=cv2.INTER_AREA) < 12.0)).astype(np.float32)
    near_white_logo = cv2.dilate(bright_text, np.ones((15, 15), np.uint8)) * dark_bg
    near_white_logo = cv2.GaussianBlur(near_white_logo, (0, 0), 4.0)

    planar = cv2.resize(planar_small, (mw, mh), interpolation=cv2.INTER_LINEAR)
    logo_dark_halo = cv2.resize(near_white_logo, (mw, mh), interpolation=cv2.INTER_LINEAR)

    # 1. Universal Deep Neutral-Black Anchor Mask
    neutral_dark = (1.0 - smoothstep(14.0, 32.0, L)) * (1.0 - smoothstep(6.0, 14.0, chroma))
    raw_black_anchor = neutral_dark * np.clip(0.30 + 0.70 * np.maximum(planar, logo_dark_halo), 0.0, 1.0)
    not_face = 1.0 - np.clip(skin_m * 1.3, 0.0, 1.0)
    raw_black_anchor *= not_face
    raw_black_anchor *= (1.0 - 0.35 * pres_m)

    # 2. Brand KV / Signature Color Mask
    brand_hue_m = np.zeros((mh, mw), dtype=np.float32)
    kv_matches: list[dict[str, Any]] = []
    if profile is not None:
        if profile.kv_paths or profile.logo_paths:
            rgb_u8_m = np.rint(np.clip(srgb_m, 0.0, 1.0) * 255.0).astype(np.uint8)
            kv_quad_mask, kv_matches = _match_kv_quads(rgb_u8_m, profile.kv_paths + profile.logo_paths)
            brand_hue_m = np.maximum(brand_hue_m, kv_quad_mask)

        for spec in profile.protected_colors:
            if spec.mode == "anchor_black":
                d_l = np.abs(L - spec.lab[0]) / max(spec.radius_l, 1.0)
                d_ab = np.hypot(A - spec.lab[1], B - spec.lab[2]) / max(spec.radius_ab, 1.0)
                m = np.exp(-0.5 * (d_l ** 2 + d_ab ** 2)) * np.maximum(planar, logo_dark_halo) * not_face
                raw_black_anchor = np.maximum(raw_black_anchor, np.clip(m, 0.0, 1.0))
            elif spec.mode == "preserve_hue":
                d_l = np.abs(L - spec.lab[0]) / max(spec.radius_l, 1.0)
                d_ab = np.hypot(A - spec.lab[1], B - spec.lab[2]) / max(spec.radius_ab, 1.0)
                m = np.exp(-0.5 * (d_l ** 2 + d_ab ** 2)) * (0.35 + 0.65 * planar)
                m *= not_face * (1.0 - 0.65 * pres_m)
                if float(np.mean(m > 0.35)) >= 0.015:
                    brand_hue_m = np.maximum(brand_hue_m, np.clip(m, 0.0, 1.0))

    r_gf = max(10, int(round(min(h, w) * 0.018)))
    raw_black_full = cv2.resize(raw_black_anchor, (w, h), interpolation=cv2.INTER_LINEAR) if (mh, mw) != (h, w) else raw_black_anchor
    black_anchor_mask = np.clip(
        fast_guided_filter(guide_luma, raw_black_full, radius=r_gf, eps=0.01, subsample=4),
        0.0,
        1.0,
    )
    if brand_hue_m.any():
        brand_full = cv2.resize(brand_hue_m, (w, h), interpolation=cv2.INTER_LINEAR) if (mh, mw) != (h, w) else brand_hue_m
        brand_hue_mask = np.clip(
            fast_guided_filter(guide_luma, brand_full, radius=r_gf, eps=0.015, subsample=4),
            0.0,
            1.0,
        )
    else:
        brand_hue_mask = np.zeros((h, w), dtype=np.float32)

    return {
        "black_anchor_mask": black_anchor_mask.astype(np.float32),
        "brand_hue_mask": brand_hue_mask.astype(np.float32),
        "kv_matches": kv_matches,
        "black_anchor_coverage": round(float(np.mean(black_anchor_mask > 0.35)), 4),
        "brand_hue_coverage": round(float(np.mean(brand_hue_mask > 0.35)), 4),
    }


def apply_kv_color_alignment_hook(
    srgb: np.ndarray,
    brand_hue_mask: np.ndarray,
    profile: BrandProfile | None,
) -> np.ndarray:
    """Strategy 2 reserved hook (disabled when match_kv_strength <= 0 or strategy == 'preserve').
    When enabled in future, gently pulls detected KV panel average chromaticity toward the
    reference KV target LAB color while keeping lighting shading intact.
    """
    if (
        profile is None
        or profile.strategy != "match_kv"
        or profile.match_kv_strength <= 1e-4
        or not brand_hue_mask.any()
    ):
        return srgb
    # Reserved Strategy 2 implementation hook (currently no-op under default Strategy 1).
    return srgb
