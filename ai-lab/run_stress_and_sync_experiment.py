"""Experiment 11 (Route A):
Part 1: 18-image Stress Blind Test (6 deep/dark-skin portraits + 6 multi-skin-tone frames +
        6 extreme-DR/backlit shots — 100% unseen in earlier experiments) at 1920px with Engine V4.2.
Part 2: 3 real consecutive same-scene burst sequences (6 frames each = 18 frames), comparing
        Independent V4.2 vs Online-Streaming Scene-Synced V4.2 vs Manual on frame-to-frame
        color/exposure stability (std(b*), std(L*), max adjacent jump) and visual strip sheets.
"""
from __future__ import annotations

import argparse
import html
import json
import time
from datetime import datetime
from pathlib import Path
from typing import Any

import cv2
import numpy as np
from PIL import ExifTags, Image, ImageDraw, ImageFont

from diagnose_pairs import align_orig_to_ret
from retouch_v3 import (
    SceneSyncSession,
    apply_conservative_crop,
    default_vivo_mwc_profile,
    predict_v3_params,
    quality_control_check,
    render_v3,
)
from run_mwc_vivo_experiment import pair_mwc_vivo, read_iso
from run_v3_experiment import load_srgb_u8, measure_face_l_list


def read_timestamp(path: Path) -> float | None:
    try:
        with Image.open(path) as im:
            ex = im.getexif()
            sub = ex.get_ifd(ExifTags.IFD.Exif) if ex else {}
            s = str(sub.get(36867) or ex.get(306) or "").strip()
            return datetime.strptime(s, "%Y:%m:%d %H:%M:%S").timestamp() if s else None
    except Exception:
        return None


def measure_frame_tone(rgb_u8: np.ndarray) -> tuple[float, float, float]:
    """Returns (median_L*, neutral_b*, neutral_a*) for sequence consistency metrics."""
    small = cv2.resize(rgb_u8, (320, 214), interpolation=cv2.INTER_AREA).astype(np.float32) / 255.0
    lab = cv2.cvtColor(small, cv2.COLOR_RGB2LAB)
    L, A, B = lab[..., 0], lab[..., 1], lab[..., 2]
    chroma = np.hypot(A, B)
    nm = (L > 26.0) & (L < 92.0) & (chroma < 22.0) & (B > -12.0)
    if float(nm.mean()) < 0.10:
        nm = (L > 20.0) & (L < 92.0)
    return float(np.median(L)), float(np.median(B[nm])), float(np.median(A[nm]))


def aligned_de(img_a: np.ndarray, img_ref: np.ndarray) -> float | None:
    sc = 1280.0 / float(max(img_a.shape[:2]))
    a12 = cv2.resize(img_a, (int(round(img_a.shape[1] * sc)), int(round(img_a.shape[0] * sc))), interpolation=cv2.INTER_AREA)
    al = align_orig_to_ret(a12, img_ref)
    if al is None:
        return None
    aw, valid, _ = al
    la = cv2.cvtColor(cv2.GaussianBlur(aw.astype(np.float32) / 255.0, (0, 0), 3), cv2.COLOR_RGB2LAB)
    lr = cv2.cvtColor(cv2.GaussianBlur(img_ref.astype(np.float32) / 255.0, (0, 0), 3), cv2.COLOR_RGB2LAB)
    return round(float(np.linalg.norm((la - lr)[valid], axis=1).mean()), 2)


def run_single_v42(
    orig_1920: np.ndarray,
    yunet_path: Path,
    brand_profile: Any,
    iso: int | None,
    sync_session: SceneSyncSession | None = None,
    timestamp: float | None = None,
) -> tuple[np.ndarray, np.ndarray, dict[str, Any], dict[str, Any], dict[str, Any], float, bool]:
    t0 = time.perf_counter()
    params = predict_v3_params(
        orig_1920,
        yunet_path=yunet_path,
        preset_name="clean_tech_cool",
        iso=iso,
        brand_profile=brand_profile,
        enable_crop_2a=True,
    )
    if sync_session is not None:
        params = sync_session.sync_params(orig_1920, params, timestamp=timestamp)
    crop_saved = params.get("crop")
    params_nocrop = {**params, "crop": {**(crop_saved or {}), "applied": False}}
    out_uncropped, dbg = render_v3(orig_1920, params_nocrop, brand_profile=brand_profile)
    qc = quality_control_check(orig_1920, out_uncropped)
    fb = False
    if not qc["passed"] and qc.get("clip_increase_pct", 0.0) > 5.5:
        fb = True
        params["global"]["exposure_ev"] = round(params["global"]["exposure_ev"] - 0.14, 3)
        params["global"]["highlights"] = round(max(-55.0, params["global"]["highlights"] - 14.0), 1)
        params["qc_fallback_applied"] = True
        params_nocrop = {**params, "crop": {**(crop_saved or {}), "applied": False}}
        out_uncropped, dbg = render_v3(orig_1920, params_nocrop, brand_profile=brand_profile)
        qc = quality_control_check(orig_1920, out_uncropped)
    out_final = apply_conservative_crop(out_uncropped, crop_saved) if (crop_saved and crop_saved.get("applied")) else out_uncropped
    ms = round((time.perf_counter() - t0) * 1000.0, 1)
    return out_final, out_uncropped, params, dbg, qc, ms, fb


def crop_face(img_u8: np.ndarray, box: list[int], ref_hw: tuple[int, int], tile: int = 230) -> Image.Image:
    rh, rw = ref_hw
    ih, iw = img_u8.shape[:2]
    bx0, by0, bx1, by1 = [float(v) for v in box]
    cx, cy = 0.5 * (bx0 + bx1) / rw, 0.5 * (by0 + by1) / rh
    side = max(bx1 - bx0, by1 - by0) * 1.95
    x0 = max(0, int(round((cx - 0.5 * side / rw) * iw)))
    y0 = max(0, int(round((cy - 0.5 * side / rh) * ih)))
    x1 = min(iw, int(round((cx + 0.5 * side / rw) * iw)))
    y1 = min(ih, int(round((cy + 0.5 * side / rh) * ih)))
    return Image.fromarray(img_u8[y0:max(y0 + 16, y1), x0:max(x0 + 16, x1)]).resize((tile, tile), Image.Resampling.LANCZOS)


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--out", type=Path, default=Path("ai-lab/private/experiment11_stress"))
    parser.add_argument("--stress-only", action="store_true")
    args = parser.parse_args()

    root = Path("/Volumes/My Book/2026Mar MWC Vivo")
    out_dir = args.out
    (out_dir / "img").mkdir(parents=True, exist_ok=True)
    yunet = Path("ai-lab/private/yunet.onnx")
    bp = default_vivo_mwc_profile(Path("ai-lab/private/vivo_brand_logo.png"))

    by_cat, _ = pair_mwc_vivo(root)
    by_name: dict[str, tuple[str, Path, Path]] = {}
    for cat, plist in by_cat.items():
        for op, rp in plist:
            by_name[op.name] = (cat, op, rp)

    # ------------------------------------------------------------------
    # PART 1: 18 Unseen Stress Blind Test Shots
    # ------------------------------------------------------------------
    stress_spec = [
        ("DeepSkin", "YAO_4468.JPG"),
        ("DeepSkin", "YAO_3220.JPG"),
        ("DeepSkin", "YAO_4177.JPG"),
        ("DeepSkin", "DZW_7648.JPG"),
        ("DeepSkin", "YAO_2336.JPG"),
        ("DeepSkin", "YAO_4753.JPG"),
        ("MultiTone", "YAO_5994.JPG"),
        ("MultiTone", "YAO_2026.JPG"),
        ("MultiTone", "YAO_2046.JPG"),
        ("MultiTone", "DZW_6147.JPG"),
        ("MultiTone", "YAO_5562.JPG"),
        ("MultiTone", "DZW_7358.JPG"),
        ("ExtremeLight", "YAO_2401.JPG"),
        ("ExtremeLight", "YAO_6181.JPG"),
        ("ExtremeLight", "DZW_5589.JPG"),
        ("ExtremeLight", "DZW_6019.JPG"),
        ("ExtremeLight", "YAO_4951.JPG"),
        ("ExtremeLight", "YAO_5587.JPG"),
    ]

    print("=== PART 1: 18-Image Stress Blind Test (Engine V4.3) ===", flush=True)
    stress_rows: list[dict[str, Any]] = []
    face_tiles: list[tuple[str, Image.Image, Image.Image, Image.Image]] = []

    for bucket, fname in stress_spec:
        if fname not in by_name:
            print(f"  [skip missing] {fname}")
            continue
        cat, orig_p, ret_p = by_name[fname]
        orig_1920 = load_srgb_u8(orig_p, 1920)
        ret_1280 = load_srgb_u8(ret_p, 1280)
        iso = read_iso(orig_p)

        out_final, out_uncrop, params, dbg, qc, ms, fb = run_single_v42(orig_1920, yunet, bp, iso)
        de_o = aligned_de(orig_1920, ret_1280)
        de_v = aligned_de(out_uncrop, ret_1280)
        face_ls = measure_face_l_list(out_uncrop, params["subjects"])

        stem = f"stress_{bucket}_{orig_p.stem}"
        for tag, arr in (("orig", orig_1920), ("v42", out_final), ("man", ret_1280)):
            im = Image.fromarray(arr)
            im.thumbnail((960, 960), Image.Resampling.LANCZOS)
            im.save(out_dir / f"img/{stem}_{tag}.jpg", quality=90)

        inc = [s for s in params["subjects"] if s["included"]]
        bands = [f"{s.get('skin_tone_band')}:{s['face_l_before']}->{face_ls[i]}(+{s['fill_ev']:.2f})" for i, s in enumerate(inc) if i < len(face_ls)]
        print(
            f"  [{bucket:12s}] {fname:12s} | {params['scene']['type']:20s} | {ms:5.0f}ms fb={int(fb)} | "
            f"EV={params['global']['exposure_ev']:+.2f} T={params['global']['temperature_shift']:+.0f} | "
            f"QC={'OK' if qc['passed'] else qc['warnings']} | dE:{de_o}->{de_v} | faces={bands[:3]}",
            flush=True,
        )

        # Pick diverse/interesting faces (especially deep/tan_brown + contrast pair in same frame!)
        if bucket in ("DeepSkin", "MultiTone") and inc:
            # Sort to include darkest skin band first, plus brightest if multi-tone!
            indexed = list(enumerate(inc))
            indexed.sort(key=lambda t: t[1]["face_l_before"])
            picks = [indexed[0]]
            if len(indexed) >= 2 and (indexed[-1][1]["face_l_before"] - indexed[0][1]["face_l_before"]) >= 16.0:
                picks.append(indexed[-1])
            for fi, s in picks:
                if len(face_tiles) >= 12:
                    break
                after_l = face_ls[fi] if fi < len(face_ls) else 0.0
                lbl = (
                    f"[{bucket}] {fname} #{s['id']} [{s.get('skin_tone_band')}] ITA={s.get('ita_norm_deg'):+.0f} | "
                    f"L* {s['face_l_before']}->{after_l} (tgt {s['face_l_target']}) | "
                    f"fill+{s['fill_ev']:.2f} eq+{s.get('shadow_eq_ev',0):.2f} hot{s.get('hotspot_tame_ev',0):+.2f}"
                )
                ref_hw = orig_1920.shape[:2]
                face_tiles.append(
                    (
                        lbl,
                        crop_face(orig_1920, s["box"], ref_hw),
                        crop_face(out_uncrop, s["box"], ref_hw),
                        crop_face(ret_1280, s["box"], ref_hw),
                    )
                )

        stress_rows.append(
            {
                "bucket": bucket,
                "category": cat,
                "name": fname,
                "ms": ms,
                "fallback": fb,
                "qc": qc,
                "de_orig": de_o,
                "de_v42": de_v,
                "face_ls": face_ls,
                "params": params,
                "img_orig": f"img/{stem}_orig.jpg",
                "img_v42": f"img/{stem}_v42.jpg",
                "img_man": f"img/{stem}_man.jpg",
            }
        )

    # Save 2 overview sheets (9 rows each) + diverse 1:1 face sheet
    try:
        font = ImageFont.truetype("/System/Library/Fonts/Helvetica.ttc", 15)
    except Exception:
        font = ImageFont.load_default()

    for pidx, chunk in enumerate([stress_rows[:9], stress_rows[9:]], start=1):
        if not chunk:
            continue
        cell_w, cell_h = 940, 224
        sheet = Image.new("RGB", (cell_w + 20, len(chunk) * cell_h + 20), "#101217")
        draw = ImageDraw.Draw(sheet)
        for idx, r in enumerate(chunk):
            y0 = 10 + idx * cell_h
            g = r["params"]["global"]
            inc = [s for s in r["params"]["subjects"] if s["included"]]
            band_str = ",".join(sorted({str(s.get("skin_tone_band")) for s in inc})) if inc else "none"
            title = (
                f"[{r['bucket']}] {r['name']} | {r['params']['scene']['type']} | EV {g['exposure_ev']:+.2f} T {g['temperature_shift']:+.0f} | "
                f"bands:{band_str} | {r['ms']:.0f}ms | dE {r['de_orig']}->{r['de_v42']}"
            )
            draw.text((14, y0 + 2), title, fill="#e6eaf2", font=font)
            for col, k in enumerate(("img_orig", "img_v42", "img_man")):
                im = Image.open(out_dir / r[k])
                im.thumbnail((300, 186), Image.Resampling.LANCZOS)
                sheet.paste(im, (14 + col * 310, y0 + 26))
        sheet.save(out_dir / f"overview_part{pidx}.jpg", quality=90)

    if face_tiles:
        tile = 230
        row_h = tile + 34
        fsheet = Image.new("RGB", (tile * 3 + 40, len(face_tiles) * row_h + 20), "#0f1218")
        draw = ImageDraw.Draw(fsheet)
        for idx, (lbl, im_o, im_v, im_m) in enumerate(face_tiles):
            y0 = 10 + idx * row_h
            draw.text((12, y0), lbl, fill="#e6eaf2", font=font)
            for ci, (cname, im) in enumerate((("1. Original", im_o), ("2. V4.3", im_v), ("3. Manual", im_m))):
                x0 = 12 + ci * (tile + 8)
                fsheet.paste(im, (x0, y0 + 24))
                draw.rectangle([x0, y0 + 24, x0 + 96, y0 + 44], fill="#0b0d12")
                draw.text((x0 + 5, y0 + 25), cname, fill="#5ce1e6", font=font)
        fsheet.save(out_dir / "diverse_faces_1to1.jpg", quality=92)

    if args.stress_only:
        stress_summary = {
            "count": len(stress_rows),
            "avg_ms": round(float(np.mean([r["ms"] for r in stress_rows])), 1),
            "p95_ms": round(float(np.percentile([r["ms"] for r in stress_rows], 95)), 1),
            "qc_pass_count": sum(1 for r in stress_rows if r["qc"]["passed"]),
            "fallback_count": sum(1 for r in stress_rows if r["fallback"]),
            "avg_de_orig": round(float(np.mean([r["de_orig"] for r in stress_rows if r["de_orig"] is not None])), 2),
            "avg_de_v42": round(float(np.mean([r["de_v42"] for r in stress_rows if r["de_v42"] is not None])), 2),
        }
        (out_dir / "results.json").write_text(
            json.dumps({"stress_summary": stress_summary, "stress_rows": stress_rows, "burst_results": []}, ensure_ascii=False, indent=2),
            encoding="utf-8",
        )
        print("\nStress Summary:", json.dumps(stress_summary, ensure_ascii=False), flush=True)
        print(f"Saved visual outputs under {out_dir}", flush=True)
        return

    # ------------------------------------------------------------------
    # PART 2: 3 Real Consecutive Same-Scene Burst Sequences (6 frames each)
    # ------------------------------------------------------------------
    print("\n=== PART 2: Same-Scene Burst Consistency (Independent vs Scene-Synced V4.3) ===", flush=True)
    # Pick 3 distinct real burst sequences by category & directory
    seq_targets = [
        ("Seq1_Signing", "SigningSpecials", "100CANON", "YAO_2805.JPG", 6),
        ("Seq2_Leaders_Han", "vivoLeaders", "han4浩", "DZW_6815.JPG", 6),
        ("Seq3_Experience", "ExperienceArea", "100CANON", "YAO_6198.JPG", 6),
    ]

    burst_results: list[dict[str, Any]] = []
    strip_blocks: list[tuple[str, list[tuple[str, list[Image.Image]]]]] = []

    for seq_name, cat, pdir, start_name, count in seq_targets:
        pool = [(op, rp, read_timestamp(op)) for op, rp in by_cat.get(cat, []) if op.parent.name == pdir]
        pool = [x for x in pool if x[2] is not None]
        pool.sort(key=lambda x: x[2])
        start_idx = next((i for i, x in enumerate(pool) if x[0].name == start_name), 0)
        frames = pool[start_idx : start_idx + count]

        sync_session = SceneSyncSession()
        orig_tones, ind_tones, sync_tones, man_tones = [], [], [], []
        ind_des, sync_des = [], []
        ind_imgs, sync_imgs, orig_imgs, man_imgs = [], [], [], []
        frame_logs = []

        for op, rp, ts in frames:
            orig_1920 = load_srgb_u8(op, 1920)
            ret_1280 = load_srgb_u8(rp, 1280)
            iso = read_iso(op)

            out_ind, unc_ind, p_ind, _, qc_i, ms_i, _ = run_single_v42(orig_1920, yunet, bp, iso, sync_session=None)
            out_syn, unc_syn, p_syn, _, qc_s, ms_s, _ = run_single_v42(
                orig_1920, yunet, bp, iso, sync_session=sync_session, timestamp=ts
            )

            orig_tones.append(measure_frame_tone(orig_1920))
            ind_tones.append(measure_frame_tone(unc_ind))
            sync_tones.append(measure_frame_tone(unc_syn))
            man_tones.append(measure_frame_tone(ret_1280))

            di = aligned_de(unc_ind, ret_1280)
            ds = aligned_de(unc_syn, ret_1280)
            if di is not None:
                ind_des.append(di)
            if ds is not None:
                sync_des.append(ds)

            for arr, lst in ((orig_1920, orig_imgs), (out_ind, ind_imgs), (out_syn, sync_imgs), (ret_1280, man_imgs)):
                im = Image.fromarray(arr)
                im.thumbnail((220, 150), Image.Resampling.LANCZOS)
                lst.append(im)

            ss = p_syn.get("scene_sync", {})
            frame_logs.append(
                {
                    "name": op.name,
                    "cluster_id": ss.get("cluster_id"),
                    "sim": ss.get("similarity"),
                    "raw_temp": ss.get("raw_temp"),
                    "synced_temp": ss.get("synced_temp"),
                    "raw_ev": ss.get("raw_ev"),
                    "synced_ev": ss.get("synced_ev"),
                    "ms_sync": ms_s,
                    "de_ind": di,
                    "de_sync": ds,
                }
            )
            print(
                f"  [{seq_name}] {op.name:12s} | cl#{ss.get('cluster_id')} sim={ss.get('similarity')} | "
                f"T:{ss.get('raw_temp'):+.0f}->{ss.get('synced_temp'):+.0f} EV:{ss.get('raw_ev'):+.2f}->{ss.get('synced_ev'):+.2f} | "
                f"dE ind={di} sync={ds}",
                flush=True,
            )

        def _seq_stats(tones: list[tuple[float, float, float]]) -> dict[str, float]:
            arr = np.asarray(tones, dtype=np.float32)
            adj = np.abs(np.diff(arr, axis=0))
            return {
                "std_l": round(float(np.std(arr[:, 0])), 2),
                "std_b": round(float(np.std(arr[:, 1])), 2),
                "std_a": round(float(np.std(arr[:, 2])), 2),
                "max_jump_l": round(float(np.max(adj[:, 0])), 2) if len(adj) else 0.0,
                "max_jump_b": round(float(np.max(adj[:, 1])), 2) if len(adj) else 0.0,
            }

        st_orig = _seq_stats(orig_tones)
        st_ind = _seq_stats(ind_tones)
        st_sync = _seq_stats(sync_tones)
        st_man = _seq_stats(man_tones)
        res = {
            "seq_name": seq_name,
            "count": len(frames),
            "clusters_created": len(sync_session.clusters),
            "stats_orig": st_orig,
            "stats_ind": st_ind,
            "stats_sync": st_sync,
            "stats_man": st_man,
            "avg_de_ind": round(float(np.mean(ind_des)), 2) if ind_des else None,
            "avg_de_sync": round(float(np.mean(sync_des)), 2) if sync_des else None,
            "frames": frame_logs,
        }
        burst_results.append(res)
        header = (
            f"{seq_name} ({len(frames)} frames, {len(sync_session.clusters)} cluster) | "
            f"std(b*): Ind {st_ind['std_b']} -> Sync {st_sync['std_b']} (Man {st_man['std_b']}) | "
            f"std(L*): Ind {st_ind['std_l']} -> Sync {st_sync['std_l']} (Man {st_man['std_l']}) | "
            f"dE: {res['avg_de_ind']} -> {res['avg_de_sync']}"
        )
        print("  SUMMARY:", header, flush=True)
        strip_blocks.append(
            (
                header,
                [
                    ("Orig", orig_imgs),
                    ("Ind V4.2", ind_imgs),
                    ("Sync V4.2", sync_imgs),
                    ("Manual", man_imgs),
                ],
            )
        )

    # Render visual burst consistency strip sheet
    tw, th = 220, 148
    row_gap = 6
    block_h = 28 + 4 * (th + row_gap) + 18
    bsheet = Image.new("RGB", (92 + 6 * (tw + 6) + 16, len(strip_blocks) * block_h + 20), "#0f1218")
    draw = ImageDraw.Draw(bsheet)
    for bidx, (hdr, rows_im) in enumerate(strip_blocks):
        by0 = 10 + bidx * block_h
        draw.text((12, by0), hdr, fill="#5ce1e6", font=font)
        for ridx, (rlbl, ims) in enumerate(rows_im):
            ry0 = by0 + 26 + ridx * (th + row_gap)
            draw.text((12, ry0 + th // 2 - 8), rlbl, fill="#e6eaf2", font=font)
            for cidx, im in enumerate(ims):
                bsheet.paste(im, (92 + cidx * (tw + 6), ry0))
    bsheet.save(out_dir / "burst_sync_strips.jpg", quality=91)

    # Save summary JSON
    stress_summary = {
        "count": len(stress_rows),
        "avg_ms": round(float(np.mean([r["ms"] for r in stress_rows])), 1),
        "p95_ms": round(float(np.percentile([r["ms"] for r in stress_rows], 95)), 1),
        "qc_pass_count": sum(1 for r in stress_rows if r["qc"]["passed"]),
        "fallback_count": sum(1 for r in stress_rows if r["fallback"]),
        "avg_de_orig": round(float(np.mean([r["de_orig"] for r in stress_rows if r["de_orig"] is not None])), 2),
        "avg_de_v42": round(float(np.mean([r["de_v42"] for r in stress_rows if r["de_v42"] is not None])), 2),
    }
    (out_dir / "results.json").write_text(
        json.dumps({"stress_summary": stress_summary, "stress_rows": stress_rows, "burst_results": burst_results}, ensure_ascii=False, indent=2),
        encoding="utf-8",
    )
    print("\nStress Summary:", json.dumps(stress_summary, ensure_ascii=False), flush=True)
    print(f"Saved visual outputs under {out_dir}", flush=True)


if __name__ == "__main__":
    main()
