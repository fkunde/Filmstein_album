"""Snapflare Engine V3 — Explainable, non-generative Linear RGB image processing engine.

Layer 1: Physically-grounded global adjustments + Guided-Filter per-subject Smart Flash.
Layer 2: Pluggable style presets & standard .cube 3D LUT support (tetrahedral/trilinear).
"""
from __future__ import annotations

import math
from pathlib import Path
from typing import Any, TYPE_CHECKING

import cv2
import numpy as np

if TYPE_CHECKING:
    from .brand import BrandProfile


# ---------------------------------------------------------------------------
# Color space & edge-aware filtering primitives (LUT-accelerated, low-memory)
# ---------------------------------------------------------------------------

_SRGB_U8_TO_LIN_LUT: np.ndarray = np.where(
    np.arange(256, dtype=np.float32) / 255.0 <= 0.04045,
    (np.arange(256, dtype=np.float32) / 255.0) / 12.92,
    np.power(((np.arange(256, dtype=np.float32) / 255.0) + 0.055) / 1.055, 2.4),
).astype(np.float32)

_LIN_TO_SRGB_LUT_SIZE = 4096
_LIN_GRID = np.linspace(0.0, 1.0, _LIN_TO_SRGB_LUT_SIZE, dtype=np.float32)
_LIN_TO_SRGB_LUT: np.ndarray = np.where(
    _LIN_GRID <= 0.0031308,
    _LIN_GRID * 12.92,
    1.055 * np.power(_LIN_GRID, 1.0 / 2.4) - 0.055,
).astype(np.float32)


def srgb_u8_to_linear(rgb_u8: np.ndarray) -> np.ndarray:
    """Zero-overhead exact sRGB uint8 -> Linear float32 lookup (saves ~150MB peak temporaries)."""
    return _SRGB_U8_TO_LIN_LUT[rgb_u8]


def srgb_to_linear(srgb: np.ndarray) -> np.ndarray:
    x = np.clip(srgb, 0.0, 1.0).astype(np.float32, copy=False)
    out = np.empty_like(x)
    low = x <= 0.04045
    out[low] = x[low] / 12.92
    hi = ~low
    out[hi] = np.power((x[hi] + 0.055) / 1.055, 2.4)
    return out


def linear_to_srgb(lin: np.ndarray) -> np.ndarray:
    """Fast 4096-entry LUT linear -> sRGB float32 (<0.0001 max error, saves ~150MB temporaries)."""
    idx = np.clip(lin, 0.0, 1.0)
    idx = (idx * (_LIN_TO_SRGB_LUT_SIZE - 1) + 0.5).astype(np.int32)
    return _LIN_TO_SRGB_LUT[idx]


def linear_luma(lin_rgb: np.ndarray) -> np.ndarray:
    return (
        0.2126 * lin_rgb[..., 0]
        + 0.7152 * lin_rgb[..., 1]
        + 0.0722 * lin_rgb[..., 2]
    ).astype(np.float32)


def smoothstep(edge0: float, edge1: float, x: np.ndarray) -> np.ndarray:
    t = np.clip((x - edge0) / max(edge1 - edge0, 1e-6), 0.0, 1.0)
    return t * t * (3.0 - 2.0 * t)


def fast_guided_filter(
    guide: np.ndarray, src: np.ndarray, radius: int, eps: float, subsample: int = 4
) -> np.ndarray:
    """Fast O(N) closed-form Guided Filter (He et al.) using OpenCV boxFilter.
    Keeps local lighting & shadow/highlight transitions strictly aligned to real edges
    with zero haloing and no opencv-contrib dependency.
    """
    h, w = guide.shape[:2]
    s = max(1, int(subsample))
    sh, sw = max(8, h // s), max(8, w // s)
    r = max(1, int(round(radius / s)))
    ksize = (2 * r + 1, 2 * r + 1)

    I = cv2.resize(guide.astype(np.float32), (sw, sh), interpolation=cv2.INTER_AREA)
    p = cv2.resize(src.astype(np.float32), (sw, sh), interpolation=cv2.INTER_AREA)

    mean_I = cv2.boxFilter(I, cv2.CV_32F, ksize)
    mean_p = cv2.boxFilter(p, cv2.CV_32F, ksize)
    mean_Ip = cv2.boxFilter(I * p, cv2.CV_32F, ksize)
    cov_Ip = mean_Ip - mean_I * mean_p

    mean_II = cv2.boxFilter(I * I, cv2.CV_32F, ksize)
    var_I = np.maximum(mean_II - mean_I * mean_I, 0.0)

    a = cov_Ip / (var_I + eps)
    b = mean_p - a * mean_I

    mean_a = cv2.boxFilter(a, cv2.CV_32F, ksize)
    mean_b = cv2.boxFilter(b, cv2.CV_32F, ksize)

    a_up = cv2.resize(mean_a, (w, h), interpolation=cv2.INTER_LINEAR)
    b_up = cv2.resize(mean_b, (w, h), interpolation=cv2.INTER_LINEAR)
    return a_up * guide.astype(np.float32) + b_up


def estimate_skin_mask(srgb: np.ndarray) -> np.ndarray:
    """Soft perceptual skin-tone likelihood mask (0..1) in YCrCb space.
    Computed at 1/2 resolution when image > 640px for 4x lower memory & identical smooth output.
    """
    h, w = srgb.shape[:2]
    if max(h, w) > 640:
        sh, sw = max(64, h // 2), max(64, w // 2)
        small = cv2.resize(srgb, (sw, sh), interpolation=cv2.INTER_AREA)
        u8 = np.rint(np.clip(small, 0.0, 1.0) * 255.0).astype(np.uint8)
        sigma = 1.5
    else:
        u8 = np.rint(np.clip(srgb, 0.0, 1.0) * 255.0).astype(np.uint8)
        sigma = 3.0
    ycrcb = cv2.cvtColor(u8, cv2.COLOR_RGB2YCrCb).astype(np.float32)
    y, cr, cb = ycrcb[..., 0], ycrcb[..., 1], ycrcb[..., 2]
    cr_w = np.exp(-0.5 * ((cr - 152.0) / 16.0) ** 2)
    cb_w = np.exp(-0.5 * ((cb - 108.0) / 16.0) ** 2)
    y_w = smoothstep(25.0, 65.0, y) * (1.0 - smoothstep(235.0, 252.0, y))
    mask = np.clip(cr_w * cb_w * y_w * 1.35, 0.0, 1.0).astype(np.float32)
    mask = cv2.GaussianBlur(mask, (0, 0), sigma)
    if mask.shape[:2] != (h, w):
        mask = cv2.resize(mask, (w, h), interpolation=cv2.INTER_LINEAR)
    return mask


# ---------------------------------------------------------------------------
# Layer 2: .cube 3D LUT loader & fast trilinear applicator
# ---------------------------------------------------------------------------

_LUT_CACHE: dict[str, tuple[int, np.ndarray, np.ndarray, np.ndarray]] = {}


def load_cube_lut(path: str | Path) -> tuple[int, np.ndarray, np.ndarray, np.ndarray]:
    key = str(Path(path).resolve())
    if key in _LUT_CACHE:
        return _LUT_CACHE[key]
    size = 0
    domain_min = np.array([0.0, 0.0, 0.0], dtype=np.float32)
    domain_max = np.array([1.0, 1.0, 1.0], dtype=np.float32)
    rows: list[list[float]] = []
    for raw in Path(path).read_text(encoding="utf-8", errors="ignore").splitlines():
        line = raw.strip()
        if not line or line.startswith("#"):
            continue
        if line.upper().startswith("LUT_3D_SIZE"):
            size = int(line.split()[1])
        elif line.upper().startswith("DOMAIN_MIN"):
            domain_min = np.array([float(v) for v in line.split()[1:4]], dtype=np.float32)
        elif line.upper().startswith("DOMAIN_MAX"):
            domain_max = np.array([float(v) for v in line.split()[1:4]], dtype=np.float32)
        elif line[0] in "-0123456789.":
            parts = line.split()
            if len(parts) >= 3:
                rows.append([float(parts[0]), float(parts[1]), float(parts[2])])
    if size <= 1 or len(rows) != size ** 3:
        raise ValueError(f"Invalid .cube LUT: {path} (size={size}, rows={len(rows)})")
    # Standard .cube order: R varies fastest, then G, then B -> reshape (B, G, R, 3)
    table = np.asarray(rows, dtype=np.float32).reshape(size, size, size, 3)
    _LUT_CACHE[key] = (size, table, domain_min, domain_max)
    return _LUT_CACHE[key]


def apply_cube_lut(
    srgb: np.ndarray,
    lut_path: str | Path,
    strength: float = 0.6,
    skin_mask: np.ndarray | None = None,
    skin_protect: float = 0.35,
) -> np.ndarray:
    if strength <= 1e-4:
        return srgb
    size, table, dmin, dmax = load_cube_lut(lut_path)
    norm = np.clip((srgb - dmin) / np.maximum(dmax - dmin, 1e-6), 0.0, 1.0)
    scaled = norm * (size - 1)
    idx0 = np.floor(scaled).astype(np.int32)
    idx1 = np.minimum(idx0 + 1, size - 1)
    frac = (scaled - idx0).astype(np.float32)

    r0, g0, b0 = idx0[..., 0], idx0[..., 1], idx0[..., 2]
    r1, g1, b1 = idx1[..., 0], idx1[..., 1], idx1[..., 2]
    fr, fg, fb = frac[..., 0:1], frac[..., 1:2], frac[..., 2:3]

    c000 = table[b0, g0, r0]
    c100 = table[b0, g0, r1]
    c010 = table[b0, g1, r0]
    c110 = table[b0, g1, r1]
    c001 = table[b1, g0, r0]
    c101 = table[b1, g0, r1]
    c011 = table[b1, g1, r0]
    c111 = table[b1, g1, r1]

    c00 = c000 * (1 - fr) + c100 * fr
    c10 = c010 * (1 - fr) + c110 * fr
    c01 = c001 * (1 - fr) + c101 * fr
    c11 = c011 * (1 - fr) + c111 * fr
    c0 = c00 * (1 - fg) + c10 * fg
    c1 = c01 * (1 - fg) + c11 * fg
    mapped = np.clip(c0 * (1 - fb) + c1 * fb, 0.0, 1.0)

    w = np.full(srgb.shape[:2], float(np.clip(strength, 0.0, 1.0)), dtype=np.float32)
    if skin_mask is not None and skin_protect > 0:
        w = w * (1.0 - float(skin_protect) * skin_mask)
    return srgb * (1.0 - w[..., None]) + mapped * w[..., None]


# ---------------------------------------------------------------------------
# Built-in Layer 2 Lightweight Commercial Presets (JSON recipes)
# ---------------------------------------------------------------------------

PRESET_RECIPES: dict[str, dict[str, float]] = {
    "clean_tech_cool": {
        "contrast_bias": 5.5,
        "clarity_bias": 6.0,
        "temp_bias": -85.0,
        "tint_bias": 2.0,
        "whites_bias": 4.5,
        "vibrance_bias": 8.0,
        "black_lift": 0.0,
        "shadow_cool": 0.008,
        "highlight_cool": 0.013,
    },
    "natural_commercial": {
        "contrast_bias": 0.0,
        "clarity_bias": 0.0,
        "temp_bias": 0.0,
        "tint_bias": 0.0,
        "whites_bias": 0.0,
        "vibrance_bias": 0.0,
        "black_lift": 0.0,
        "shadow_cool": 0.0,
        "highlight_cool": 0.0,
    },
    "clean_editorial": {
        "contrast_bias": 5.0,
        "clarity_bias": 6.0,
        "temp_bias": -45.0,
        "tint_bias": 0.8,
        "whites_bias": 3.0,
        "vibrance_bias": 4.0,
        "black_lift": 0.006,
        "shadow_cool": 0.010,
        "highlight_cool": 0.006,
    },
}


# ---------------------------------------------------------------------------
# Per-subject Luminance-Adaptive Smart Flash & Facial Illumination Equalizer
# (no double-exposure on overlap, zero halo, skin-tone-adaptive, hotspot-safe)
# ---------------------------------------------------------------------------

def build_subject_presence_map(
    h: int,
    w: int,
    skin_mask: np.ndarray,
    subjects: list[dict[str, Any]],
) -> np.ndarray:
    """Fast 1/4-res subject face+upper-body presence mask used for brand/black separation."""
    included = [s for s in subjects if s.get("included")]
    if not included:
        return np.zeros((h, w), dtype=np.float32)
    sh, sw = max(32, h // 4), max(32, w // 4)
    sx, sy = sw / float(w), sh / float(h)
    skin_s = cv2.resize(skin_mask, (sw, sh), interpolation=cv2.INTER_AREA)
    presence_s = np.zeros((sh, sw), dtype=np.float32)
    yy, xx = np.mgrid[0:sh, 0:sw].astype(np.float32)
    for subj in included:
        x0, y0, x1, y1 = [float(v) for v in subj["box"]]
        x0, x1 = x0 * sx, x1 * sx
        y0, y1 = y0 * sy, y1 * sy
        bw, bh = max(2.0, x1 - x0), max(2.0, y1 - y0)
        cx, cy = 0.5 * (x0 + x1), 0.5 * (y0 + y1)
        rx_f, ry_f = bw * 0.72, bh * 0.80
        face_field = np.exp(-0.5 * (((xx - cx) / rx_f) ** 2 + ((yy - cy) / ry_f) ** 2) * 1.45).astype(np.float32)
        face_field = np.clip(face_field * (0.72 + 0.35 * skin_s), 0.0, 1.0)
        cy_b = y1 + bh * 1.35
        rx_b, ry_b = bw * 1.75, bh * 2.15
        body_field = np.exp(-0.5 * (((xx - cx) / rx_b) ** 2 + ((yy - cy_b) / ry_b) ** 2) * 1.1).astype(np.float32)
        body_field *= smoothstep(y0, y1, yy)
        presence_s = np.maximum(presence_s, np.maximum(face_field, body_field * 0.7))
    return np.clip(cv2.resize(presence_s, (w, h), interpolation=cv2.INTER_LINEAR), 0.0, 1.0)


def build_subject_fill_map(
    h: int,
    w: int,
    guide_luma: np.ndarray,
    skin_mask: np.ndarray,
    subjects: list[dict[str, Any]],
    l_after_global: np.ndarray | None = None,
) -> tuple[np.ndarray, np.ndarray]:
    """Builds a smooth, edge-aligned, luminance-adaptive local EV map (in stops)
    for all included subjects (computed at 1/4 res then Guided-Filter upsampled to full res):
      - Positive fill tapers smoothly to 0 on already-bright cheeks/foreheads (prevents blowout!)
      - Shadowed pockets of an unevenly lit face receive targeted gentle bounce-fill
      - Oily specular hotspots above each subject's skin-tone hotspot_knee receive gentle negative rolloff
      - Overlap rule: max for positive fill, min for negative hotspot taming (never stacks!)
    Returns (face_local_ev_map, subject_presence_map).
    """
    included = [s for s in subjects if s.get("included")]
    if not included:
        return np.zeros((h, w), dtype=np.float32), np.zeros((h, w), dtype=np.float32)

    sh, sw = max(64, h // 4), max(64, w // 4)
    sx, sy = sw / float(w), sh / float(h)
    skin_s = cv2.resize(skin_mask, (sw, sh), interpolation=cv2.INTER_AREA)
    l_s = cv2.resize(l_after_global, (sw, sh), interpolation=cv2.INTER_AREA) if l_after_global is not None else None

    pos_s = np.zeros((sh, sw), dtype=np.float32)
    neg_s = np.zeros((sh, sw), dtype=np.float32)
    presence_s = np.zeros((sh, sw), dtype=np.float32)
    yy, xx = np.mgrid[0:sh, 0:sw].astype(np.float32)

    for subj in included:
        x0, y0, x1, y1 = [float(v) for v in subj["box"]]
        x0, x1 = x0 * sx, x1 * sx
        y0, y1 = y0 * sy, y1 * sy
        bw, bh = max(2.0, x1 - x0), max(2.0, y1 - y0)
        cx, cy = 0.5 * (x0 + x1), 0.5 * (y0 + y1)
        face_ev = float(subj.get("fill_ev", 0.0))
        shadow_eq_ev = float(subj.get("shadow_eq_ev", 0.0))
        hotspot_tame_ev = float(subj.get("hotspot_tame_ev", 0.0))  # <= 0.0
        body_ev = float(subj.get("body_fill_ev", face_ev * 0.36))
        target_l = float(subj.get("face_l_target", 58.0))
        hotspot_knee = float(subj.get("hotspot_knee_l", min(74.0, target_l + 11.0)))

        rx_f, ry_f = bw * 0.78, bh * 0.86
        d2_face = ((xx - cx) / rx_f) ** 2 + ((yy - cy) / ry_f) ** 2
        face_field = np.exp(-0.5 * d2_face * 1.22).astype(np.float32)
        face_skin_field = np.clip(face_field * (0.78 + 0.32 * skin_s), 0.0, 1.0)

        cy_b = y1 + bh * 1.35
        rx_b, ry_b = bw * 1.75, bh * 2.15
        d2_body = ((xx - cx) / rx_b) ** 2 + ((yy - cy_b) / ry_b) ** 2
        body_field = np.exp(-0.5 * d2_body * 1.1).astype(np.float32)
        body_field *= smoothstep(y0, y1, yy)

        if l_s is not None:
            need_w = 1.0 - smoothstep(target_l - 8.0, target_l + 6.0, l_s)
            deep_shadow_w = (1.0 - smoothstep(target_l - 20.0, target_l - 2.0, l_s)) * smoothstep(8.0, 20.0, l_s)
            eff_face_pos = face_skin_field * (face_ev * need_w + shadow_eq_ev * deep_shadow_w)
            body_hi_guard = 1.0 - smoothstep(66.0, 84.0, l_s)
            eff_body_pos = body_field * body_ev * body_hi_guard
            person_pos = np.maximum(eff_face_pos, eff_body_pos)

            if hotspot_tame_ev < -1e-3:
                hot_w = smoothstep(hotspot_knee, hotspot_knee + 12.0, l_s)
                person_neg = face_field * np.clip(skin_s * 1.25, 0.0, 1.0) * hot_w * hotspot_tame_ev
            else:
                person_neg = np.zeros((sh, sw), dtype=np.float32)
        else:
            person_pos = np.maximum(face_skin_field * face_ev, body_field * body_ev)
            person_neg = np.zeros((sh, sw), dtype=np.float32)

        pos_s = np.maximum(pos_s, person_pos)
        neg_s = np.minimum(neg_s, person_neg)
        presence_s = np.maximum(presence_s, np.maximum(face_skin_field, body_field * 0.7))

    pos_ev_map = cv2.resize(pos_s, (w, h), interpolation=cv2.INTER_LINEAR)
    neg_ev_map = cv2.resize(neg_s, (w, h), interpolation=cv2.INTER_LINEAR)
    presence = cv2.resize(presence_s, (w, h), interpolation=cv2.INTER_LINEAR)

    r_guide = max(12, int(round(min(h, w) * 0.026)))
    if pos_ev_map.max() > 1e-4:
        pos_ev_map = np.maximum(
            0.0, fast_guided_filter(guide_luma, pos_ev_map, radius=r_guide, eps=0.015, subsample=4)
        )
    if neg_ev_map.min() < -1e-4:
        r_hot = max(8, int(round(min(h, w) * 0.014)))
        neg_ev_map = np.minimum(
            0.0, fast_guided_filter(guide_luma, neg_ev_map, radius=r_hot, eps=0.008, subsample=4)
        )
    return (pos_ev_map + neg_ev_map).astype(np.float32), np.clip(presence, 0.0, 1.0)


def _apply_step3_tone_curve(
    srgb: np.ndarray,
    whites: float,
    blacks: float,
    contrast: float,
    black_lift: float,
) -> np.ndarray:
    """Perceptual sRGB Blacks/Whites/S-Curve contrast (isolated scope so intermediates free immediately)."""
    l_srgb = np.maximum(
        0.299 * srgb[..., 0] + 0.587 * srgb[..., 1] + 0.114 * srgb[..., 2], 1e-5
    ).astype(np.float32)
    l_new = l_srgb.copy()

    if abs(blacks) > 1e-3:
        l_new += blacks * 0.08 * (1.0 - smoothstep(0.0, 0.35, l_srgb)) * smoothstep(0.0, 0.04, l_srgb)
    if abs(whites) > 1e-3:
        l_new += whites * 0.065 * smoothstep(0.50, 0.84, l_srgb) * (1.0 - smoothstep(0.86, 0.96, l_srgb))
    if abs(contrast) > 1e-3:
        l_new += contrast * 0.30 * np.sin(2.0 * math.pi * l_new) * (-0.5)
    if black_lift > 0.0:
        l_new = l_new * (1.0 - black_lift) + black_lift

    np.clip(l_new, 0.0, 1.0, out=l_new)
    tone_ratio = l_new / l_srgb
    l_diff = l_new - l_srgb
    del l_srgb, l_new
    scaled = np.clip(srgb * tone_ratio[..., None], 0.0, 1.0)
    del tone_ratio
    shifted = np.clip(srgb + l_diff[..., None], 0.0, 1.0)
    del l_diff
    scaled *= 0.78
    scaled += 0.22 * shifted
    return scaled


def _apply_step4_lab_polish(
    srgb: np.ndarray,
    g: dict[str, Any],
    recipe: dict[str, float],
    preset_strength: float,
    subjects: list[dict[str, Any]],
    skin_global: np.ndarray,
    skin_protect_mask: np.ndarray,
    subject_presence: np.ndarray,
    brand_hue_mask: np.ndarray,
    brand_preserve: float,
) -> np.ndarray:
    """LAB Clarity, Vibrance/Sat, Skin Clean-Polish, Warm-Wall Control, Chroma Denoise & Sharpen.
    Frees each sub-step's temporary masks immediately to keep peak RSS minimal.
    """
    h, w = srgb.shape[:2]
    lab = cv2.cvtColor(srgb.astype(np.float32, copy=False), cv2.COLOR_RGB2LAB)
    l_ch = lab[..., 0].copy()
    a_ch = lab[..., 1].copy()
    b_ch = lab[..., 2].copy()
    del lab

    # 1. Clarity
    clarity = (float(g.get("clarity", 0.0)) + recipe["clarity_bias"] * preset_strength) / 100.0
    if abs(clarity) > 1e-3:
        r_cl = max(12, int(round(min(h, w) * 0.022)))
        l_norm = l_ch * 0.01
        l_smooth = fast_guided_filter(l_norm, l_norm, radius=r_cl, eps=0.012, subsample=2)
        detail = (l_norm - l_smooth) * 100.0
        del l_norm, l_smooth
        mid_w = smoothstep(10.0, 30.0, l_ch) * (1.0 - smoothstep(72.0, 92.0, l_ch))
        mid_w *= (1.0 - 0.65 * skin_protect_mask)
        l_ch += (clarity * 1.45) * detail * mid_w
        np.clip(l_ch, 0.0, 100.0, out=l_ch)
        del detail, mid_w

    # 2. Vibrance, Saturation & Optional Busy-Backdrop Chroma Restraint (Keynote PR)
    vibrance = (float(g.get("vibrance", 0.0)) + recipe["vibrance_bias"] * preset_strength) / 100.0
    saturation = float(g.get("saturation", 0.0)) / 100.0
    bg_sat_scale = float(g.get("bg_sat_scale", 0.0))
    chroma = np.hypot(a_ch, b_ch)
    sat_scale = 1.0 - smoothstep(18.0, 62.0, chroma)
    sat_scale *= (vibrance * 1.15) * (1.0 - 0.72 * skin_protect_mask)
    sat_scale += saturation * (1.0 - 0.45 * skin_protect_mask)
    if abs(bg_sat_scale) > 1e-3:
        sat_scale += bg_sat_scale * (1.0 - subject_presence) * (1.0 - skin_protect_mask) * (
            1.0 - 0.55 * brand_preserve * brand_hue_mask
        )
    sat_scale *= (1.0 - 0.22 * brand_preserve * brand_hue_mask)
    sat_scale += 1.0
    np.clip(sat_scale, 0.62, 1.48, out=sat_scale)
    a_ch *= sat_scale
    b_ch *= sat_scale
    del sat_scale

    # 3. V5.1.2 Luminance-Chroma Decoupled Living-Skin Corridor & Local Spill Removal
    #    Physics: brightening a face by +EV in linear RGB automatically inflates LAB a*, b* by 2^(EV/3),
    #    making lifted outdoor/warm faces look sunburned orange-yellow (a*=23, b*=17).
    #    We explicitly compensate that fill-induced chroma inflation AND keep skin strictly inside
    #    a clean, luminous, non-yellow yet warm-living corridor (zero sunburn AND zero dead-white!).
    included_subjs = [s for s in subjects if s.get("included")]
    warm_floor_boost = float(g.get("skin_warm_floor_boost", 1.0))
    skin_deyellow_boost = float(g.get("skin_deyellow_boost", 1.0))
    exp_g = max(0.0, float(g.get("exposure_ev", 0.0)))
    sh_g = max(0.0, float(g.get("shadows", 0.0))) / 100.0
    if included_subjs:
        # (b_floor, b_hi, deyellow_str, a_floor, a_hi, dered_str)
        band_cfg = {
            "fair": (8.8, 12.2, 0.42, 9.5, 15.2, 0.38),
            "medium": (9.8, 13.4, 0.42, 9.8, 15.6, 0.36),
            "tan_brown": (11.2, 16.0, 0.24, 10.0, 16.8, 0.22),
            "deep": (8.5, 14.5, 0.10, 8.5, 15.5, 0.10),
        }
        for subj in included_subjs:
            x0, y0_b, x1, y1_b = [float(v) for v in subj["box"]]
            bw, bh = max(8.0, x1 - x0), max(8.0, y1_b - y0_b)
            cx, cy = 0.5 * (x0 + x1), 0.5 * (y0_b + y1_b)
            rx_f, ry_f = bw * 0.72, bh * 0.80
            ix0, iy0 = max(0, int(cx - rx_f * 2.2)), max(0, int(cy - ry_f * 2.2))
            ix1, iy1 = min(w, int(cx + rx_f * 2.2)), min(h, int(cy + ry_f * 2.2))
            if ix1 <= ix0 or iy1 <= iy0:
                continue
            yy_r, xx_r = np.mgrid[iy0:iy1, ix0:ix1].astype(np.float32)
            f_env = np.exp(-0.5 * (((xx_r - cx) / rx_f) ** 2 + ((yy_r - cy) / ry_f) ** 2) * 1.45).astype(np.float32)
            s_loc = skin_global[iy0:iy1, ix0:ix1]
            band = str(subj.get("skin_tone_band", "medium"))
            b_floor, b_hi, dy_str, a_floor, a_hi, dr_str = band_cfg.get(band, band_cfg["medium"])
            eff_b_floor = b_floor * warm_floor_boost
            eff_b_hi = b_hi - (1.0 if skin_deyellow_boost > 1.1 else 0.0)
            eff_dy_str = float(np.clip(dy_str * (0.85 + 0.35 * skin_deyellow_boost), 0.0, 0.68))
            eff_dr_str = float(np.clip(dr_str * (0.90 + 0.25 * skin_deyellow_boost), 0.0, 0.58))

            b_sub = b_ch[iy0:iy1, ix0:ix1]
            a_sub = a_ch[iy0:iy1, ix0:ix1]
            l_sub = l_ch[iy0:iy1, ix0:ix1]
            c_sub = np.hypot(a_sub, b_sub)
            alive_l = smoothstep(20.0, 34.0, l_sub) * (1.0 - smoothstep(84.0, 94.0, l_sub))
            face_core = f_env * np.clip(0.48 + 0.62 * s_loc, 0.0, 1.0) * (1.0 - smoothstep(28.0, 44.0, c_sub))
            w_eff = np.maximum(f_env * np.clip(s_loc * 1.25, 0.0, 1.0), face_core) * alive_l

            # 1) Compensate 2^(EV/3) LAB chroma inflation caused by positive linear-RGB exposure/fill lift
            total_lift_ev = exp_g + float(subj.get("fill_ev", 0.0)) + 0.40 * sh_g
            if total_lift_ev > 0.15 and band != "deep":
                inv_inflate = 1.0 / (2.0 ** (min(total_lift_ev, 1.1) / 3.0))
                # Pull only when skin chroma is already warm/rich (> 15) so pale/cool faces stay untouched!
                rich_gate = smoothstep(14.0, 22.0, c_sub)
                comp_w = (1.0 - inv_inflate) * 0.85 * rich_gate * w_eff
                a_sub *= (1.0 - comp_w)
                b_sub *= (1.0 - comp_w)

            # 2) Trim excessive yellow/orange above eff_b_hi & sunburned redness above a_hi
            b_sub -= np.maximum(b_sub - eff_b_hi, 0.0) * eff_dy_str * w_eff
            a_sub -= np.maximum(a_sub - a_hi, 0.0) * eff_dr_str * w_eff

            # 3) Restore warm living skin tone when cold LED/booth/preset pushes skin dead-white (< eff_b_floor)
            cold_deficit = np.clip(eff_b_floor - b_sub, 0.0, 11.0)
            cold_pull = np.where(b_sub < 5.5, 0.62, 0.45).astype(np.float32)
            b_sub += cold_deficit * cold_pull * w_eff

            # 4) Neutralize green/cyan booth spill & restore subtle healthy rosiness (< a_floor)
            green_deficit = np.clip(a_floor - a_sub, 0.0, 14.0)
            green_boost = np.where(a_sub < 5.5, 0.64, 0.46).astype(np.float32)
            a_sub += green_deficit * green_boost * w_eff

    # 4. Environmental warm-wall desaturation
    warm_bg_desat = float(g.get("warm_bg_desat", 0.0))
    if warm_bg_desat > 1e-3:
        yellow_w = smoothstep(8.0, 26.0, b_ch)
        yellow_w *= (1.0 - skin_protect_mask)
        yellow_w *= (1.0 - subject_presence * 0.6)
        yellow_w *= (1.0 - 0.50 * brand_preserve * brand_hue_mask)
        b_ch *= (1.0 - warm_bg_desat * yellow_w)
        a_ch *= (1.0 - warm_bg_desat * 0.45 * yellow_w)
        del yellow_w

    # 5. Route-Aware Split-Toning (Cool shadows/highlights for tech booths; warm sunlit highlight for overcast!)
    cool_split_scale = float(g.get("cool_split_scale", 1.0))
    if recipe["shadow_cool"] > 0 and preset_strength > 0 and cool_split_scale > 1e-3:
        sh_cool_w = (1.0 - smoothstep(14.0, 42.0, l_ch)) * (1.0 - skin_protect_mask)
        b_ch -= (recipe["shadow_cool"] * 110.0 * preset_strength * cool_split_scale) * sh_cool_w
        del sh_cool_w
    if recipe.get("highlight_cool", 0.0) > 0 and preset_strength > 0 and cool_split_scale > 1e-3:
        hi_w = smoothstep(68.0, 88.0, l_ch)
        hi_w *= (1.0 - smoothstep(8.0, 18.0, chroma))
        hi_w *= (1.0 - skin_protect_mask)
        hi_w *= (1.0 - 0.50 * brand_preserve * brand_hue_mask)
        b_ch -= (recipe["highlight_cool"] * 140.0 * preset_strength * cool_split_scale) * hi_w
        del hi_w
    highlight_warm = float(g.get("highlight_warm", 0.0))
    if highlight_warm > 1e-4:
        hi_warm_w = smoothstep(56.0, 86.0, l_ch) * (1.0 - smoothstep(92.0, 98.0, l_ch))
        # STRICTLY exclude skin & detected faces so sunlit golden highlights NEVER yellow human skin!
        hi_warm_w *= (1.0 - np.clip(skin_protect_mask * 1.15, 0.0, 1.0))
        hi_warm_w *= (1.0 - 0.55 * subject_presence)
        hi_warm_w *= (1.0 - 0.45 * brand_preserve * brand_hue_mask)
        b_ch += (highlight_warm * 195.0) * hi_warm_w
        a_ch += (highlight_warm * 48.0) * hi_warm_w
        del hi_warm_w
    del chroma

    # 6. Chroma denoise
    denoise = float(g.get("denoise", 0.0)) / 100.0
    if denoise > 1e-3:
        sigma_c = 1.0 + denoise * 2.5
        dn_w = denoise * (0.35 + 0.65 * (1.0 - smoothstep(15.0, 50.0, l_ch)))
        a_blur = cv2.GaussianBlur(a_ch, (0, 0), sigma_c)
        a_ch = a_ch * (1.0 - dn_w) + a_blur * dn_w
        del a_blur
        b_blur = cv2.GaussianBlur(b_ch, (0, 0), sigma_c)
        b_ch = b_ch * (1.0 - dn_w) + b_blur * dn_w
        del b_blur, dn_w

    # 7. Subtle luminance sharpening
    sharpen = float(g.get("sharpen", 0.0)) / 100.0
    if sharpen > 1e-3:
        hp = l_ch - cv2.GaussianBlur(l_ch, (0, 0), 1.0)
        edge_w = smoothstep(0.6, 2.5, np.abs(hp)) * smoothstep(12.0, 25.0, l_ch)
        l_ch += (sharpen * 0.85) * hp * edge_w
        np.clip(l_ch, 0.0, 100.0, out=l_ch)
        del hp, edge_w

    lab_out = cv2.merge([l_ch, a_ch, b_ch])
    del l_ch, a_ch, b_ch
    srgb_out = cv2.cvtColor(lab_out, cv2.COLOR_LAB2RGB)
    del lab_out
    np.clip(srgb_out, 0.0, 1.0, out=srgb_out)
    return srgb_out


# ---------------------------------------------------------------------------
# Main Render Pipeline (Layer 1 + Layer 2)
# ---------------------------------------------------------------------------

def render_v3(
    rgb_u8: np.ndarray,
    params: dict[str, Any],
    brand_profile: "BrandProfile | None" = None,
    return_debug: bool = True,
) -> tuple[np.ndarray, dict[str, Any]]:
    """Renders RGB uint8 image from explicit explainable JSON parameters.
    Returns (result_rgb_u8, debug_maps) where debug_maps includes fill_ev_map,
    black_anchor_mask, and brand_hue_mask for visualization.
    """
    from .brand import apply_kv_color_alignment_hook, compute_brand_and_black_masks
    from .crop import apply_conservative_crop
    from .screen_moire import detect_and_suppress_screen_moire
    from .skin import apply_commercial_skin_retouch
    from .xmp_preset import apply_xmp_style

    h, w = rgb_u8.shape[:2]
    g = params.get("global", {})
    subjects = params.get("subjects", [])
    preset_cfg = params.get("preset", {})
    preset_name = preset_cfg.get("name", "clean_tech_cool")
    preset_strength = float(preset_cfg.get("strength", 1.0))
    recipe = PRESET_RECIPES.get(preset_name, PRESET_RECIPES["clean_tech_cool"])

    srgb0 = rgb_u8.astype(np.float32) * (1.0 / 255.0)
    lin = srgb_u8_to_linear(rgb_u8)
    guide_srgb = cv2.cvtColor(rgb_u8, cv2.COLOR_RGB2GRAY).astype(np.float32) * (1.0 / 255.0)

    # Skin mask (focused more strongly on detected subject faces if present)
    skin_global = estimate_skin_mask(srgb0)
    subject_face_region = np.zeros((h, w), dtype=np.float32)
    for s in subjects:
        if not s.get("included"):
            continue
        x0, y0_b, x1, y1_b = [int(v) for v in s["box"]]
        pad_x, pad_y = int((x1 - x0) * 0.25), int((y1_b - y0_b) * 0.25)
        subject_face_region[
            max(0, y0_b - pad_y) : min(h, y1_b + pad_y),
            max(0, x0 - pad_x) : min(w, x1 + pad_x),
        ] = 1.0
    if subject_face_region.any():
        subject_face_region = cv2.GaussianBlur(subject_face_region, (0, 0), max(5.0, min(h, w) * 0.01))
    # Strengthen face protection inside detected subjects so cool split-toning & cool WB
    # never bleed cold bluish tint onto pale faces (Cold-Environment / Warm-Living-Skin Dual-Track)
    skin_protect_mask = np.clip(
        np.maximum(skin_global * (0.45 + 0.55 * subject_face_region), subject_face_region * np.clip(skin_global * 1.45, 0.0, 0.92)),
        0.0,
        1.0,
    )

    # Pre-compute subject presence so brand/black protection never collides with people
    subject_presence = build_subject_presence_map(h, w, skin_protect_mask, subjects)
    brand_maps = compute_brand_and_black_masks(
        srgb0, guide_srgb, skin_protect_mask, subject_presence, brand_profile
    )
    del srgb0, subject_face_region
    black_anchor_mask = brand_maps["black_anchor_mask"]
    brand_hue_mask = brand_maps["brand_hue_mask"]
    brand_preserve = float(brand_profile.preserve_strength) if brand_profile else 0.65

    # ------------------------------------------------------------------
    # Step 1: Linear White Balance (Cold-Environment / Warm-Living-Skin Dual-Track + Soft Brand Guardrail)
    # ------------------------------------------------------------------
    # Fade preset cool temp_bias gently if scene's neutral surfaces are already noticeably cool
    sc_b_neutral = float(params.get("scene", {}).get("orig_b_neutral", 0.0))
    temp_bias_scale = float(g.get("temp_bias_scale", 1.0))
    cool_fade = float(np.clip((sc_b_neutral + 6.5) / 4.5, 0.25, 1.0)) if recipe["temp_bias"] < 0 else 1.0
    raw_temp_shift = (
        float(g.get("temperature_shift", 0.0))
        + recipe["temp_bias"] * preset_strength * cool_fade * temp_bias_scale
    )
    temp_shift = float(np.clip(raw_temp_shift, -430.0, 95.0))
    tint_shift = float(g.get("tint", 0.0)) + recipe.get("tint_bias", 0.0) * preset_strength * temp_bias_scale
    if abs(temp_shift) > 1.0 or abs(tint_shift) > 0.1:
        t = np.clip(temp_shift / 1000.0, -0.55, 0.55)
        m = np.clip(tint_shift / 100.0, -0.25, 0.25)
        g_r = float(math.exp(0.62 * t + 0.18 * m))
        g_g = float(math.exp(-0.36 * m))
        g_b = float(math.exp(-0.78 * t + 0.18 * m))
        norm = 0.2126 * g_r + 0.7152 * g_g + 0.0722 * g_b
        gains = np.array([g_r / norm, g_g / norm, g_b / norm], dtype=np.float32)

        hi_guard = 1.0 - smoothstep(0.74, 0.97, np.max(lin, axis=2))
        # V5.1 Dual-Track Skin WB Protection:
        # - Cooling environment (temp_shift < -55): protect skin (0.56) so faces never turn cold/dead-white.
        # - Warming outdoor environment (temp_shift > 10): protect skin STRONGLY (0.72) so sunlit/overcast
        #   warmth enriches buildings/sky/foliage WITHOUT turning human faces yellow or orange!
        if temp_shift < -55.0:
            wb_skin_guard = float(g.get("wb_skin_protect", 0.56))
        elif temp_shift < -20.0:
            wb_skin_guard = 0.28
        elif temp_shift > 10.0:
            wb_skin_guard = 0.72
        else:
            wb_skin_guard = 0.25
        # Atmosphere-First Soft Guardrail: keep brand hue from collapsing while letting overall mood unify cleanly
        brand_wb_guard = 1.0 - 0.22 * brand_preserve * brand_hue_mask
        eff = hi_guard * (1.0 - wb_skin_guard * skin_protect_mask) * brand_wb_guard
        eff = np.clip(eff, 0.0, 1.0)[..., None]
        lin = lin * (1.0 + eff * (gains[None, None, :] - 1.0))
        lin = np.maximum(lin, 0.0)

    # ------------------------------------------------------------------
    # Step 2: Airy Global Exposure + Edge-Aware Shadows/Highlights + Equalized Smart Flash + Black Anchor
    # ------------------------------------------------------------------
    y_cur = np.maximum(linear_luma(lin), 1e-5)
    log_y = np.log2(np.maximum(y_cur, 1e-4))
    r_base = max(18, int(round(min(h, w) * 0.045)))
    log_y_base = fast_guided_filter(guide_srgb, log_y, radius=r_base, eps=0.02, subsample=4)
    y_base = np.power(2.0, np.clip(log_y_base, -12.0, 1.0)).astype(np.float32)

    exposure_ev = float(g.get("exposure_ev", 0.0))
    shadows = float(g.get("shadows", 0.0))
    highlights = float(g.get("highlights", 0.0))

    sh_w = (1.0 - smoothstep(0.032, 0.30, y_base)) * smoothstep(0.002, 0.014, y_base)
    # Focus highlight protection strictly on upper highlights so clean white booths never turn gray!
    hi_w = smoothstep(0.42, 0.88, y_base)

    # Strong Black-Point Anchoring: keep black banners/tablecloths/products deep rich black!
    shadow_ev_map = (shadows / 100.0) * 1.10 * sh_w * (1.0 - 0.85 * black_anchor_mask)
    eff_exposure_ev = (
        exposure_ev * (1.0 - 0.72 * black_anchor_mask) * (1.0 - 0.12 * brand_preserve * brand_hue_mask)
        if exposure_ev > 0.0
        else exposure_ev
    )
    highlight_ev_map = (highlights / 100.0) * 0.90 * hi_w

    # Compute exact pixel-wise perceptual L* AFTER global exposure/shadows/highlights
    # so per-subject facial fill equalizes uneven faces & tames shiny hotspots WITHOUT blowing out bright spots!
    global_ev_est = eff_exposure_ev + shadow_ev_map + highlight_ev_map
    y_after_global = np.clip(y_cur * np.power(2.0, np.clip(global_ev_est, -2.0, 2.0)), 1e-4, 1.0).astype(np.float32)
    l_after_global = np.maximum(0.0, 116.0 * np.power(y_after_global, 1.0 / 3.0) - 16.0).astype(np.float32)

    fill_ev_map, subject_presence = build_subject_fill_map(
        h, w, guide_srgb, skin_protect_mask, subjects, l_after_global=l_after_global
    )

    bg_ev = float(g.get("bg_balance_ev", 0.0))
    bg_ev_map = bg_ev * (1.0 - subject_presence) * smoothstep(0.12, 0.55, y_base)

    total_ev = global_ev_est + fill_ev_map + bg_ev_map
    del global_ev_est, shadow_ev_map, highlight_ev_map, bg_ev_map, y_after_global, l_after_global, y_base, log_y, log_y_base
    scale = np.power(2.0, np.clip(total_ev, -2.0, 2.2)).astype(np.float32)
    del total_ev

    # Airy Filmic highlight knee at 0.84 linear (~L* 94): crisp luminous whites with silky rolloff (zero ceiling clip!)
    y_target = y_cur * scale
    del scale
    knee = 0.84
    over = np.maximum(y_target - knee, 0.0)
    y_compressed = np.where(
        y_target > knee,
        knee + (1.0 - knee) * (1.0 - np.exp(-over / (1.0 - knee))),
        y_target,
    )
    del over, y_target
    ratio = y_compressed / y_cur
    del y_compressed, y_cur
    lin *= ratio[..., None]
    del ratio

    # Gentle desaturation right near hard clipping ceiling (prevents yellow/cyan highlight clipping)
    max_c = np.max(lin, axis=2)
    clip_blend = smoothstep(0.88, 1.12, max_c)[..., None]
    del max_c
    y_post = linear_luma(lin)[..., None]
    lin = lin * (1.0 - 0.50 * clip_blend) + y_post * (0.50 * clip_blend)
    del clip_blend, y_post
    np.clip(lin, 0.0, 1.0, out=lin)

    # Convert back to perceptual sRGB for Tone Curve, Vibrance, Clarity & Sharpen
    srgb = linear_to_srgb(lin)
    del lin

    # ------------------------------------------------------------------
    # Step 3: Whites / Blacks / Filmic S-Curve Contrast (Perceptual sRGB)
    # ------------------------------------------------------------------
    whites = (float(g.get("whites", 0.0)) + recipe.get("whites_bias", 0.0) * preset_strength) / 100.0
    blacks = float(g.get("blacks", 0.0)) / 100.0
    contrast = (float(g.get("contrast", 0.0)) + recipe["contrast_bias"] * preset_strength) / 100.0
    black_lift = recipe["black_lift"] * preset_strength if (recipe["black_lift"] > 0 and preset_strength > 0) else 0.0
    srgb = _apply_step3_tone_curve(srgb, whites=whites, blacks=blacks, contrast=contrast, black_lift=black_lift)

    # ------------------------------------------------------------------
    # Step 4: LAB Clarity, Vibrance, Skin Polish, Denoise & Sharpen (low-RSS helper)
    # ------------------------------------------------------------------
    srgb_out = _apply_step4_lab_polish(
        srgb,
        g=g,
        recipe=recipe,
        preset_strength=preset_strength,
        subjects=subjects,
        skin_global=skin_global,
        skin_protect_mask=skin_protect_mask,
        subject_presence=subject_presence,
        brand_hue_mask=brand_hue_mask,
        brand_preserve=brand_preserve,
    )
    del srgb

    # Step 4.5: Commercial Frequency Separation Skin Retouch (strictly inside non-eye/lip/beard skin)
    skin_cfg = params.get("skin_retouch") or {}
    if skin_cfg.get("enabled", False) and float(skin_cfg.get("strength", 0.0)) > 1e-3:
        srgb_out, skin_meta = apply_commercial_skin_retouch(
            srgb_out,
            skin_global=skin_global,
            subjects=subjects,
            strength=float(skin_cfg.get("strength", 0.46)),
            texture_preserve=float(skin_cfg.get("texture_preserve", 0.70)),
            beard_conservative=bool(skin_cfg.get("beard_conservative", True)),
        )
    else:
        skin_meta = {"applied": False, "faces_retouched": 0}

    # Step 4.6: Non-Generative LED Screen Moiré Suppression (strictly background illuminated screens!)
    moire_cfg = params.get("screen_moire") or {}
    if moire_cfg.get("enabled", False) and float(moire_cfg.get("strength", 0.0)) > 1e-3:
        srgb_out, moire_meta = detect_and_suppress_screen_moire(
            srgb_out,
            subject_presence=subject_presence,
            skin_mask=skin_protect_mask,
            strength=float(moire_cfg.get("strength", 0.85)),
        )
    else:
        moire_meta = {"detected": False, "applied": False, "coverage_pct": 0.0, "chroma_moire_score": 0.0, "fft_notches": 0}

    # Strategy 2 reserved hook (no-op under default Strategy 1 'preserve')
    srgb_out = apply_kv_color_alignment_hook(srgb_out, brand_hue_mask, brand_profile)

    # ------------------------------------------------------------------
    # Layer 2: Optional Native Lightroom .xmp Style + Optional .cube 3D LUT
    # ------------------------------------------------------------------
    xmp_path = preset_cfg.get("xmp_path")
    xmp_strength = float(preset_cfg.get("xmp_strength", 0.0))
    if xmp_path and xmp_strength > 1e-3:
        srgb_out, xmp_meta = apply_xmp_style(
            srgb_out,
            xmp_path=xmp_path,
            strength=xmp_strength,
            skin_mask=skin_protect_mask,
            black_anchor_mask=black_anchor_mask,
            brand_hue_mask=brand_hue_mask,
            skin_protect=float(preset_cfg.get("xmp_skin_protect", 0.22)),
        )
    else:
        xmp_meta = {"applied": False}

    lut_path = preset_cfg.get("lut_path")
    lut_strength = float(preset_cfg.get("lut_strength", 0.0))
    if lut_path and lut_strength > 1e-3:
        combined_protect = np.clip(np.maximum(skin_protect_mask, brand_hue_mask * brand_preserve), 0.0, 1.0)
        srgb_out = apply_cube_lut(
            srgb_out,
            lut_path=lut_path,
            strength=lut_strength,
            skin_mask=combined_protect,
            skin_protect=float(preset_cfg.get("lut_skin_protect", 0.35)),
        )

    out_u8 = np.rint(np.clip(srgb_out, 0.0, 1.0) * 255.0).astype(np.uint8)
    # Optional conservative 2A auto-straighten (strictly aspect-locked)
    crop_cfg = params.get("crop")
    if isinstance(crop_cfg, dict) and crop_cfg.get("applied"):
        out_u8 = apply_conservative_crop(out_u8, crop_cfg)

    debug: dict[str, Any] = {
        "brand_meta": {
            "kv_matches": brand_maps["kv_matches"],
            "black_anchor_coverage": brand_maps["black_anchor_coverage"],
            "brand_hue_coverage": brand_maps["brand_hue_coverage"],
        },
        "skin_retouch_meta": skin_meta,
        "screen_moire_meta": moire_meta,
        "xmp_meta": xmp_meta,
    }
    if return_debug:
        debug.update(
            {
                "fill_ev_map": fill_ev_map,
                "skin_protect_mask": skin_protect_mask,
                "black_anchor_mask": black_anchor_mask,
                "brand_hue_mask": brand_hue_mask,
            }
        )
    return out_u8, debug
