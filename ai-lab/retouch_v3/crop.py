"""Snapflare Engine V3.2 — Conservative Auto-Cropping (Option 2A).

Strict rules confirmed by photographer:
  - Conservative only: auto-straighten small tilts (±0.35° .. ±3.5°) + minimal
    rotation-border trim, NEVER re-composing the shot.
  - Strictly preserves original aspect ratio (e.g., 3:2 stays 3:2).
  - Strict safety check: refuses to crop if any detected subject face or foreground
    headroom would be pushed too close to the frame border.
  - Outputs 100% explainable JSON (`applied`, `rotate_deg`, `crop_box`, `reason`).
"""
from __future__ import annotations

import math
from typing import Any

import cv2
import numpy as np


def _largest_inscribed_same_aspect_rect(w: int, h: int, angle_deg: float) -> tuple[int, int, int, int]:
    """Computes the largest centered rectangle inside a rotated (w x h) image that
    strictly preserves the original aspect ratio w/h and contains zero black border pixels.
    Returns (x0, y0, x1, y1) in rotated image coordinates (same w, h canvas).
    """
    rad = abs(math.radians(angle_deg))
    if rad < 1e-5:
        return (0, 0, w, h)
    cos_a = math.cos(rad)
    sin_a = math.sin(rad)
    aspect = w / float(h)
    # For a rectangle of scale s (width = s*w, height = s*h) centered inside rotated w x h:
    # Constraint 1 (width fits):  s * (w*cos + h*sin) <= w  => s <= 1 / (cos + (1/aspect)*sin)
    # Constraint 2 (height fits): s * (w*sin + h*cos) <= h  => s <= 1 / (aspect*sin + cos)
    s_w = 1.0 / (cos_a + sin_a / aspect)
    s_h = 1.0 / (cos_a + sin_a * aspect)
    s = min(s_w, s_h) * 0.996  # tiny 0.4% safety margin to guarantee zero black border
    nw = max(16, int(math.floor(w * s)))
    nh = max(16, int(math.floor(h * s)))
    x0 = (w - nw) // 2
    y0 = (h - nh) // 2
    return (x0, y0, x0 + nw, y0 + nh)


def _estimate_group_eyeline_tilt(subjects: list[dict[str, Any]], w: int) -> tuple[float | None, float]:
    """Estimates the horizontal eye-line slope (degrees CCW needed to level) for group photos.
    Uses robust pairwise Theil-Sen median slope across front-row included faces (within 0.65..1.55x
    of median face height) spanning at least 28% of image width.
    Returns (tilt_deg_or_None, horizontal_span_ratio).
    """
    included = [s for s in subjects if s.get("included")]
    if len(included) < 3:
        return None, 0.0
    heights = [max(1.0, float(s["box"][3] - s["box"][1])) for s in included]
    med_h = float(np.median(heights))
    pts: list[tuple[float, float]] = []
    for s, fh in zip(included, heights):
        if fh < 0.62 * med_h or fh > 1.55 * med_h:
            continue
        lms = s.get("landmarks")
        if isinstance(lms, dict) and "left_eye" in lms and "right_eye" in lms:
            ex = 0.5 * (float(lms["left_eye"][0]) + float(lms["right_eye"][0]))
            ey = 0.5 * (float(lms["left_eye"][1]) + float(lms["right_eye"][1]))
        else:
            x0, y0, x1, y1 = [float(v) for v in s["box"]]
            ex, ey = 0.5 * (x0 + x1), y0 + 0.36 * (y1 - y0)
        pts.append((ex, ey))
    if len(pts) < 3:
        return None, 0.0
    xs = [p[0] for p in pts]
    span = (max(xs) - min(xs)) / max(float(w), 1.0)
    if span < 0.28:
        return None, span
    slopes: list[float] = []
    min_dx = float(w) * 0.12
    for i in range(len(pts)):
        for j in range(i + 1, len(pts)):
            dx = pts[j][0] - pts[i][0]
            dy = pts[j][1] - pts[i][1]
            if abs(dx) < min_dx:
                continue
            if dx < 0:
                dx, dy = -dx, -dy
            ang = math.degrees(math.atan2(dy, dx))
            if abs(ang) <= 5.0:
                slopes.append(ang)
    if len(slopes) < 2:
        return None, span
    return float(np.median(slopes)), span


def estimate_conservative_straighten(
    rgb_u8: np.ndarray,
    subjects: list[dict[str, Any]],
    min_deg: float = 0.40,
    max_deg: float = 3.50,
    is_group_photo: bool = False,
) -> dict[str, Any]:
    """Detects slight horizon / architectural vertical tilt via OpenCV Line Segment Detector (LSD).
    Only recommends rotation when strong, consistent structural lines agree on a small tilt
    AND the resulting aspect-locked trim does not crowd any detected subject face.
    When `is_group_photo=True`, applies stricter horizontal/vertical leveling (`min_deg=0.25°`,
    backdrop horizontal + eye-line agreement) and doubled side-shoulder safety margins so
    leftmost/rightmost group members are NEVER clipped.
    """
    h, w = rgb_u8.shape[:2]
    eff_min_deg = min(min_deg, 0.25) if is_group_photo else min_deg
    eyeline_deg, eyeline_span = _estimate_group_eyeline_tilt(subjects, w) if is_group_photo else (None, 0.0)
    scale = min(1.0, 960.0 / float(max(h, w)))
    sw, sh = int(round(w * scale)), int(round(h * scale))
    gray = cv2.cvtColor(
        cv2.resize(rgb_u8, (sw, sh), interpolation=cv2.INTER_AREA) if scale < 1.0 else rgb_u8,
        cv2.COLOR_RGB2GRAY,
    )

    lsd = cv2.createLineSegmentDetector(cv2.LSD_REFINE_STD)
    lines = lsd.detect(gray)[0]
    if lines is None or len(lines) == 0:
        return {
            "mode": "2A_conservative_straighten",
            "applied": False,
            "rotate_deg": 0.0,
            "crop_box": [0, 0, w, h],
            "keep_area_pct": 100.0,
            "reason": "no_structural_lines",
        }

    min_len = min(sw, sh) * 0.10
    # Collect tilt angles (degrees of CCW rotation for cv2.getRotationMatrix2D to level the image).
    # In image coords (x right, y down), cv2.getRotationMatrix2D(center, +deg, 1.0) rotates visually CCW.
    # - Horizontal line sloping down-right (dx>0, dy>0 -> ang=+2°): needs CCW (+2°) to become level -> +ang.
    # - Vertical line sloping down-right (dx>0, dy>0 -> ang=+88°): bottom is right of top, i.e. tilted CCW -> needs CW (-2°) -> (ang - 90) = -2°?
    #   WAIT: Check numerically! Point (0, 0) -> (dx=sin(2°), dy=cos(2°)) = (+0.035, +0.999).
    #   Under cv2 CCW rotation by +2°: x' = x*cos(2°) + y*sin(2°) = +0.070 (MORE tilted!).
    #   Under cv2 CW  rotation by -2°: x' = x*cos(-2°) + y*sin(-2°) = +0.035 - 0.035 = 0.000 (VERTICAL!).
    #   Therefore:
    #   - Horizontal (|ang| <= 5°): ang = atan2(dy, dx). Point (cos a, sin a).
    #     Under cv2 getRotationMatrix2D(+theta): x' = x cos t + y sin t, y' = -x sin t + y cos t.
    #     So y' = -cos(a)*sin(t) + sin(a)*cos(t) = sin(a - t) = 0  ==>  t = +a!
    #   - Vertical (ang near ±90°): Point (cos a, sin a). Want x' = 0:
    #     x' = cos(a)*cos(t) + sin(a)*sin(t) = cos(a - t) = 0  ==>  a - t = ±90°
    #     If a > 0 (e.g. +88°): t = a - 90° = -2° (CW)!
    #     If a < 0 (e.g. -88°): t = a + 90° = +2° (CCW)!
    # ALSO: exclude steep perspective edges near far left/right margins for vertical lines
    # (keep verticals in central 60% of width, OR check left-vs-right tilt symmetry so wide-angle
    # perspective convergence is NEVER mistaken for camera roll!).
    h_tilts: list[tuple[float, float]] = []
    v_tilts: list[tuple[float, float, float]] = []  # (tilt_deg, weight, mid_x_norm)
    for seg in lines.reshape(-1, 4):
        x1, y1, x2, y2 = [float(v) for v in seg]
        dx, dy = x2 - x1, y2 - y1
        length = math.hypot(dx, dy)
        if length < min_len:
            continue
        ang = math.degrees(math.atan2(dy, dx))
        if ang < -90.0:
            ang += 180.0
        elif ang >= 90.0:
            ang -= 180.0

        w_len = length ** 1.6
        if abs(ang) <= 5.0:
            h_tilts.append((ang, w_len))
        elif abs(abs(ang) - 90.0) <= 5.0:
            t_deg = (ang - 90.0) if ang > 0 else (ang + 90.0)
            mid_x_norm = 0.5 * (x1 + x2) / float(sw)
            v_tilts.append((t_deg, w_len, mid_x_norm))

    # Reject wide-angle vertical keystone convergence (left leans opposite to right!)
    clean_v: list[tuple[float, float]] = []
    if v_tilts:
        left_v = [t for t, _, mx in v_tilts if mx < 0.38]
        right_v = [t for t, _, mx in v_tilts if mx > 0.62]
        if left_v and right_v and (np.median(left_v) * np.median(right_v) < 0) and abs(np.median(left_v) - np.median(right_v)) > 1.2:
            clean_v.extend((t, w_l) for t, w_l, mx in v_tilts if 0.35 <= mx <= 0.65)
        else:
            clean_v.extend((t, w_l) for t, w_l, _ in v_tilts)

    def consensus(items: list[tuple[float, float]]) -> tuple[float, int, float, float] | None:
        if len(items) < 4:
            return None
        angs = np.array([t[0] for t in items], dtype=np.float32)
        wts = np.array([t[1] for t in items], dtype=np.float32)
        bins = np.arange(-5.25, 5.50, 0.25)
        hist, edges = np.histogram(angs, bins=bins, weights=wts)
        peak = int(np.argmax(hist))
        center = 0.5 * (edges[peak] + edges[peak + 1])
        inl = np.abs(angs - center) <= 0.75
        cnt = int(inl.sum())
        w_ratio = float(wts[inl].sum() / max(wts.sum(), 1e-6))
        if cnt < 4 or w_ratio < 0.58:
            return None
        deg = float(np.sum(angs[inl] * wts[inl]) / wts[inl].sum())
        std = float(np.std(angs[inl]))
        if std > 0.45:
            return None
        return deg, cnt, w_ratio, std

    v_res = consensus(clean_v)
    h_res = consensus(h_tilts)

    # Gravity-first perspective guard:
    # Oblique views of buildings/stages/roads make horizontal lines slant 1.5°–5° even when camera is level!
    # Vertical architectural lines follow gravity. If H and V disagree, trust V (or refuse to rotate).
    # In Group Photos (where people often block architectural verticals), also allow strong horizontal
    # backdrop/stage lines corroborated by the group's horizontal eye-line slope!
    level_source = "level_horizon_or_verticals"
    if v_res is not None and h_res is not None:
        agree_tol = 1.05 if is_group_photo else 0.85
        if abs(v_res[0] - h_res[0]) <= agree_tol:
            # Both verticals and horizontals agree -> highest confidence true camera roll!
            total_w = v_res[1] + h_res[1]
            est_deg = (v_res[0] * v_res[1] + h_res[0] * h_res[1]) / total_w
            inlier_count = total_w
            inlier_weight_ratio = 0.5 * (v_res[2] + h_res[2])
            level_source = "group_vh_consensus" if is_group_photo else "level_horizon_or_verticals"
        else:
            # Oblique perspective: trust gravity verticals only if strong & tight, else do not touch
            if v_res[1] >= (4 if is_group_photo else 5) and v_res[3] <= (0.40 if is_group_photo else 0.35):
                est_deg, inlier_count, inlier_weight_ratio, _ = v_res
                level_source = "group_vertical_gravity" if is_group_photo else "level_horizon_or_verticals"
            else:
                return {
                    "mode": "2A_group_straighten" if is_group_photo else "2A_conservative_straighten",
                    "applied": False,
                    "rotate_deg": 0.0,
                    "crop_box": [0, 0, w, h],
                    "keep_area_pct": 100.0,
                    "reason": f"oblique_perspective(V={v_res[0]:+.2f},H={h_res[0]:+.2f})",
                }
    elif v_res is not None and v_res[1] >= (4 if is_group_photo else 5) and v_res[3] <= (0.40 if is_group_photo else 0.35):
        est_deg, inlier_count, inlier_weight_ratio, _ = v_res
        level_source = "group_vertical_gravity" if is_group_photo else "level_horizon_or_verticals"
    elif (
        is_group_photo
        and h_res is not None
        and abs(h_res[0]) <= 1.25
        and h_res[1] >= 5
        and h_res[2] >= 0.68
        and eyeline_deg is not None
        and (h_res[0] * eyeline_deg > 0.0)
        and abs(h_res[0] - eyeline_deg) <= 0.65
    ):
        est_deg, inlier_count, inlier_weight_ratio, _ = h_res
        level_source = "group_backdrop_horizon"
    elif h_res is not None and abs(h_res[0]) <= 1.5 and h_res[1] >= 6 and h_res[2] >= 0.72:
        # Pure horizon with no verticals: only allow subtle <=1.5° high-consensus leveling
        est_deg, inlier_count, inlier_weight_ratio, _ = h_res
    else:
        return {
            "mode": "2A_group_straighten" if is_group_photo else "2A_conservative_straighten",
            "applied": False,
            "rotate_deg": 0.0,
            "crop_box": [0, 0, w, h],
            "keep_area_pct": 100.0,
            "reason": "no_confident_gravity_consensus",
        }

    if abs(est_deg) < eff_min_deg:
        return {
            "mode": "2A_group_straighten" if is_group_photo else "2A_conservative_straighten",
            "applied": False,
            "rotate_deg": round(est_deg, 2),
            "crop_box": [0, 0, w, h],
            "keep_area_pct": 100.0,
            "reason": "already_level",
        }

    if abs(est_deg) > max_deg:
        return {
            "mode": "2A_group_straighten" if is_group_photo else "2A_conservative_straighten",
            "applied": False,
            "rotate_deg": round(est_deg, 2),
            "crop_box": [0, 0, w, h],
            "keep_area_pct": 100.0,
            "reason": "tilt_exceeds_conservative_limit",
        }

    # Compute exact aspect-locked inscribed crop box
    x0, y0, x1, y1 = _largest_inscribed_same_aspect_rect(w, h, est_deg)
    keep_area_pct = round(100.0 * ((x1 - x0) * (y1 - y0)) / float(w * h), 1)

    # Safety check: verify no included subject face (plus headroom & group side-shoulders!) gets clipped
    M = cv2.getRotationMatrix2D((w * 0.5, h * 0.5), est_deg, 1.0)
    head_pad = 0.45 if is_group_photo else 0.35
    side_pad = 0.50 if is_group_photo else 0.0
    border_margin = max(10, int(round(w * 0.008))) if is_group_photo else 4
    for s in subjects:
        if not s.get("included"):
            continue
        bx0, by0, bx1, by1 = s["box"]
        bw_s = max(1.0, float(bx1 - bx0))
        fh = max(1.0, float(by1 - by0))
        px0 = max(0.0, bx0 - side_pad * bw_s)
        px1 = min(float(w), bx1 + side_pad * bw_s)
        py0 = max(0.0, by0 - head_pad * fh)
        safe_pts = np.array(
            [
                [px0, py0, 1.0],
                [px1, py0, 1.0],
                [px0, by1, 1.0],
                [px1, by1, 1.0],
            ],
            dtype=np.float32,
        )
        rot_pts = safe_pts @ M.T
        if (
            rot_pts[:, 0].min() < x0 + border_margin
            or rot_pts[:, 0].max() > x1 - border_margin
            or rot_pts[:, 1].min() < y0 + border_margin
            or rot_pts[:, 1].max() > y1 - border_margin
        ):
            return {
                "mode": "2A_group_straighten" if is_group_photo else "2A_conservative_straighten",
                "applied": False,
                "rotate_deg": round(est_deg, 2),
                "crop_box": [0, 0, w, h],
                "keep_area_pct": 100.0,
                "reason": (
                    f"protected_group_edge(subject#{s.get('id')})"
                    if is_group_photo
                    else f"protected_subject_headroom(subject#{s.get('id')})"
                ),
            }

    return {
        "mode": "2A_group_straighten" if is_group_photo else "2A_conservative_straighten",
        "applied": True,
        "rotate_deg": round(est_deg, 2),
        "crop_box": [int(x0), int(y0), int(x1), int(y1)],
        "keep_area_pct": keep_area_pct,
        "inliers": inlier_count,
        "consensus": round(inlier_weight_ratio, 2),
        "eyeline_deg": round(eyeline_deg, 2) if eyeline_deg is not None else None,
        "reason": level_source,
    }


def apply_conservative_crop(rgb_u8: np.ndarray, crop_params: dict[str, Any]) -> np.ndarray:
    """Applies conservative straighten + aspect-locked trim if `applied` is True."""
    if not crop_params.get("applied"):
        return rgb_u8
    h, w = rgb_u8.shape[:2]
    angle = float(crop_params.get("rotate_deg", 0.0))
    x0, y0, x1, y1 = [int(v) for v in crop_params["crop_box"]]
    M = cv2.getRotationMatrix2D((w * 0.5, h * 0.5), angle, 1.0)
    rotated = cv2.warpAffine(rgb_u8, M, (w, h), flags=cv2.INTER_CUBIC, borderMode=cv2.BORDER_REPLICATE)
    cropped = rotated[max(0, y0) : min(h, y1), max(0, x0) : min(w, x1)]
    return cropped
