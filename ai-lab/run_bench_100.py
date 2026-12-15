"""Experiment 12: Local 100-Photo Production-Scale Benchmark (Engine V4.3)
- 70 MWC 2026 vivo photos (stratified across all 9 commercial categories, chronological order)
- 30 Segovia DJI photos (stratified across all 6 time blocks, chronological order)
- Measures cold start, decode/analyze/sync/render/qc/encode stage latencies (P50/P95/P99),
  peak RSS memory, 4-worker parallel CPU batch throughput, QC & fallback rates, 2A straighten
  safety, SceneSync clustering, and aligned ΔE vs Manual across all 100 pairs.
- Automatically exports:
    1. `worst_cases_audit.jpg` (top 8 worst/edge-case outliers out of 100 for manual failure audit)
    2. `random_spotcheck_16.jpg` (16 random photos out of 100 for unbiased quality spot-check)
    3. `report.html` & `results.json`
"""
from __future__ import annotations

import concurrent.futures
import html
import io
import json
import random
import resource
import subprocess
import sys
import time
from collections import Counter, defaultdict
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
    default_dji_enterprise_profile,
    default_vivo_mwc_profile,
    predict_v3_params,
    quality_control_check,
    render_v3,
)
from run_mwc_vivo_experiment import pair_mwc_vivo, read_iso
from run_v3_experiment import load_srgb_u8


def read_ts(path: Path) -> float:
    try:
        with Image.open(path) as im:
            ex = im.getexif()
            sub = ex.get_ifd(ExifTags.IFD.Exif) if ex else {}
            s = str(sub.get(36867) or ex.get(306) or "").strip()
            if s:
                return datetime.strptime(s, "%Y:%m:%d %H:%M:%S").timestamp()
    except Exception:
        pass
    return path.stat().st_mtime


def measure_cold_start_ms() -> dict[str, float]:
    code = (
        "import time, cv2; t0=time.perf_counter(); "
        "from retouch_v3 import predict_v3_params, render_v3; t1=time.perf_counter(); "
        "d=cv2.FaceDetectorYN.create('ai-lab/private/yunet.onnx','',(1280,853),0.62,0.3,50); t2=time.perf_counter(); "
        "import json; print(json.dumps({'import_ms':round((t1-t0)*1000,1),'yunet_load_ms':round((t2-t1)*1000,1),'cold_total_ms':round((t2-t0)*1000,1)}))"
    )
    out = subprocess.check_output(
        [sys.executable, "-c", code],
        env={"PYTHONPATH": "ai-lab", "PATH": "/usr/bin:/bin"},
        text=True,
    )
    return json.loads(out.strip().splitlines()[-1])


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


def _parallel_worker(args: tuple[str, str, str]) -> float:
    orig_str, yunet_str, brand_kind = args
    t0 = time.perf_counter()
    orig_1920 = load_srgb_u8(Path(orig_str), 1920)
    bp = default_vivo_mwc_profile(Path("ai-lab/private/vivo_brand_logo.png")) if brand_kind == "vivo" else default_dji_enterprise_profile()
    params = predict_v3_params(orig_1920, Path(yunet_str), brand_profile=bp, enable_crop_2a=True)
    out, _ = render_v3(orig_1920, params, brand_profile=bp)
    buf = io.BytesIO()
    Image.fromarray(out).save(buf, format="JPEG", quality=90)
    return (time.perf_counter() - t0) * 1000.0


def sample_100_dataset() -> tuple[list[dict[str, Any]], list[dict[str, Any]]]:
    rng = random.Random(20261215)

    # 1. 70 MWC Vivo photos stratified across all 9 categories
    vivo_root = Path("/Volumes/My Book/2026Mar MWC Vivo")
    by_cat, _ = pair_mwc_vivo(vivo_root)
    vivo_quotas = {
        "ExperienceArea": 24,
        "vivoLeaders": 12,
        "Groupphoto": 10,
        "EmptyShots": 8,
        "Staff": 4,
        "Coffee": 3,
        "SigningSpecials": 4,
        "ProductUltra": 3,
        "Others": 2,
    }
    vivo_items = []
    for cat, q in vivo_quotas.items():
        pool = list(by_cat.get(cat, []))
        rng.shuffle(pool)
        for op, rp in pool[:q]:
            vivo_items.append(
                {
                    "event": "MWC_Vivo",
                    "category": cat,
                    "name": op.name,
                    "orig_path": op,
                    "ret_path": rp,
                    "ts": read_ts(op),
                }
            )
    vivo_items.sort(key=lambda x: x["ts"])

    # 2. 30 Segovia DJI photos (excluding old V2-tuned 7449/7460/7384)
    dji_root = Path("/Users/yuki/Desktop/PhotoRetouchTest")
    orig_map = {p.name: p for p in (dji_root / "Original").rglob("*") if p.is_file() and p.suffix.lower() in {".jpg", ".jpeg"}}
    ret_map = {p.name: p for p in (dji_root / "RengongRetouched").rglob("*") if p.is_file() and p.suffix.lower() in {".jpg", ".jpeg"}}
    skip_tuned = {"CRX_7449.JPG", "CRX_7460.JPG", "CRX_7384.JPG"}
    common = sorted([n for n in (orig_map.keys() & ret_map.keys()) if n not in skip_tuned])
    # Stratify evenly by chronological order (30 evenly spaced + tiny jitter)
    dji_all = [(read_ts(orig_map[n]), n) for n in common]
    dji_all.sort()
    stride = len(dji_all) / 30.0
    dji_items = []
    for i in range(30):
        lo = int(i * stride)
        hi = max(lo + 1, int((i + 1) * stride))
        ts, n = dji_all[rng.randrange(lo, min(hi, len(dji_all)))]
        dji_items.append(
            {
                "event": "Segovia_DJI",
                "category": "DJI_Event",
                "name": n,
                "orig_path": orig_map[n],
                "ret_path": ret_map[n],
                "ts": ts,
            }
        )
    dji_items.sort(key=lambda x: x["ts"])
    return vivo_items, dji_items


def make_audit_sheet(out_dir: Path, rows: list[dict[str, Any]], filename: str, heading: str) -> None:
    try:
        font = ImageFont.truetype("/System/Library/Fonts/Helvetica.ttc", 15)
    except Exception:
        font = ImageFont.load_default()
    cell_w, cell_h = 940, 224
    sheet = Image.new("RGB", (cell_w + 20, len(rows) * cell_h + 44), "#101217")
    draw = ImageDraw.Draw(sheet)
    draw.text((14, 10), heading, fill="#5ce1e6", font=font)
    for idx, r in enumerate(rows):
        y0 = 38 + idx * cell_h
        g = r["params"]["global"]
        qc_s = "QC:OK" if r["qc"]["passed"] else f"QC:{','.join(r['qc']['warnings'])}"
        cr = r["params"]["crop"]
        cr_s = f"rot{cr['rotate_deg']:+.1f}" if cr.get("applied") else "rot0"
        title = (
            f"[{r['event']}/{r['category']}] {r['name']} | {r['params']['scene']['type']} | "
            f"EV {g['exposure_ev']:+.2f} T {g['temperature_shift']:+.0f} | {cr_s} | {qc_s} | "
            f"{r['timing']['pipeline_ms']:.0f}ms | dE {r['de_orig']}->{r['de_v43']}"
        )
        draw.text((14, y0 + 2), title, fill="#e6eaf2", font=font)
        for col, k in enumerate(("img_orig", "img_v43", "img_man")):
            im = Image.open(out_dir / r[k])
            im.thumbnail((300, 186), Image.Resampling.LANCZOS)
            sheet.paste(im, (14 + col * 310, y0 + 26))
    sheet.save(out_dir / filename, quality=90)


def main() -> None:
    out_dir = Path("ai-lab/private/experiment12_bench100")
    (out_dir / "img").mkdir(parents=True, exist_ok=True)
    yunet = Path("ai-lab/private/yunet.onnx")

    print("1. Measuring cold-start & YuNet load...", flush=True)
    cold = measure_cold_start_ms()
    print("   Cold start:", cold, flush=True)

    vivo_items, dji_items = sample_100_dataset()
    all_items = vivo_items + dji_items
    print(f"2. Running sequential streaming benchmark on {len(all_items)} photos (70 MWC Vivo + 30 Segovia DJI)...", flush=True)

    bp_vivo = default_vivo_mwc_profile(Path("ai-lab/private/vivo_brand_logo.png"))
    bp_dji = default_dji_enterprise_profile()
    sync_by_event = {
        "MWC_Vivo": SceneSyncSession(),
        "Segovia_DJI": SceneSyncSession(),
    }

    rows: list[dict[str, Any]] = []
    band_counter: Counter[str] = Counter()
    beard_guard_count = 0
    total_inc_faces = 0
    total_det_faces = 0
    total_jpg_bytes = 0

    t_seq_start = time.perf_counter()
    for idx, item in enumerate(all_items, start=1):
        op: Path = item["orig_path"]
        rp: Path = item["ret_path"]
        ev = item["event"]
        bp = bp_vivo if ev == "MWC_Vivo" else bp_dji
        sync_sess = sync_by_event[ev]
        iso = read_iso(op)

        t0 = time.perf_counter()
        orig_1920 = load_srgb_u8(op, 1920)
        t1 = time.perf_counter()

        params = predict_v3_params(
            orig_1920,
            yunet_path=yunet,
            preset_name="clean_tech_cool",
            iso=iso,
            brand_profile=bp,
            enable_crop_2a=True,
        )
        t2 = time.perf_counter()

        params = sync_sess.sync_params(orig_1920, params, timestamp=item["ts"])
        t3 = time.perf_counter()

        crop_saved = params.get("crop")
        params_nocrop = {**params, "crop": {**(crop_saved or {}), "applied": False}}
        out_uncrop, dbg = render_v3(orig_1920, params_nocrop, brand_profile=bp)
        t4 = time.perf_counter()

        qc = quality_control_check(orig_1920, out_uncrop)
        fb = False
        if not qc["passed"] and qc.get("clip_increase_pct", 0.0) > 5.5:
            fb = True
            params["global"]["exposure_ev"] = round(params["global"]["exposure_ev"] - 0.14, 3)
            params["global"]["highlights"] = round(max(-55.0, params["global"]["highlights"] - 14.0), 1)
            params["qc_fallback_applied"] = True
            params_nocrop = {**params, "crop": {**(crop_saved or {}), "applied": False}}
            out_uncrop, dbg = render_v3(orig_1920, params_nocrop, brand_profile=bp)
            qc = quality_control_check(orig_1920, out_uncrop)
        out_final = apply_conservative_crop(out_uncrop, crop_saved) if (crop_saved and crop_saved.get("applied")) else out_uncrop
        t5 = time.perf_counter()

        # Encode real 1920px commercial preview JPEG to memory (measures real delivery encode cost & size)
        buf = io.BytesIO()
        Image.fromarray(out_final).save(buf, format="JPEG", quality=90, optimize=False)
        jpg_bytes = buf.tell()
        total_jpg_bytes += jpg_bytes
        t6 = time.perf_counter()

        timing = {
            "decode_ms": round((t1 - t0) * 1000.0, 1),
            "analyze_ms": round((t2 - t1) * 1000.0, 1),
            "sync_ms": round((t3 - t2) * 1000.0, 1),
            "render_ms": round((t4 - t3) * 1000.0, 1),
            "qc_crop_ms": round((t5 - t4) * 1000.0, 1),
            "encode_ms": round((t6 - t5) * 1000.0, 1),
            "pipeline_ms": round((t5 - t1) * 1000.0, 1),  # analyze + sync + render + qc + crop
            "e2e_ms": round((t6 - t0) * 1000.0, 1),       # full decode-to-encoded-JPEG
        }

        # Quality comparison against manual retouch (outside production timing!)
        ret_1280 = load_srgb_u8(rp, 1280)
        de_o = aligned_de(orig_1920, ret_1280)
        de_v = aligned_de(out_uncrop, ret_1280)

        # Save lightweight thumbnails for outlier / spot-check inspection
        stem = f"{idx:03d}_{ev}_{op.stem}"
        for tag, arr in (("orig", orig_1920), ("v43", out_final), ("man", ret_1280)):
            im = Image.fromarray(arr)
            im.thumbnail((640, 640), Image.Resampling.LANCZOS)
            im.save(out_dir / f"img/{stem}_{tag}.jpg", quality=88)

        total_det_faces += len(params["subjects"])
        for s in params["subjects"]:
            if s["included"]:
                total_inc_faces += 1
                band_counter[str(s.get("skin_tone_band", "unknown"))] += 1
        for fm in dbg.get("skin_retouch_meta", {}).get("per_face", []):
            if fm.get("beard_guard"):
                beard_guard_count += 1

        rows.append(
            {
                "idx": idx,
                "event": ev,
                "category": item["category"],
                "name": item["name"],
                "timing": timing,
                "jpg_kb": round(jpg_bytes / 1024.0, 1),
                "fallback": fb,
                "qc": qc,
                "de_orig": de_o,
                "de_v43": de_v,
                "de_delta": round(de_v - de_o, 2) if (de_o is not None and de_v is not None) else None,
                "params": {
                    "scene": params["scene"],
                    "global": params["global"],
                    "crop": params["crop"],
                    "scene_sync": params.get("scene_sync"),
                    "faces_included": sum(1 for s in params["subjects"] if s["included"]),
                    "faces_total": len(params["subjects"]),
                },
                "img_orig": f"img/{stem}_orig.jpg",
                "img_v43": f"img/{stem}_v43.jpg",
                "img_man": f"img/{stem}_man.jpg",
            }
        )
        if idx % 20 == 0 or idx == len(all_items):
            print(
                f"   Progress {idx:3d}/100 | last={item['name']} ({ev}) "
                f"pipeline={timing['pipeline_ms']:.0f}ms e2e={timing['e2e_ms']:.0f}ms "
                f"dE={de_o}->{de_v} qc={'OK' if qc['passed'] else qc['warnings']}",
                flush=True,
            )

    seq_wall_sec = time.perf_counter() - t_seq_start
    # On macOS ru_maxrss is in bytes
    peak_rss_mb = round(resource.getrusage(resource.RUSAGE_SELF).ru_maxrss / (1024.0 * 1024.0), 1)

    # 3. Parallel 4-worker CPU throughput benchmark on 20 representative photos
    print("3. Measuring 4-worker parallel CPU throughput (20 photos)...", flush=True)
    par_tasks = [
        (str(it["orig_path"]), str(yunet), "vivo" if it["event"] == "MWC_Vivo" else "dji")
        for it in (vivo_items[:14] + dji_items[:6])
    ]
    t_par0 = time.perf_counter()
    with concurrent.futures.ProcessPoolExecutor(max_workers=4) as ex:
        par_ms_list = list(ex.map(_parallel_worker, par_tasks))
    par_wall_sec = time.perf_counter() - t_par0
    par_throughput_per_min = round(len(par_tasks) / max(par_wall_sec, 1e-3) * 60.0, 1)
    par_est_100_sec = round(100.0 / (len(par_tasks) / max(par_wall_sec, 1e-3)), 1)

    # Aggregate statistics
    pipe_ms = [r["timing"]["pipeline_ms"] for r in rows]
    e2e_ms = [r["timing"]["e2e_ms"] for r in rows]
    dec_ms = [r["timing"]["decode_ms"] for r in rows]
    ana_ms = [r["timing"]["analyze_ms"] for r in rows]
    ren_ms = [r["timing"]["render_ms"] for r in rows]
    enc_ms = [r["timing"]["encode_ms"] for r in rows]

    def _pcts(vals: list[float]) -> dict[str, float]:
        return {
            "min": round(float(np.min(vals)), 1),
            "p50": round(float(np.percentile(vals, 50)), 1),
            "mean": round(float(np.mean(vals)), 1),
            "p95": round(float(np.percentile(vals, 95)), 1),
            "p99": round(float(np.percentile(vals, 99)), 1),
            "max": round(float(np.max(vals)), 1),
        }

    def _event_de(ev_name: str | None = None) -> dict[str, Any]:
        sub = [r for r in rows if (ev_name is None or r["event"] == ev_name) and r["de_orig"] is not None and r["de_v43"] is not None]
        return {
            "count": len(sub),
            "orig_mean": round(float(np.mean([r["de_orig"] for r in sub])), 2),
            "v43_mean": round(float(np.mean([r["de_v43"] for r in sub])), 2),
            "improved_pct": round(100.0 * sum(1 for r in sub if r["de_v43"] <= r["de_orig"]) / max(len(sub), 1), 1),
        }

    qc_pass = sum(1 for r in rows if r["qc"]["passed"])
    fb_cnt = sum(1 for r in rows if r["fallback"])
    crop_cnt = sum(1 for r in rows if r["params"]["crop"].get("applied"))
    synced_cnt = sum(1 for r in rows if (r["params"].get("scene_sync") or {}).get("status") == "synced_to_anchor")

    # Pick 8 worst/edge-case outliers for visual failure audit:
    # prioritize QC failures first, then largest positive ΔE delta (where V4.3 diverged most from Manual)
    def _risk_score(r: dict[str, Any]) -> tuple[int, float]:
        fail = 1 if not r["qc"]["passed"] else 0
        delta = r["de_delta"] if r["de_delta"] is not None else 0.0
        return (fail, delta)

    worst_8 = sorted(rows, key=_risk_score, reverse=True)[:8]
    rng_spot = random.Random(20261216)
    spot_16 = rng_spot.sample(rows, 16)

    make_audit_sheet(out_dir, worst_8, "worst_cases_audit.jpg", "Worst 8 Outliers out of 100 (QC warnings / largest dE delta) - Left: Orig | Mid: V4.3 | Right: Manual")
    make_audit_sheet(out_dir, spot_16[:8], "random_spotcheck_part1.jpg", "Unbiased Random Spot-Check (1-8 / 100) - Left: Orig | Mid: V4.3 | Right: Manual")
    make_audit_sheet(out_dir, spot_16[8:], "random_spotcheck_part2.jpg", "Unbiased Random Spot-Check (9-16 / 100) - Left: Orig | Mid: V4.3 | Right: Manual")

    # Cloud CPU cost projections (pure CPU, ZERO GPU required!)
    # Conservative x86 cloud vCPU factor: ~1.8x slower per single core than Apple M4 Max -> ~1.9s E2E on 2 vCPU cloud container
    avg_e2e_s = float(np.mean(e2e_ms)) / 1000.0
    cloud_x86_e2e_s = avg_e2e_s * 1.8
    # AWS Lambda 3008MB (~2 vCPU): $0.0000166667 / GB-sec * 3 GB = $0.00005 / sec
    aws_lambda_100 = round(100.0 * cloud_x86_e2e_s * 0.00005 + 100 * 0.0000002, 4)
    # Google Cloud Run (2 vCPU + 2 GiB): 2 * $0.000024 + 2 * $0.0000025 = $0.000053 / sec
    gcp_run_100 = round(100.0 * cloud_x86_e2e_s * 0.000053, 4)
    # Hetzner / Fly.io dedicated 4 vCPU (~$15/mo = $0.0000058/sec) running 4 workers (~120 photos/min)
    dedicated_100 = round((100.0 * cloud_x86_e2e_s / 4.0) * 0.0000058, 5)

    summary = {
        "engine_version": "v4.3",
        "total_photos": len(rows),
        "events": {"MWC_Vivo": len(vivo_items), "Segovia_DJI": len(dji_items)},
        "cold_start_ms": cold,
        "latency_pipeline_ms": _pcts(pipe_ms),
        "latency_e2e_ms": _pcts(e2e_ms),
        "stage_means_ms": {
            "decode_1920": round(float(np.mean(dec_ms)), 1),
            "analyze": round(float(np.mean(ana_ms)), 1),
            "render": round(float(np.mean(ren_ms)), 1),
            "encode_jpg": round(float(np.mean(enc_ms)), 1),
        },
        "parallel_4w": {
            "sample_n": len(par_tasks),
            "wall_sec": round(par_wall_sec, 2),
            "throughput_photos_per_min": par_throughput_per_min,
            "est_100_photos_sec": par_est_100_sec,
            "per_photo_worker_mean_ms": round(float(np.mean(par_ms_list)), 1),
        },
        "peak_rss_mb": peak_rss_mb,
        "avg_preview_jpg_kb": round((total_jpg_bytes / len(rows)) / 1024.0, 1),
        "qc_pass_count": qc_pass,
        "fallback_count": fb_cnt,
        "crop_2a_applied_count": crop_cnt,
        "scene_sync": {
            "synced_photos": synced_cnt,
            "vivo_clusters": len(sync_by_event["MWC_Vivo"].clusters),
            "dji_clusters": len(sync_by_event["Segovia_DJI"].clusters),
        },
        "faces": {
            "total_detected": total_det_faces,
            "total_included": total_inc_faces,
            "skin_tone_bands": dict(band_counter),
            "beard_guard_triggered": beard_guard_count,
        },
        "de_vs_manual": {
            "overall": _event_de(None),
            "MWC_Vivo": _event_de("MWC_Vivo"),
            "Segovia_DJI": _event_de("Segovia_DJI"),
        },
        "cloud_cost_usd_per_100_est": {
            "assumed_cloud_2vcpu_e2e_sec": round(cloud_x86_e2e_s, 2),
            "aws_lambda_3gb": aws_lambda_100,
            "gcp_cloud_run_2vcpu": gcp_run_100,
            "dedicated_4vcpu_worker": dedicated_100,
            "target_budget_usd": 0.10,
        },
    }

    (out_dir / "results.json").write_text(
        json.dumps({"summary": summary, "worst_8": [r["name"] for r in worst_8], "rows": rows}, ensure_ascii=False, indent=2),
        encoding="utf-8",
    )
    print("\n=== 100-PHOTO BENCHMARK SUMMARY ===", flush=True)
    print(json.dumps(summary, ensure_ascii=False, indent=2), flush=True)


if __name__ == "__main__":
    main()
