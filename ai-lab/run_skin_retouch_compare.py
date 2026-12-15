"""Experiment 10: Visual 1:1 Comparison of Commercial Frequency Separation Skin Retouch
(Orig | V4.1 No Smooth | V4.2 Light 32% | V4.2 Medium 55% | Manual Reference)
across MWC Vivo and Segovia DJI portraits, plus exact millisecond timing benchmark.
"""
from __future__ import annotations

import html
import json
import time
from pathlib import Path
from typing import Any

import cv2
import numpy as np
from PIL import Image, ImageDraw, ImageFont

from retouch_v3 import (
    default_dji_enterprise_profile,
    default_vivo_mwc_profile,
    predict_v3_params,
    render_v3,
)
from run_v3_experiment import load_srgb_u8


def render_three_levels(
    orig_1920: np.ndarray,
    yunet_path: Path,
    brand_profile: Any,
) -> tuple[dict[str, Any], dict[str, np.ndarray], dict[str, float], dict[str, Any]]:
    params_off = predict_v3_params(
        orig_1920,
        yunet_path=yunet_path,
        preset_name="clean_tech_cool",
        brand_profile=brand_profile,
        enable_crop_2a=False,
        skin_smooth_strength=0.0,
    )
    t0 = time.perf_counter()
    img_off, _ = render_v3(orig_1920, params_off, brand_profile=brand_profile)
    t1 = time.perf_counter()

    params_light = {
        **params_off,
        "skin_retouch": {
            "mode": "frequency_separation_v1",
            "enabled": True,
            "strength": 0.35,
            "texture_preserve": 0.74,
            "beard_conservative": True,
        },
    }
    t2 = time.perf_counter()
    img_light, dbg_light = render_v3(orig_1920, params_light, brand_profile=brand_profile)
    t3 = time.perf_counter()

    params_med = {
        **params_off,
        "skin_retouch": {
            "mode": "frequency_separation_v1",
            "enabled": True,
            "strength": 0.60,
            "texture_preserve": 0.68,
            "beard_conservative": True,
        },
    }
    t4 = time.perf_counter()
    img_med, dbg_med = render_v3(orig_1920, params_med, brand_profile=brand_profile)
    t5 = time.perf_counter()

    timings = {
        "off_ms": round((t1 - t0) * 1000.0, 1),
        "light_ms": round((t3 - t2) * 1000.0, 1),
        "med_ms": round((t5 - t4) * 1000.0, 1),
        "delta_light_ms": round(((t3 - t2) - (t1 - t0)) * 1000.0, 1),
        "delta_med_ms": round(((t5 - t4) - (t1 - t0)) * 1000.0, 1),
    }
    return (
        params_light,
        {"off": img_off, "light": img_light, "med": img_med},
        timings,
        {"light": dbg_light["skin_retouch_meta"], "med": dbg_med["skin_retouch_meta"]},
    )


def crop_face_tile(img_u8: np.ndarray, box_1920: list[int], ref_hw: tuple[int, int], tile: int = 260) -> Image.Image:
    rh, rw = ref_hw
    ih, iw = img_u8.shape[:2]
    bx0, by0, bx1, by1 = [float(v) for v in box_1920]
    cx, cy = 0.5 * (bx0 + bx1) / rw, 0.5 * (by0 + by1) / rh
    side_px = max(bx1 - bx0, by1 - by0) * 1.95
    fx = side_px / rw
    fy = side_px / rh
    x0 = max(0, int(round((cx - fx * 0.5) * iw)))
    y0 = max(0, int(round((cy - fy * 0.5) * ih)))
    x1 = min(iw, int(round((cx + fx * 0.5) * iw)))
    y1 = min(ih, int(round((cy + fy * 0.5) * ih)))
    crop = img_u8[y0:max(y0 + 16, y1), x0:max(x0 + 16, x1)]
    im = Image.fromarray(crop)
    return im.resize((tile, tile), Image.Resampling.LANCZOS)


def run_group(
    title: str,
    entries: list[tuple[str, Path, Path]],
    yunet_path: Path,
    brand_profile: Any,
    out_dir: Path,
    sheet_name: str,
    max_faces: int = 8,
) -> list[dict[str, Any]]:
    rows_out: list[dict[str, Any]] = []
    tiles_data: list[tuple[str, list[tuple[str, Image.Image]]]] = []

    for name, orig_p, ret_p in entries:
        orig_1920 = load_srgb_u8(orig_p, 1920)
        ret_1280 = load_srgb_u8(ret_p, 1280)
        params, imgs, timings, metas = render_three_levels(orig_1920, yunet_path, brand_profile)
        inc = [s for s in params["subjects"] if s["included"]]
        if not inc:
            continue

        pf_map = {m["id"]: m for m in metas["light"].get("per_face", [])}
        print(
            f"  {name:13s} | faces={len(inc)} | render off={timings['off_ms']}ms light={timings['light_ms']}ms "
            f"(+{timings['delta_light_ms']:+.1f}ms) med={timings['med_ms']}ms | meta={metas['light'].get('per_face')}",
            flush=True,
        )

        for s in inc[:2]:
            if len(tiles_data) >= max_faces:
                break
            fm = pf_map.get(s["id"], {})
            beard_tag = " [BeardGuard]" if fm.get("beard_guard") else ""
            label = (
                f"{name} #{s['id']} [{s.get('skin_tone_band')}]{beard_tag} | "
                f"face {s['box'][2]-s['box'][0]}x{s['box'][3]-s['box'][1]}px | "
                f"eff_L={fm.get('eff_strength', 0):.2f} | +{timings['delta_light_ms']:.1f}ms"
            )
            ref_hw = orig_1920.shape[:2]
            cols = [
                ("1. Original", crop_face_tile(orig_1920, s["box"], ref_hw)),
                ("2. V4.1 Off", crop_face_tile(imgs["off"], s["box"], ref_hw)),
                ("3. Light 35%", crop_face_tile(imgs["light"], s["box"], ref_hw)),
                ("4. Medium 60%", crop_face_tile(imgs["med"], s["box"], ref_hw)),
                ("5. Manual", crop_face_tile(ret_1280, s["box"], ref_hw)),
            ]
            tiles_data.append((label, cols))
            stem = f"{Path(name).stem}_f{s['id']}"
            rel_paths = []
            for ci, (_, im) in enumerate(cols):
                rel = f"crops/{stem}_c{ci}.jpg"
                im.save(out_dir / rel, quality=93)
                rel_paths.append(rel)
            rows_out.append(
                {
                    "group": title,
                    "name": name,
                    "face_id": s["id"],
                    "label": label,
                    "timings": timings,
                    "meta_light": fm,
                    "crops": rel_paths,
                }
            )
        if len(tiles_data) >= max_faces:
            break

    try:
        font = ImageFont.truetype("/System/Library/Fonts/Helvetica.ttc", 16)
    except Exception:
        font = ImageFont.load_default()

    tile = 260
    row_h = tile + 36
    sheet = Image.new("RGB", (tile * 5 + 56, len(tiles_data) * row_h + 24), "#0f1218")
    draw = ImageDraw.Draw(sheet)
    for idx, (label, cols) in enumerate(tiles_data):
        y0 = 12 + idx * row_h
        draw.text((12, y0), label, fill="#e6eaf2", font=font)
        for ci, (cname, im) in enumerate(cols):
            x0 = 12 + ci * (tile + 8)
            sheet.paste(im, (x0, y0 + 26))
            draw.rectangle([x0, y0 + 26, x0 + 132, y0 + 48], fill="#0b0d12")
            draw.text((x0 + 6, y0 + 27), cname, fill="#5ce1e6", font=font)
    sheet.save(out_dir / sheet_name, quality=93)
    print(f"Saved {out_dir / sheet_name}", flush=True)
    return rows_out


def main() -> None:
    out_dir = Path("ai-lab/private/experiment10_skin")
    (out_dir / "crops").mkdir(parents=True, exist_ok=True)
    yunet = Path("ai-lab/private/yunet.onnx")

    d_vivo = json.load(open("ai-lab/private/experiment09_vivo/results.json"))
    vivo_root = Path("/Volumes/My Book/2026Mar MWC Vivo")
    vivo_targets = {"YAO_5059.JPG", "YAO_6540.JPG", "YAO_4747.JPG", "YAO_4847.JPG", "DZW_4734.JPG", "YAO_5629.JPG", "YAO_3382.JPG"}
    vivo_entries = [
        (r["name"], vivo_root / r["orig_rel"], vivo_root / "无水印" / r["category"] / r["ret_name"])
        for r in d_vivo["rows"]
        if r["name"] in vivo_targets
    ]

    d_dji = json.load(open("ai-lab/private/experiment09_dji/results.json"))
    dji_root = Path("/Users/yuki/Desktop/PhotoRetouchTest")
    dji_targets = {"CRX_7206.JPG", "CRX_7429.JPG", "CRX_7546.JPG", "CRX_7950.JPG"}
    dji_entries = [
        (r["name"], dji_root / "Original" / r["name"], dji_root / "RengongRetouched" / r["name"])
        for r in d_dji["rows"]
        if r["name"] in dji_targets
    ]

    print("=== MWC Vivo 1:1 Skin Retouch Comparison ===", flush=True)
    rows_v = run_group(
        "MWC Vivo",
        vivo_entries,
        yunet,
        default_vivo_mwc_profile(Path("ai-lab/private/vivo_brand_logo.png")),
        out_dir,
        "face_compare_vivo.jpg",
        max_faces=9,
    )
    print("=== Segovia DJI 1:1 Skin Retouch Comparison ===", flush=True)
    rows_d = run_group(
        "Segovia DJI",
        dji_entries,
        yunet,
        default_dji_enterprise_profile(),
        out_dir,
        "face_compare_dji.jpg",
        max_faces=6,
    )

    all_rows = rows_v + rows_d
    (out_dir / "summary.json").write_text(json.dumps(all_rows, ensure_ascii=False, indent=2), encoding="utf-8")

    cards = []
    for r in all_rows:
        imgs_html = "".join(
            f"<figure><img src='{html.escape(p)}'><figcaption>{lbl}</figcaption></figure>"
            for p, lbl in zip(
                r["crops"],
                ["1. 原图", "2. V4.1 无磨皮", "3. 轻度微质感 (32%)", "4. 中度商业 (55%)", "5. 人工精修"],
            )
        )
        cards.append(f"<section class='card'><h3>[{html.escape(r['group'])}] {html.escape(r['label'])}</h3><div class='grid5'>{imgs_html}</div></section>")

    doc = f"""<!doctype html><html lang='zh-CN'><head><meta charset='utf-8'>
<title>Snapflare Experiment 10 · 商业高低频分离微磨皮 1:1 对比</title>
<style>
body{{margin:0;padding:24px;background:#0d0f13;color:#e6eaf2;font:14px/1.6 -apple-system,BlinkMacSystemFont,'PingFang SC',sans-serif}}
.wrap{{max-width:1520px;margin:0 auto}}
.card{{background:#151922;border:1px solid #252b38;border-radius:12px;padding:14px;margin-bottom:18px}}
h3{{margin:0 0 10px;font-size:15px}}
.grid5{{display:grid;grid-template-columns:repeat(5,1fr);gap:8px}}
figure{{margin:0;background:#0b0d11;border:1px solid #232836;border-radius:8px;overflow:hidden}}
figure img{{display:block;width:100%;height:auto}}
figcaption{{padding:5px 8px;font-size:12px;color:#9aa4b8;text-align:center}}
</style></head><body><div class='wrap'>
<h1>Snapflare Experiment 10 · 商业高低频分离微磨皮 1:1 人脸对比（原图｜无磨皮｜轻度 32%｜中度 55%｜人工）</h1>
{''.join(cards)}
</div></body></html>"""
    (out_dir / "report.html").write_text(doc, encoding="utf-8")
    print(f"Report saved to {out_dir / 'report.html'}", flush=True)


if __name__ == "__main__":
    main()
