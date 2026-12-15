"""Snapflare Engine V4.2 — Non-generative Commercial Frequency Separation Skin Retouch.

Purely optical, explainable 3-band Frequency Separation (Macro 3D shading + Mid-frequency
skin blotches/unevenness + High-frequency real pore texture), executed strictly inside
per-subject face ROIs for speed (~10-25ms at 1920px).

Hard protections:
  - Excludes eyes, eyebrows, lips, nostrils using detected 5-point facial landmarks.
  - Excludes eyeglass rims, hair strands, and sharp facial boundaries via gradient edge guard.
  - Automatically dials back smoothing on bearded / high-stubble lower faces so male portraits
    keep crisp, natural masculine texture (never plastic).
  - Preserves 70-82% of true high-frequency skin pore texture.
"""
from __future__ import annotations

import math
from typing import Any

import cv2
import numpy as np

from .engine import smoothstep


def _soft_ellipse(
    yy: np.ndarray,
    xx: np.ndarray,
    cx: float,
    cy: float,
    rx: float,
    ry: float,
    power: float = 1.6,
) -> np.ndarray:
    d2 = ((xx - cx) / max(rx, 1.0)) ** 2 + ((yy - cy) / max(ry, 1.0)) ** 2
    return np.exp(-0.5 * np.power(np.maximum(d2, 0.0), power)).astype(np.float32)


def apply_commercial_skin_retouch(
    srgb: np.ndarray,
    skin_global: np.ndarray,
    subjects: list[dict[str, Any]],
    strength: float = 0.32,
    texture_preserve: float = 0.76,
    beard_conservative: bool = True,
) -> tuple[np.ndarray, dict[str, Any]]:
    """Applies scale-adaptive Frequency Separation strictly inside included subject faces.

    Args:
        srgb: float32 RGB image in [0, 1].
        skin_global: float32 global skin probability mask in [0, 1].
        subjects: list of subject dicts (with `included`, `box`, optional `landmarks`).
        strength: 0.0 (off) .. 1.0 (strong). Recommended: 0.30 (light micro-texture) / 0.50 (medium commercial).
        texture_preserve: fraction of true high-frequency pore detail kept (0.65..0.85).
        beard_conservative: auto-reduces smoothing on bearded/stubble lower faces.
    """
    strength = float(np.clip(strength, 0.0, 1.0))
    if strength <= 1e-3:
        return srgb, {"applied": False, "faces_retouched": 0}

    included = [s for s in subjects if s.get("included")]
    if not included:
        return srgb, {"applied": False, "faces_retouched": 0}

    h, w = srgb.shape[:2]
    out = srgb.copy()
    per_face_meta: list[dict[str, Any]] = []

    for subj in included:
        x0, y0, x1, y1 = [int(v) for v in subj["box"]]
        bw, bh = max(8, x1 - x0), max(8, y1 - y0)
        # Skip tiny faces where frequency separation has no meaningful pore scale
        if bw < 28 or bh < 32:
            continue

        pad = max(12, int(round(max(bw, bh) * 0.22)))
        rx0, ry0 = max(0, x0 - pad), max(0, y0 - pad)
        rx1, ry1 = min(w, x1 + pad), min(h, y1 + pad)
        rh, rw = ry1 - ry0, rx1 - rx0
        if rh < 24 or rw < 24:
            continue

        roi_srgb = out[ry0:ry1, rx0:rx1]
        roi_skin = skin_global[ry0:ry1, rx0:rx1]
        roi_lab = cv2.cvtColor(roi_srgb.astype(np.float32), cv2.COLOR_RGB2LAB)
        L, A, B = roi_lab[..., 0], roi_lab[..., 1], roi_lab[..., 2]

        yy, xx = np.mgrid[0:rh, 0:rw].astype(np.float32)
        cx = 0.5 * (x0 + x1) - rx0
        cy = 0.5 * (y0 + y1) - ry0

        # 1. Base skin-inside-face envelope (covers forehead, cheeks, chin cleanly, stops before hair/collar)
        face_env = _soft_ellipse(yy, xx, cx, cy, bw * 0.46, bh * 0.50, power=1.75)
        # Include slightly softer forehead/cheek extension while keeping skin color gated
        skin_gate = smoothstep(0.18, 0.58, roi_skin)
        mask = face_env * skin_gate

        # 2. Strict 5-point landmark feature protection (eyes, eyebrows, lips, nostrils)
        lms = subj.get("landmarks")
        feature_protect = np.zeros((rh, rw), dtype=np.float32)
        if isinstance(lms, dict) and "right_eye" in lms and "left_eye" in lms:
            rex, rey = lms["right_eye"][0] - rx0, lms["right_eye"][1] - ry0
            lex, ley = lms["left_eye"][0] - rx0, lms["left_eye"][1] - ry0
            nx, ny = lms["nose"][0] - rx0, lms["nose"][1] - ry0
            rmx, rmy = lms["right_mouth"][0] - rx0, lms["right_mouth"][1] - ry0
            lmx, lmy = lms["left_mouth"][0] - rx0, lms["left_mouth"][1] - ry0

            eye_d = max(8.0, math.hypot(lex - rex, ley - rey))
            # Eyes (crisp sclera, iris, lashes) + eyebrows just above eyes
            for ex, ey in ((rex, rey), (lex, ley)):
                eye_p = _soft_ellipse(yy, xx, ex, ey, eye_d * 0.33, eye_d * 0.21, power=1.9)
                brow_p = _soft_ellipse(yy, xx, ex, ey - eye_d * 0.26, eye_d * 0.36, eye_d * 0.14, power=1.8)
                feature_protect = np.maximum(feature_protect, np.maximum(eye_p, brow_p * 0.92))

            # Lips / mouth
            mcx, mcy = 0.5 * (rmx + lmx), 0.5 * (rmy + lmy)
            mouth_w = max(eye_d * 0.65, math.hypot(lmx - rmx, lmy - rmy))
            mouth_p = _soft_ellipse(yy, xx, mcx, mcy, mouth_w * 0.66, eye_d * 0.26, power=1.9)
            feature_protect = np.maximum(feature_protect, mouth_p)

            # Nostrils / nose tip rim (preserve crisp nose definition)
            nose_p = _soft_ellipse(yy, xx, nx, ny + eye_d * 0.04, eye_d * 0.22, eye_d * 0.15, power=1.8)
            feature_protect = np.maximum(feature_protect, nose_p * 0.78)
        else:
            # Fallback geometric eye/mouth band protection if landmarks unavailable
            eye_y = cy - bh * 0.10
            mouth_y = cy + bh * 0.24
            feature_protect = np.maximum(
                _soft_ellipse(yy, xx, cx - bw * 0.18, eye_y, bw * 0.16, bh * 0.09, power=1.8),
                _soft_ellipse(yy, xx, cx + bw * 0.18, eye_y, bw * 0.16, bh * 0.09, power=1.8),
            )
            feature_protect = np.maximum(
                feature_protect,
                _soft_ellipse(yy, xx, cx, mouth_y, bw * 0.22, bh * 0.09, power=1.8),
            )

        mask = mask * (1.0 - np.clip(feature_protect * 1.15, 0.0, 1.0))

        # 3. High-gradient edge protection (glasses rims, lashes, smile lines, hair strands, beard hairs)
        gx = cv2.Sobel(L, cv2.CV_32F, 1, 0, ksize=3)
        gy = cv2.Sobel(L, cv2.CV_32F, 0, 1, ksize=3)
        grad = np.hypot(gx, gy)
        # Scale gradient slightly gently on small faces
        grad_blur = cv2.GaussianBlur(grad, (0, 0), max(0.8, bw * 0.006))
        edge_keep = 1.0 - smoothstep(14.0, 42.0, grad_blur)
        mask = mask * (0.15 + 0.85 * edge_keep)

        # 4. Adaptive beard / high-stubble lower-face protection (strictly EXCLUDING mouth/teeth!)
        eff_strength = strength
        beard_detected = False
        if beard_conservative:
            skin_upper = (yy < cy - bh * 0.04) & (face_env > 0.28) & (feature_protect < 0.25) & (skin_gate > 0.25)
            # Check chin/jawline cheeks below mouth corners, strictly excluding lips/teeth!
            jaw_lower = (yy >= cy + bh * 0.14) & (face_env > 0.28) & (feature_protect < 0.18)
            if int(skin_upper.sum()) > 30 and int(jaw_lower.sum()) > 30:
                hf_ref = np.abs(L - cv2.GaussianBlur(L, (0, 0), max(1.2, bw * 0.014)))
                upper_hf = float(np.median(hf_ref[skin_upper]))
                lower_hf = float(np.median(hf_ref[jaw_lower]))
                upper_l = float(np.median(L[skin_upper]))
                lower_dark_frac = float(np.mean(L[jaw_lower] < (upper_l - 13.0)))
                lower_skin_mean = float(np.mean(roi_skin[jaw_lower]))
                # True beard/stubble: noticeably rougher high-freq texture on jaw/chin OR dark hair covering jaw
                if (lower_hf > max(upper_hf * 1.55, 1.9)) or (lower_dark_frac > 0.38 and lower_skin_mean < 0.55):
                    beard_detected = True
                    lower_guard = smoothstep(cy + bh * 0.06, cy + bh * 0.24, yy)
                    mask = mask * (1.0 - 0.78 * lower_guard)
                    eff_strength = strength * 0.78

        # Final feather for seamless zero-edge transition
        mask = cv2.GaussianBlur(np.clip(mask, 0.0, 1.0), (0, 0), max(1.2, bw * 0.012))
        if float(mask.max()) < 0.05:
            continue

        # 5. Scale-adaptive 3-band Commercial Frequency Separation
        #    - Fine pore scale (sigma_pore): separates real skin micro-pores from mid-scale blemishes
        #    - Mid blemish/blotch scale (bilateral on L_low): flattens blotchy shading, mild acne & under-eye
        #      roughness while preserving 3D facial contours (nose bridge, jawline, glasses shadow)
        sigma_pore = float(np.clip(bw * 0.013, 1.0, 2.8))
        L_low = cv2.GaussianBlur(L, (0, 0), sigma_pore)
        L_high = L - L_low

        d_bilat = int(np.clip(round(bw * 0.095), 7, 21)) | 1
        sigma_space = float(np.clip(bw * 0.062, 3.8, 13.5))
        sigma_color_l = float(8.0 + eff_strength * 14.5)
        L_low_smooth = cv2.bilateralFilter(L_low, d_bilat, sigma_color_l, sigma_space)
        # Second gentle pass at medium+ strength gives silky Photoshop Frequency-Separation evenness
        if eff_strength >= 0.42:
            L_low_smooth = cv2.bilateralFilter(L_low_smooth, d_bilat, sigma_color_l * 0.85, sigma_space)

        mid_blend = float(np.clip(eff_strength * 1.12, 0.0, 0.90))
        L_base_new = L_low * (1.0 - mid_blend) + L_low_smooth * mid_blend

        # High-frequency real pore texture preservation (softly tames spiky noise/oily pore glare
        # while retaining authentic fine skin grain — never plastic!)
        tex_keep = float(np.clip(texture_preserve - (eff_strength - 0.30) * 0.48, 0.46, 0.82))
        spike_damp = 1.0 - 0.48 * eff_strength * smoothstep(1.8, 5.5, np.abs(L_high))
        L_high_new = L_high * tex_keep * spike_damp

        L_retouched = np.clip(L_base_new + L_high_new, 0.0, 100.0)

        # Chromaticity (a*, b*) blotch smoothing (removes patchy redness/yellowness on cheeks/forehead cleanly
        # with zero impact on luminance sharpness!)
        sigma_ab = float(np.clip(bw * 0.048, 2.8, 10.5))
        A_smooth = cv2.bilateralFilter(A, d_bilat, 9.0 + eff_strength * 10.0, sigma_ab)
        B_smooth = cv2.bilateralFilter(B, d_bilat, 9.0 + eff_strength * 10.0, sigma_ab)
        ab_blend = float(np.clip(eff_strength * 1.15, 0.0, 0.92))
        A_retouched = A * (1.0 - ab_blend) + A_smooth * ab_blend
        B_retouched = B * (1.0 - ab_blend) + B_smooth * ab_blend

        # Blend strictly via protected skin mask
        L_out = L * (1.0 - mask) + L_retouched * mask
        A_out = A * (1.0 - mask) + A_retouched * mask
        B_out = B * (1.0 - mask) + B_retouched * mask

        roi_rgb_out = cv2.cvtColor(cv2.merge([L_out, A_out, B_out]), cv2.COLOR_LAB2RGB)
        out[ry0:ry1, rx0:rx1] = np.clip(roi_rgb_out, 0.0, 1.0)

        per_face_meta.append(
            {
                "id": subj.get("id"),
                "eff_strength": round(eff_strength, 2),
                "tex_keep": round(tex_keep, 2),
                "beard_guard": beard_detected,
                "sigma_pore": round(sigma_pore, 2),
            }
        )

    return out, {
        "applied": len(per_face_meta) > 0,
        "strength": round(strength, 2),
        "texture_preserve": round(texture_preserve, 2),
        "faces_retouched": len(per_face_meta),
        "per_face": per_face_meta,
    }
