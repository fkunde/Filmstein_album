"""Experiment 08: Cross-scene validation on MWC 2026 vivo event dataset.
1. Automatically pairs retouched JPEGs in `无水印/` back to unique original JPEGs in `原图/`
   (read-only, stripping `(?:__\d+)+$` suffix, deduplicating duplicate copies).
2. Stratified random samples 16 pairs across all 9 commercial categories.
3. Runs ZERO-SHOT Engine V3.2 (with vivo Blue RGB(30,70,230) brand protection + black anchoring
   + 2A conservative straighten) at 1920px AND measures optical delta vs manual retouching.
"""
from __future__ import annotations

import argparse
import html
import json
import random
import re
import time
from collections import defaultdict
from pathlib import Path
from typing import Any

import cv2
import numpy as np
from PIL import ExifTags, Image, ImageDraw, ImageFont

from diagnose_pairs import align_orig_to_ret, analyze_optical_delta, detect_subject_faces
from retouch_v3 import (
    apply_conservative_crop,
    default_vivo_mwc_profile,
    predict_v3_params,
    quality_control_check,
    render_v3,
)
from run_v3_experiment import (
    load_srgb_u8,
    measure_face_l_list,
    render_brand_map,
    render_fill_heatmap,
)


def pair_mwc_vivo(root: Path) -> tuple[dict[str, list[tuple[Path, Path]]], dict[str, Any]]:
    orig_by_stem: dict[str, list[Path]] = defaultdict(list)
    total_orig_jpg = 0
    for p in (root / "原图").rglob("*"):
        if p.is_file() and not p.name.startswith("._") and p.suffix.lower() in {".jpg", ".jpeg"}:
            total_orig_jpg += 1
            orig_by_stem[p.stem.lower()].append(p)

    # Deduplicate identical copies (same stem + identical file size)
    dedup_orig: dict[str, list[Path]] = {}
    for stem, paths in orig_by_stem.items():
        by_size: dict[int, Path] = {}
        for p in paths:
            by_size.setdefault(p.stat().st_size, p)
        dedup_orig[stem] = list(by_size.values())

    by_cat: dict[str, list[tuple[Path, Path]]] = defaultdict(list)
    cat_summary: dict[str, dict[str, int]] = defaultdict(lambda: {"paired": 0, "ambig": 0, "arw_or_other": 0})
    total_ret = 0

    for ret_p in sorted((root / "无水印").rglob("*")):
        if not (ret_p.is_file() and not ret_p.name.startswith("._") and ret_p.suffix.lower() in {".jpg", ".jpeg"}):
            continue
        total_ret += 1
        cat = ret_p.parent.name
        base = re.sub(r"(?:__\d+)+$", "", ret_p.stem).lower()
        cands = dedup_orig.get(base, [])
        if len(cands) == 1:
            by_cat[cat].append((cands[0], ret_p))
            cat_summary[cat]["paired"] += 1
        elif len(cands) > 1:
            cat_summary[cat]["ambig"] += 1
        else:
            cat_summary[cat]["arw_or_other"] += 1

    stats = {
        "total_orig_jpg": total_orig_jpg,
        "total_ret_jpg": total_ret,
        "total_paired": sum(len(v) for v in by_cat.values()),
        "total_ambig": sum(v["ambig"] for v in cat_summary.values()),
        "total_unmatched_arw_or_other": sum(v["arw_or_other"] for v in cat_summary.values()),
        "by_category": dict(sorted(cat_summary.items())),
    }
    return by_cat, stats


def read_iso(path: Path) -> int | None:
    try:
        with Image.open(path) as im:
            ex = im.getexif()
            sub = ex.get_ifd(ExifTags.IFD.Exif) if ex else {}
            v = sub.get(34855)
            return int(v) if v is not None else None
    except Exception:
        return None


def build_html(out_dir: Path, rows: list[dict[str, Any]], summary: dict[str, Any], pair_stats: dict[str, Any]) -> None:
    cat_rows = "".join(
        f"<tr><td>{html.escape(cat)}</td><td>{v['paired']}</td><td>{v['ambig']}</td><td>{v['arw_or_other']}</td></tr>"
        for cat, v in pair_stats["by_category"].items()
    )
    cards = []
    for r in rows:
        p = r["params"]
        g = p["global"]
        sc = p["scene"]
        qc = r["qc"]
        man = r["manual_opt"]
        inc_faces = [s for s in p["subjects"] if s["included"]]
        ign_faces = [s for s in p["subjects"] if not s["included"]]
        face_lines = "".join(
            f"<div>主体 #{s['id']} [<b>{html.escape(str(s.get('skin_tone_band', 'medium')))}</b>, ITA {s.get('ita_norm_deg', 0.0):+.0f}°]: 原 L* <b>{s['face_l_before']}</b> → V4 L* <b>{r['v3_face_ls'][i]}</b> "
            f"(补光 <b>+{s['fill_ev']:.2f}</b> · 匀光 <b>+{s.get('shadow_eq_ev', 0.0):.2f}</b> · 压油光 <b>{s.get('hotspot_tame_ev', 0.0):+.2f} EV</b>)</div>"
            for i, s in enumerate(inc_faces)
            if i < len(r["v3_face_ls"])
        )
        if not face_lines:
            face_lines = f"<div class='muted'>无纳入补光主体脸" + (f"（忽略 {len(ign_faces)} 个侧脸/远景/虚化）" if ign_faces else "") + "</div>"
        elif ign_faces:
            face_lines += f"<div class='muted'>已忽略 {len(ign_faces)} 个侧脸/后排/虚化人脸</div>"

        crop = p.get("crop", {})
        crop_line = (
            f"<b>已拉直 {crop['rotate_deg']:+.2f}°</b>（保留原比例 {crop['keep_area_pct']}%）"
            if crop.get("applied")
            else f"未裁切（{html.escape(str(crop.get('reason', '')))}）"
        )
        bm = r["brand_meta"]
        brand_line = (
            f"vivo Blue 保真覆盖 <b>{bm['brand_hue_coverage']*100:.1f}%</b> · "
            f"黑位防灰覆盖 <b>{bm['black_anchor_coverage']*100:.1f}%</b>"
            + (f" · KV特征命中 {len(bm['kv_matches'])} 处" if bm.get("kv_matches") else "")
        )
        man_line = (
            f"人工实际动作: EV <b>{man['global_ev']:+.2f}</b> · 阴影 <b>{man['shadow_ev']:+.2f}</b> · "
            f"高光 <b>{man['highlight_ev']:+.2f}</b> · Δb* <b>{man['delta_b']:+.1f}</b>"
            if man and man.get("global_ev") is not None
            else "人工光学诊断: 未对齐"
        )
        qc_badge = (
            "<span class='badge ok'>QC PASS</span>"
            if qc["passed"]
            else f"<span class='badge warn'>QC: {html.escape(', '.join(qc['warnings']))}</span>"
        )
        json_pretty = html.escape(json.dumps(p, ensure_ascii=False, indent=2))
        cards.append(
            f"""
        <section class="card">
          <div class="card-head">
            <div>
              <h3>[{html.escape(r['category'])}] {html.escape(r['name'])}
                <span class="badge">{html.escape(sc['type'])}</span>
                {qc_badge}
              </h3>
              <div class="meta">1920px 耗时 <b>{r['timing_ms']['total']} ms</b> · ΔE(对齐后): 原图 {r['de_orig_vs_manual']} → V4 <b>{r['de_v3_vs_manual']}</b> · {man_line}</div>
            </div>
            <div style="display:flex;gap:8px;flex-wrap:wrap">
              <button class="toggle-btn" onclick="cycleView(this,'brand')">查看 vivo Blue & 黑位保护图</button>
              <button class="toggle-btn" onclick="cycleView(this,'fill')">查看补光热力图</button>
            </div>
          </div>
          <div class="trio">
            <figure><img src="{html.escape(r['img_orig'])}" loading="lazy"><figcaption>1. 原图 ({html.escape(r['orig_rel'])})</figcaption></figure>
            <figure><img class="v3-img" data-v3="{html.escape(r['img_v3'])}" data-map="{html.escape(r['img_map'])}" data-brand="{html.escape(r['img_brand'])}" src="{html.escape(r['img_v3'])}" loading="lazy"><figcaption class="v3-cap">2. Snapflare Engine V4（清冷科技感默认预设 + 分肤色匀光 + 氛围优先）</figcaption></figure>
            <figure><img src="{html.escape(r['img_manual'])}" loading="lazy"><figcaption>3. 精修无水印 ({html.escape(r['ret_name'])})</figcaption></figure>
          </div>
          <div class="params-row">
            <div class="pbox">
              <div class="ptitle">V3.2 线性参数 & 2A 拉直</div>
              <div>曝光 <b>{g['exposure_ev']:+.2f} EV</b> · 阴影 <b>{g['shadows']:+.0f}</b> · 高光 <b>{g['highlights']:+.0f}</b> · 色温 <b>{g['temperature_shift']:+.0f}</b> · Tint <b>{g['tint']:+.1f}</b></div>
              <div>自动 Cropping(2A): {crop_line}</div>
            </div>
            <div class="pbox">
              <div class="ptitle">主体逐人测光 & vivo 品牌保护</div>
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
<title>Snapflare Experiment 08 · MWC 2026 vivo 跨场景盲测报告</title>
<style>
  body {{ margin:0; padding:26px; background:#0d0f13; color:#e6eaf2; font:14px/1.6 -apple-system,BlinkMacSystemFont,"PingFang SC",sans-serif; }}
  .wrap {{ max-width:1520px; margin:0 auto; }}
  h1,h2,h3 {{ margin:0 0 10px; font-weight:600; }}
  .sub {{ color:#9aa4b8; margin-bottom:20px; }}
  .kpis {{ display:grid; grid-template-columns:repeat(auto-fit,minmax(210px,1fr)); gap:12px; margin-bottom:20px; }}
  .kpi {{ background:#151922; border:1px solid #252b38; border-radius:10px; padding:14px 16px; }}
  .kpi .k {{ font-size:12px; color:#8f99ad; }}
  .kpi .v {{ font-size:22px; font-weight:700; margin-top:4px; color:#5ce1e6; }}
  .kpi .n {{ font-size:12px; color:#9aa4b8; margin-top:4px; }}
  table {{ width:100%; border-collapse:collapse; background:#151922; border:1px solid #252b38; border-radius:10px; overflow:hidden; font-size:13px; margin-bottom:22px; }}
  th,td {{ padding:8px 11px; border-bottom:1px solid #232836; text-align:left; }}
  th {{ color:#9aa4b8; background:#11141c; }}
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
    cap.textContent = '2. Snapflare Engine V4（清冷科技感默认预设 + 分肤色匀光 + 氛围优先）';
  }} else if (target === 'fill') {{
    img.src = img.dataset.map;
    img.dataset.mode = 'fill';
    cap.textContent = '2. 补光增益场热力图 + 主体筛选框';
  }} else {{
    img.src = img.dataset.brand;
    img.dataset.mode = 'brand';
    cap.textContent = '2. 品牌保护图（青色=vivo Blue RGB 30,70,230 保真 · 琥珀色=黑位防灰）';
  }}
}}
</script>
</head>
<body>
<div class="wrap">
  <h1>Snapflare Engine V4 · MWC 2026 vivo 清冷科技感默认预设 + 分肤色匀光验证（16 张样片）</h1>
  <div class="sub">自动配对 {pair_stats['total_paired']} 对唯一 JPEG · 氛围优先 + vivo Blue 软护栏 + 黑位防灰 · 分肤色自适应匀光/压油光 · 2A保守拉直 · 纯本地只读未上传</div>
  <div class="kpis">
    <div class="kpi"><div class="k">1920px 平均耗时（M4 Max CPU）</div><div class="v">{summary['avg_total_ms']} ms</div><div class="n">P95: {summary['p95_total_ms']} ms</div></div>
    <div class="kpi"><div class="k">跨场景对齐色差 ΔE（vs 精修）</div><div class="v">{summary['avg_de_orig']} → {summary['avg_de_v3']}</div><div class="n">零调参直接迁移 MWC 展馆</div></div>
    <div class="kpi"><div class="k">主体人脸目标亮度 L*</div><div class="v">{summary['median_orig_face_l']} → {summary['median_v3_face_l']}</div><div class="n">纳入 {summary['total_included_faces']}/{summary['total_detected_faces']} 主体正脸</div></div>
    <div class="kpi"><div class="k">2A 保守自动拉直触发</div><div class="v">{summary['crop_applied_count']} / {summary['count']} 张</div><div class="n">严格锁定原长宽比</div></div>
  </div>
  <h2>一、MWC Vivo 自动配对盘点</h2>
  <table><thead><tr><th>精修分类目录</th><th>唯一配对 JPEG</th><th>多候选歧义</th><th>仅 RAW(ARW) 或其他</th></tr></thead><tbody>{cat_rows}</tbody></table>
  <h2>二、16 张跨场景随机抽样三栏对比（原图｜V3.2｜人工精修）</h2>
  {"".join(cards)}
</div>
</body>
</html>"""
    (out_dir / "report.html").write_text(doc, encoding="utf-8")


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--dataset", type=Path, default=Path("/Volumes/My Book/2026Mar MWC Vivo"))
    parser.add_argument("--yunet", type=Path, default=Path("ai-lab/private/yunet.onnx"))
    parser.add_argument("--logo", type=Path, default=Path("ai-lab/private/vivo_brand_logo.png"))
    parser.add_argument("--out", type=Path, default=Path("ai-lab/private/experiment08"))
    parser.add_argument("--seed", type=int, default=20260301)
    args = parser.parse_args()

    out_dir = args.out
    (out_dir / "img").mkdir(parents=True, exist_ok=True)

    by_cat, pair_stats = pair_mwc_vivo(args.dataset)
    print("Pairing summary:", json.dumps({k: v for k, v in pair_stats.items() if k != "by_category"}, ensure_ascii=False), flush=True)

    # Stratified random sample: 16 pairs spanning all 9 paired categories
    quotas = {
        "vivoLeaders": 3,
        "Groupphoto": 2,
        "ExperienceArea": 3,
        "EmptyShots": 2,
        "ProductUltra": 2,
        "SigningSpecials": 1,
        "Staff": 1,
        "Coffee": 1,
        "Others": 1,
    }
    rng = random.Random(args.seed)
    chosen: list[tuple[str, Path, Path]] = []
    for cat, q in quotas.items():
        pool = list(by_cat.get(cat, []))
        rng.shuffle(pool)
        for orig_p, ret_p in pool[:q]:
            chosen.append((cat, orig_p, ret_p))

    brand_profile = default_vivo_mwc_profile(logo_path=args.logo)
    rows: list[dict[str, Any]] = []

    for cat, orig_p, ret_p in chosen:
        name = orig_p.name
        iso = read_iso(orig_p)
        orig_1920 = load_srgb_u8(orig_p, 1920)
        ret_1280 = load_srgb_u8(ret_p, 1280)

        t0 = time.perf_counter()
        params = predict_v3_params(
            orig_1920,
            yunet_path=args.yunet,
            iso=iso,
            brand_profile=brand_profile,
            enable_crop_2a=True,
        )
        t1 = time.perf_counter()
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

        v3_1920 = apply_conservative_crop(v3_uncropped, crop_saved) if (crop_saved and crop_saved.get("applied")) else v3_uncropped
        t2 = time.perf_counter()

        analyze_ms = round((t1 - t0) * 1000.0, 1)
        render_ms = round((t2 - t1) * 1000.0, 1)
        total_ms = round((t2 - t0) * 1000.0, 1)
        v3_face_ls = measure_face_l_list(v3_uncropped, params["subjects"])

        # Optical diagnosis vs manual retouching (1280px aligned)
        sc_1280 = 1280.0 / float(max(orig_1920.shape[:2]))
        w12, h12 = int(round(orig_1920.shape[1] * sc_1280)), int(round(orig_1920.shape[0] * sc_1280))
        orig_1280 = cv2.resize(orig_1920, (w12, h12), interpolation=cv2.INTER_AREA)
        v3_1280 = cv2.resize(v3_uncropped, (w12, h12), interpolation=cv2.INTER_AREA)

        al = align_orig_to_ret(orig_1280, ret_1280)
        de_orig = de_v3 = None
        manual_opt = None
        if al is not None:
            orig_w, valid, _ = al
            faces_diag = detect_subject_faces(orig_w, args.yunet, valid)
            manual_opt = analyze_optical_delta(orig_w, ret_1280, valid, faces_diag)
            de_orig = manual_opt["mean_de"]
            al_v3 = align_orig_to_ret(v3_1280, ret_1280)
            if al_v3 is not None:
                v3_w, v_valid, _ = al_v3
                r_lab = cv2.cvtColor(cv2.GaussianBlur(ret_1280.astype(np.float32) / 255.0, (0, 0), 3), cv2.COLOR_RGB2LAB)
                v_lab = cv2.cvtColor(cv2.GaussianBlur(v3_w.astype(np.float32) / 255.0, (0, 0), 3), cv2.COLOR_RGB2LAB)
                de_v3 = round(float(np.linalg.norm((v_lab - r_lab)[v_valid], axis=1).mean()), 2)

        stem = f"{cat}_{orig_p.stem}"

        def save_preview(arr_or_pil: np.ndarray | Image.Image, rel: str) -> str:
            im = arr_or_pil if isinstance(arr_or_pil, Image.Image) else Image.fromarray(arr_or_pil)
            im = im.copy()
            im.thumbnail((960, 960), Image.Resampling.LANCZOS)
            im.save(out_dir / rel, quality=90)
            return rel

        img_orig = save_preview(orig_1920, f"img/{stem}_orig.jpg")
        img_v3 = save_preview(v3_1920, f"img/{stem}_v3.jpg")
        img_manual = save_preview(ret_1280, f"img/{stem}_manual.jpg")
        img_map = save_preview(render_fill_heatmap(orig_1920, debug["fill_ev_map"], params["subjects"]), f"img/{stem}_map.jpg")
        img_brand = save_preview(render_brand_map(orig_1920, debug["black_anchor_mask"], debug["brand_hue_mask"]), f"img/{stem}_brand.jpg")

        rows.append(
            {
                "category": cat,
                "name": name,
                "orig_rel": str(orig_p.relative_to(args.dataset)),
                "ret_name": ret_p.name,
                "params": params,
                "qc": qc,
                "brand_meta": debug["brand_meta"],
                "manual_opt": {k: v for k, v in (manual_opt or {}).items() if k != "tone_curve"},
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
        cr_str = f"rot={cr['rotate_deg']:+.2f}°" if cr.get("applied") else "crop=0"
        print(
            f"  [{cat:15s}] {name:12s} | {params['scene']['type']:21s} | {total_ms:5.0f}ms | "
            f"EV={params['global']['exposure_ev']:+.2f} Sh={params['global']['shadows']:+.0f} T={params['global']['temperature_shift']:+.0f} | "
            f"vivoB={debug['brand_meta']['brand_hue_coverage']*100:4.1f}% blk={debug['brand_meta']['black_anchor_coverage']*100:4.1f}% | "
            f"faces={inc_n}/{len(params['subjects'])} | {cr_str} | ΔE: {de_orig}->{de_v3}",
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

    (out_dir / "results.json").write_text(
        json.dumps({"pair_stats": pair_stats, "summary": summary, "rows": rows}, ensure_ascii=False, indent=2),
        encoding="utf-8",
    )
    build_html(out_dir, rows, summary, pair_stats)

    # Save 2 split 3-column contact sheets (8 rows each) for immediate visual inspection
    try:
        font = ImageFont.truetype("/System/Library/Fonts/Helvetica.ttc", 16)
    except Exception:
        font = ImageFont.load_default()
    for part_idx, chunk in enumerate([rows[:8], rows[8:]], start=1):
        if not chunk:
            continue
        cell_w, cell_h = 940, 226
        sheet = Image.new("RGB", (cell_w + 20, len(chunk) * cell_h + 20), "#101217")
        draw = ImageDraw.Draw(sheet)
        for idx, r in enumerate(chunk):
            y0 = 10 + idx * cell_h
            g = r["params"]["global"]
            inc_n = sum(1 for s in r["params"]["subjects"] if s["included"])
            bm = r["brand_meta"]
            title = (
                f"[{r['category']}] {r['name']} | {r['params']['scene']['type']} | EV {g['exposure_ev']:+.2f} T {g['temperature_shift']:+.0f} | "
                f"vivoB {bm['brand_hue_coverage']*100:.0f}% | faces {inc_n}/{len(r['params']['subjects'])} | dE {r['de_orig_vs_manual']}->{r['de_v3_vs_manual']}"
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
