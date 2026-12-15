"""Experiment 14: Apply 6 representative Corporate Business Lightroom `.xmp` presets
(`01`, `02`, `09`, `16`, `17`, `22`) natively on top of Snapflare Engine V4.4 Layer 1
across 6 diverse real commercial photos (MWC vivo + Segovia DJI).

Outputs:
  - 6 individual 4x2 high-res comparison boards (`compare_01_YAO_5413.jpg` .. `compare_06_CRX_7830.jpg`)
    showing: Orig | V4.4 Default (clean_tech_cool) | XMP 01 | XMP 02 | XMP 09 | XMP 16 | XMP 17 | XMP 22
  - `report.html` interactive gallery with full timing & metadata
"""
from __future__ import annotations

import html
import io
import json
import time
from pathlib import Path
from typing import Any

from PIL import Image, ImageDraw, ImageFont

from retouch_service import RetouchEngineAdapter, RetouchRequestOptions
from run_v3_experiment import load_srgb_u8


def main() -> None:
    out_dir = Path("ai-lab/private/experiment14_xmp")
    (out_dir / "img").mkdir(parents=True, exist_ok=True)

    xmp_dir = Path(
        "/Users/yuki/filmstein_album/Preset_Collaction/【00237】企业商务预设/XMP格式 - qyidm.com - 企业商务预设"
    )
    presets_spec = [
        ("01", "XMP-01 Cool Clean Biz", xmp_dir / "qyidm.com - 企业商务预设 - 01.xmp", 1.00),
        ("02", "XMP-02 Soft Matte Meeting", xmp_dir / "qyidm.com - 企业商务预设 - 02.xmp", 1.00),
        ("09", "XMP-09 Muted Luxury Biz", xmp_dir / "qyidm.com - 企业商务预设 - 09.xmp", 1.00),
        ("16", "XMP-16 High-Contrast Cool", xmp_dir / "qyidm.com - 企业商务预设 - 16.xmp", 1.00),
        ("17", "XMP-17 Vivid Red / De-Green", xmp_dir / "qyidm.com - 企业商务预设 - 17.xmp", 1.00),
        ("22", "XMP-22 Airy Matte Warm-Hi", xmp_dir / "qyidm.com - 企业商务预设 - 22.xmp", 1.00),
    ]

    d_vivo = json.load(open("ai-lab/private/experiment09_vivo/results.json"))
    vivo_root = Path("/Volumes/My Book/2026Mar MWC Vivo")
    vivo_map = {r["name"]: vivo_root / r["orig_rel"] for r in d_vivo["rows"]}
    # Also resolve fresh photos from the 1,023 MWC index
    from run_mwc_vivo_experiment import pair_mwc_vivo
    by_cat, _ = pair_mwc_vivo(vivo_root)
    for plist in by_cat.values():
        for op, _ in plist:
            vivo_map.setdefault(op.name, op)
    dji_root = Path("/Users/yuki/Desktop/PhotoRetouchTest/Original")

    scenes = [
        ("YAO_4093.JPG", "MWC Cafe Red/White Product & Warm Bokeh", vivo_map["YAO_4093.JPG"], "vivo"),
        ("YAO_2282.JPG", "MWC Giant Glowing Blue Exhibition Hall", vivo_map["YAO_2282.JPG"], "vivo"),
        ("DZW_7419.JPG", "MWC Wood Table Conference + Blue Wall", vivo_map["DZW_7419.JPG"], "vivo"),
        ("YAO_3382.JPG", "MWC Staff Duo Close-Up Portrait", vivo_map["YAO_3382.JPG"], "vivo"),
        ("CRX_7610.JPG", "Segovia Outdoor Palms, Stone & Drone", dji_root / "CRX_7610.JPG", "dji"),
        ("CRX_7405.JPG", "Segovia Warm Chandelier Hall + Blue Screen", dji_root / "CRX_7405.JPG", "dji"),
    ]

    adapter = RetouchEngineAdapter(
        yunet_path=Path("ai-lab/private/yunet.onnx"),
        vivo_logo_path=Path("ai-lab/private/vivo_brand_logo.png"),
    )

    try:
        font = ImageFont.truetype("/System/Library/Fonts/Helvetica.ttc", 17)
        font_hdr = ImageFont.truetype("/System/Library/Fonts/Helvetica.ttc", 20)
    except Exception:
        font = ImageFont.load_default()
        font_hdr = font

    all_records: list[dict[str, Any]] = []
    xmp_deltas: list[float] = []

    for sidx, (fname, desc, orig_path, brand) in enumerate(scenes, start=1):
        raw_bytes = orig_path.read_bytes()
        orig_im = Image.fromarray(load_srgb_u8(orig_path, 960))

        # Baseline: V4.4 default clean_tech_cool
        res_def = adapter.process_bytes(
            raw_bytes,
            RetouchRequestOptions(preset="clean_tech_cool", brand_preset=brand, enable_crop_2a=False),
        )
        im_def = Image.open(io.BytesIO(res_def.jpeg_bytes)).copy()

        panels: list[tuple[str, Image.Image, str]] = [
            ("1. Original", orig_im, f"img/{sidx:02d}_orig.jpg"),
            (f"2. V4.4 Default (clean_tech_cool) [{res_def.timing_ms['total']:.0f}ms]", im_def, f"img/{sidx:02d}_v44_def.jpg"),
        ]

        xmp_times = {}
        for pid, plabel, xp, pstr in presets_spec:
            res_x = adapter.process_bytes(
                raw_bytes,
                RetouchRequestOptions(
                    preset="clean_tech_cool",
                    xmp_path=str(xp),
                    xmp_strength=pstr,
                    brand_preset=brand,
                    enable_crop_2a=False,
                ),
            )
            im_x = Image.open(io.BytesIO(res_x.jpeg_bytes)).copy()
            xmp_times[pid] = res_x.timing_ms["total"]
            xmp_deltas.append(res_x.timing_ms["render"] - res_def.timing_ms["render"])
            panels.append(
                (f"{plabel} ({int(pstr*100)}%) [{res_x.timing_ms['total']:.0f}ms]", im_x, f"img/{sidx:02d}_xmp_{pid}.jpg")
            )

        # Save individual previews for HTML
        for _, im, rel in panels:
            im_s = im.copy()
            im_s.thumbnail((840, 840), Image.Resampling.LANCZOS)
            im_s.save(out_dir / rel, quality=91)

        # Build crisp 4x2 comparison board (1460px wide!)
        tw, th = 350, 234
        gap = 10
        board_w = 4 * tw + 5 * gap
        board_h = 44 + 2 * (th + 28 + gap) + gap
        board = Image.new("RGB", (board_w, board_h), "#0e1117")
        draw = ImageDraw.Draw(board)
        draw.text((gap, 10), f"Scene {sidx}: {fname} — {desc} (V4.4 Layer 1 + Native .xmp Layer 2)", fill="#5ce1e6", font=font_hdr)

        for idx_p, (cap, im, _) in enumerate(panels):
            row = idx_p // 4
            col = idx_p % 4
            x0 = gap + col * (tw + gap)
            y0 = 44 + row * (th + 28 + gap)
            tile = im.copy()
            tile.thumbnail((tw, th), Image.Resampling.LANCZOS)
            # Center inside cell
            ox = x0 + (tw - tile.width) // 2
            oy = y0 + (th - tile.height) // 2
            board.paste(tile, (ox, oy))
            draw.rectangle([x0, y0 + th, x0 + tw, y0 + th + 24], fill="#151a24")
            draw.text((x0 + 6, y0 + th + 3), cap[:42], fill="#e6eaf2", font=font)

        board_name = f"fresh_{sidx:02d}_{Path(fname).stem}.jpg"
        board.save(out_dir / board_name, quality=92)
        print(
            f"  Scene {sidx}/6 {fname:12s} | V4.4={res_def.timing_ms['total']:5.0f}ms | XMP render delta avg={sum(xmp_deltas[-6:])/6:+.1f}ms -> {board_name}",
            flush=True,
        )
        all_records.append(
            {
                "scene": fname,
                "desc": desc,
                "board": board_name,
                "v44_ms": res_def.timing_ms["total"],
                "xmp_times": xmp_times,
                "panels": [(cap, rel) for cap, _, rel in panels],
            }
        )

    # Save interactive HTML report
    sections = []
    for rec in all_records:
        figs = "".join(
            f"<figure><img src='{html.escape(rel)}' loading='lazy'><figcaption>{html.escape(cap)}</figcaption></figure>"
            for cap, rel in rec["panels"]
        )
        sections.append(f"<section class='card'><h2>{html.escape(rec['scene'])} · {html.escape(rec['desc'])}</h2><div class='g4'>{figs}</div></section>")

    doc = f"""<!doctype html><html lang='zh-CN'><head><meta charset='utf-8'>
<title>Snapflare Experiment 14 · 原生 Lightroom .xmp 商务预设 6 款应用对比</title>
<style>
body{{margin:0;padding:24px;background:#0d0f13;color:#e6eaf2;font:14px/1.6 -apple-system,BlinkMacSystemFont,'PingFang SC',sans-serif}}
.wrap{{max-width:1600px;margin:0 auto}}
.card{{background:#151922;border:1px solid #252b38;border-radius:12px;padding:16px;margin-bottom:22px}}
h1,h2{{margin:0 0 12px}}
.g4{{display:grid;grid-template-columns:repeat(4,1fr);gap:10px}}
figure{{margin:0;background:#0b0d11;border:1px solid #232836;border-radius:8px;overflow:hidden}}
figure img{{display:block;width:100%;height:auto}}
figcaption{{padding:6px 8px;font-size:12px;color:#b4bfd4}}
</style></head><body><div class='wrap'>
<h1>Snapflare Experiment 14 · 原生 Lightroom .xmp 风格引擎对比（V4.4 Layer 1 + 6 款企业商务预设）</h1>
{''.join(sections)}
</div></body></html>"""
    (out_dir / "report.html").write_text(doc, encoding="utf-8")
    (out_dir / "summary.json").write_text(
        json.dumps(
            {
                "avg_xmp_render_delta_ms": round(sum(xmp_deltas) / max(len(xmp_deltas), 1), 1),
                "records": all_records,
            },
            ensure_ascii=False,
            indent=2,
        ),
        encoding="utf-8",
    )
    print(f"Done! Avg XMP render overhead: {sum(xmp_deltas)/max(len(xmp_deltas),1):+.1f}ms | Report: {out_dir / 'report.html'}")


if __name__ == "__main__":
    main()
