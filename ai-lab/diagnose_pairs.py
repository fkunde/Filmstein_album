"""Experiment 05: Read-only EXIF scene inventory, stratified random sampling,
and linear/perceptual optical diagnosis of Original vs Manual JPEG pairs.

Usage (from repo root):
  ai-lab/private/bench/bin/python ai-lab/diagnose_pairs.py \
      --dataset /Users/yuki/Desktop/PhotoRetouchTest \
      --out ai-lab/private/experiment05 \
      --count 14 --seed 20261215
"""
from __future__ import annotations

import argparse
import datetime as dt
import html
import io
import json
import math
import random
from pathlib import Path
from typing import Any

import cv2
import numpy as np
from PIL import ExifTags, Image, ImageCms, ImageDraw, ImageFont, ImageOps


SRGB_PROFILE = ImageCms.createProfile("sRGB")
EXCLUDED_PREVIOUSLY_TUNED = {"CRX_7449.JPG", "CRX_7460.JPG", "CRX_7384.JPG"}


def srgb_to_linear(rgb01: np.ndarray) -> np.ndarray:
    return np.where(rgb01 <= 0.04045, rgb01 / 12.92, ((rgb01 + 0.055) / 1.055) ** 2.4)


def linear_luminance(lin_rgb: np.ndarray) -> np.ndarray:
    return 0.2126 * lin_rgb[..., 0] + 0.7152 * lin_rgb[..., 1] + 0.0722 * lin_rgb[..., 2]


def load_srgb_image(path: Path, max_edge: int) -> np.ndarray:
    with Image.open(path) as im:
        im.draft("RGB", (max_edge, max_edge))
        im = ImageOps.exif_transpose(im)
        im.thumbnail((max_edge, max_edge), Image.Resampling.LANCZOS)
        icc = im.info.get("icc_profile")
        if icc:
            try:
                im = ImageCms.profileToProfile(
                    im, io.BytesIO(icc), SRGB_PROFILE, outputMode="RGB"
                )
            except Exception:
                im = im.convert("RGB")
        else:
            im = im.convert("RGB")
        return np.asarray(im, dtype=np.uint8)


def read_exif_summary(path: Path) -> dict[str, Any]:
    with Image.open(path) as im:
        w, h = im.size
        ex = im.getexif()
        sub = ex.get_ifd(ExifTags.IFD.Exif) if ex else {}
        dt_str = str(sub.get(36867) or ex.get(306) or "")
        ts = None
        if dt_str:
            try:
                ts = dt.datetime.strptime(dt_str[:19], "%Y:%m:%d %H:%M:%S").timestamp()
            except ValueError:
                ts = None

        def to_float(v: Any) -> float | None:
            try:
                return round(float(v), 4)
            except Exception:
                return None

        return {
            "width": w,
            "height": h,
            "datetime": dt_str,
            "timestamp": ts,
            "iso": int(sub.get(34855)) if sub.get(34855) is not None else None,
            "focal_mm": to_float(sub.get(37386)),
            "f_number": to_float(sub.get(33437)),
            "shutter_s": to_float(sub.get(33434)),
            "wb_mode": int(sub.get(41987)) if sub.get(41987) is not None else None,
            "has_icc": bool(im.info.get("icc_profile")),
        }


def quick_lighting_signature(path: Path) -> dict[str, float]:
    rgb = load_srgb_image(path, 256)
    lab = cv2.cvtColor(rgb.astype(np.float32) / 255.0, cv2.COLOR_RGB2LAB)
    l_ch, a_ch, b_ch = lab[..., 0], lab[..., 1], lab[..., 2]
    mid = (l_ch > 15) & (l_ch < 90)
    b_mid = float(np.median(b_ch[mid])) if mid.any() else float(np.median(b_ch))
    a_mid = float(np.median(a_ch[mid])) if mid.any() else float(np.median(a_ch))
    return {
        "median_l": round(float(np.median(l_ch)), 2),
        "p95_l": round(float(np.percentile(l_ch, 95)), 2),
        "p10_l": round(float(np.percentile(l_ch, 10)), 2),
        "median_a": round(a_mid, 2),
        "median_b": round(b_mid, 2),
        "blue_frac": round(float(np.mean(b_ch < -10)), 3),
        "warm_frac": round(float(np.mean(b_ch > 15)), 3),
    }


def classify_lighting_bucket(sig: dict[str, float]) -> str:
    if sig["blue_frac"] >= 0.14:
        return "LED/冷蓝光场景"
    if sig["warm_frac"] >= 0.48 and sig["median_b"] >= 14:
        return "强暖光室内"
    if sig["median_l"] < 34:
        return "偏暗/高反差室内"
    if sig["median_b"] >= 7:
        return "中性偏暖混合光"
    return "中性/窗光场景"


def align_orig_to_ret(
    orig: np.ndarray, ret: np.ndarray
) -> tuple[np.ndarray, np.ndarray, dict[str, Any]] | None:
    g1 = cv2.cvtColor(orig, cv2.COLOR_RGB2GRAY)
    g2 = cv2.cvtColor(ret, cv2.COLOR_RGB2GRAY)

    # Prefer SIFT (invariant to scale/rotation/exposure changes); fall back to ORB.
    try:
        detector = cv2.SIFT_create(nfeatures=2500)
        norm = cv2.NORM_L2
        ratio = 0.72
    except Exception:
        detector = cv2.ORB_create(nfeatures=3000)
        norm = cv2.NORM_HAMMING
        ratio = 0.74

    k1, d1 = detector.detectAndCompute(g1, None)
    k2, d2 = detector.detectAndCompute(g2, None)
    if d1 is None or d2 is None or len(k1) < 12 or len(k2) < 12:
        return None

    matches = cv2.BFMatcher(norm).knnMatch(d1, d2, k=2)
    good = [m for pair in matches if len(pair) == 2 for m, n in [pair] if m.distance < ratio * n.distance]
    if len(good) < 12:
        return None

    pts1 = np.float32([k1[m.queryIdx].pt for m in good])
    pts2 = np.float32([k2[m.trainIdx].pt for m in good])

    h, w = ret.shape[:2]
    best = None

    # Model 1: 4-DOF similarity (crop + scale + rotation)
    m_aff, inl_aff = cv2.estimateAffinePartial2D(
        pts1, pts2, method=cv2.RANSAC, ransacReprojThreshold=3.0
    )
    if m_aff is not None and inl_aff is not None and int(inl_aff.sum()) >= 12:
        mask_inl = inl_aff.ravel().astype(bool)
        proj = (pts1[mask_inl] @ m_aff[:, :2].T) + m_aff[:, 2]
        rmse = float(np.sqrt(np.mean(np.sum((proj - pts2[mask_inl]) ** 2, axis=1))))
        warped = cv2.warpAffine(orig, m_aff, (w, h), flags=cv2.INTER_LINEAR)
        valid = cv2.warpAffine(
            np.ones(orig.shape[:2], np.uint8) * 255, m_aff, (w, h), flags=cv2.INTER_NEAREST
        ) > 250
        scale = float(math.hypot(m_aff[0, 0], m_aff[0, 1]))
        best = (
            warped,
            valid,
            {
                "model": "affine_similarity",
                "inliers": int(mask_inl.sum()),
                "inlier_ratio": round(float(mask_inl.mean()), 3),
                "rmse_px": round(rmse, 2),
                "scale": round(scale, 3),
            },
        )

    # Model 2: 8-DOF homography (captures Lightroom upright/perspective corrections)
    m_hom, inl_hom = cv2.findHomography(pts1, pts2, cv2.RANSAC, 3.0)
    if m_hom is not None and inl_hom is not None and int(inl_hom.sum()) >= 16:
        mask_inl = inl_hom.ravel().astype(bool)
        p1_h = np.hstack([pts1[mask_inl], np.ones((int(mask_inl.sum()), 1), dtype=np.float32)])
        proj_h = (p1_h @ m_hom.T)
        proj = proj_h[:, :2] / np.maximum(proj_h[:, 2:3], 1e-6)
        rmse = float(np.sqrt(np.mean(np.sum((proj - pts2[mask_inl]) ** 2, axis=1))))
        # Prefer homography only when it genuinely improves accuracy meaningfully.
        if best is None or (rmse < best[2]["rmse_px"] * 0.85 and int(mask_inl.sum()) >= best[2]["inliers"]):
            warped = cv2.warpPerspective(orig, m_hom, (w, h), flags=cv2.INTER_LINEAR)
            valid = cv2.warpPerspective(
                np.ones(orig.shape[:2], np.uint8) * 255, m_hom, (w, h), flags=cv2.INTER_NEAREST
            ) > 250
            best = (
                warped,
                valid,
                {
                    "model": "homography_perspective",
                    "inliers": int(mask_inl.sum()),
                    "inlier_ratio": round(float(mask_inl.mean()), 3),
                    "rmse_px": round(rmse, 2),
                    "scale": best[2]["scale"] if best else 1.0,
                },
            )

    if best is None:
        return None

    warped, valid, info = best
    # Erode 8px inward to avoid interpolation edge artifacts.
    valid_eroded = cv2.erode(valid.astype(np.uint8), np.ones((17, 17), np.uint8)) > 0
    overlap = float(valid_eroded.mean())
    info["valid_overlap"] = round(overlap, 3)
    if overlap < 0.45:
        return None
    return warped, valid_eroded, info


def detect_subject_faces(
    rgb: np.ndarray, yunet_path: Path, valid_mask: np.ndarray
) -> list[dict[str, Any]]:
    h, w = rgb.shape[:2]
    detector = cv2.FaceDetectorYN.create(str(yunet_path), "", (w, h), 0.65, 0.3, 50)
    _, raw_faces = detector.detect(cv2.cvtColor(rgb, cv2.COLOR_RGB2BGR))
    if raw_faces is None or len(raw_faces) == 0:
        return []

    gray = cv2.cvtColor(rgb, cv2.COLOR_RGB2GRAY)
    # Reference frame sharpness (75th percentile of local Laplacian energy on 64x64 grid).
    lap_full = cv2.Laplacian(gray, cv2.CV_32F)
    patch_vars = []
    step = max(32, min(h, w) // 16)
    for yy in range(0, h - step + 1, step):
        for xx in range(0, w - step + 1, step):
            patch_vars.append(float(lap_full[yy : yy + step, xx : xx + step].var()))
    ref_sharpness = float(np.percentile(patch_vars, 80)) if patch_vars else 100.0

    faces: list[dict[str, Any]] = []
    for row in raw_faces:
        x, y, fw, fh = [float(v) for v in row[:4]]
        score = float(row[14])
        # Landmarks: right_eye(4,5), left_eye(6,7), nose(8,9), right_mouth(10,11), left_mouth(12,13)
        rx, ry, lx, ly = float(row[4]), float(row[5]), float(row[6]), float(row[7])
        nx, ny = float(row[8]), float(row[9])

        x0, y0 = max(0, int(round(x))), max(0, int(round(y)))
        x1, y1 = min(w, int(round(x + fw))), min(h, int(round(y + fh)))
        if x1 - x0 < 8 or y1 - y0 < 8:
            continue

        # Must sit inside valid aligned region.
        if float(valid_mask[y0:y1, x0:x1].mean()) < 0.7:
            continue

        size_ratio = fh / float(h)
        eye_dist = math.hypot(lx - rx, ly - ry)
        mid_eye_x = 0.5 * (lx + rx)
        # Yaw proxy: 0 = dead frontal, >0.45 = strong side profile
        yaw_proxy = abs(nx - mid_eye_x) / max(eye_dist, 1.0)
        # Also check eye span relative to face width (profiles compress eye spacing)
        eye_width_ratio = eye_dist / max(fw, 1.0)

        face_roi = gray[y0:y1, x0:x1]
        face_lap_var = float(cv2.Laplacian(face_roi, cv2.CV_32F).var())
        sharp_ratio = face_lap_var / max(ref_sharpness, 1.0)

        reasons: list[str] = []
        if score < 0.75:
            reasons.append("低置信")
        if size_ratio < 0.048:
            reasons.append("过小/远景")
        if yaw_proxy > 0.42 or eye_width_ratio < 0.24:
            reasons.append("侧脸")
        if face_lap_var < 35.0 and sharp_ratio < 0.12:
            reasons.append("虚化/失焦")

        faces.append(
            {
                "box": [x0, y0, x1, y1],
                "score": round(score, 3),
                "size_ratio": round(size_ratio, 4),
                "yaw_proxy": round(yaw_proxy, 3),
                "eye_width_ratio": round(eye_width_ratio, 3),
                "lap_var": round(face_lap_var, 1),
                "sharp_ratio": round(sharp_ratio, 3),
                "included": len(reasons) == 0,
                "ignore_reasons": reasons,
            }
        )

    # Sort largest first.
    faces.sort(key=lambda f: (f["included"], f["size_ratio"]), reverse=True)
    return faces


def analyze_optical_delta(
    orig_aligned: np.ndarray,
    ret: np.ndarray,
    valid: np.ndarray,
    faces: list[dict[str, Any]],
) -> dict[str, Any]:
    o_srgb = orig_aligned.astype(np.float32) / 255.0
    r_srgb = ret.astype(np.float32) / 255.0
    o_lin = srgb_to_linear(o_srgb)
    r_lin = srgb_to_linear(r_srgb)
    o_y = linear_luminance(o_lin)
    r_y = linear_luminance(r_lin)

    o_lab = cv2.cvtColor(o_srgb, cv2.COLOR_RGB2LAB)
    r_lab = cv2.cvtColor(r_srgb, cv2.COLOR_RGB2LAB)
    o_l, o_a, o_b = o_lab[..., 0], o_lab[..., 1], o_lab[..., 2]
    r_l, r_a, r_b = r_lab[..., 0], r_lab[..., 1], r_lab[..., 2]

    eps = 1e-4

    def ev_shift(mask: np.ndarray) -> float | None:
        m = mask & (o_y > 0.008) & (r_y > 0.008) & (o_y < 0.92) & (r_y < 0.92)
        if int(m.sum()) < 80:
            return None
        return round(float(np.median(np.log2((r_y[m] + eps) / (o_y[m] + eps)))), 3)

    # Global exposure & tonal zones
    global_ev = ev_shift(valid & (o_l >= 25) & (o_l <= 75))
    shadow_ev = ev_shift(valid & (o_l >= 10) & (o_l < 30))
    mid_ev = ev_shift(valid & (o_l >= 35) & (o_l <= 65))
    highlight_ev = ev_shift(valid & (o_l > 75) & (o_l <= 92))

    # 10-point tone curve (L*_orig -> median L*_ret in bins)
    tone_bins = [10, 20, 30, 40, 50, 60, 70, 80, 90]
    tone_curve = []
    for center in tone_bins:
        m = valid & (o_l >= center - 5) & (o_l < center + 5)
        if int(m.sum()) >= 50:
            o_med = float(np.median(o_l[m]))
            r_med = float(np.median(r_l[m]))
            tone_curve.append(
                {"bin": center, "orig_l": round(o_med, 2), "ret_l": round(r_med, 2), "delta_l": round(r_med - o_med, 2)}
            )

    # White balance in Linear RGB (channel gains normalized to G)
    wb_mask = valid & (o_l >= 20) & (o_l <= 85) & (r_l >= 20) & (r_l <= 85)
    if int(wb_mask.sum()) >= 100:
        gain_r = float(np.median((r_lin[..., 0][wb_mask] + eps) / (o_lin[..., 0][wb_mask] + eps)))
        gain_g = float(np.median((r_lin[..., 1][wb_mask] + eps) / (o_lin[..., 1][wb_mask] + eps)))
        gain_b = float(np.median((r_lin[..., 2][wb_mask] + eps) / (o_lin[..., 2][wb_mask] + eps)))
        rg_ratio = gain_r / max(gain_g, eps)
        bg_ratio = gain_b / max(gain_g, eps)
        # Negative temp_index = cooler (more blue, less red); positive = warmer
        temp_index = round(float(math.log2(rg_ratio / max(bg_ratio, eps)) * 100.0), 1)
        # Positive tint_index = more magenta (G reduced vs R&B); negative = greener
        tint_index = round(float(-math.log2(gain_g / max(math.sqrt(gain_r * gain_b), eps)) * 100.0), 1)
        delta_a = round(float(np.median(r_a[wb_mask] - o_a[wb_mask])), 2)
        delta_b = round(float(np.median(r_b[wb_mask] - o_b[wb_mask])), 2)
    else:
        rg_ratio = bg_ratio = 1.0
        temp_index = tint_index = delta_a = delta_b = 0.0

    # Saturation / Vibrance (Chroma C* ratio)
    o_c = np.hypot(o_a, o_b)
    r_c = np.hypot(r_a, r_b)
    muted_mask = valid & (o_l >= 20) & (o_l <= 85) & (o_c >= 6) & (o_c < 22)
    vivid_mask = valid & (o_l >= 20) & (o_l <= 85) & (o_c >= 25)
    muted_sat_pct = (
        round(float((np.median(r_c[muted_mask] / np.maximum(o_c[muted_mask], 1.0)) - 1.0) * 100.0), 1)
        if int(muted_mask.sum()) >= 80
        else None
    )
    vivid_sat_pct = (
        round(float((np.median(r_c[vivid_mask] / np.maximum(o_c[vivid_mask], 1.0)) - 1.0) * 100.0), 1)
        if int(vivid_mask.sum()) >= 80
        else None
    )

    # Global blur-smoothed LAB dE (for continuity with prior reports)
    o_blur = cv2.cvtColor(cv2.GaussianBlur(o_srgb, (0, 0), 3), cv2.COLOR_RGB2LAB)
    r_blur = cv2.cvtColor(cv2.GaussianBlur(r_srgb, (0, 0), 3), cv2.COLOR_RGB2LAB)
    mean_de = round(float(np.linalg.norm((o_blur - r_blur)[valid], axis=1).mean()), 2)

    # Subject face vs background photometry
    h, w = orig_aligned.shape[:2]
    all_faces_mask = np.zeros((h, w), dtype=bool)
    subject_faces_stats = []
    for f in faces:
        x0, y0, x1, y1 = f["box"]
        # Expand slightly to mask out upper torso from background comparison.
        bw, bh = x1 - x0, y1 - y0
        all_faces_mask[
            max(0, y0 - bh // 3) : min(h, y1 + bh * 3),
            max(0, x0 - bw) : min(w, x1 + bw),
        ] = True
        if not f["included"]:
            continue
        # Inner ellipse of face box avoids background corners & hair edges.
        yy, xx = np.ogrid[y0:y1, x0:x1]
        cy, cx = 0.5 * (y0 + y1), 0.5 * (x0 + x1)
        ry, rx = max(1.0, 0.38 * bh), max(1.0, 0.34 * bw)
        ell = (((yy - cy) / ry) ** 2 + ((xx - cx) / rx) ** 2) <= 1.0
        sub_valid = valid[y0:y1, x0:x1] & ell
        if int(sub_valid.sum()) < 40:
            continue

        o_fl = float(np.median(o_l[y0:y1, x0:x1][sub_valid]))
        r_fl = float(np.median(r_l[y0:y1, x0:x1][sub_valid]))
        o_fy = o_y[y0:y1, x0:x1][sub_valid]
        r_fy = r_y[y0:y1, x0:x1][sub_valid]
        face_ev = float(np.median(np.log2((r_fy + eps) / (o_fy + eps))))
        skin_da = float(np.median(r_a[y0:y1, x0:x1][sub_valid] - o_a[y0:y1, x0:x1][sub_valid]))
        skin_db = float(np.median(r_b[y0:y1, x0:x1][sub_valid] - o_b[y0:y1, x0:x1][sub_valid]))
        subject_faces_stats.append(
            {
                "box": f["box"],
                "size_ratio": f["size_ratio"],
                "orig_l": round(o_fl, 1),
                "ret_l": round(r_fl, 1),
                "delta_l": round(r_fl - o_fl, 1),
                "face_ev": round(face_ev, 3),
                "skin_da": round(skin_da, 2),
                "skin_db": round(skin_db, 2),
            }
        )

    bg_mask = valid & (~all_faces_mask) & (o_l >= 20) & (o_l <= 80)
    bg_ev = ev_shift(bg_mask)
    face_vs_bg_ev = None
    if subject_faces_stats and bg_ev is not None:
        mean_face_ev = float(np.mean([s["face_ev"] for s in subject_faces_stats]))
        face_vs_bg_ev = round(mean_face_ev - bg_ev, 3)

    return {
        "global_ev": global_ev,
        "shadow_ev": shadow_ev,
        "mid_ev": mid_ev,
        "highlight_ev": highlight_ev,
        "bg_ev": bg_ev,
        "face_vs_bg_ev": face_vs_bg_ev,
        "rg_gain": round(rg_ratio, 3),
        "bg_gain": round(bg_ratio, 3),
        "temp_index": temp_index,
        "tint_index": tint_index,
        "delta_a": delta_a,
        "delta_b": delta_b,
        "muted_sat_pct": muted_sat_pct,
        "vivid_sat_pct": vivid_sat_pct,
        "mean_de": mean_de,
        "tone_curve": tone_curve,
        "subject_faces": subject_faces_stats,
    }


def draw_face_overlay(rgb: np.ndarray, faces: list[dict[str, Any]]) -> Image.Image:
    im = Image.fromarray(rgb)
    draw = ImageDraw.Draw(im)
    try:
        font = ImageFont.truetype("/System/Library/Fonts/Helvetica.ttc", 18)
    except Exception:
        font = ImageFont.load_default()
    for idx, f in enumerate(faces, start=1):
        x0, y0, x1, y1 = f["box"]
        if f["included"]:
            color = "#2effbc"
            label = f"#{idx} 主体 {f['size_ratio']*100:.1f}%"
            draw.rectangle([x0, y0, x1, y1], outline=color, width=4)
        else:
            color = "#ff9f43"
            label = "忽略:" + "/".join(f["ignore_reasons"])
            draw.rectangle([x0, y0, x1, y1], outline=color, width=2)
        ty = max(4, y0 - 24)
        draw.rectangle([x0, ty, x0 + 180, ty + 22], fill="#111318")
        draw.text((x0 + 4, ty + 2), label, fill=color, font=font)
    return im


def tone_curve_svg(curve: list[dict[str, Any]]) -> str:
    w, h = 210, 140
    pad = 18
    iw, ih = w - 2 * pad, h - 2 * pad

    def pt(x_val: float, y_val: float) -> tuple[float, float]:
        return pad + (x_val / 100.0) * iw, h - pad - (y_val / 100.0) * ih

    points = " ".join(f"{pt(p['orig_l'], p['ret_l'])[0]:.1f},{pt(p['orig_l'], p['ret_l'])[1]:.1f}" for p in curve)
    x0, y0 = pt(0, 0)
    x1, y1 = pt(100, 100)
    circles = "".join(
        f'<circle cx="{pt(p["orig_l"], p["ret_l"])[0]:.1f}" cy="{pt(p["orig_l"], p["ret_l"])[1]:.1f}" r="2.7" fill="#5ce1e6"/>'
        for p in curve
    )
    return (
        f'<svg width="{w}" height="{h}" viewBox="0 0 {w} {h}" style="background:#0f1116;border-radius:8px;border:1px solid #262a34">'
        f'<line x1="{x0:.1f}" y1="{y0:.1f}" x2="{x1:.1f}" y2="{y1:.1f}" stroke="#444b5a" stroke-dasharray="4 3" stroke-width="1"/>'
        f'<polyline fill="none" stroke="#5ce1e6" stroke-width="2" points="{points}"/>'
        f"{circles}"
        f'<text x="{pad}" y="13" fill="#8b94a8" font-size="10">L* 曲线 (原图→人工)</text>'
        f"</svg>"
    )


def render_html_report(
    out_dir: Path,
    inventory: dict[str, Any],
    samples: list[dict[str, Any]],
    aggregates: dict[str, Any],
) -> None:
    def fmt(v: Any, suffix: str = "", signed: bool = False) -> str:
        if v is None:
            return "—"
        if signed and isinstance(v, (int, float)):
            return f"{v:+.2f}{suffix}" if isinstance(v, float) else f"{v:+d}{suffix}"
        return f"{v}{suffix}"

    bucket_rows = "".join(
        f"<tr><td>{html.escape(b)}</td><td>{c}</td><td>{c/inventory['total_pairs']*100:.1f}%</td></tr>"
        for b, c in inventory["lighting_buckets"].items()
    )
    block_rows = "".join(
        f"<tr><td>时段 {b['block_id']}</td><td>{html.escape(b['start_time'])} – {html.escape(b['end_time'])}</td>"
        f"<td>{b['count']}</td><td>{html.escape(b['dominant_bucket'])}</td>"
        f"<td>ISO {b['iso_median']}</td><td>L* {b['median_l']} / b* {b['median_b']:+.1f}</td></tr>"
        for b in inventory["time_blocks"]
    )

    cards_html = []
    for s in samples:
        m = s["metrics"]
        al = s["alignment"]
        ex = s["orig_exif"]
        face_rows = ""
        if m["subject_faces"]:
            for i, f in enumerate(m["subject_faces"], start=1):
                face_rows += (
                    f"<div>主体脸 #{i}: L* <b>{f['orig_l']} → {f['ret_l']}</b> ({f['delta_l']:+.1f}) · "
                    f"线性补光 <b>{f['face_ev']:+.2f} EV</b> · 肤色 Δa {f['skin_da']:+.1f} / Δb {f['skin_db']:+.1f}</div>"
                )
        else:
            ignored_n = len(s["faces"])
            face_rows = (
                f"<div class='muted'>无纳入补光的主体正脸"
                + (f"（已按规则忽略 {ignored_n} 个侧脸/远景/虚化人脸）" if ignored_n else "")
                + "</div>"
            )

        cards_html.append(
            f"""
        <section class="card">
          <div class="card-head">
            <div>
              <h3>{html.escape(s['name'])} <span class="badge">{html.escape(s['lighting_bucket'])}</span> <span class="badge dim">时段 {s['time_block']}</span></h3>
              <div class="meta">拍摄 {html.escape(ex['datetime'])} · {ex['focal_mm']}mm · f/{ex['f_number']} · 1/{round(1/ex['shutter_s']) if ex['shutter_s'] else '?'}s · ISO {ex['iso']} · 对齐 {al['model']} (RMSE {al['rmse_px']}px, 重叠 {al['valid_overlap']*100:.0f}%)</div>
            </div>
            <div class="de">ΔE {m['mean_de']}</div>
          </div>
          <div class="imgs">
            <figure><img src="{html.escape(s['orig_img'])}" loading="lazy"><figcaption>原图（含主体人脸筛选框）</figcaption></figure>
            <figure><img src="{html.escape(s['ret_img'])}" loading="lazy"><figcaption>人工成片（JPEG 精修参考）</figcaption></figure>
          </div>
          <div class="stats-grid">
            <div class="stat-box">
              <div class="stat-title">曝光与影调（Linear EV）</div>
              <div>全局中灰曝光：<b>{fmt(m['global_ev'], ' EV', True)}</b></div>
              <div>阴影(L*10-30)：<b>{fmt(m['shadow_ev'], ' EV', True)}</b> · 中灰：<b>{fmt(m['mid_ev'], ' EV', True)}</b></div>
              <div>高光(L*75-92)：<b>{fmt(m['highlight_ev'], ' EV', True)}</b></div>
              <div>背景曝光：<b>{fmt(m['bg_ev'], ' EV', True)}</b> · 脸-背景差：<b>{fmt(m['face_vs_bg_ev'], ' EV', True)}</b></div>
            </div>
            <div class="stat-box">
              <div class="stat-title">白平衡与色彩</div>
              <div>色温方向指数：<b>{fmt(m['temp_index'], '', True)}</b>（负=变冷/去黄，正=变暖）</div>
              <div>色调 Tint 指数：<b>{fmt(m['tint_index'], '', True)}</b>（正=偏品红，负=偏绿）</div>
              <div>LAB 色偏变化：Δa <b>{fmt(m['delta_a'], '', True)}</b> / Δb <b>{fmt(m['delta_b'], '', True)}</b></div>
              <div>自然饱和度：低饱和 <b>{fmt(m['muted_sat_pct'], '%', True)}</b> · 高饱和 <b>{fmt(m['vivid_sat_pct'], '%', True)}</b></div>
            </div>
            <div class="stat-box">
              <div class="stat-title">主体人物面部测光</div>
              {face_rows}
            </div>
            <div class="stat-box curve">{tone_curve_svg(m['tone_curve'])}</div>
          </div>
        </section>"""
        )

    doc = f"""<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<title>Snapflare Experiment 05 · 分区光学诊断报告</title>
<style>
  body {{ margin:0; padding:28px; background:#0d0f13; color:#e6eaf2; font:14px/1.6 -apple-system,BlinkMacSystemFont,"PingFang SC",sans-serif; }}
  h1,h2,h3 {{ margin:0 0 10px; font-weight:600; }}
  .wrap {{ max-width:1380px; margin:0 auto; }}
  .sub {{ color:#9aa4b8; margin-bottom:22px; }}
  .summary-grid {{ display:grid; grid-template-columns:repeat(auto-fit,minmax(210px,1fr)); gap:12px; margin-bottom:22px; }}
  .kpi {{ background:#151922; border:1px solid #252b38; border-radius:10px; padding:14px 16px; }}
  .kpi .k {{ font-size:12px; color:#8f99ad; }}
  .kpi .v {{ font-size:22px; font-weight:700; margin-top:4px; color:#5ce1e6; }}
  .kpi .n {{ font-size:12px; color:#9aa4b8; margin-top:4px; }}
  .two-col {{ display:grid; grid-template-columns:1fr 1.6fr; gap:16px; margin-bottom:26px; }}
  table {{ width:100%; border-collapse:collapse; background:#151922; border:1px solid #252b38; border-radius:10px; overflow:hidden; font-size:13px; }}
  th,td {{ padding:8px 11px; border-bottom:1px solid #232836; text-align:left; }}
  th {{ color:#9aa4b8; font-weight:600; background:#11141c; }}
  .card {{ background:#151922; border:1px solid #252b38; border-radius:12px; padding:16px; margin-bottom:20px; }}
  .card-head {{ display:flex; justify-content:space-between; align-items:flex-start; gap:12px; margin-bottom:12px; }}
  .meta {{ font-size:12px; color:#9aa4b8; }}
  .badge {{ display:inline-block; background:#1f2c3a; color:#6ee7ff; padding:2px 8px; border-radius:999px; font-size:12px; margin-left:6px; vertical-align:middle; }}
  .badge.dim {{ background:#222633; color:#b3bccf; }}
  .de {{ font-size:13px; color:#ffd166; background:#262115; border:1px solid #4a3b1a; padding:4px 10px; border-radius:8px; white-space:nowrap; }}
  .imgs {{ display:grid; grid-template-columns:1fr 1fr; gap:12px; margin-bottom:12px; }}
  figure {{ margin:0; background:#0d0f13; border:1px solid #232836; border-radius:8px; overflow:hidden; }}
  figure img {{ display:block; width:100%; height:auto; }}
  figcaption {{ padding:6px 10px; font-size:12px; color:#9aa4b8; }}
  .stats-grid {{ display:grid; grid-template-columns:1.1fr 1.1fr 1.1fr auto; gap:12px; align-items:stretch; }}
  .stat-box {{ background:#10131a; border:1px solid #232836; border-radius:8px; padding:10px 12px; font-size:13px; }}
  .stat-box.curve {{ display:flex; align-items:center; justify-content:center; padding:6px; }}
  .stat-title {{ font-size:12px; color:#7f8aa0; margin-bottom:6px; font-weight:600; }}
  .muted {{ color:#8f99ad; }}
</style>
</head>
<body>
<div class="wrap">
  <h1>Snapflare Experiment 05 · 199 对样本盘点与 {len(samples)} 张随机分层光学诊断</h1>
  <div class="sub">纯本地只读分析 · 原图与人工图均为 sRGB JPEG（Canon EOS R5 → Lightroom Classic）· 已排除早期调参用过的 7449/7460/7384 · 绿框=纳入补光的主体清晰正脸，橙框=按新规则忽略的侧脸/远景/虚化人脸</div>

  <div class="summary-grid">
    <div class="kpi"><div class="k">全局中灰曝光 ΔEV（中位数）</div><div class="v">{fmt(aggregates['global_ev_median'], ' EV', True)}</div><div class="n">范围 {fmt(aggregates['global_ev_min'], '', True)} ~ {fmt(aggregates['global_ev_max'], ' EV', True)}</div></div>
    <div class="kpi"><div class="k">阴影 / 高光 ΔEV（中位数）</div><div class="v">{fmt(aggregates['shadow_ev_median'], '', True)} / {fmt(aggregates['highlight_ev_median'], '', True)}</div><div class="n">阴影提亮 vs 高光压制/保持</div></div>
    <div class="kpi"><div class="k">白平衡 Δb* / Δa*（中位数）</div><div class="v">{fmt(aggregates['delta_b_median'], '', True)} / {fmt(aggregates['delta_a_median'], '', True)}</div><div class="n">色温指数中位数 {fmt(aggregates['temp_index_median'], '', True)}</div></div>
    <div class="kpi"><div class="k">主体人脸最终目标亮度 L*</div><div class="v">{fmt(aggregates['face_ret_l_median'], '')}</div><div class="n">原图人脸 L* 中位数 {fmt(aggregates['face_orig_l_median'], '')} · 人脸ΔEV {fmt(aggregates['face_ev_median'], ' EV', True)}</div></div>
    <div class="kpi"><div class="k">人脸相对背景额外补光</div><div class="v">{fmt(aggregates['face_vs_bg_ev_median'], ' EV', True)}</div><div class="n">正值说明人工对脸部比背景多提亮</div></div>
    <div class="kpi"><div class="k">饱和度变化（低饱和/高饱和）</div><div class="v">{fmt(aggregates['muted_sat_median'], '%', True)} / {fmt(aggregates['vivid_sat_median'], '%', True)}</div><div class="n">负=收敛过饱和色偏</div></div>
  </div>

  <h2>一、199 对全量场景与拍摄时段盘点（只读 EXIF + 256px 光照签名）</h2>
  <div class="two-col">
    <table><thead><tr><th>光照类型</th><th>张数</th><th>占比</th></tr></thead><tbody>{bucket_rows}</tbody></table>
    <table><thead><tr><th>时间区块</th><th>拍摄时间</th><th>张数</th><th>主要光照</th><th>ISO中位</th><th>原图亮度/色偏</th></tr></thead><tbody>{block_rows}</tbody></table>
  </div>

  <h2>二、{len(samples)} 张分层随机抽样逐张光学诊断（请摄影师挑出参考标杆与剔除欠佳样片）</h2>
  {"".join(cards_html)}
</div>
</body>
</html>"""
    (out_dir / "report.html").write_text(doc, encoding="utf-8")


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--dataset", type=Path, default=Path("/Users/yuki/Desktop/PhotoRetouchTest"))
    parser.add_argument("--out", type=Path, default=Path("ai-lab/private/experiment05"))
    parser.add_argument("--yunet", type=Path, default=Path("ai-lab/private/yunet.onnx"))
    parser.add_argument("--count", type=int, default=14)
    parser.add_argument("--seed", type=int, default=20261215)
    args = parser.parse_args()

    out_dir = args.out
    (out_dir / "img").mkdir(parents=True, exist_ok=True)

    orig_map = {p.name: p for p in (args.dataset / "Original").rglob("*") if p.is_file() and p.suffix.lower() in {".jpg", ".jpeg"}}
    ret_map = {p.name: p for p in (args.dataset / "RengongRetouched").rglob("*") if p.is_file() and p.suffix.lower() in {".jpg", ".jpeg"}}
    paired_names = sorted(orig_map.keys() & ret_map.keys())
    print(f"Scanning {len(paired_names)} pairs (read-only)...", flush=True)

    records = []
    for name in paired_names:
        o_ex = read_exif_summary(orig_map[name])
        r_ex = read_exif_summary(ret_map[name])
        sig = quick_lighting_signature(orig_map[name])
        bucket = classify_lighting_bucket(sig)
        records.append(
            {
                "name": name,
                "orig_exif": o_ex,
                "ret_exif": r_ex,
                "sig": sig,
                "lighting_bucket": bucket,
            }
        )

    # Sort chronologically and segment into time blocks (gap >= 15 minutes).
    records.sort(key=lambda r: (r["orig_exif"]["timestamp"] or 0.0, r["name"]))
    blocks: list[list[dict[str, Any]]] = []
    for r in records:
        if not blocks:
            blocks.append([r])
            continue
        prev_ts = blocks[-1][-1]["orig_exif"]["timestamp"] or 0.0
        cur_ts = r["orig_exif"]["timestamp"] or 0.0
        if cur_ts - prev_ts >= 15 * 60:
            blocks.append([r])
        else:
            blocks[-1].append(r)

    time_block_summaries = []
    for bid, grp in enumerate(blocks, start=1):
        for r in grp:
            r["time_block"] = bid
        buckets_in_grp: dict[str, int] = {}
        for r in grp:
            buckets_in_grp[r["lighting_bucket"]] = buckets_in_grp.get(r["lighting_bucket"], 0) + 1
        dom = max(buckets_in_grp.items(), key=lambda kv: kv[1])[0]
        isos = [r["orig_exif"]["iso"] for r in grp if r["orig_exif"]["iso"]]
        time_block_summaries.append(
            {
                "block_id": bid,
                "start_time": grp[0]["orig_exif"]["datetime"][11:19],
                "end_time": grp[-1]["orig_exif"]["datetime"][11:19],
                "count": len(grp),
                "dominant_bucket": dom,
                "iso_median": int(np.median(isos)) if isos else 0,
                "median_l": round(float(np.median([r["sig"]["median_l"] for r in grp])), 1),
                "median_b": round(float(np.median([r["sig"]["median_b"] for r in grp])), 1),
            }
        )

    lighting_counts: dict[str, int] = {}
    for r in records:
        lighting_counts[r["lighting_bucket"]] = lighting_counts.get(r["lighting_bucket"], 0) + 1
    lighting_counts = dict(sorted(lighting_counts.items(), key=lambda kv: kv[1], reverse=True))

    # Stratified random sampling across lighting buckets + time blocks, excluding previously tuned 3 photos.
    rng = random.Random(args.seed)
    eligible = [r for r in records if r["name"] not in EXCLUDED_PREVIOUSLY_TUNED]
    by_bucket: dict[str, list[dict[str, Any]]] = {}
    for r in eligible:
        by_bucket.setdefault(r["lighting_bucket"], []).append(r)

    # Guarantee at least 2 from each non-tiny bucket, remaining proportional, spread across time blocks.
    chosen: list[dict[str, Any]] = []
    chosen_names: set[str] = set()
    for bucket, items in sorted(by_bucket.items(), key=lambda kv: len(kv[1])):
        pool = list(items)
        rng.shuffle(pool)
        quota = min(len(pool), max(1, round(args.count * len(pool) / len(eligible))))
        # Prefer distinct time blocks within each bucket.
        seen_blocks: set[int] = set()
        picked = []
        for item in pool:
            if len(picked) >= quota:
                break
            if item["time_block"] not in seen_blocks:
                picked.append(item)
                seen_blocks.add(item["time_block"])
        for item in pool:
            if len(picked) >= quota:
                break
            if item not in picked:
                picked.append(item)
        for item in picked:
            if item["name"] not in chosen_names:
                chosen.append(item)
                chosen_names.add(item["name"])

    # Trim or top-up to exact args.count.
    rng.shuffle(chosen)
    if len(chosen) > args.count:
        # Keep bucket diversity when trimming
        chosen = chosen[: args.count]
    elif len(chosen) < args.count:
        rest = [r for r in eligible if r["name"] not in chosen_names]
        rng.shuffle(rest)
        chosen.extend(rest[: args.count - len(chosen)])
    chosen.sort(key=lambda r: (r["orig_exif"]["timestamp"] or 0.0, r["name"]))

    print(f"Running precision optical diagnosis on {len(chosen)} stratified random pairs...", flush=True)
    analyzed_samples = []
    for r in chosen:
        name = r["name"]
        orig_img = load_srgb_image(orig_map[name], 1280)
        ret_img = load_srgb_image(ret_map[name], 1280)
        aligned = align_orig_to_ret(orig_img, ret_img)
        if aligned is None:
            print(f"  [SKIP align failed] {name}", flush=True)
            continue
        orig_warped, valid_mask, align_info = aligned
        faces = detect_subject_faces(orig_warped, args.yunet, valid_mask)
        metrics = analyze_optical_delta(orig_warped, ret_img, valid_mask, faces)

        stem = Path(name).stem
        orig_overlay = draw_face_overlay(orig_warped, faces)
        orig_overlay.thumbnail((960, 960), Image.Resampling.LANCZOS)
        ret_pil = Image.fromarray(ret_img)
        ret_pil.thumbnail((960, 960), Image.Resampling.LANCZOS)
        orig_rel = f"img/{stem}_orig.jpg"
        ret_rel = f"img/{stem}_ret.jpg"
        orig_overlay.save(out_dir / orig_rel, quality=90)
        ret_pil.save(out_dir / ret_rel, quality=90)

        analyzed_samples.append(
            {
                "name": name,
                "time_block": r["time_block"],
                "lighting_bucket": r["lighting_bucket"],
                "orig_exif": r["orig_exif"],
                "alignment": align_info,
                "faces": faces,
                "metrics": metrics,
                "orig_img": orig_rel,
                "ret_img": ret_rel,
            }
        )
        print(
            f"  {name} [{r['lighting_bucket']}] EV={metrics['global_ev']} "
            f"Δb={metrics['delta_b']} faces={len(metrics['subject_faces'])}/{len(faces)} "
            f"faceVsBg={metrics['face_vs_bg_ev']} ΔE={metrics['mean_de']}",
            flush=True,
        )

    def med(vals: list[float | None]) -> float | None:
        clean = [v for v in vals if v is not None]
        return round(float(np.median(clean)), 2) if clean else None

    all_subj_faces = [f for s in analyzed_samples for f in s["metrics"]["subject_faces"]]
    global_evs = [s["metrics"]["global_ev"] for s in analyzed_samples if s["metrics"]["global_ev"] is not None]

    aggregates = {
        "analyzed_count": len(analyzed_samples),
        "global_ev_median": med(global_evs),
        "global_ev_min": round(min(global_evs), 2) if global_evs else None,
        "global_ev_max": round(max(global_evs), 2) if global_evs else None,
        "shadow_ev_median": med([s["metrics"]["shadow_ev"] for s in analyzed_samples]),
        "mid_ev_median": med([s["metrics"]["mid_ev"] for s in analyzed_samples]),
        "highlight_ev_median": med([s["metrics"]["highlight_ev"] for s in analyzed_samples]),
        "delta_a_median": med([s["metrics"]["delta_a"] for s in analyzed_samples]),
        "delta_b_median": med([s["metrics"]["delta_b"] for s in analyzed_samples]),
        "temp_index_median": med([s["metrics"]["temp_index"] for s in analyzed_samples]),
        "tint_index_median": med([s["metrics"]["tint_index"] for s in analyzed_samples]),
        "muted_sat_median": med([s["metrics"]["muted_sat_pct"] for s in analyzed_samples]),
        "vivid_sat_median": med([s["metrics"]["vivid_sat_pct"] for s in analyzed_samples]),
        "subject_face_count": len(all_subj_faces),
        "face_orig_l_median": med([f["orig_l"] for f in all_subj_faces]),
        "face_ret_l_median": med([f["ret_l"] for f in all_subj_faces]),
        "face_ev_median": med([f["face_ev"] for f in all_subj_faces]),
        "face_vs_bg_ev_median": med([s["metrics"]["face_vs_bg_ev"] for s in analyzed_samples]),
        "skin_da_median": med([f["skin_da"] for f in all_subj_faces]),
        "skin_db_median": med([f["skin_db"] for f in all_subj_faces]),
    }

    inventory = {
        "total_pairs": len(records),
        "time_span": [records[0]["orig_exif"]["datetime"], records[-1]["orig_exif"]["datetime"]],
        "lighting_buckets": lighting_counts,
        "time_blocks": time_block_summaries,
    }

    summary = {"inventory": inventory, "aggregates": aggregates, "samples": analyzed_samples}
    (out_dir / "summary.json").write_text(json.dumps(summary, ensure_ascii=False, indent=2), encoding="utf-8")
    render_html_report(out_dir, inventory, analyzed_samples, aggregates)

    # Compact contact sheet for quick visual inspection.
    if analyzed_samples:
        cols = 2
        rows = math.ceil(len(analyzed_samples) / cols)
        cell_w, cell_h = 620, 230
        sheet = Image.new("RGB", (cols * cell_w + 20, rows * cell_h + 20), "#101217")
        draw = ImageDraw.Draw(sheet)
        try:
            font = ImageFont.truetype("/System/Library/Fonts/Helvetica.ttc", 16)
        except Exception:
            font = ImageFont.load_default()
        for idx, s in enumerate(analyzed_samples):
            r_i, c_i = divmod(idx, cols)
            x0, y0 = 10 + c_i * cell_w, 10 + r_i * cell_h
            im_o = Image.open(out_dir / s["orig_img"])
            im_r = Image.open(out_dir / s["ret_img"])
            im_o.thumbnail((295, 185), Image.Resampling.LANCZOS)
            im_r.thumbnail((295, 185), Image.Resampling.LANCZOS)
            m = s["metrics"]
            title = f"{s['name']} | EV {m['global_ev']:+.2f} | db {m['delta_b']:+.1f} | faces {len(m['subject_faces'])}/{len(s['faces'])}"
            draw.text((x0 + 4, y0 + 2), title, fill="#e6eaf2", font=font)
            sheet.paste(im_o, (x0 + 4, y0 + 26))
            sheet.paste(im_r, (x0 + 306, y0 + 26))
        sheet.save(out_dir / "overview.jpg", quality=88)

    print(f"Done! Report saved to {out_dir / 'report.html'}", flush=True)


if __name__ == "__main__":
    main()
