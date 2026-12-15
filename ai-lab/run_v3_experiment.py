"""Experiment 06: Run Snapflare Engine V3 on the 14 stratified random pairs from Experiment 05.
Evaluates 1920px commercial preview speed, visual quality, per-subject Smart Flash,
and outputs a 3-column interactive HTML report (Original | Snapflare V3 | Manual) + JSON params.
"""
from __future__ import annotations

import argparse
import html
import io
import json
import math
import time
from pathlib import Path
from typing import Any

import cv2
import numpy as np
from PIL import Image, ImageCms, ImageDraw, ImageFont, ImageOps

from diagnose_pairs import align_orig_to_ret
from retouch_v3 import (
    build_brand_profile_from_assets,
    default_dji_enterprise_profile,
    predict_v3_params,
    quality_control_check,
    render_v3,
)


SRGB_PROFILE = ImageCms.createProfile("sRGB")


def load_srgb_u8(path: Path, max_edge: int) -> np.ndarray:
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


def render_fill_heatmap(orig_u8: np.ndarray, fill_ev_map: np.ndarray, subjects: list[dict[str, Any]]) -> Image.Image:
    # Positive EV (0..0.55) -> warm amber/orange glow; Negative EV (hotspot taming, -0.30..0) -> cool cyan
    base = (orig_u8.astype(np.float32) * 0.42).astype(np.float32)
    pos_norm = np.clip(fill_ev_map / 0.55, 0.0, 1.0)
    neg_norm = np.clip(-fill_ev_map / 0.28, 0.0, 1.0)
    heat = cv2.applyColorMap(np.rint(pos_norm * 255.0).astype(np.uint8), cv2.COLORMAP_INFERNO)
    heat_rgb = cv2.cvtColor(heat, cv2.COLOR_BGR2RGB).astype(np.float32)
    cyan_rgb = np.array([45.0, 225.0, 255.0], dtype=np.float32)
    w_pos = (0.72 * pos_norm)[..., None]
    w_neg = (0.75 * neg_norm)[..., None]
    blend = base * (1.0 - np.maximum(w_pos, w_neg)) + heat_rgb * w_pos + cyan_rgb * w_neg
    im = Image.fromarray(np.rint(np.clip(blend, 0.0, 255.0)).astype(np.uint8))
    draw = ImageDraw.Draw(im)
    try:
        font = ImageFont.truetype("/System/Library/Fonts/Helvetica.ttc", 20)
    except Exception:
        font = ImageFont.load_default()
    for s in subjects:
        x0, y0, x1, y1 = s["box"]
        if s["included"]:
            color = "#2effbc"
            band = s.get("skin_tone_band", "")
            hot = s.get("hotspot_tame_ev", 0.0)
            hot_str = f" / {hot:+.2f}" if hot < -1e-3 else ""
            label = f"#{s['id']} [{band}] +{s['fill_ev']:.2f}{hot_str}EV"
            draw.rectangle([x0, y0, x1, y1], outline=color, width=4)
        else:
            color = "#ff9f43"
            label = "忽略:" + "/".join(s["ignore_reasons"])
            draw.rectangle([x0, y0, x1, y1], outline=color, width=2)
        ty = max(4, y0 - 26)
        draw.rectangle([x0, ty, x0 + 290, ty + 24], fill="#101318")
        draw.text((x0 + 4, ty + 2), label, fill=color, font=font)
    return im


def render_brand_map(
    orig_u8: np.ndarray,
    black_anchor_mask: np.ndarray,
    brand_hue_mask: np.ndarray,
) -> Image.Image:
    """Visualizes Black-Point Anchor (amber/gold) and Brand Hue Protection (cyan)."""
    base = (orig_u8.astype(np.float32) * 0.45).astype(np.float32)
    amber = np.array([255.0, 180.0, 45.0], dtype=np.float32)
    cyan = np.array([45.0, 225.0, 255.0], dtype=np.float32)
    b_w = np.clip(black_anchor_mask, 0.0, 1.0)[..., None] * 0.72
    h_w = np.clip(brand_hue_mask, 0.0, 1.0)[..., None] * 0.72
    out = base * (1.0 - np.maximum(b_w, h_w)) + amber * b_w + cyan * h_w
    return Image.fromarray(np.rint(np.clip(out, 0.0, 255.0)).astype(np.uint8))


def measure_face_l_list(rgb_u8: np.ndarray, subjects: list[dict[str, Any]]) -> list[float]:
    lab = cv2.cvtColor(rgb_u8.astype(np.float32) / 255.0, cv2.COLOR_RGB2LAB)
    L = lab[..., 0]
    vals = []
    for s in subjects:
        if not s["included"]:
            continue
        x0, y0, x1, y1 = s["box"]
        bw, bh = max(1, x1 - x0), max(1, y1 - y0)
        yy, xx = np.ogrid[y0:y1, x0:x1]
        cy, cx = 0.5 * (y0 + y1), 0.5 * (x0 + x1)
        ell = (((yy - cy) / max(1.0, 0.38 * bh)) ** 2 + ((xx - cx) / max(1.0, 0.34 * bw)) ** 2) <= 1.0
        roi = L[y0:y1, x0:x1][ell]
        vals.append(round(float(np.median(roi)), 1) if roi.size else 0.0)
    return vals


def build_html(out_dir: Path, rows: list[dict[str, Any]], summary: dict[str, Any]) -> None:
    cards = []
    for r in rows:
        p = r["params"]
        g = p["global"]
        sc = p["scene"]
        qc = r["qc"]
        inc_faces = [s for s in p["subjects"] if s["included"]]
        ign_faces = [s for s in p["subjects"] if not s["included"]]
        face_lines = ""
        for idx, s in enumerate(inc_faces):
            after_l = r["v3_face_ls"][idx] if idx < len(r["v3_face_ls"]) else "?"
            band = s.get("skin_tone_band", "medium")
            ita = s.get("ita_norm_deg", 0.0)
            eq = s.get("shadow_eq_ev", 0.0)
            hot = s.get("hotspot_tame_ev", 0.0)
            face_lines += (
                f"<div>主体 #{s['id']} [<b>{html.escape(str(band))}</b>, ITA {ita:+.0f}°]: 原 L* <b>{s['face_l_before']}</b> → V4 L* <b>{after_l}</b> "
                f"(补光 <b>+{s['fill_ev']:.2f}</b> · 匀光 <b>+{eq:.2f}</b> · 压油光 <b>{hot:+.2f} EV</b>)</div>"
            )
        if not face_lines:
            face_lines = f"<div class='muted'>无纳入补光主体脸" + (f"（忽略 {len(ign_faces)} 个侧脸/远景/虚化）" if ign_faces else "") + "</div>"
        elif ign_faces:
            face_lines += f"<div class='muted'>已按规则忽略 {len(ign_faces)} 个侧脸/后排/虚化人脸</div>"

        qc_badge = (
            "<span class='badge ok'>QC PASS</span>"
            if qc["passed"]
            else f"<span class='badge warn'>QC: {html.escape(', '.join(qc['warnings']))}</span>"
        )
        crop = p.get("crop", {})
        crop_line = (
            f"<b>已拉直 {crop['rotate_deg']:+.2f}°</b>（保留原比例 {crop['keep_area_pct']}%）"
            if crop.get("applied")
            else f"未裁切（{html.escape(str(crop.get('reason', 'already_level')))}）"
        )
        bm = r.get("brand_meta", {})
        brand_line = (
            f"黑位防灰覆盖 <b>{bm.get('black_anchor_coverage', 0)*100:.1f}%</b> · "
            f"品牌色保真覆盖 <b>{bm.get('brand_hue_coverage', 0)*100:.1f}%</b>（策略: {html.escape(str((p.get('brand') or {}).get('strategy', 'preserve')))}）"
        )
        json_pretty = html.escape(json.dumps(p, ensure_ascii=False, indent=2))
        cards.append(
            f"""
        <section class="card">
          <div class="card-head">
            <div>
              <h3>{html.escape(r['name'])}
                <span class="badge">{html.escape(sc['type'])}</span>
                {qc_badge}
              </h3>
              <div class="meta">1920px 耗时 <b>{r['timing_ms']['total']} ms</b>（分析 {r['timing_ms']['analyze']}ms + 渲染 {r['timing_ms']['render']}ms） · ΔE(对齐后): 原图 {r['de_orig_vs_manual']} → V4 <b>{r['de_v3_vs_manual']}</b> · 高光溢出增幅 {qc['clip_increase_pct']:+.2f}%</div>
            </div>
            <div style="display:flex;gap:8px;flex-wrap:wrap">
              <button class="toggle-btn" onclick="cycleView(this,'brand')">查看品牌/黑位保护图</button>
              <button class="toggle-btn" onclick="cycleView(this,'fill')">查看补光热力图</button>
            </div>
          </div>
          <div class="trio">
            <figure><img src="{html.escape(r['img_orig'])}" loading="lazy"><figcaption>1. 原图 (Original)</figcaption></figure>
            <figure><img class="v3-img" data-v3="{html.escape(r['img_v3'])}" data-map="{html.escape(r['img_map'])}" data-brand="{html.escape(r['img_brand'])}" src="{html.escape(r['img_v3'])}" loading="lazy"><figcaption class="v3-cap">2. Snapflare Engine V4（清冷科技感默认预设 + 分肤色匀光 + 氛围优先软护栏）</figcaption></figure>
            <figure><img src="{html.escape(r['img_manual'])}" loading="lazy"><figcaption>3. 人工成片 (Manual Reference)</figcaption></figure>
          </div>
          <div class="params-row">
            <div class="pbox">
              <div class="ptitle">全局线性参数 & 2A 保守裁切</div>
              <div>曝光 <b>{g['exposure_ev']:+.2f} EV</b> · 阴影 <b>{g['shadows']:+.0f}</b> · 高光 <b>{g['highlights']:+.0f}</b></div>
              <div>色温 <b>{g['temperature_shift']:+.0f}</b> · Tint <b>{g['tint']:+.1f}</b> · 暖墙收敛 <b>{g['warm_bg_desat']:.2f}</b></div>
              <div>自动 Cropping(2A): {crop_line}</div>
            </div>
            <div class="pbox">
              <div class="ptitle">主体逐人测光 & 品牌保护</div>
              {face_lines}
              <div style="margin-top:4px">{brand_line}</div>
            </div>
          </div>
          <details><summary>展开完整可解释 JSON 参数单</summary><pre>{json_pretty}</pre></details>
        </section>"""
        )

    doc = f"""<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<title>Snapflare Experiment 06 · Engine V3 三栏盲评与参数报告</title>
<style>
  body {{ margin:0; padding:26px; background:#0d0f13; color:#e6eaf2; font:14px/1.6 -apple-system,BlinkMacSystemFont,"PingFang SC",sans-serif; }}
  .wrap {{ max-width:1520px; margin:0 auto; }}
  h1,h2,h3 {{ margin:0 0 10px; font-weight:600; }}
  .sub {{ color:#9aa4b8; margin-bottom:20px; }}
  .kpis {{ display:grid; grid-template-columns:repeat(auto-fit,minmax(200px,1fr)); gap:12px; margin-bottom:22px; }}
  .kpi {{ background:#151922; border:1px solid #252b38; border-radius:10px; padding:14px 16px; }}
  .kpi .k {{ font-size:12px; color:#8f99ad; }}
  .kpi .v {{ font-size:22px; font-weight:700; margin-top:4px; color:#5ce1e6; }}
  .kpi .n {{ font-size:12px; color:#9aa4b8; margin-top:4px; }}
  .card {{ background:#151922; border:1px solid #252b38; border-radius:12px; padding:16px; margin-bottom:20px; }}
  .card-head {{ display:flex; justify-content:space-between; align-items:center; gap:12px; margin-bottom:12px; }}
  .meta {{ font-size:12px; color:#9aa4b8; }}
  .badge {{ display:inline-block; background:#1f2c3a; color:#6ee7ff; padding:2px 8px; border-radius:999px; font-size:12px; margin-left:6px; vertical-align:middle; }}
  .badge.ok {{ background:#133126; color:#3be8a0; }}
  .badge.warn {{ background:#3a2713; color:#ffb84d; }}
  .toggle-btn {{ background:#222836; color:#e6eaf2; border:1px solid #394256; border-radius:8px; padding:6px 12px; cursor:pointer; font-size:12px; }}
  .toggle-btn:hover {{ background:#2b3346; }}
  .trio {{ display:grid; grid-template-columns:repeat(3,1fr); gap:10px; margin-bottom:12px; }}
  figure {{ margin:0; background:#0b0d11; border:1px solid #232836; border-radius:8px; overflow:hidden; }}
  figure img {{ display:block; width:100%; height:auto; }}
  figcaption {{ padding:6px 10px; font-size:12px; color:#9aa4b8; }}
  .params-row {{ display:grid; grid-template-columns:1fr 1fr; gap:10px; margin-bottom:8px; }}
  .pbox {{ background:#10131a; border:1px solid #232836; border-radius:8px; padding:10px 12px; font-size:13px; }}
  .ptitle {{ font-size:12px; color:#7f8aa0; margin-bottom:4px; font-weight:600; }}
  .muted {{ color:#8f99ad; }}
  details {{ margin-top:6px; }}
  summary {{ cursor:pointer; font-size:12px; color:#7fb3ff; }}
  pre {{ background:#0b0d11; border:1px solid #232836; border-radius:8px; padding:12px; overflow:auto; max-height:320px; font-size:12px; color:#c8d3e8; }}
</style>
<script>
function cycleView(btn, target) {{
  const card = btn.closest('.card');
  const img = card.querySelector('.v3-img');
  const cap = card.querySelector('.v3-cap');
  const cur = img.dataset.mode || 'v3';
  if (cur === target) {{
    img.src = img.dataset.v3;
    img.dataset.mode = 'v3';
    cap.textContent = '2. Snapflare Engine V4（清冷科技感默认预设 + 分肤色匀光 + 氛围优先软护栏）';
  }} else if (target === 'fill') {{
    img.src = img.dataset.map;
    img.dataset.mode = 'fill';
    cap.textContent = '2. 补光增益场热力图 + 主体筛选框';
  }} else {{
    img.src = img.dataset.brand;
    img.dataset.mode = 'brand';
    cap.textContent = '2. 品牌保护图（琥珀色=黑位防发灰锚定 · 青色=品牌主色保真保护）';
  }}
}}
</script>
</head>
<body>
<div class="wrap">
  <h1>Snapflare Engine V4 · 清冷科技感默认预设 + 分肤色人脸匀光（Segovia DJI 14 张回归测试）</h1>
  <div class="sub">1920px 商业预览分辨率 · 纯非生成式 Linear RGB + Guided Filter · 氛围优先 + 黑位锚定/品牌软护栏 · 分肤色(fair/medium/tan_brown/deep)自适应补光与高光压油光 · 2A保守拉直</div>
  <div class="kpis">
    <div class="kpi"><div class="k">1920px 单张平均耗时（M4 Max CPU）</div><div class="v">{summary['avg_total_ms']} ms</div><div class="n">P95: {summary['p95_total_ms']} ms（目标 1,000–3,000 ms）</div></div>
    <div class="kpi"><div class="k">平均对齐色差 ΔE（vs 人工）</div><div class="v">{summary['avg_de_orig']} → {summary['avg_de_v3']}</div><div class="n">仅供参考，审美以肉眼看片为准</div></div>
    <div class="kpi"><div class="k">纳入补光主体人脸数</div><div class="v">{summary['total_included_faces']} / {summary['total_detected_faces']}</div><div class="n">V3.2 人脸 L* 中位数 {summary['median_v3_face_l']}（原图 {summary['median_orig_face_l']}）</div></div>
    <div class="kpi"><div class="k">2A 保守自动拉直触发</div><div class="v">{summary['crop_applied_count']} / {summary['count']} 张</div><div class="n">严格锁定原比例，不确定则 0 裁切</div></div>
  </div>
  {"".join(cards)}
</div>
</body>
</html>"""
    (out_dir / "report.html").write_text(doc, encoding="utf-8")


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--exp05", type=Path, default=Path("ai-lab/private/experiment05/summary.json"))
    parser.add_argument("--dataset", type=Path, default=Path("/Users/yuki/Desktop/PhotoRetouchTest"))
    parser.add_argument("--yunet", type=Path, default=Path("ai-lab/private/yunet.onnx"))
    parser.add_argument("--out", type=Path, default=Path("ai-lab/private/experiment06"))
    parser.add_argument("--max-edge", type=int, default=1920)
    parser.add_argument("--preset", type=str, default="clean_tech_cool")
    parser.add_argument("--lut", type=str, default=None)
    parser.add_argument("--lut-strength", type=float, default=0.0)
    parser.add_argument("--brand", type=str, default="dji", choices=["dji", "none", "custom"])
    parser.add_argument("--brand-name", type=str, default="Custom Brand")
    parser.add_argument("--kv", type=str, nargs="*", default=[])
    parser.add_argument("--logo", type=str, nargs="*", default=[])
    parser.add_argument("--no-crop", action="store_true")
    args = parser.parse_args()

    if args.brand == "dji":
        brand_profile = default_dji_enterprise_profile()
    elif args.brand == "custom":
        brand_profile = build_brand_profile_from_assets(args.brand_name, kv_paths=args.kv, logo_paths=args.logo)
    else:
        brand_profile = None

    out_dir = args.out
    (out_dir / "img").mkdir(parents=True, exist_ok=True)
    exp05 = json.loads(args.exp05.read_text(encoding="utf-8"))
    orig_map = {p.name: p for p in (args.dataset / "Original").rglob("*") if p.is_file() and p.suffix.lower() in {".jpg", ".jpeg"}}
    ret_map = {p.name: p for p in (args.dataset / "RengongRetouched").rglob("*") if p.is_file() and p.suffix.lower() in {".jpg", ".jpeg"}}

    rows = []
    for sample in exp05["samples"]:
        name = sample["name"]
        iso = sample["orig_exif"].get("iso")
        orig_1920 = load_srgb_u8(orig_map[name], args.max_edge)
        ret_1280 = load_srgb_u8(ret_map[name], 1280)

        t0 = time.perf_counter()
        params = predict_v3_params(
            orig_1920,
            yunet_path=args.yunet,
            preset_name=args.preset,
            lut_path=args.lut,
            lut_strength=args.lut_strength,
            iso=iso,
            brand_profile=brand_profile,
            enable_crop_2a=not args.no_crop,
        )
        t1 = time.perf_counter()
        # Run color render first (pre-crop) for exact pixel-level QC & face L* measurement
        crop_saved = params.get("crop")
        params_nocrop = {**params, "crop": {**(crop_saved or {}), "applied": False}}
        v3_uncropped, debug = render_v3(orig_1920, params_nocrop, brand_profile=brand_profile)
        qc = quality_control_check(orig_1920, v3_uncropped)
        if not qc["passed"] and qc.get("clip_increase_pct", 0.0) > 2.5:
            params["global"]["exposure_ev"] = round(params["global"]["exposure_ev"] - 0.16, 3)
            params["global"]["highlights"] = round(max(-60.0, params["global"]["highlights"] - 18.0), 1)
            params["qc_fallback_applied"] = True
            params_nocrop = {**params, "crop": {**(crop_saved or {}), "applied": False}}
            v3_uncropped, debug = render_v3(orig_1920, params_nocrop, brand_profile=brand_profile)
            qc = quality_control_check(orig_1920, v3_uncropped)

        from retouch_v3 import apply_conservative_crop
        v3_1920 = apply_conservative_crop(v3_uncropped, crop_saved) if (crop_saved and crop_saved.get("applied")) else v3_uncropped
        t2 = time.perf_counter()

        analyze_ms = round((t1 - t0) * 1000.0, 1)
        render_ms = round((t2 - t1) * 1000.0, 1)
        total_ms = round((t2 - t0) * 1000.0, 1)

        v3_face_ls = measure_face_l_list(v3_uncropped, params["subjects"])

        # Align 1280px version to manual to compare apples-to-apples (excluding crop diff)
        orig_1280 = cv2.resize(orig_1920, (int(round(orig_1920.shape[1] * 1280 / max(orig_1920.shape[:2]))), int(round(orig_1920.shape[0] * 1280 / max(orig_1920.shape[:2])))), interpolation=cv2.INTER_AREA)
        v3_1280 = cv2.resize(v3_uncropped, (orig_1280.shape[1], orig_1280.shape[0]), interpolation=cv2.INTER_AREA)
        al = align_orig_to_ret(orig_1280, ret_1280)
        de_orig = de_v3 = None
        if al is not None:
            orig_w, valid, _ = al
            # Compute same transform on v3_1280 by aligning v3_1280 directly (identical geometry to orig_1280)
            al_v3 = align_orig_to_ret(v3_1280, ret_1280)
            r_lab = cv2.cvtColor(cv2.GaussianBlur(ret_1280.astype(np.float32) / 255.0, (0, 0), 3), cv2.COLOR_RGB2LAB)
            o_lab = cv2.cvtColor(cv2.GaussianBlur(orig_w.astype(np.float32) / 255.0, (0, 0), 3), cv2.COLOR_RGB2LAB)
            de_orig = round(float(np.linalg.norm((o_lab - r_lab)[valid], axis=1).mean()), 2)
            if al_v3 is not None:
                v3_w, v_valid, _ = al_v3
                v_lab = cv2.cvtColor(cv2.GaussianBlur(v3_w.astype(np.float32) / 255.0, (0, 0), 3), cv2.COLOR_RGB2LAB)
                de_v3 = round(float(np.linalg.norm((v_lab - r_lab)[v_valid], axis=1).mean()), 2)

        stem = Path(name).stem
        # Save 960px web preview triples + fill map
        def save_preview(arr_or_pil: np.ndarray | Image.Image, rel: str) -> str:
            im = arr_or_pil if isinstance(arr_or_pil, Image.Image) else Image.fromarray(arr_or_pil)
            im = im.copy()
            im.thumbnail((960, 960), Image.Resampling.LANCZOS)
            im.save(out_dir / rel, quality=91)
            return rel

        img_orig = save_preview(orig_1920, f"img/{stem}_orig.jpg")
        img_v3 = save_preview(v3_1920, f"img/{stem}_v3.jpg")
        img_manual = save_preview(ret_1280, f"img/{stem}_manual.jpg")
        img_map = save_preview(render_fill_heatmap(orig_1920, debug["fill_ev_map"], params["subjects"]), f"img/{stem}_map.jpg")
        img_brand = save_preview(render_brand_map(orig_1920, debug["black_anchor_mask"], debug["brand_hue_mask"]), f"img/{stem}_brand.jpg")

        rows.append(
            {
                "name": name,
                "params": params,
                "qc": qc,
                "brand_meta": debug["brand_meta"],
                "timing_ms": {"analyze": analyze_ms, "render": render_ms, "total": total_ms},
                "v3_face_ls": v3_face_ls,
                "de_orig_vs_manual": de_orig,
                "de_v3_vs_manual": de_v3,
                "img_orig": img_orig,
                "img_v3": img_v3,
                "img_manual": img_manual,
                "img_map": img_map,
                "img_brand": img_brand,
            }
        )
        inc_n = sum(1 for s in params["subjects"] if s["included"])
        cr = params.get("crop", {})
        cr_str = f"rot={cr['rotate_deg']:+.2f}°" if cr.get("applied") else f"crop=0({cr.get('reason','')})"
        print(
            f"  {name:12s} [{params['scene']['type']:21s}] {total_ms:5.0f}ms | "
            f"EV={params['global']['exposure_ev']:+.2f} Sh={params['global']['shadows']:+.0f} T={params['global']['temperature_shift']:+.0f} | "
            f"faces={inc_n}/{len(params['subjects'])} | blk={debug['brand_meta']['black_anchor_coverage']*100:4.1f}% | "
            f"{cr_str} | ΔE: {de_orig}->{de_v3}",
            flush=True,
        )

    totals = [r["timing_ms"]["total"] for r in rows]
    orig_des = [r["de_orig_vs_manual"] for r in rows if r["de_orig_vs_manual"] is not None]
    v3_des = [r["de_v3_vs_manual"] for r in rows if r["de_v3_vs_manual"] is not None]
    orig_fls = [s["face_l_before"] for r in rows for s in r["params"]["subjects"] if s["included"]]
    v3_fls = [v for r in rows for v in r["v3_face_ls"]]

    summary = {
        "count": len(rows),
        "avg_total_ms": round(float(np.mean(totals)), 1),
        "p95_total_ms": round(float(np.percentile(totals, 95)), 1),
        "avg_de_orig": round(float(np.mean(orig_des)), 2) if orig_des else None,
        "avg_de_v3": round(float(np.mean(v3_des)), 2) if v3_des else None,
        "total_included_faces": sum(1 for r in rows for s in r["params"]["subjects"] if s["included"]),
        "total_detected_faces": sum(len(r["params"]["subjects"]) for r in rows),
        "median_orig_face_l": round(float(np.median(orig_fls)), 1) if orig_fls else None,
        "median_v3_face_l": round(float(np.median(v3_fls)), 1) if v3_fls else None,
        "qc_pass_count": sum(1 for r in rows if r["qc"]["passed"]),
        "crop_applied_count": sum(1 for r in rows if r["params"].get("crop", {}).get("applied")),
    }

    (out_dir / "results.json").write_text(json.dumps({"summary": summary, "rows": rows}, ensure_ascii=False, indent=2), encoding="utf-8")
    build_html(out_dir, rows, summary)

    # Generate 2 split overview sheets (7 rows each) for high-clarity visual inspection
    try:
        font = ImageFont.truetype("/System/Library/Fonts/Helvetica.ttc", 16)
    except Exception:
        font = ImageFont.load_default()
    for part_idx, chunk in enumerate([rows[:7], rows[7:]], start=1):
        if not chunk:
            continue
        cell_w, cell_h = 940, 226
        sheet = Image.new("RGB", (cell_w + 20, len(chunk) * cell_h + 20), "#101217")
        draw = ImageDraw.Draw(sheet)
        for idx, r in enumerate(chunk):
            y0 = 10 + idx * cell_h
            g = r["params"]["global"]
            inc_n = sum(1 for s in r["params"]["subjects"] if s["included"])
            title = (
                f"{r['name']} [{r['params']['scene']['type']}] | EV {g['exposure_ev']:+.2f} Sh {g['shadows']:+.0f} Hi {g['highlights']:+.0f} "
                f"T {g['temperature_shift']:+.0f} | faces {inc_n}/{len(r['params']['subjects'])} | dE {r['de_orig_vs_manual']}->{r['de_v3_vs_manual']}"
            )
            draw.text((14, y0 + 2), title, fill="#e6eaf2", font=font)
            for col, key in enumerate(["img_orig", "img_v3", "img_manual"]):
                im = Image.open(out_dir / r[key])
                im.thumbnail((300, 188), Image.Resampling.LANCZOS)
                sheet.paste(im, (14 + col * 310, y0 + 26))
        sheet.save(out_dir / f"overview_part{part_idx}.jpg", quality=90)

    print("Summary:", json.dumps(summary, ensure_ascii=False), flush=True)
    print(f"Report saved to {out_dir / 'report.html'}", flush=True)


if __name__ == "__main__":
    main()
