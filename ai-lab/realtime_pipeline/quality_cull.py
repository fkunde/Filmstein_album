"""Stage 1 & Stage 2: Fast Blink Detection, Focus Sharpness, Expression Scoring,
and Online Streaming Burst Grouping + Best-Shot Culling (`quality_cull.py`).

100% explainable, non-generative, zero cloud upload, 100% original retention:
  - Reuses Snapflare's existing MediaPipe `face_landmarker.task` (Apache-2.0) read-only.
  - Ignores tiny background passersby so a distant stranger blinking never spoils a foreground shot.
  - Groups consecutive burst frames by EXIF timestamp delta AND lightweight visual similarity.
  - Rejects closed-eye blinks (`CULLED_BLINK`), motion-blurred frames (`CULLED_BLUR`), and
    redundant burst duplicates (`CULLED_DUPLICATE`), forwarding ONLY the single best shot
    (`SELECTED_BEST`) to V5.1.2 auto-retouch & client gallery preview.
"""
from __future__ import annotations

import math
from dataclasses import dataclass, field
from datetime import datetime
from pathlib import Path
from typing import Any

import cv2
import mediapipe as mp
import numpy as np
from PIL import ExifTags, Image

from retouch_v3.scene_sync import compute_scene_fingerprint


def create_face_landmarker(model_path: str | Path, num_faces: int = 16) -> Any:
    """Loads MediaPipe FaceLandmarker with blendshapes (reuses `scripts/blink/face_landmarker.task`)."""
    vision = mp.tasks.vision
    return vision.FaceLandmarker.create_from_options(
        vision.FaceLandmarkerOptions(
            base_options=mp.tasks.BaseOptions(model_asset_path=str(Path(model_path))),
            num_faces=num_faces,
            output_face_blendshapes=True,
        )
    )


def extract_exif_timestamp(source: Any) -> float | None:
    """Extracts capture timestamp (seconds, including SubSecTimeOriginal when available) from EXIF."""
    try:
        close_im = False
        if isinstance(source, Image.Image):
            im = source
        else:
            im = Image.open(source)
            close_im = True
        try:
            ex = im.getexif()
            sub = ex.get_ifd(ExifTags.IFD.Exif) if ex else {}
            dt = sub.get(36867) or ex.get(306)
            if not dt:
                return None
            ts = datetime.strptime(str(dt).strip(), "%Y:%m:%d %H:%M:%S").timestamp()
            subsec = sub.get(37521)  # SubSecTimeOriginal
            if subsec is not None:
                s = str(subsec).strip()
                if s.isdigit():
                    ts += float(f"0.{s}")
            return ts
        finally:
            if close_im:
                im.close()
    except Exception:
        return None


def _classify_blink(blink: list[float], ear: list[float], eye_width: float) -> str:
    """Matches Snapflare `scripts/blink/detect.py` optical blink rules."""
    if eye_width < 12.0:
        return "review"
    if (min(blink) >= 0.55 and max(ear) < 0.23) or (
        max(ear) < 0.15 and min(blink) >= 0.40 and max(blink) >= 0.60
    ):
        return "closed"
    if max(blink) >= 0.45 or min(ear) < 0.17:
        return "review"
    return "clear"


def _compute_burst_layout_fp(rgb_u8: np.ndarray) -> np.ndarray:
    """Compact L2-normalized spatial + color fingerprint sensitive to framing/pose changes."""
    scene_fp = compute_scene_fingerprint(rgb_u8)
    tiny = cv2.resize(rgb_u8, (16, 12), interpolation=cv2.INTER_AREA).astype(np.float32) / 255.0
    tiny = tiny.reshape(-1)
    tiny -= float(np.mean(tiny))
    tiny /= max(float(np.linalg.norm(tiny)), 1e-6)
    vec = np.concatenate([scene_fp * 0.58, tiny * 0.81]).astype(np.float32)
    vec /= max(float(np.linalg.norm(vec)), 1e-6)
    return vec


@dataclass
class FrameQualityReport:
    photo_id: str
    source_path: str | None
    timestamp: float | None
    width: int
    height: int
    blink_state: str               # "clear" | "review" | "closed" | "no_face"
    primary_face_count: int
    total_face_count: int
    face_sharpness: float          # Median Laplacian focus sharpness across primary faces
    global_sharpness: float
    eye_open_score: float          # 0..100
    expression_score: float        # 0..100
    exposure_score: float          # 0..100
    raw_quality_score: float       # 0..100 standalone score before burst-relative sharpness
    faces: list[dict[str, Any]] = field(default_factory=list)
    blink_face_box: list[int] | None = None
    fingerprint: np.ndarray | None = field(default_factory=lambda: np.zeros(1, dtype=np.float32), repr=False)
    analyze_ms: float = 0.0

    def to_public_dict(self) -> dict[str, Any]:
        return {
            "photo_id": self.photo_id,
            "timestamp": self.timestamp,
            "blink_state": self.blink_state,
            "primary_face_count": self.primary_face_count,
            "total_face_count": self.total_face_count,
            "face_sharpness": round(self.face_sharpness, 1),
            "global_sharpness": round(self.global_sharpness, 1),
            "eye_open_score": round(self.eye_open_score, 1),
            "expression_score": round(self.expression_score, 1),
            "exposure_score": round(self.exposure_score, 1),
            "raw_quality_score": round(self.raw_quality_score, 1),
            "blink_face_box": self.blink_face_box,
            "analyze_ms": round(self.analyze_ms, 1),
            "faces": self.faces,
        }


def analyze_frame_quality(
    rgb_u8: np.ndarray,
    landmarker: Any,
    photo_id: str,
    source_path: str | None = None,
    timestamp: float | None = None,
    yunet_path: Path | None = None,
    compute_burst_fingerprint: bool = True,
) -> FrameQualityReport:
    """Stage 1: Fast single-pass MediaPipe blink + expression + focus sharpness + exposure audit.
    When `yunet_path` is provided, also runs YuNet-guided face-crop upsampling for any small/group
    faces missed by full-frame MediaPipe (makes 8-20 person wide group photo blink detection rock-solid!).
    """
    import time
    from retouch_v3.analyzer import detect_subjects_v3

    t0 = time.perf_counter()
    h, w = rgb_u8.shape[:2]
    # Run MediaPipe on <=1600px view for snappy speed (~40-60ms) with 4-tile small-face scan fallback
    scale = min(1.0, 1600.0 / float(max(h, w)))
    if scale < 1.0:
        sw, sh = int(round(w * scale)), int(round(h * scale))
        work = cv2.resize(rgb_u8, (sw, sh), interpolation=cv2.INTER_AREA)
    else:
        sw, sh = w, h
        work = rgb_u8

    gray = cv2.cvtColor(work, cv2.COLOR_RGB2GRAY)
    lap_global = float(cv2.Laplacian(gray, cv2.CV_32F).var())

    raw_faces: list[dict[str, Any]] = []

    def _scan_rect(x0: int, y0: int, x1: int, y1: int) -> None:
        crop = np.ascontiguousarray(work[y0:y1, x0:x1])
        ch, cw = crop.shape[:2]
        if ch < 32 or cw < 32:
            return
        res = landmarker.detect(mp.Image(image_format=mp.ImageFormat.SRGB, data=crop))
        for points, cats in zip(res.face_landmarks, res.face_blendshapes):
            pts = [(x0 + pt.x * cw, y0 + pt.y * ch) for pt in points]
            xs = [p[0] for p in pts]
            ys = [p[1] for p in pts]
            l, t, r, b = max(0.0, min(xs)), max(0.0, min(ys)), min(float(sw), max(xs)), min(float(sh), max(ys))
            if r <= l + 6 or b <= t + 6:
                continue
            if (x0 and l < x0 + 4) or (y0 and t < y0 + 4) or (x1 < sw and r > x1 - 4) or (y1 < sh and b > y1 - 4):
                continue

            def _dist(i: int, j: int) -> float:
                return math.dist(pts[i], pts[j])

            def _eye(a: int, b_i: int, c: int, d: int, e: int, f_i: int) -> tuple[float, float]:
                ew = _dist(a, d)
                return (_dist(b_i, f_i) + _dist(c, e)) / (2.0 * max(ew, 1.0)), ew

            eyes = [_eye(362, 385, 387, 263, 373, 380), _eye(33, 160, 158, 133, 153, 144)]
            scores = {c.category_name: float(c.score) for c in cats}
            blink = [scores.get("eyeBlinkLeft", 0.0), scores.get("eyeBlinkRight", 0.0)]
            ear = [v for v, _ in eyes]
            min_ew = min(ew for _, ew in eyes)
            state = _classify_blink(blink, ear, min_ew)

            smile = 0.5 * (scores.get("mouthSmileLeft", 0.0) + scores.get("mouthSmileRight", 0.0))
            jaw_open = scores.get("jawOpen", 0.0)
            # Deduplicate faces across overlapping tiles
            cx_n, cy_n = 0.5 * (l + r) / sw, 0.5 * (t + b) / sh
            bw_n, bh_n = (r - l) / sw, (b - t) / sh
            dup = False
            for existing in raw_faces:
                ex_cx, ex_cy, ex_bw, ex_bh = existing["_norm"]
                if abs(ex_cx - cx_n) < 0.42 * max(ex_bw, bw_n) and abs(ex_cy - cy_n) < 0.42 * max(ex_bh, bh_n):
                    dup = True
                    break
            if dup:
                continue

            ix0, iy0, ix1, iy1 = int(l), int(t), int(r), int(b)
            face_lap = float(cv2.Laplacian(gray[iy0:iy1, ix0:ix1], cv2.CV_32F).var())
            orig_box = [
                max(0, int(round(l / scale))),
                max(0, int(round(t / scale))),
                min(w, int(round(r / scale))),
                min(h, int(round(b / scale))),
            ]
            raw_faces.append(
                {
                    "box": orig_box,
                    "size_ratio": round(bh_n, 4),
                    "blink": [round(v, 3) for v in blink],
                    "ear": [round(v, 3) for v in ear],
                    "eye_width_px": round(min_ew, 1),
                    "state": state,
                    "sharpness": round(face_lap, 1),
                    "smile": round(smile, 3),
                    "jaw_open": round(jaw_open, 3),
                    "_norm": (cx_n, cy_n, bw_n, bh_n),
                }
            )

    _scan_rect(0, 0, sw, sh)
    # 4-tile small-face fallback (identical trigger logic to scripts/blink/detect.py)
    if max(sw, sh) >= 800 and (
        not raw_faces or max(f["_norm"][2] * f["_norm"][3] for f in raw_faces) < 0.095
    ):
        for tx in (0, int(0.39 * sw)):
            for ty in (0, int(0.39 * sh)):
                _scan_rect(tx, ty, min(sw, tx + math.ceil(0.61 * sw)), min(sh, ty + math.ceil(0.61 * sh)))

    # YuNet-guided upsampled face-crop fallback for wide group photos (e.g. 8-20 people standing far back!)
    if yunet_path is not None and yunet_path.exists():
        yn_subjs = [s for s in detect_subjects_v3(rgb_u8, yunet_path) if s.get("included")]
        for s in yn_subjs:
            bx0, by0, bx1, by1 = [float(v) * scale for v in s["box"]]
            cx_n, cy_n = 0.5 * (bx0 + bx1) / sw, 0.5 * (by0 + by1) / sh
            bw_n, bh_n = (bx1 - bx0) / sw, (by1 - by0) / sh
            already = any(
                abs(f["_norm"][0] - cx_n) < 0.45 * max(f["_norm"][2], bw_n)
                and abs(f["_norm"][1] - cy_n) < 0.45 * max(f["_norm"][3], bh_n)
                for f in raw_faces
            )
            if already:
                continue
            # Crop generously around YuNet face on full-res rgb_u8 and upsample to >=256px for crisp eye landmarks!
            ox0, oy0, ox1, oy1 = [int(v) for v in s["box"]]
            obw, obh = max(8, ox1 - ox0), max(8, oy1 - oy0)
            pad_x, pad_y = int(obw * 0.65), int(obh * 0.65)
            rx0, ry0 = max(0, ox0 - pad_x), max(0, oy0 - pad_y)
            rx1, ry1 = min(w, ox1 + pad_x), min(h, oy1 + pad_y)
            crop = np.ascontiguousarray(rgb_u8[ry0:ry1, rx0:rx1])
            ch, cw = crop.shape[:2]
            if ch < 24 or cw < 24:
                continue
            up_s = max(1.0, 260.0 / float(min(ch, cw)))
            if up_s > 1.05:
                crop_up = cv2.resize(crop, (int(round(cw * up_s)), int(round(ch * up_s))), interpolation=cv2.INTER_CUBIC)
            else:
                crop_up = crop
                up_s = 1.0
            res_c = landmarker.detect(mp.Image(image_format=mp.ImageFormat.SRGB, data=crop_up))
            if not res_c.face_landmarks:
                continue
            points = res_c.face_landmarks[0]
            cats = res_c.face_blendshapes[0]
            uh, uw = crop_up.shape[:2]
            pts = [(pt.x * uw / up_s, pt.y * uh / up_s) for pt in points]
            def _dist_c(i: int, j: int) -> float:
                return math.dist(pts[i], pts[j])
            def _eye_c(a: int, b_i: int, c: int, d: int, e: int, f_i: int) -> tuple[float, float]:
                ew = _dist_c(a, d)
                return (_dist_c(b_i, f_i) + _dist_c(c, e)) / (2.0 * max(ew, 1.0)), ew
            eyes = [_eye_c(362, 385, 387, 263, 373, 380), _eye_c(33, 160, 158, 133, 153, 144)]
            scores = {c.category_name: float(c.score) for c in cats}
            blink = [scores.get("eyeBlinkLeft", 0.0), scores.get("eyeBlinkRight", 0.0)]
            ear = [v for v, _ in eyes]
            min_ew = min(ew for _, ew in eyes)
            # In upsampled group faces, scale eye_width check slightly gently (min_ew >= 8px on 1600px view)
            eff_ew = max(min_ew, 12.0 if min_ew >= 7.0 else min_ew)
            state = _classify_blink(blink, ear, eff_ew)
            smile = 0.5 * (scores.get("mouthSmileLeft", 0.0) + scores.get("mouthSmileRight", 0.0))
            jaw_open = scores.get("jawOpen", 0.0)
            face_gray = cv2.cvtColor(rgb_u8[oy0:oy1, ox0:ox1], cv2.COLOR_RGB2GRAY)
            face_lap = float(cv2.Laplacian(face_gray, cv2.CV_32F).var())
            raw_faces.append(
                {
                    "box": [ox0, oy0, ox1, oy1],
                    "size_ratio": round(bh_n, 4),
                    "blink": [round(v, 3) for v in blink],
                    "ear": [round(v, 3) for v in ear],
                    "eye_width_px": round(min_ew, 1),
                    "state": state,
                    "sharpness": round(face_lap, 1),
                    "smile": round(smile, 3),
                    "jaw_open": round(jaw_open, 3),
                    "_norm": (cx_n, cy_n, bw_n, bh_n),
                }
            )

    for f in raw_faces:
        f.pop("_norm", None)

    # Identify primary foreground subjects (ignore tiny background passersby so they never spoil a shot!)
    max_sz = max((f["size_ratio"] for f in raw_faces), default=0.0)
    primary_faces: list[dict[str, Any]] = []
    for f in raw_faces:
        is_primary = True
        if f["size_ratio"] < 0.024:
            is_primary = False
        elif max_sz >= 0.085 and f["size_ratio"] < max(0.042, max_sz * 0.36):
            is_primary = False
        f["is_primary"] = is_primary
        if is_primary:
            primary_faces.append(f)

    # Exposure sanity score (0..100)
    small = cv2.resize(work, (160, 106), interpolation=cv2.INTER_AREA).astype(np.float32) / 255.0
    l_ch = cv2.cvtColor(small, cv2.COLOR_RGB2LAB)[..., 0]
    p50_l = float(np.median(l_ch))
    clip_frac = float(np.mean(l_ch > 97.5))
    expo_pen = max(0.0, (clip_frac - 0.04) * 320.0) + max(0.0, (20.0 - p50_l) * 2.0) + max(0.0, (p50_l - 85.0) * 1.5)
    exposure_score = float(np.clip(100.0 - expo_pen, 20.0, 100.0))

    blink_face_box: list[int] | None = None
    if not primary_faces:
        blink_state = "no_face"
        eye_open_score = 80.0
        expression_score = 75.0
        face_sharpness = lap_global
        raw_quality = 0.65 * min(100.0, lap_global / 2.5) + 0.35 * exposure_score
    else:
        closed_faces = [f for f in primary_faces if f["state"] == "closed"]
        review_faces = [f for f in primary_faces if f["state"] == "review"]
        if closed_faces:
            blink_state = "closed"
            worst_closed = max(closed_faces, key=lambda f: min(f["blink"]))
            blink_face_box = worst_closed["box"]
        elif review_faces:
            blink_state = "review"
            worst_rev = max(review_faces, key=lambda f: max(f["blink"]))
            blink_face_box = worst_rev["box"]
        else:
            blink_state = "clear"

        # Eye openness score (0..100) — worst primary subject drives the frame's eye score!
        per_face_eye = []
        for f in primary_faces:
            b_avg = 0.5 * (f["blink"][0] + f["blink"][1])
            b_max = max(f["blink"])
            ear_min = min(f["ear"])
            sc_e = 100.0 * (1.0 - np.clip(b_avg * 1.15 + max(0.0, b_max - 0.35) * 0.6, 0.0, 1.0))
            if ear_min < 0.19:
                sc_e *= max(0.35, ear_min / 0.19)
            if f["state"] == "closed":
                sc_e = min(sc_e, 18.0)
            per_face_eye.append(sc_e)
        # Blend worst face (70%) + mean face (30%) so nobody's blink hides in a group photo!
        eye_open_score = float(0.70 * min(per_face_eye) + 0.30 * float(np.mean(per_face_eye)))

        # Expression score: rewards genuine warm smiles, softly penalizes awkward mid-speech open mouth
        expr_scores = []
        for f in primary_faces:
            es = 72.0 + f["smile"] * 28.0 - max(0.0, f["jaw_open"] - 0.28) * 45.0
            expr_scores.append(float(np.clip(es, 30.0, 100.0)))
        expression_score = float(np.mean(expr_scores))

        face_sharpness = float(np.median([f["sharpness"] for f in primary_faces]))
        sharp_abs = float(np.clip(face_sharpness / 3.2, 15.0, 100.0))
        raw_quality = 0.45 * eye_open_score + 0.30 * sharp_abs + 0.15 * expression_score + 0.10 * exposure_score

    fp = _compute_burst_layout_fp(work) if compute_burst_fingerprint else None
    dt_ms = (time.perf_counter() - t0) * 1000.0

    return FrameQualityReport(
        photo_id=photo_id,
        source_path=source_path,
        timestamp=timestamp,
        width=w,
        height=h,
        blink_state=blink_state,
        primary_face_count=len(primary_faces),
        total_face_count=len(raw_faces),
        face_sharpness=face_sharpness,
        global_sharpness=lap_global,
        eye_open_score=eye_open_score,
        expression_score=expression_score,
        exposure_score=exposure_score,
        raw_quality_score=raw_quality,
        faces=raw_faces,
        blink_face_box=blink_face_box,
        fingerprint=fp,
        analyze_ms=dt_ms,
    )


class BurstCullerSession:
    """Stage 2: Online streaming burst grouping & best-shot selector.

    As photos arrive in capture order:
      - Consecutive frames within `max_gap_sec` AND visual similarity >= `burst_sim_threshold`
        are grouped into the active burst.
      - Whenever the camera moves to a new pose/scene (or time gap exceeds `max_gap_sec`),
        the finished burst is immediately finalized & culled:
          * Closed-eye blinks -> `CULLED_BLINK`
          * Motion-blurred shots -> `CULLED_BLUR`
          * Redundant burst duplicates -> `CULLED_DUPLICATE`
          * Single best shot -> `SELECTED_BEST` (or `SELECTED_BEST_FALLBACK` if all blinked)
    """

    def __init__(
        self,
        max_gap_sec: float = 2.5,
        max_burst_span_sec: float = 5.5,
        max_burst_size: int = 7,
        burst_sim_threshold: float = 0.85,
        drop_single_blink: bool = True,
    ) -> None:
        self.max_gap_sec = max_gap_sec
        self.max_burst_span_sec = max_burst_span_sec
        self.max_burst_size = max_burst_size
        self.burst_sim_threshold = burst_sim_threshold
        self.drop_single_blink = drop_single_blink
        self._active_burst: list[FrameQualityReport] = []
        self._next_burst_id = 1

    def _belongs_to_active_burst(self, rep: FrameQualityReport) -> tuple[bool, float]:
        if not self._active_burst:
            return True, 1.0
        # Prevent over-merging long ceremonies (signing -> raising folders -> handshake) into 1 single shot!
        if len(self._active_burst) >= self.max_burst_size:
            return False, 0.0
        prev = self._active_burst[-1]
        first = self._active_burst[0]
        # An absent/ambiguous capture time may still be quality-scored, but
        # never infer a burst from upload order or thumbnail similarity alone.
        if rep.timestamp is None or prev.timestamp is None or first.timestamp is None:
            return False, 0.0
        if abs(rep.timestamp - prev.timestamp) > self.max_gap_sec:
            return False, 0.0
        if abs(rep.timestamp - first.timestamp) > self.max_burst_span_sec:
            return False, 0.0
        # Isolated frames skipped their unnecessary fingerprint calculation.
        # Fail conservatively as a single frame rather than compare absent data.
        if rep.fingerprint is None or prev.fingerprint is None or first.fingerprint is None:
            return False, 0.0
        # Require strong similarity against BOTH previous frame & burst anchor (stops gradual drift-chaining!)
        sim_prev = float(np.dot(rep.fingerprint, prev.fingerprint))
        sim_first = float(np.dot(rep.fingerprint, first.fingerprint))
        if sim_first < self.burst_sim_threshold - 0.03:
            return False, sim_first
        sim = 0.55 * sim_prev + 0.45 * sim_first
        return sim >= self.burst_sim_threshold, sim

    def _finalize_burst(self, frames: list[FrameQualityReport]) -> dict[str, Any]:
        burst_id = self._next_burst_id
        self._next_burst_id += 1

        max_sharp = max((f.face_sharpness for f in frames), default=1.0)
        decisions: list[dict[str, Any]] = []

        # Compute burst-relative composite score (0..100) for every frame in this burst
        scored: list[tuple[FrameQualityReport, float, float]] = []
        for f in frames:
            rel_sharp = 100.0 * min(1.0, f.face_sharpness / max(max_sharp, 1.0))
            comp = (
                0.45 * f.eye_open_score
                + 0.30 * rel_sharp
                + 0.15 * f.expression_score
                + 0.10 * f.exposure_score
            )
            scored.append((f, comp, rel_sharp))

        if len(frames) == 1:
            f, comp, rel_sharp = scored[0]
            if f.blink_state == "closed" and self.drop_single_blink:
                status = "CULLED_BLINK"
                reason = "single_shot_closed_eye"
            else:
                status = "SELECTED_BEST"
                reason = "single_clean_shot"
            decisions.append(
                {
                    "burst_id": burst_id,
                    "photo_id": f.photo_id,
                    "status": status,
                    "burst_score": round(comp, 1),
                    "rel_sharp_score": round(rel_sharp, 1),
                    "reason": reason,
                    "quality": f.to_public_dict(),
                }
            )
            return {
                "burst_id": burst_id,
                "size": 1,
                "winner_id": f.photo_id if status.startswith("SELECTED") else None,
                "decisions": decisions,
            }

        # Multi-shot burst (>= 2 frames)
        clean_candidates = []
        blur_ids: set[str] = set()
        blink_ids: set[str] = set()
        for f, comp, rel_sharp in scored:
            if f.blink_state == "closed":
                blink_ids.add(f.photo_id)
            elif f.primary_face_count > 0 and f.face_sharpness < 0.42 * max_sharp and f.face_sharpness < 45.0:
                blur_ids.add(f.photo_id)
            else:
                clean_candidates.append((f, comp, rel_sharp))

        all_blinked_fallback = False
        if clean_candidates:
            clean_candidates.sort(key=lambda x: x[1], reverse=True)
            winner_f, winner_score, _ = clean_candidates[0]
        else:
            # Every frame in this burst blinked or blurred -> rescue the least-bad frame with warning!
            all_blinked_fallback = True
            scored_sorted = sorted(scored, key=lambda x: x[1], reverse=True)
            winner_f, winner_score, _ = scored_sorted[0]

        for f, comp, rel_sharp in scored:
            if f.photo_id == winner_f.photo_id:
                status = "SELECTED_BEST_FALLBACK" if all_blinked_fallback else "SELECTED_BEST"
                reason = (
                    f"all_blinked_rescue(score={comp:.1f})"
                    if all_blinked_fallback
                    else f"best_of_{len(frames)}(score={comp:.1f},eyes={f.eye_open_score:.0f},sharp={rel_sharp:.0f})"
                )
            elif f.photo_id in blink_ids:
                status = "CULLED_BLINK"
                reason = f"closed_eye_detected(winner={winner_f.photo_id})"
            elif f.photo_id in blur_ids:
                status = "CULLED_BLUR"
                reason = f"soft_focus({f.face_sharpness:.0f}_vs_{max_sharp:.0f})"
            else:
                status = "CULLED_DUPLICATE"
                reason = f"burst_dup_of_{winner_f.photo_id}({comp:.1f}_vs_{winner_score:.1f})"
            decisions.append(
                {
                    "burst_id": burst_id,
                    "photo_id": f.photo_id,
                    "status": status,
                    "burst_score": round(comp, 1),
                    "rel_sharp_score": round(rel_sharp, 1),
                    "reason": reason,
                    "quality": f.to_public_dict(),
                }
            )

        return {
            "burst_id": burst_id,
            "size": len(frames),
            "winner_id": winner_f.photo_id,
            "all_blinked_fallback": all_blinked_fallback,
            "decisions": decisions,
        }

    def ingest(self, rep: FrameQualityReport) -> list[dict[str, Any]]:
        """Ingests one incoming photo in capture order. Returns 0 or 1 finalized burst dicts."""
        belongs, _ = self._belongs_to_active_burst(rep)
        flushed: list[dict[str, Any]] = []
        if not belongs and self._active_burst:
            flushed.append(self._finalize_burst(self._active_burst))
            self._active_burst = []
        self._active_burst.append(rep)
        return flushed

    def flush(self) -> list[dict[str, Any]]:
        """Flushes any remaining active burst (called on shutter idle timeout or end of stream)."""
        if not self._active_burst:
            return []
        out = [self._finalize_burst(self._active_burst)]
        self._active_burst = []
        return out
