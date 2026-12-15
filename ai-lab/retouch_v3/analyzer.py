"""Snapflare Engine V3 — Scene analysis, upgraded subject face filtering,
explainable parameter prediction, and QC safety guardrails.
"""
from __future__ import annotations

import math
import threading
from pathlib import Path
from typing import Any

import cv2
import numpy as np

from .version import ENGINE_VERSION
from .brand import BrandProfile
from .crop import estimate_conservative_straighten
from .engine import estimate_skin_mask, linear_luma, srgb_u8_to_linear


_YUNET_LOCK = threading.Lock()
_YUNET_CACHE: dict[str, Any] = {}


def _get_yunet_detector(yunet_path: Path, width: int, height: int) -> Any:
    key = str(yunet_path.resolve())
    det = _YUNET_CACHE.get(key)
    if det is None:
        det = cv2.FaceDetectorYN.create(key, "", (width, height), 0.62, 0.3, 50)
        _YUNET_CACHE[key] = det
    else:
        det.setInputSize((width, height))
    return det


# ---------------------------------------------------------------------------
# Upgraded Subject Face Filter (implements confirmed photographer rules)
# - Included: foreground / sharp primary subjects with frontal / near-frontal faces
# - Excluded: backs of heads, strong side profiles, blurry/bokeh background faces,
#             tiny crowd/passersby when foreground subjects dominate
# ---------------------------------------------------------------------------

def detect_subjects_v3(rgb_u8: np.ndarray, yunet_path: Path) -> list[dict[str, Any]]:
    h, w = rgb_u8.shape[:2]
    # Run YuNet on a consistent ~1280px view for speed & stable landmark scale
    scale = min(1.0, 1280.0 / float(max(h, w)))
    if scale < 1.0:
        sw, sh = int(round(w * scale)), int(round(h * scale))
        det_rgb = cv2.resize(rgb_u8, (sw, sh), interpolation=cv2.INTER_AREA)
    else:
        sw, sh = w, h
        det_rgb = rgb_u8

    with _YUNET_LOCK:
        detector = _get_yunet_detector(yunet_path, sw, sh)
        _, raw_faces = detector.detect(cv2.cvtColor(det_rgb, cv2.COLOR_RGB2BGR))
    if raw_faces is None or len(raw_faces) == 0:
        return []

    gray = cv2.cvtColor(det_rgb, cv2.COLOR_RGB2GRAY)
    skin_det = estimate_skin_mask(det_rgb.astype(np.float32) / 255.0)
    lap = cv2.Laplacian(gray, cv2.CV_32F)
    step = max(32, min(sh, sw) // 16)
    patch_vars = [
        float(lap[yy : yy + step, xx : xx + step].var())
        for yy in range(0, sh - step + 1, step)
        for xx in range(0, sw - step + 1, step)
    ]
    ref_sharp = float(np.percentile(patch_vars, 80)) if patch_vars else 100.0

    # Pass 1: extract candidate metrics
    candidates: list[dict[str, Any]] = []
    for row in raw_faces:
        fx, fy, fw, fh = [float(v) for v in row[:4]]
        score = float(row[14])
        rx, ry, lx, ly = float(row[4]), float(row[5]), float(row[6]), float(row[7])
        nx, ny = float(row[8]), float(row[9])
        rmx, rmy, lmx, lmy = float(row[10]), float(row[11]), float(row[12]), float(row[13])

        x0 = max(0, int(round(fx)))
        y0 = max(0, int(round(fy)))
        x1 = min(sw, int(round(fx + fw)))
        y1 = min(sh, int(round(fy + fh)))
        if x1 - x0 < 8 or y1 - y0 < 8:
            continue

        size_ratio = fh / float(sh)
        eye_dist = math.hypot(lx - rx, ly - ry)
        mid_eye_x = 0.5 * (lx + rx)
        yaw_proxy = abs(nx - mid_eye_x) / max(eye_dist, 1.0)
        eye_width_ratio = eye_dist / max(fw, 1.0)
        lap_var = float(cv2.Laplacian(gray[y0:y1, x0:x1], cv2.CV_32F).var())
        sharp_ratio = lap_var / max(ref_sharp, 1.0)
        skin_score = float(np.mean(skin_det[y0:y1, x0:x1]))

        # Map box back to original image resolution
        orig_box = [
            max(0, int(round(fx / scale))),
            max(0, int(round(fy / scale))),
            min(w, int(round((fx + fw) / scale))),
            min(h, int(round((fy + fh) / scale))),
        ]
        orig_landmarks = {
            "right_eye": [round(rx / scale, 1), round(ry / scale, 1)],
            "left_eye": [round(lx / scale, 1), round(ly / scale, 1)],
            "nose": [round(nx / scale, 1), round(ny / scale, 1)],
            "right_mouth": [round(rmx / scale, 1), round(rmy / scale, 1)],
            "left_mouth": [round(lmx / scale, 1), round(lmy / scale, 1)],
        }
        candidates.append(
            {
                "box": orig_box,
                "landmarks": orig_landmarks,
                "score": round(score, 3),
                "size_ratio": round(size_ratio, 4),
                "yaw_proxy": round(yaw_proxy, 3),
                "eye_width_ratio": round(eye_width_ratio, 3),
                "lap_var": round(lap_var, 1),
                "sharp_ratio": round(sharp_ratio, 3),
                "skin_score": round(skin_score, 3),
            }
        )

    if not candidates:
        return []

    # Determine dominant sharp frontal face size in frame (handles both close-ups & wide stage shots!)
    sharp_frontal_sizes = [
        c["size_ratio"]
        for c in candidates
        if c["score"] >= 0.79
        and c["skin_score"] >= 0.16
        and c["yaw_proxy"] <= 0.44
        and c["eye_width_ratio"] >= 0.23
        and not (c["lap_var"] < 35.0 and c["sharp_ratio"] < 0.12)
    ]
    max_primary_size = max(sharp_frontal_sizes) if sharp_frontal_sizes else 0.0

    # Pass 2: apply photographer's subject inclusion rules
    subjects: list[dict[str, Any]] = []
    for c in candidates:
        reasons: list[str] = []
        if c["score"] < 0.79:
            reasons.append("低置信/非人脸")
        if c["skin_score"] < 0.16:
            reasons.append("非皮肤/雕像")
        if c["yaw_proxy"] > 0.44 or c["eye_width_ratio"] < 0.23:
            reasons.append("侧脸")
        if (c["lap_var"] < 35.0 and c["sharp_ratio"] < 0.12) or (
            c["lap_var"] < 120.0 and c["sharp_ratio"] < 0.22 and c["size_ratio"] < 0.08
        ):
            reasons.append("虚化/失焦")
        if c["size_ratio"] < 0.023:
            reasons.append("极小远景")
        elif max_primary_size >= 0.08 and c["size_ratio"] < max(0.045, max_primary_size * 0.38):
            reasons.append("后排路人")
        elif len(candidates) >= 5 and c["size_ratio"] < 0.040:
            reasons.append("群像远景")

        c["included"] = len(reasons) == 0
        c["ignore_reasons"] = reasons
        subjects.append(c)

    subjects.sort(key=lambda s: (s["included"], s["size_ratio"]), reverse=True)
    for idx, s in enumerate(subjects, start=1):
        s["id"] = idx
    return subjects


# ---------------------------------------------------------------------------
# EXIF Physical Metering Helper (safe fallback to None when EXIF is stripped)
# ---------------------------------------------------------------------------

def extract_exif_metrics(source: Any) -> dict[str, Any]:
    """Extracts physical camera exposure metadata (`iso`, `f_number`, `exposure_time`,
    `ev_100`, `flash_fired`) from a PIL Image, file path, or raw JPEG bytes.
    Returns all-None fields safely when EXIF is missing or stripped.
    """
    import io
    from PIL import ExifTags, Image

    out: dict[str, Any] = {
        "iso": None,
        "f_number": None,
        "exposure_time": None,
        "ev_100": None,
        "flash_fired": None,
    }

    def _to_float(val: Any) -> float | None:
        if val is None:
            return None
        try:
            return float(val)
        except Exception:
            if isinstance(val, (tuple, list)) and len(val) == 2 and float(val[1]) != 0.0:
                return float(val[0]) / float(val[1])
            return None

    try:
        close_im = False
        if isinstance(source, Image.Image):
            im = source
        elif isinstance(source, (bytes, bytearray)):
            im = Image.open(io.BytesIO(source))
            close_im = True
        else:
            im = Image.open(source)
            close_im = True
        try:
            ex = im.getexif()
            sub = ex.get_ifd(ExifTags.IFD.Exif) if ex else {}
            iso_f = _to_float(sub.get(34855))
            f_f = _to_float(sub.get(33437))
            t_f = _to_float(sub.get(33434))
            fl_raw = sub.get(37385)
            if iso_f is not None and iso_f > 0:
                out["iso"] = int(round(iso_f))
            if f_f is not None and f_f > 0:
                out["f_number"] = round(f_f, 2)
            if t_f is not None and t_f > 0:
                out["exposure_time"] = round(t_f, 6)
            if iso_f and f_f and t_f and iso_f > 0 and f_f > 0 and t_f > 0:
                ev100 = math.log2((f_f * f_f) / t_f) - math.log2(iso_f / 100.0)
                out["ev_100"] = round(ev100, 2)
            if fl_raw is not None:
                out["flash_fired"] = bool(int(fl_raw) & 1)
        finally:
            if close_im:
                im.close()
    except Exception:
        pass
    return out


# ---------------------------------------------------------------------------
# Explainable Scene Analysis & Parameter Prediction (Engine V5.0)
# - Confidence-Gated 6-Scene Commercial Router + Safe Unified Default Fallback
# - Cold-Environment / Warm-Living-Skin Dual-Track & Local Spill Removal
# - Group-Photo Face Equalization & Enhanced Horizontal/Vertical 2A Leveling
# - Non-Generative LED Screen Moiré Suppression Hook
# ---------------------------------------------------------------------------

SKIN_TONE_PROFILES: dict[str, dict[str, float]] = {
    "fair": {
        "target_bright": 68.5,
        "target_moody": 64.5,
        "max_fill_ev": 0.74,
        "hotspot_knee": 78.0,
    },
    "medium": {
        "target_bright": 65.5,
        "target_moody": 62.0,
        "max_fill_ev": 0.70,
        "hotspot_knee": 75.5,
    },
    "tan_brown": {
        "target_bright": 58.0,
        "target_moody": 54.5,
        "max_fill_ev": 0.56,
        "hotspot_knee": 68.0,
    },
    "deep": {
        "target_bright": 48.5,
        "target_moody": 45.5,
        "max_fill_ev": 0.44,
        "hotspot_knee": 59.0,
    },
}


def classify_skin_tone_band(
    l_lit_post: float,
    b_lit_wb: float,
    a_lit: float,
    scene_p50: float,
) -> tuple[str, float]:
    """Stabilized Optical ITA° skin reflectance banding on WB- & exposure-normalized
    non-specular lit facial skin.
    - Uses floor denominator max(b_lit_wb, 12.0) so cool LED booths (b*=3..6) never explode
      ITA° to -65° on merely shadowed East Asian / European faces!
    - Requires genuinely low lit-side luminance AND warm-melanin chromaticity (or well-lit scene)
      for `deep`, preventing shadowed fair/medium guests from being left dark while still
      strictly protecting authentic Black / deep-brown skin from whitewashing.
    """
    ita_deg = math.degrees(math.atan2(l_lit_post - 50.0, max(b_lit_wb, 12.0)))
    if l_lit_post >= 62.0 or ita_deg >= 32.0:
        return "fair", ita_deg
    if l_lit_post >= 48.0 or ita_deg >= 2.0:
        return "medium", ita_deg
    # Below L* 48 on lit side: distinguish genuine deep melanin from cool-shadowed fair/medium
    # In a dim room (scene_p50 < 40) or under very cool shadow (b < 7.5), a face at L* 35..47 is
    # typically shadowed medium/tan rather than deep melanin.
    if l_lit_post < 36.0 and (scene_p50 >= 40.0 or (b_lit_wb >= 8.5 and a_lit >= 8.0)):
        return "deep", ita_deg
    if l_lit_post < 41.0 and scene_p50 >= 48.0 and b_lit_wb >= 9.0 and a_lit >= 9.0:
        return "deep", ita_deg
    if l_lit_post >= 36.0 and b_lit_wb < 7.5:
        return "medium", ita_deg
    return "tan_brown", ita_deg


def predict_v3_params(
    rgb_u8: np.ndarray,
    yunet_path: Path,
    preset_name: str = "clean_tech_cool",
    preset_strength: float = 1.0,
    intensity: float = 1.0,
    lut_path: str | None = None,
    lut_strength: float = 0.0,
    xmp_path: str | None = None,
    xmp_strength: float = 0.75,
    iso: int | None = None,
    exif_meta: dict[str, Any] | None = None,
    brand_profile: BrandProfile | None = None,
    enable_crop_2a: bool = True,
    enable_screen_moire: bool = True,
    screen_moire_strength: float = 0.85,
    skin_smooth_strength: float = 0.54,
    skin_texture_preserve: float = 0.68,
    beard_conservative: bool = True,
) -> dict[str, Any]:
    """Analyzes the image and predicts explainable Lightroom-style Layer 1 & Layer 2 JSON parameters.
    Engine V5.0:
      - Physical EXIF metering (`EV_100`, `Flash`, `ISO`) with graceful fallback when stripped.
      - Confidence-Gated 6-Scene Commercial Router + Safe Unified Default Fallback (`default_clean_adaptive`).
      - Cold-Environment / Warm-Living-Skin dual-track separation + local environmental spill removal.
      - Group-Photo face luminance equalization + enhanced horizontal/vertical 2A leveling.
      - Non-generative LED screen moiré suppression configuration.
    """
    h, w = rgb_u8.shape[:2]

    exif_info = dict(exif_meta) if isinstance(exif_meta, dict) else {}
    ev_100 = float(exif_info["ev_100"]) if exif_info.get("ev_100") is not None else None
    flash_fired = bool(exif_info["flash_fired"]) if exif_info.get("flash_fired") is not None else None
    if iso is None and exif_info.get("iso") is not None:
        try:
            iso = int(exif_info["iso"])
        except Exception:
            iso = None

    # Subsample directly from uint8 for fast, zero-bloat global histogram & color cast analysis (~1ms)
    step = max(1, min(h, w) // 320)
    s_small = rgb_u8[::step, ::step].astype(np.float32) * (1.0 / 255.0)
    l_small = cv2.cvtColor(s_small, cv2.COLOR_RGB2LAB)
    L = l_small[..., 0]
    A = l_small[..., 1]
    B = l_small[..., 2]
    chroma_s = np.hypot(A, B)

    p05, p15, p50_all, p85, p92, p95, p99 = [float(v) for v in np.percentile(L, [5, 15, 50, 85, 92, 95, 99])]
    body_mask = L < 90.0
    p50 = float(np.median(L[body_mask])) if float(body_mask.mean()) > 0.35 else p50_all
    p15_body = float(np.percentile(L[body_mask], 15)) if float(body_mask.mean()) > 0.35 else p15

    hi_clip_frac = float(np.mean(L > 96.0))
    hard_clip_frac = float(np.mean(L > 97.5))
    bright_frac = float(np.mean(L > 86.0))
    dark_frac = float(np.mean(L < 22.0))
    white_surface_frac = float(np.mean((L > 60.0) & (L < 95.5) & (chroma_s < 12.0)))

    # Strict daylight-neutral & foliage proxies (prevents outdoor warm wood doors / beige stone walls
    # from being mistaken for an indoor orange tungsten light cast!)
    strict_neut = (L > 24.0) & (L < 94.0) & (chroma_s < 11.0)
    strict_neut_frac = float(strict_neut.mean())
    b_strict_neut = float(np.median(B[strict_neut])) if strict_neut_frac > 0.03 else 99.0
    day_hi_frac = float(np.mean((L > 72.0) & (B < 8.0) & (chroma_s < 16.0)))
    foliage_frac = float(np.mean((A < -6.0) & (B > 6.0) & (L > 12.0) & (L < 80.0)))
    has_daylight_neutral_surfaces = (
        (strict_neut_frac >= 0.13 and abs(b_strict_neut) <= 4.5 and day_hi_frac >= 0.08)
        or (foliage_frac >= 0.025 and strict_neut_frac >= 0.14 and b_strict_neut <= 3.5)
    )

    # Booth backdrop color & flash-falloff diagnostics
    green_booth_frac = float(np.mean((A < -13.0) & (L > 18.0) & (L < 90.0)))
    red_booth_frac = float(np.mean((A > 18.0) & (B > 2.0) & (L > 15.0) & (L < 85.0)))
    sh_s, sw_s = L.shape[:2]
    cy0, cy1 = sh_s // 4, (3 * sh_s) // 4
    cx0, cx1 = sw_s // 4, (3 * sw_s) // 4
    center_p75 = float(np.percentile(L[cy0:cy1, cx0:cx1], 75))
    edge_mask = np.ones((sh_s, sw_s), dtype=bool)
    edge_mask[sh_s // 6 : (5 * sh_s) // 6, sw_s // 6 : (5 * sw_s) // 6] = False
    edge_p50 = float(np.median(L[edge_mask])) if edge_mask.any() else p50
    perimeter_falloff = center_p75 - edge_p50

    # Overcast sky proxy: top 33% of frame has near-white low-chroma area
    top_slice = l_small[: max(1, l_small.shape[0] // 3), :, :]
    top_sky_frac = float(
        np.mean((top_slice[..., 0] > 82.0) & (np.hypot(top_slice[..., 1], top_slice[..., 2]) < 12.0))
    )

    # Color cast analysis on midtones (L 22..88)
    mid_mask = (L > 22.0) & (L < 88.0)
    if not mid_mask.any():
        mid_mask = np.ones_like(L, dtype=bool)
    a_mid = float(np.median(A[mid_mask]))
    b_mid = float(np.median(B[mid_mask]))
    warm_frac = float(np.mean(B[mid_mask] > 12.0))
    strong_warm_frac = float(np.mean(B[mid_mask] > 18.0))
    blue_frac = float(np.mean(B < -12.0))

    # Non-blue midtones capture warm tungsten walls even beside a blue LED stage screen
    non_blue_mid = mid_mask & (B > -4.0)
    b_non_blue = float(np.median(B[non_blue_mid])) if float(non_blue_mid.mean()) > 0.20 else b_mid
    a_non_blue = float(np.median(A[non_blue_mid])) if float(non_blue_mid.mean()) > 0.20 else a_mid

    # Neutral-surface WB proxy (immune to saturated brand walls / vivo Blue carpets / warm wood panels!)
    neutral_mask = (L > 26.0) & (L < 93.0) & (chroma_s < 22.0) & (B > -12.0)
    neutral_frac = float(neutral_mask.mean())
    if neutral_frac > 0.12:
        b_neutral = float(np.median(B[neutral_mask]))
        a_neutral = float(np.median(A[neutral_mask]))
    else:
        b_neutral = b_non_blue
        a_neutral = a_non_blue

    # Detect subjects FIRST so Group Photo & Keynote PR routing know subject count, span & face luminance
    subjects = detect_subjects_v3(rgb_u8, yunet_path)
    included_subjs = [s for s in subjects if s.get("included")]
    group_count = len(included_subjs)
    group_x_span = 0.0
    if group_count >= 2:
        xs_c = [0.5 * (float(s["box"][0]) + float(s["box"][2])) for s in included_subjs]
        group_x_span = (max(xs_c) - min(xs_c)) / max(float(w), 1.0)
    is_group_photo = (group_count >= 3 and group_x_span >= 0.28) or (group_count >= 4)

    # Quick preliminary face luminance for largest foreground subject (used for Keynote PR detection)
    max_subj_face_l = 0.0
    for subj in included_subjs[:3]:
        bx0, by0, bx1, by1 = [int(v) for v in subj["box"]]
        if bx1 > bx0 + 4 and by1 > by0 + 4:
            sub_lab_q = cv2.cvtColor(rgb_u8[by0:by1:2, bx0:bx1:2].astype(np.float32) * (1.0 / 255.0), cv2.COLOR_RGB2LAB)
            max_subj_face_l = max(max_subj_face_l, float(np.percentile(sub_lab_q[..., 0], 60)))

    # Base photometric scene_type (kept for backwards compatibility & SceneSync grouping)
    if bright_frac >= 0.18 and p95 >= 98.5 and hard_clip_frac >= 0.08 and warm_frac < 0.15:
        scene_type = "bright_canopy_outdoor"
    elif (
        (white_surface_frac >= 0.22 and p50_all >= 48.0 and hard_clip_frac < 0.12 and warm_frac < 0.25)
        or (p50_all >= 54.0 and p95 < 92.5 and warm_frac < 0.22 and blue_frac < 0.45)
    ):
        scene_type = "high_key_white_booth"
    elif top_sky_frac >= 0.28 and warm_frac < 0.25 and blue_frac < 0.10:
        scene_type = "overcast_outdoor"
    elif blue_frac >= 0.12 and (b_non_blue >= 10.0 or warm_frac >= 0.20) and not has_daylight_neutral_surfaces:
        scene_type = "led_mixed_stage"
    elif blue_frac >= 0.12:
        scene_type = "led_cool_stage"
    elif (strong_warm_frac >= 0.35 or (warm_frac >= 0.45 and b_mid >= 11.0)) and not has_daylight_neutral_surfaces:
        scene_type = "warm_indoor"
    elif (p50 < 36.0 and (p95 - p15) > 50.0) or (p50 < 18.0):
        scene_type = "dark_high_contrast"
    elif b_neutral >= 6.5 and warm_frac >= 0.22 and not has_daylight_neutral_surfaces:
        scene_type = "mixed_indoor"
    else:
        scene_type = "clean_neutral"

    # ------------------------------------------------------------------
    # V5.0 Confidence-Gated 6-Scene Commercial Router + Safe Unified Fallback
    # High-confidence matches take specialized optical branch; any ambiguous or
    # low-confidence shot safely falls back to `default_clean_adaptive`!
    # ------------------------------------------------------------------
    route = "default_clean_adaptive"
    route_conf = 0.55
    route_reasons: list[str] = []

    if green_booth_frac >= 0.12 and foliage_frac < 0.06:
        backdrop_mood = "green_booth"
    elif red_booth_frac >= 0.12 and dark_frac >= 0.18:
        backdrop_mood = "black_red"
    elif blue_frac >= 0.12:
        backdrop_mood = "blue_tech"
    elif scene_type == "high_key_white_booth":
        backdrop_mood = "white_clean"
    elif scene_type == "warm_indoor":
        backdrop_mood = "warm_gold"
    elif dark_frac >= 0.35:
        backdrop_mood = "dark_stage"
    else:
        backdrop_mood = "neutral"

    is_white_booth = scene_type == "high_key_white_booth"

    # Branch 1: Outdoor Sunny (High-DR bright daylight)
    if (
        (ev_100 is not None and ev_100 >= 12.2 and not is_white_booth)
        or (scene_type == "bright_canopy_outdoor" and (ev_100 is None or ev_100 >= 10.5))
        or (ev_100 is not None and ev_100 >= 11.3 and foliage_frac >= 0.04 and (p95 - p15) >= 62.0)
    ):
        route = "outdoor_sunny"
        route_conf = 0.90 if (ev_100 is not None and ev_100 >= 12.2) else 0.82
        backdrop_mood = "daylight"
        if ev_100 is not None:
            route_reasons.append(f"ev100={ev_100:.1f}")
        if foliage_frac >= 0.04:
            route_reasons.append(f"foliage={foliage_frac:.2f}")
        if scene_type == "bright_canopy_outdoor":
            route_reasons.append("bright_canopy")

    # Branch 2: Outdoor Overcast (soft cloudy daylight -> warm sunlit polish)
    elif (
        (top_sky_frac >= 0.25 and warm_frac < 0.25 and blue_frac < 0.12 and (ev_100 is None or ev_100 >= 9.6))
        or (
            ev_100 is not None
            and 10.4 <= ev_100 < 12.2
            and not is_white_booth
            and blue_frac < 0.14
            and (foliage_frac >= 0.03 or top_sky_frac >= 0.14 or has_daylight_neutral_surfaces)
        )
    ):
        route = "outdoor_overcast"
        route_conf = 0.86 if (top_sky_frac >= 0.25 or (ev_100 is not None and ev_100 >= 10.8)) else 0.78
        backdrop_mood = "daylight"
        if ev_100 is not None:
            route_reasons.append(f"ev100={ev_100:.1f}")
        if top_sky_frac >= 0.14:
            route_reasons.append(f"top_sky={top_sky_frac:.2f}")
        if has_daylight_neutral_surfaces:
            route_reasons.append("daylight_neutral")

    # Branch 3: Indoor Evening Gala / Direct Flash (dark ambient + flash + strong falloff)
    elif (
        flash_fired is True
        and (ev_100 is not None and ev_100 < 6.8)
        and p50 < 40.0
        and not is_white_booth
        and (dark_frac >= 0.30 or perimeter_falloff >= 14.0)
    ):
        route = "indoor_evening_flash"
        route_conf = 0.88
        backdrop_mood = "warm_gold" if warm_frac >= 0.28 else "dark_stage"
        route_reasons.extend([f"flash=on", f"ev100={ev_100:.1f}", f"p50={p50:.1f}", f"falloff={perimeter_falloff:.1f}"])

    # Branch 4: Indoor Keynote / Stage PR Shot (lit speaker/PR subject in front of dark/colorful stage/backdrop)
    # Include confident 3/4-angle foreground speakers (score >= 0.80, size_ratio >= 0.055) as well as frontal subjects
    stage_speaker_present = group_count >= 1 or any(
        s.get("score", 0.0) >= 0.80 and s.get("size_ratio", 0.0) >= 0.055 and s.get("skin_score", 0.0) >= 0.16
        for s in subjects
    )
    if (
        stage_speaker_present
        and max_subj_face_l < 1.0
    ):
        for subj in subjects[:2]:
            if subj.get("score", 0.0) >= 0.80 and subj.get("size_ratio", 0.0) >= 0.055:
                bx0, by0, bx1, by1 = [int(v) for v in subj["box"]]
                if bx1 > bx0 + 4 and by1 > by0 + 4:
                    sub_lab_q = cv2.cvtColor(rgb_u8[by0:by1:2, bx0:bx1:2].astype(np.float32) * (1.0 / 255.0), cv2.COLOR_RGB2LAB)
                    max_subj_face_l = max(max_subj_face_l, float(np.percentile(sub_lab_q[..., 0], 60)))

    # Branch 4..6 (only when Branches 1-3 did not match)
    if route == "default_clean_adaptive":
        # Branch 4: Indoor Keynote / Stage PR Shot (lit speaker/PR subject in front of dark/colorful stage/backdrop)
        if (
            stage_speaker_present
            and not is_group_photo
            and not is_white_booth
            and not has_daylight_neutral_surfaces
            and (ev_100 is None or ev_100 < 10.2)
            and p50 < 44.0
            and (
                (max_subj_face_l >= p50 + 11.0 and (dark_frac >= 0.20 or blue_frac >= 0.10))
                or (dark_frac >= 0.32 and max_subj_face_l >= 42.0)
            )
        ):
            route = "indoor_keynote_pr"
            route_conf = 0.85
            route_reasons.extend([f"p50={p50:.1f}", f"face_l={max_subj_face_l:.1f}", f"dark={dark_frac:.2f}"])
            if blue_frac >= 0.10:
                route_reasons.append(f"stage_blue={blue_frac:.2f}")
        # Branch 5: Indoor Warm Venue / Golden European Hall (preserve ~35% warm luxury ambience!)
        elif scene_type == "warm_indoor" and (ev_100 is None or ev_100 < 10.5):
            route = "indoor_warm_venue"
            route_conf = 0.86
            backdrop_mood = "warm_gold"
            route_reasons.extend([f"warm_frac={warm_frac:.2f}", f"b_mid={b_mid:.1f}"])
        # Branch 6: Indoor Exhibition Booth Interaction (strictly excludes outdoor daylight+foliage!)
        elif (
            (ev_100 is None or ev_100 < 10.6)
            and not (has_daylight_neutral_surfaces and foliage_frac >= 0.015)
            and (
                is_white_booth
                or (scene_type in ("led_cool_stage", "led_mixed_stage") and not has_daylight_neutral_surfaces)
                or green_booth_frac >= 0.12
                or (red_booth_frac >= 0.12 and dark_frac >= 0.18)
            )
        ):
            route = "indoor_exhibition_booth"
            route_conf = 0.84
            route_reasons.append(f"booth_mood={backdrop_mood}")
            if ev_100 is not None:
                route_reasons.append(f"ev100={ev_100:.1f}")
        # Else: Safe Unified Default Fallback (`default_clean_adaptive`)
        else:
            route = "default_clean_adaptive"
            route_conf = 0.60
            route_reasons.append("ambiguous_or_general_fallback")
            if ev_100 is not None:
                route_reasons.append(f"ev100={ev_100:.1f}")

    is_fallback = route == "default_clean_adaptive"
    if is_group_photo:
        route_reasons.append(f"group_modifier(n={group_count},span={group_x_span:.2f})")

    scene_route = {
        "route": route,
        "confidence": round(route_conf, 2),
        "is_fallback": is_fallback,
        "is_group_photo": is_group_photo,
        "group_count": group_count,
        "backdrop_mood": backdrop_mood,
        "reasons": route_reasons,
    }

    # 1. White Balance & Atmosphere-Separation Knobs (V5.0 Route-Aware)
    temp_shift = 0.0
    tint_shift = 0.0
    warm_bg_desat = 0.0
    temp_bias_scale = 0.65   # Unified safe default fallback uses clean gentle cool (65%)
    cool_split_scale = 0.65
    highlight_warm = 0.0
    bg_sat_scale = 0.0
    skin_warm_floor_boost = 1.0
    skin_deyellow_boost = 1.0

    if route == "outdoor_sunny":
        # Authentic crisp daylight: clean slightly warm/yellow bounce on sunny faces while keeping daylight crisp!
        b_ref = b_strict_neut if has_daylight_neutral_surfaces else b_neutral
        if bright_frac >= 0.35 or white_surface_frac >= 0.35:
            temp_shift = 0.0
        elif b_ref > 2.5:
            temp_shift = -float(np.clip((b_ref - 1.5) * 16.0, 0.0, 65.0))
        elif b_ref < -3.0:
            temp_shift = float(np.clip((-b_ref - 2.5) * 8.0, 0.0, 20.0))
        temp_bias_scale = 0.0
        cool_split_scale = 0.0
        skin_deyellow_boost = 1.65
    elif route == "outdoor_overcast":
        # Gently add sunlit warmth ONLY to genuinely cool/gray overcast scenes (b_mid < 4.5);
        # when architecture/stone is already warm (like Segovia sandstone b_mid >= 4.5), keep warmth subtle
        # and strongly de-yellow faces so outdoor people look clean, fair, and fresh!
        b_ref = b_strict_neut if has_daylight_neutral_surfaces else b_neutral
        if b_ref <= 1.5 and b_mid < 4.5:
            temp_shift = float(np.clip(36.0 + max(0.0, 1.0 - b_ref) * 10.0, 26.0, 52.0))
            highlight_warm = 0.0065
        elif b_ref <= 3.5:
            temp_shift = float(np.clip(22.0 - max(0.0, b_mid - 4.0) * 4.5, -15.0, 24.0))
            highlight_warm = 0.0040
        else:
            temp_shift = -float(np.clip((b_ref - 2.5) * 16.0, 0.0, 55.0))
            highlight_warm = 0.0
        temp_bias_scale = 0.0
        cool_split_scale = 0.0
        skin_deyellow_boost = 1.60
    elif route == "indoor_warm_venue":
        # Golden European halls / warm banquets: clean up excessive orange muddiness ONLY,
        # while explicitly preserving ~35-40% of rich warm architectural ambience!
        b_warm_ref = max(b_neutral, b_non_blue * 0.90)
        warm_excess = max(0.0, b_warm_ref - 6.0)
        if warm_excess > 1.5:
            temp_shift = -float(np.clip(warm_excess * 18.0, 0.0, 235.0))
            if warm_frac >= 0.42 and temp_shift <= -110.0:
                warm_bg_desat = float(np.clip((b_non_blue - 12.0) * 0.014, 0.04, 0.14))
        temp_bias_scale = 0.0
        cool_split_scale = 0.0
    elif route == "indoor_evening_flash":
        # Evening gala with flash: keep warm ambient mood alive (~45%) and warm up flash-cooled skin!
        b_warm_ref = max(b_neutral, b_non_blue * 0.85)
        warm_excess = max(0.0, b_warm_ref - 6.5)
        if warm_excess > 2.0:
            temp_shift = -float(np.clip(warm_excess * 15.0, 0.0, 175.0))
        elif b_neutral < 0.0:
            temp_shift = float(np.clip(-b_neutral * 14.0, 0.0, 48.0))
        temp_bias_scale = 0.15
        cool_split_scale = 0.0
        skin_warm_floor_boost = 1.35
    elif route == "indoor_keynote_pr":
        # Keynote / stage PR: clean neutral-tech look, moderate warm cleanup, quiet busy background
        if scene_type in ("warm_indoor", "mixed_indoor", "led_mixed_stage", "dark_high_contrast"):
            b_warm_ref = b_neutral if (neutral_frac >= 0.20 and b_neutral < 6.0) else max(b_neutral, b_non_blue * 0.90)
            warm_excess = max(0.0, b_warm_ref - 4.0)
            if warm_excess > 1.5 and (warm_frac >= 0.20 or b_non_blue >= 9.0):
                temp_shift = -float(np.clip(warm_excess * 22.0, 0.0, 270.0))
        elif b_neutral > 2.8:
            temp_shift = -float(np.clip((b_neutral - 1.8) * 18.0, 0.0, 140.0))
        temp_bias_scale = 0.65
        cool_split_scale = 0.55
        bg_sat_scale = -0.08
    elif route == "indoor_exhibition_booth":
        # Exhibition booths (white / blue-tech / black-red / green): crisp modern environment
        if scene_type in ("led_mixed_stage", "mixed_indoor"):
            b_warm_ref = b_neutral if (neutral_frac >= 0.20 and b_neutral < 6.0) else max(b_neutral, b_non_blue * 0.92)
            warm_excess = max(0.0, b_warm_ref - 3.5)
            if warm_excess > 1.5:
                temp_shift = -float(np.clip(warm_excess * 25.0, 0.0, 320.0))
                if warm_frac >= 0.36 and temp_shift <= -120.0:
                    warm_bg_desat = float(np.clip((b_non_blue - 9.0) * 0.020, 0.06, 0.20))
        else:
            b_ref = b_strict_neut if has_daylight_neutral_surfaces else b_neutral
            if b_ref > 2.5:
                cap_n = 55.0 if has_daylight_neutral_surfaces else 165.0
                temp_shift = -float(np.clip((b_ref - 1.5) * 19.0, 0.0, cap_n))
        temp_bias_scale = 0.92 if backdrop_mood in ("white_clean", "blue_tech") else 0.55
        cool_split_scale = 0.95 if backdrop_mood in ("white_clean", "blue_tech") else 0.45
    else:
        # Safe Unified Default Fallback (`default_clean_adaptive`)
        if scene_type in ("mixed_indoor", "dark_high_contrast"):
            b_warm_ref = max(b_neutral, b_non_blue * 0.90)
            warm_excess = max(0.0, b_warm_ref - 3.8)
            if warm_excess > 1.5 and (warm_frac >= 0.22 or b_non_blue >= 9.0):
                temp_shift = -float(np.clip(warm_excess * 21.0, 0.0, 230.0))
        else:
            b_ref = b_strict_neut if has_daylight_neutral_surfaces else b_neutral
            if b_ref > 2.5:
                cap_n = 55.0 if has_daylight_neutral_surfaces else 155.0
                temp_shift = -float(np.clip((b_ref - 1.5) * 18.0, 0.0, cap_n))
        temp_bias_scale = 0.20 if has_daylight_neutral_surfaces else 0.65
        cool_split_scale = 0.20 if has_daylight_neutral_surfaces else 0.65

    # Fluorescent / LED / green-booth cast cleanup on neutral surfaces
    if a_neutral < -1.8:
        tint_shift = float(np.clip((-a_neutral - 1.0) * 2.1, 0.0, 11.0))
    elif a_neutral > 6.5 and temp_shift < -120.0:
        tint_shift = -float(np.clip((a_neutral - 5.5) * 1.1, 0.0, 5.0))

    # 2. V5.1 Commercial-Punch Route-Aware Global Exposure, Shadows, Highlights & Tone Shaping
    # Calibrated against real commercial retoucher references (noticeable airy brightness,
    # open clean shadows, punchy commercial micro-contrast & vivid non-skin color separation!).
    inten = float(np.clip(intensity, 0.55, 1.50))

    if route == "outdoor_sunny":
        exposure_ev = float(np.clip((52.5 - p50) / 42.0 + 0.06, -0.06, 0.24))
        if hard_clip_frac >= 0.08 or bright_frac >= 0.45:
            exposure_ev = min(exposure_ev, 0.04)
        shadows = float(np.clip(32.0 + max(0.0, 28.0 - p15_body) * 1.25, 28.0, 50.0))
        if bright_frac >= 0.45:
            highlights = -18.0
            whites = 6.0
        else:
            highlights = -float(np.clip(28.0 + hard_clip_frac * 105.0 + bright_frac * 22.0, 26.0, 46.0))
            whites = float(np.clip(10.0 - hard_clip_frac * 45.0, 2.0, 14.0))
    elif route == "outdoor_overcast":
        # Open midtones + sunlit warm-gold glow + crisp dimensional pop
        target_p50 = 59.5
        exposure_ev = float(np.clip((target_p50 - p50) / 26.0 + 0.14, 0.10, 0.38))
        if hard_clip_frac > 0.05:
            exposure_ev = min(exposure_ev, 0.22)
        shadows = float(np.clip(24.0 + max(0.0, 28.0 - p15_body) * 1.35, 20.0, 44.0))
        highlights = -float(np.clip(22.0 + top_sky_frac * 24.0 + hard_clip_frac * 75.0, 18.0, 36.0))
        whites = float(np.clip(14.0 - hard_clip_frac * 45.0, 4.0, 18.0))
    elif route == "indoor_evening_flash":
        # Crisp flash foreground + visibly open warm evening room
        exposure_ev = float(np.clip((45.0 - p50) / 42.0 + 0.10, 0.08, 0.30))
        shadows = float(np.clip(36.0 + max(0.0, 25.0 - p15_body) * 1.15, 32.0, 52.0))
        highlights = -float(np.clip(18.0 + hard_clip_frac * 100.0, 14.0, 32.0))
        whites = float(np.clip(10.0 - hard_clip_frac * 40.0, 2.0, 14.0))
    elif route == "indoor_keynote_pr":
        # Pop foreground speaker + clean luminous stage screen + deep noise-free dark backdrop
        exposure_ev = float(np.clip((46.0 - p50) / 40.0 + 0.12, 0.14, 0.38))
        if hard_clip_frac > 0.04 or p95 >= 96.5:
            exposure_ev = min(exposure_ev, 0.24)
        shadows = float(np.clip(22.0 + max(0.0, 22.0 - p15_body) * 1.0, 18.0, 34.0))
        highlights = -float(np.clip(16.0 + hard_clip_frac * 105.0 + max(0.0, bright_frac - 0.14) * 28.0, 12.0, 32.0))
        whites = float(np.clip(12.0 - hard_clip_frac * 45.0, 4.0, 16.0))
    elif scene_type == "high_key_white_booth":
        # Airy Apple-store commercial white booth ("白加黑减" with smooth filmic knee at 0.87!)
        # Avoid choking EV to 0.00 on dull gray-white walls — lift cleanly & roll off top highlights smoothly!
        y_p92 = ((max(p92, 10.0) + 16.0) / 116.0) ** 3
        safe_ev = math.log2(0.96 / max(y_p92, 0.05))
        if p95 < 93.5:
            desired_ev = float(np.clip((96.0 - p95) / 20.0 + 0.16, 0.24, 0.52))
        else:
            desired_ev = float(np.clip((79.0 - p50_all) / 46.0 + 0.18, 0.16, 0.42))
        exposure_ev = float(np.clip(min(desired_ev, max(0.14, safe_ev)), 0.12, 0.48))
        shadows = float(np.clip(26.0 + max(0.0, 26.0 - p15_body) * 1.15, 22.0, 42.0))
        highlights = -float(np.clip(12.0 + hard_clip_frac * 85.0 + max(0.0, bright_frac - 0.18) * 30.0, 10.0, 28.0))
        whites = float(np.clip(14.0 - hard_clip_frac * 55.0 - max(0.0, bright_frac - 0.24) * 14.0, 4.0, 18.0))
    elif scene_type in ("led_mixed_stage", "led_cool_stage"):
        if p95 < 88.0:
            exposure_ev = float(np.clip((90.0 - p95) / 30.0 + max(0.0, 52.0 - p50) / 50.0 + 0.10, 0.22, 0.50))
        else:
            exposure_ev = float(np.clip((52.0 - p50) / 26.0 + 0.10, 0.08, 0.42))
            if hard_clip_frac > 0.05 or p95 >= 97.5:
                exposure_ev = min(exposure_ev, 0.24)
        shadows = float(np.clip(28.0 + max(0.0, 28.0 - p15_body) * 1.35, 22.0, 48.0))
        highlights = -float(np.clip(12.0 + hard_clip_frac * 105.0 + max(0.0, bright_frac - 0.16) * 28.0, 10.0, 30.0))
        whites = float(np.clip(14.0 - hard_clip_frac * 55.0, 4.0, 18.0))
    elif scene_type == "dark_high_contrast":
        if p95 < 65.0:
            exposure_ev = float(np.clip((40.0 - p50) / 60.0 + 0.08, 0.18, 0.38))
            shadows = 30.0
            highlights = -4.0
            whites = 12.0
        else:
            exposure_ev = float(np.clip((48.0 - p50) / 34.0 + 0.08, 0.18, 0.44))
            shadows = float(np.clip(32.0 + max(0.0, 24.0 - p15_body) * 1.15, 26.0, 48.0))
            highlights = -float(np.clip(16.0 + hard_clip_frac * 120.0, 12.0, 32.0))
            whites = float(np.clip(10.0 - hard_clip_frac * 45.0, 2.0, 14.0))
    else:
        target_p50 = 58.0
        exposure_ev = float(np.clip((target_p50 - p50) / 26.0 + 0.12, 0.08, 0.44))
        if hard_clip_frac > 0.05:
            exposure_ev = min(exposure_ev, 0.26)
        shadows = float(np.clip(26.0 + max(0.0, 28.0 - p15_body) * 1.30 + dark_frac * 12.0, 20.0, 48.0))
        if p50 >= 50.0 and dark_frac < 0.20:
            shadows = min(shadows, 32.0)
        highlights = -float(np.clip(12.0 + hard_clip_frac * 100.0 + max(0.0, bright_frac - 0.18) * 28.0, 10.0, 30.0))
        whites = float(np.clip(14.0 - hard_clip_frac * 55.0, 4.0, 18.0))

    # Scale global punch cleanly by master `intensity` (1.0 = Commercial Standard, 1.35 = Commercial Strong)
    # Apply upper-highlight headroom ceiling so bright ceilings/foreheads stay silky & zero-clip (QC PASS!)
    y_p92_head = ((max(p92, 10.0) + 16.0) / 116.0) ** 3
    headroom_ev = math.log2(0.86 / max(y_p92_head, 0.05))
    ev_cap_safe = float(np.clip(headroom_ev + 0.14, 0.12, 0.50))
    exposure_ev = float(np.clip(min(exposure_ev * (0.72 + 0.28 * inten), ev_cap_safe), -0.10, 0.48))
    shadows = float(np.clip(shadows * (0.76 + 0.24 * inten), 10.0, 56.0))
    # Strengthen highlight rolloff slightly whenever bright highlights already occupy >15% of frame
    extra_hi_guard = max(0.0, bright_frac - 0.14) * 45.0 + max(0.0, p92 - 86.0) * 1.4
    highlights = float(np.clip(highlights * (0.80 + 0.20 * inten) - extra_hi_guard, -55.0, 0.0))
    whites_ceil = max(0.0, 11.0 - max(0.0, bright_frac - 0.16) * 42.0 - hard_clip_frac * 95.0)
    whites = float(np.clip(whites * (0.68 + 0.22 * inten), 0.0, whites_ceil))

    # Crisp commercial endpoint shaping: keep deep blacks anchored ONLY gently (black_anchor_mask protects signage),
    # so general shadows stay open & airy while midtone S-curve gives unmistakable 3D commercial pop!
    blacks = -float(np.clip(2.0 + (shadows / 55.0) * 3.0, 2.0, 5.5))
    if route == "outdoor_sunny":
        contrast = float(np.clip((8.0 + (shadows / 52.0) * 4.0) * inten, 6.0, 16.0))
    elif route == "indoor_keynote_pr":
        contrast = float(np.clip((11.5 + (shadows / 52.0) * 4.5) * inten, 9.0, 20.0))
    else:
        contrast = float(np.clip((10.5 + (shadows / 52.0) * 4.5) * inten, 8.0, 19.0))

    # Commercial Vibrance & Color Separation (rich vivo blues, lush greens, sunlit stone; skin strictly protected!)
    if route == "outdoor_overcast":
        vibrance = float(np.clip(18.0 * inten, 10.0, 28.0))
        saturation = float(np.clip(2.0 * inten, 0.0, 4.5))
        if temp_shift > 0.0:
            temp_shift = float(np.clip(temp_shift * (0.90 + 0.12 * inten), 0.0, 56.0))
        highlight_warm = float(np.clip(highlight_warm * (0.85 + 0.25 * inten), 0.0, 0.010))
    elif route == "outdoor_sunny":
        vibrance = float(np.clip(15.0 * inten, 8.0, 24.0))
        saturation = float(np.clip(2.0 * inten, 0.0, 5.0))
    elif route == "indoor_warm_venue":
        # Clean up muddy orange while keeping golden elegance & crisp contrast
        temp_shift = float(np.clip(temp_shift * (0.95 + 0.12 * inten), -295.0, 0.0))
        vibrance = float(np.clip(13.0 * inten, 7.0, 21.0))
        saturation = -float(np.clip(max(0.0, b_non_blue - 12.0) * 0.45, 0.0, 6.0))
    elif scene_type in ("warm_indoor", "led_mixed_stage"):
        vibrance = float(np.clip(14.0 * inten, 8.0, 22.0))
        saturation = -float(np.clip(max(0.0, b_non_blue - 11.0) * 0.45, 0.0, 6.0))
    elif scene_type in ("high_key_white_booth", "overcast_outdoor", "clean_neutral"):
        vibrance = float(np.clip(20.0 * inten, 12.0, 30.0))
        saturation = float(np.clip(3.5 * inten, 1.0, 8.0))
    else:
        vibrance = float(np.clip(17.0 * inten, 10.0, 26.0))
        saturation = float(np.clip(2.5 * inten, 0.0, 6.0))

    # Crisp commercial Clarity, Micro-Detail Sharpen & High-ISO Chroma Denoise
    clarity = float(np.clip((14.0 if route == "outdoor_overcast" else 12.5) * inten, 7.0, 22.0))
    sharpen = float(np.clip(17.5 * (0.80 + 0.20 * inten), 12.0, 24.0))
    eff_iso = iso if iso is not None else (1250 if p50 < 35 else 400)
    denoise_floor = 7.5 if route in ("indoor_evening_flash", "indoor_keynote_pr") else 3.5
    denoise = float(np.clip((eff_iso - 550) / 145.0 + (shadows / 45.0) * 4.5, denoise_floor, 20.0))

    # 3. Skin-Tone-Adaptive Independent Photometry (strictly per-face ROI, zero full-res bloat!)
    eff_preset_name = "natural_commercial" if (xmp_path and preset_name == "clean_tech_cool") else preset_name
    bright_scene = (
        route in ("outdoor_sunny", "outdoor_overcast")
        or scene_type in ("high_key_white_booth", "overcast_outdoor", "clean_neutral", "bright_canopy_outdoor")
    )
    eff_temp_est = temp_shift + (
        -75.0 * preset_strength * temp_bias_scale if eff_preset_name == "clean_tech_cool" else 0.0
    )

    # First pass: measure all subjects & compute initial per-subject targets
    max_fill_applied = 0.0
    for subj in subjects:
        x0, y0_b, x1, y1_b = subj["box"]
        bw, bh = max(1, x1 - x0), max(1, y1_b - y0_b)
        yy, xx = np.ogrid[0:bh, 0:bw]
        cy, cx = 0.5 * bh, 0.5 * bw
        ell = (((yy - cy) / max(1.0, 0.38 * bh)) ** 2 + ((xx - cx) / max(1.0, 0.34 * bw)) ** 2) <= 1.0

        roi_u8 = rgb_u8[y0_b:y1_b, x0:x1]
        roi_srgb = roi_u8.astype(np.float32) * (1.0 / 255.0)
        roi_lab = cv2.cvtColor(roi_srgb, cv2.COLOR_RGB2LAB)
        sub_l = roi_lab[..., 0]
        sub_a = roi_lab[..., 1]
        sub_b = roi_lab[..., 2]
        sub_y = linear_luma(srgb_u8_to_linear(roi_u8))
        sub_skin = estimate_skin_mask(roi_srgb)
        m_skin = ell & (sub_skin > 0.22)
        if int(m_skin.sum()) < 25:
            m_skin = ell

        roi_l = sub_l[m_skin]
        roi_a = sub_a[m_skin]
        roi_b = sub_b[m_skin]
        roi_y = sub_y[m_skin]

        if roi_l.size:
            l25, face_l, l75, l90 = [float(v) for v in np.percentile(roi_l, [25, 50, 75, 90])]
            y25, face_y, y75, y90 = [float(v) for v in np.percentile(roi_y, [25, 50, 75, 90])]
            lit_m = (roi_l >= face_l) & (roi_l <= l90)
            y_lit = float(np.median(roi_y[lit_m])) if lit_m.any() else y75
            a_lit = float(np.median(roi_a[lit_m])) if lit_m.any() else float(np.median(roi_a))
            b_lit = float(np.median(roi_b[lit_m])) if lit_m.any() else float(np.median(roi_b))
        else:
            l25, face_l, l75, l90 = 45.0, 50.0, 55.0, 60.0
            y25, face_y, y75, y90 = 0.14, 0.18, 0.23, 0.28
            y_lit, a_lit, b_lit = 0.22, 12.0, 10.0

        face_spread = l90 - l25
        subj["face_l_before"] = round(face_l, 1)
        subj["face_spread"] = round(face_spread, 1)

        if not subj["included"]:
            subj["skin_tone_band"] = "n/a"
            subj["face_l_target"] = round(face_l, 1)
            subj["fill_ev"] = 0.0
            subj["shadow_eq_ev"] = 0.0
            subj["hotspot_tame_ev"] = 0.0
            subj["body_fill_ev"] = 0.0
            continue

        def _pred_l_after_global(y_val: float) -> tuple[float, float]:
            sh_est = (1.0 - np.clip((y_val - 0.032) / 0.268, 0.0, 1.0)) * (shadows / 100.0) * 1.10
            hi_est = np.clip((y_val - 0.42) / 0.46, 0.0, 1.0) * (highlights / 100.0) * 0.90
            ev_g = exposure_ev + float(sh_est) + float(hi_est)
            py = float(np.clip(y_val * (2.0 ** ev_g), 1e-4, 0.96))
            pl = max(0.0, 116.0 * (py ** (1.0 / 3.0)) - 16.0)
            return py, pl

        pred_y, pred_l = _pred_l_after_global(face_y)
        _, pred_l25 = _pred_l_after_global(y25)
        _, pred_l_lit = _pred_l_after_global(y_lit)
        _, pred_l90 = _pred_l_after_global(y90)

        b_lit_wb = b_lit + (eff_temp_est / 1000.0) * 26.0 * 0.50
        skin_band, ita_deg = classify_skin_tone_band(pred_l_lit, b_lit_wb, a_lit, p50)
        sp = SKIN_TONE_PROFILES[skin_band]

        if skin_band == "deep":
            target_face_l = min(max(pred_l + 8.5, 41.0), sp["target_bright"] if bright_scene else sp["target_moody"])
        else:
            base_tgt = sp["target_bright"] if bright_scene else sp["target_moody"]
            target_face_l = float(np.clip(base_tgt + (inten - 1.0) * 5.0, base_tgt - 3.0, base_tgt + 3.0))

        # Route-specific hotspot knee tightening (flash glare / stage spotlights!)
        hotspot_knee = sp["hotspot_knee"]
        if route == "indoor_evening_flash":
            hotspot_knee -= 3.5
        elif route == "indoor_keynote_pr":
            hotspot_knee -= 2.0

        if pred_l >= target_face_l:
            fill_ev = 0.0
        else:
            target_y = ((target_face_l + 16.0) / 116.0) ** 3
            raw_needed = math.log2(max(target_y, 1e-4) / max(pred_y, 1e-4))
            fill_ev = float(np.clip(raw_needed * 0.94, 0.0, sp["max_fill_ev"] * (0.85 + 0.15 * inten)))

        # Uneven-face bounce-card equalization (extra active in harsh sunny outdoor & keynote side-light)
        eq_spread_thresh = 12.5 if route in ("outdoor_sunny", "indoor_keynote_pr") else 15.0
        eq_cap = 0.34 if route == "outdoor_sunny" else 0.28
        if face_spread >= eq_spread_thresh and pred_l25 < (target_face_l - 6.0):
            shadow_eq_ev = float(np.clip((target_face_l - 6.0 - pred_l25) * 0.017, 0.0, eq_cap))
            if skin_band == "deep":
                shadow_eq_ev = min(shadow_eq_ev, 0.18)
        else:
            shadow_eq_ev = 0.0

        # Specular / flash-glare / stage-spotlight hotspot taming
        if pred_l90 > hotspot_knee:
            hot_gain = 0.030 if route == "indoor_evening_flash" else 0.024
            hot_cap = 0.34 if route == "indoor_evening_flash" else 0.26
            hotspot_tame_ev = -float(np.clip((pred_l90 - hotspot_knee) * hot_gain, 0.06, hot_cap))
        else:
            hotspot_tame_ev = 0.0

        subj["skin_tone_band"] = skin_band
        subj["ita_norm_deg"] = round(ita_deg, 1)
        subj["face_l_after_global_est"] = round(pred_l, 1)
        subj["face_l_target"] = round(target_face_l, 1)
        subj["hotspot_knee_l"] = round(hotspot_knee, 1)
        subj["fill_ev"] = round(fill_ev, 3)
        subj["shadow_eq_ev"] = round(shadow_eq_ev, 3)
        subj["hotspot_tame_ev"] = round(hotspot_tame_ev, 3)
        subj["body_fill_ev"] = round(fill_ev * 0.40, 3)
        subj["_pred_y"] = pred_y
        max_fill_applied = max(max_fill_applied, fill_ev)

    # Group-Photo Same-Band Luminance Equalization:
    # Pull dim corner/back-row members cleanly up toward their skin-tone band's group median
    # (NEVER bleaches a deep/tan member to match a fair member!)
    if is_group_photo and group_count >= 3:
        by_band: dict[str, list[dict[str, Any]]] = {}
        for s in included_subjs:
            by_band.setdefault(str(s.get("skin_tone_band", "medium")), []).append(s)
        for band_name, grp in by_band.items():
            if len(grp) < 2 or band_name == "deep":
                continue
            sp = SKIN_TONE_PROFILES.get(band_name, SKIN_TONE_PROFILES["medium"])
            est_post_ls = [float(s["face_l_after_global_est"]) for s in grp]
            grp_anchor_l = float(np.percentile(est_post_ls, 65))
            for s in grp:
                pl = float(s["face_l_after_global_est"])
                cur_target = float(s["face_l_target"])
                if pl < grp_anchor_l - 2.2:
                    eq_target = min(max(cur_target, grp_anchor_l - 0.8), sp["target_bright"] + 1.5)
                    if eq_target > cur_target + 0.3:
                        ty = ((eq_target + 16.0) / 116.0) ** 3
                        py = float(s.get("_pred_y", 0.18))
                        new_fill = float(np.clip(math.log2(max(ty, 1e-4) / max(py, 1e-4)) * 0.92, s["fill_ev"], sp["max_fill_ev"] + 0.08))
                        s["face_l_target"] = round(eq_target, 1)
                        s["fill_ev"] = round(new_fill, 3)
                        s["body_fill_ev"] = round(new_fill * 0.40, 3)
                        s["group_eq_applied"] = True
                        max_fill_applied = max(max_fill_applied, new_fill)
    for s in subjects:
        s.pop("_pred_y", None)

    # Background separation balance (subtle background attenuation on Keynote PR or bright backlit fills)
    if route == "indoor_keynote_pr":
        bg_balance_ev = -float(np.clip(0.08 + max(0.0, max_fill_applied - 0.15) * 0.14, 0.07, 0.13))
    elif max_fill_applied > 0.28 and hard_clip_frac > 0.05:
        bg_balance_ev = -float(np.clip((max_fill_applied - 0.26) * 0.16, 0.0, 0.06))
    else:
        bg_balance_ev = 0.0

    # 4. Conservative 2A Auto-Straighten (Group-Safe Horizontal/Vertical Leveling when is_group_photo=True)
    crop_info = (
        estimate_conservative_straighten(rgb_u8, subjects, is_group_photo=is_group_photo)
        if enable_crop_2a
        else {
            "mode": "2A_group_straighten" if is_group_photo else "2A_conservative_straighten",
            "applied": False,
            "rotate_deg": 0.0,
            "crop_box": [0, 0, w, h],
            "keep_area_pct": 100.0,
            "reason": "disabled",
        }
    )

    return {
        "engine_version": ENGINE_VERSION,
        "exif": {
            "iso": iso,
            "f_number": exif_info.get("f_number"),
            "exposure_time": exif_info.get("exposure_time"),
            "ev_100": round(ev_100, 2) if ev_100 is not None else None,
            "flash_fired": flash_fired,
        },
        "scene_route": scene_route,
        "scene": {
            "type": scene_type,
            "orig_p15_l": round(p15, 1),
            "orig_p50_l": round(p50, 1),
            "orig_p95_l": round(p95, 1),
            "orig_b_mid": round(b_mid, 1),
            "orig_b_neutral": round(b_neutral, 1),
            "orig_a_neutral": round(a_neutral, 1),
            "orig_b_non_blue": round(b_non_blue, 1),
            "orig_a_non_blue": round(a_non_blue, 1),
            "white_surface_frac": round(white_surface_frac, 3),
            "hard_clip_frac": round(hard_clip_frac, 3),
            "warm_frac": round(warm_frac, 3),
            "blue_frac": round(blue_frac, 3),
            "green_booth_frac": round(green_booth_frac, 3),
            "red_booth_frac": round(red_booth_frac, 3),
            "bright_frac": round(bright_frac, 3),
            "top_sky_frac": round(top_sky_frac, 3),
            "perimeter_falloff": round(perimeter_falloff, 1),
        },
        "global": {
            "intensity": round(inten, 2),
            "exposure_ev": round(exposure_ev, 3),
            "temperature_shift": round(temp_shift, 1),
            "tint": round(tint_shift, 1),
            "highlights": round(highlights, 1),
            "shadows": round(shadows, 1),
            "whites": round(whites, 1),
            "blacks": round(blacks, 1),
            "contrast": round(contrast, 1),
            "vibrance": round(vibrance, 1),
            "saturation": round(saturation, 1),
            "clarity": round(clarity, 1),
            "sharpen": round(sharpen, 1),
            "denoise": round(denoise, 1),
            "wb_skin_protect": 0.56,
            "temp_bias_scale": round(temp_bias_scale, 2),
            "cool_split_scale": round(cool_split_scale, 2),
            "highlight_warm": round(highlight_warm, 4),
            "bg_sat_scale": round(bg_sat_scale, 3),
            "skin_warm_floor_boost": round(skin_warm_floor_boost, 2),
            "skin_deyellow_boost": round(skin_deyellow_boost, 2),
            "warm_bg_desat": round(warm_bg_desat, 3),
            "bg_balance_ev": round(bg_balance_ev, 3),
        },
        "subjects": subjects,
        "skin_retouch": {
            "mode": "frequency_separation_v1",
            "enabled": skin_smooth_strength > 1e-3,
            "strength": round(float(np.clip(skin_smooth_strength, 0.0, 1.0)), 2),
            "texture_preserve": round(float(np.clip(skin_texture_preserve, 0.5, 0.9)), 2),
            "beard_conservative": bool(beard_conservative),
        },
        "screen_moire": {
            "mode": "guided_chroma_fft_v1",
            "enabled": bool(enable_screen_moire and screen_moire_strength > 1e-3),
            "strength": round(float(np.clip(screen_moire_strength, 0.0, 1.0)), 2),
        },
        "brand": brand_profile.to_dict() if brand_profile else None,
        "crop": crop_info,
        "preset": {
            "name": eff_preset_name,
            "strength": round(preset_strength, 2),
            "xmp_path": str(xmp_path) if xmp_path else None,
            "xmp_strength": round(float(xmp_strength), 2) if xmp_path else 0.0,
            "xmp_skin_protect": 0.22,
            "lut_path": lut_path,
            "lut_strength": round(lut_strength, 2),
            "lut_skin_protect": 0.35,
        },
    }


def quality_control_check(orig_u8: np.ndarray, out_u8: np.ndarray) -> dict[str, Any]:
    """Layer 5: Lightweight output quality guardrails (highlight blowout, cast sanity, finite check)."""
    if not np.isfinite(out_u8).all():
        return {"passed": False, "warnings": ["non_finite_pixels"]}

    step = max(1, min(orig_u8.shape[:2]) // 320)
    o = orig_u8[::step, ::step].astype(np.float32) / 255.0
    r = out_u8[::step, ::step].astype(np.float32) / 255.0

    o_clip = float(np.mean(np.max(o, axis=2) > 0.985))
    r_clip = float(np.mean(np.max(r, axis=2) > 0.985))
    clip_increase = r_clip - o_clip

    o_lab = cv2.cvtColor(o, cv2.COLOR_RGB2LAB)
    r_lab = cv2.cvtColor(r, cv2.COLOR_RGB2LAB)
    mean_de = float(np.linalg.norm(r_lab - o_lab, axis=2).mean())

    o_med_l = float(np.median(o_lab[..., 0]))
    r_med_l = float(np.median(r_lab[..., 0]))
    warnings: list[str] = []
    if clip_increase > 0.055:
        warnings.append(f"highlight_clip_increase:{clip_increase*100:.1f}%")
    if r_med_l > max(82.0, o_med_l + 10.0):
        warnings.append("output_too_bright")
    if r_med_l < min(16.0, o_med_l - 6.0):
        warnings.append("output_too_dark")
    return {
        "passed": len(warnings) == 0,
        "clip_increase_pct": round(clip_increase * 100.0, 2),
        "out_median_l": round(r_med_l, 1),
        "orig_to_out_de": round(mean_de, 2),
        "warnings": warnings,
    }
