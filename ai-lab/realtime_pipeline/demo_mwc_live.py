"""Experiment 16 — Snapflare End-to-End Real-Time Workflow Live Demo on Real MWC Vivo Bursts.

Runs the complete tethered streaming pipeline strictly inside `ai-lab/`:
  Raw Camera Burst Stream (MWC Vivo)
      -> Stage 1: MediaPipe Blink / Sharpness / Expression Analysis
      -> Stage 2: Streaming Burst Grouping & Best-Shot Culling
      -> Stage 3: Engine V5.1.2 Auto-Retouch + Streaming SceneSync (Winners ONLY!)
      -> Stage 4: Subtle Preview Watermark + Client Gallery Delivery + Full Audit Boards
"""
from __future__ import annotations

import argparse
import json
from pathlib import Path
from typing import Any

import numpy as np
from PIL import Image, ImageDraw, ImageFont, ImageOps

from realtime_pipeline import SnapflareRealtimePipeline
from retouch_service.pipeline import RetouchRequestOptions


def _font(sz: int) -> ImageFont.FreeTypeFont | ImageFont.ImageFont:
    for fp in ("/System/Library/Fonts/Helvetica.ttc", "/System/Library/Fonts/Supplemental/Arial.ttf"):
        if Path(fp).exists():
            return ImageFont.truetype(fp, sz)
    return ImageFont.load_default()


def _load_rgb(path: Path, max_edge: int = 1280) -> np.ndarray:
    with Image.open(path) as im:
        im.draft("RGB", (max_edge, max_edge))
        im = ImageOps.exif_transpose(im).convert("RGB")
        im.thumbnail((max_edge, max_edge), Image.Resampling.LANCZOS)
        return np.asarray(im, dtype=np.uint8)


def _render_burst_audit_board(
    bursts: list[dict[str, Any]],
    path_map: dict[str, Path],
    out_path: Path,
    max_cols: int = 6,
) -> None:
    """Visualizes every burst row chronologically with color-coded culling badges."""
    f_hdr = _font(22)
    f_lbl = _font(17)
    f_sm = _font(14)
    tw, th = 360, 290
    row_hdr_h = 40

    # Show up to 8 multi-frame or interesting bursts so the board stays crisp & readable
    show_bursts = [b for b in bursts if b["size"] >= 2][:8]
    if len(show_bursts) < 4:
        show_bursts = bursts[:8]

    rows: list[Image.Image] = []
    for b in show_bursts:
        decs = b["decisions"][:max_cols]
        w_row = max_cols * tw
        canvas = Image.new("RGB", (w_row, row_hdr_h + th), (14, 16, 22))
        d = ImageDraw.Draw(canvas)
        d.rectangle([0, 0, w_row, row_hdr_h], fill=(24, 28, 38))
        n_blink = sum(1 for x in b["decisions"] if x["status"] == "CULLED_BLINK")
        n_dup = sum(1 for x in b["decisions"] if x["status"] == "CULLED_DUPLICATE")
        n_blur = sum(1 for x in b["decisions"] if x["status"] == "CULLED_BLUR")
        ret = b.get("retouch") or {}
        rt_str = ret.get("scene_route", {}).get("route", "n/a")
        sync_str = (ret.get("scene_sync") or {}).get("status", "n/a")
        hdr_txt = (
            f"BURST #{b['burst_id']} ({b['size']} shots -> Winner: {b['winner_id']} | "
            f"Culled: {n_blink} blink, {n_blur} blur, {n_dup} dup | V5.1.2: {rt_str} / {sync_str})"
        )
        d.text((14, 9), hdr_txt, fill=(240, 245, 255), font=f_hdr)

        for ci, dec in enumerate(decs):
            pid = dec["photo_id"]
            st = dec["status"]
            q = dec["quality"]
            arr = _load_rgb(path_map[pid], max_edge=640)
            im = Image.fromarray(arr)
            im.thumbnail((tw - 16, th - 68), Image.Resampling.LANCZOS)

            if st.startswith("SELECTED"):
                border = (46, 204, 113)  # Green
                badge_bg = (22, 110, 62)
                tag = "SELECTED BEST" if st == "SELECTED_BEST" else "RESCUE BEST"
            elif st == "CULLED_BLINK":
                border = (231, 76, 60)   # Red
                badge_bg = (145, 32, 28)
                tag = "CULLED: BLINK"
            elif st == "CULLED_BLUR":
                border = (230, 126, 34)  # Orange
                badge_bg = (140, 74, 18)
                tag = "CULLED: BLUR"
            else:
                border = (120, 130, 148) # Muted Slate
                badge_bg = (58, 64, 78)
                tag = "CULLED: DUP"

            tile = Image.new("RGB", (tw, th), (20, 22, 28))
            td = ImageDraw.Draw(tile)
            td.rectangle([2, 2, tw - 3, th - 3], outline=border, width=4)
            td.rectangle([6, 6, tw - 7, 56], fill=badge_bg)
            td.text((12, 9), f"{pid} | {tag}", fill=(255, 255, 255), font=f_lbl)
            td.text(
                (12, 33),
                f"Score={dec['burst_score']:.1f} Eyes={q['eye_open_score']:.0f} Sh={q['face_sharpness']:.0f} ({q['blink_state']})",
                fill=(225, 235, 248),
                font=f_sm,
            )
            ox = (tw - im.width) // 2
            oy = 62 + (th - 68 - im.height) // 2
            tile.paste(im, (ox, oy))
            # Dim culled images slightly so the green WINNER pops out immediately!
            if not st.startswith("SELECTED"):
                dim = Image.new("RGBA", im.size, (0, 0, 0, 55))
                blended = Image.alpha_composite(im.convert("RGBA"), dim).convert("RGB")
                tile.paste(blended, (ox, oy))
            canvas.paste(tile, (ci * tw, row_hdr_h))
        rows.append(canvas)

    out = Image.new("RGB", (rows[0].width, sum(r.height for r in rows)), (10, 12, 16))
    y = 0
    for r in rows:
        out.paste(r, (0, y))
        y += r.height
    out.save(out_path, quality=90)


def _render_blink_proof_board(
    bursts: list[dict[str, Any]],
    path_map: dict[str, Path],
    out_path: Path,
) -> int:
    """Renders 1:1 zoomed face pairs: Culled Blink Face (RED) vs Winning Open-Eye Face (GREEN) from same burst."""
    f_lbl = _font(19)
    f_sm = _font(15)
    fw, fh = 420, 440
    pairs: list[Image.Image] = []

    for b in bursts:
        winner_id = b.get("winner_id")
        if not winner_id:
            continue
        blinks = [d for d in b["decisions"] if d["status"] == "CULLED_BLINK" and d["quality"].get("blink_face_box")]
        if not blinks:
            continue
        win_dec = next((d for d in b["decisions"] if d["photo_id"] == winner_id), None)
        if not win_dec:
            continue

        b_dec = blinks[0]
        arr_b = _load_rgb(path_map[b_dec["photo_id"]], max_edge=1600)
        arr_w = _load_rgb(path_map[winner_id], max_edge=1600)
        bx0, by0, bx1, by1 = b_dec["quality"]["blink_face_box"]
        # Map box cleanly to loaded arr_b resolution
        hb, wb = arr_b.shape[:2]
        cx, cy = (bx0 + bx1) // 2, (by0 + by1) // 2
        side = max(90, int(max(bx1 - bx0, by1 - by0) * 1.15))

        def _crop_face(arr: np.ndarray, box: list[int]) -> np.ndarray:
            hh, ww = arr.shape[:2]
            x0, y0, x1, y1 = box
            ccx, ccy = (x0 + x1) // 2, (y0 + y1) // 2
            sd = max(90, int(max(x1 - x0, y1 - y0) * 1.25))
            return arr[max(0, ccy - sd) : min(hh, ccy + sd), max(0, ccx - sd) : min(ww, ccx + sd)]

        crop_b = _crop_face(arr_b, [bx0, by0, bx1, by1])
        # Match the EXACT SAME PERSON in winner frame (must be spatially close, else crop same bbox!)
        w_faces = [f for f in win_dec["quality"].get("faces", []) if f.get("is_primary")]
        w_box = [bx0, by0, bx1, by1]
        if w_faces:
            best_f = min(
                w_faces,
                key=lambda f: abs(0.5 * (f["box"][0] + f["box"][2]) - cx) + abs(0.5 * (f["box"][1] + f["box"][3]) - cy),
            )
            dist_same = abs(0.5 * (best_f["box"][0] + best_f["box"][2]) - cx)
            if dist_same < wb * 0.18:
                w_box = best_f["box"]
        crop_w = _crop_face(arr_w, w_box)

        def _tile(arr: np.ndarray, title: str, sub: str, bg: tuple[int, int, int]) -> Image.Image:
            im = Image.fromarray(arr)
            im.thumbnail((fw - 16, fh - 60), Image.Resampling.LANCZOS)
            t = Image.new("RGB", (fw, fh), (18, 20, 26))
            d = ImageDraw.Draw(t)
            d.rectangle([0, 0, fw, 52], fill=bg)
            d.text((10, 6), title, fill=(255, 255, 255), font=f_lbl)
            d.text((10, 30), sub, fill=(230, 240, 255), font=f_sm)
            t.paste(im, ((fw - im.width) // 2, 56 + (fh - 60 - im.height) // 2))
            return t

        qb = b_dec["quality"]
        qw = win_dec["quality"]
        t1 = _tile(
            crop_b,
            f"Burst #{b['burst_id']} CULLED BLINK: {b_dec['photo_id']}",
            f"Eyes={qb['eye_open_score']:.0f} state={qb['blink_state']} Score={b_dec['burst_score']:.1f}",
            (145, 32, 28),
        )
        t2 = _tile(
            crop_w,
            f"Burst #{b['burst_id']} WINNER: {winner_id}",
            f"Eyes={qw['eye_open_score']:.0f} state={qw['blink_state']} Score={win_dec['burst_score']:.1f}",
            (22, 110, 62),
        )
        row = Image.new("RGB", (fw * 2, fh), (12, 14, 18))
        row.paste(t1, (0, 0))
        row.paste(t2, (fw, 0))
        pairs.append(row)
        if len(pairs) >= 4:
            break

    if pairs:
        out = Image.new("RGB", (fw * 2, sum(r.height for r in pairs)), (10, 12, 16))
        y = 0
        for r in pairs:
            out.paste(r, (0, y))
            y += r.height
        out.save(out_path, quality=90)
    return len(pairs)


def _render_client_gallery_board(
    res: Any,
    out_path: Path,
) -> None:
    """Simulates the Client Real-Time Gallery: ORIG vs V5.1.2 Live Delivered Preview for every burst winner."""
    f_hdr = _font(24)
    f_lbl = _font(19)
    f_sm = _font(15)
    tw, th = 640, 460
    banner_h = 68

    items = res.delivered_gallery[:8]
    rows: list[Image.Image] = []
    for item in items:
        orig_arr = _load_rgb(Path(item["source_path"]), max_edge=1280)
        live_arr = _load_rgb(Path(item["client_preview_path"]), max_edge=1280)
        rt = item["scene_route"]["route"]
        grp = " [GROUP]" if item["scene_route"].get("is_group_photo") else ""
        sync = (item.get("scene_sync") or {}).get("status", "standalone")
        crop = item.get("crop") or {}
        crop_s = f"Crop={crop.get('rotate_deg', 0):+.2f}deg" if crop.get("applied") else "Crop=level"

        def _tile(arr: np.ndarray, title: str, sub: str, bg: tuple[int, int, int]) -> Image.Image:
            im = Image.fromarray(arr)
            im.thumbnail((tw - 16, th - 56), Image.Resampling.LANCZOS)
            t = Image.new("RGB", (tw, th), (16, 18, 24))
            d = ImageDraw.Draw(t)
            d.rectangle([0, 0, tw, 50], fill=bg)
            d.text((12, 5), title, fill=(255, 255, 255), font=f_lbl)
            d.text((12, 29), sub, fill=(215, 232, 255), font=f_sm)
            t.paste(im, ((tw - im.width) // 2, 54 + (th - 56 - im.height) // 2))
            return t

        t1 = _tile(
            orig_arr,
            f"Burst #{item['burst_id']} ({item['burst_size']} shots) -> RAW WINNER: {item['photo_id']}",
            "Camera Direct JPEG (Selected best open-eye + sharpest frame)",
            (40, 44, 56),
        )
        t2 = _tile(
            live_arr,
            f"CLIENT LIVE GALLERY -> V5.1.2 ({rt}{grp})",
            f"{item['retouch_ms']:.0f}ms | QC={item['qc']['passed']} | {crop_s} | Sync={sync}",
            (20, 76, 128),
        )
        row = Image.new("RGB", (tw * 2, th), (12, 14, 18))
        row.paste(t1, (0, 0))
        row.paste(t2, (tw, 0))
        rows.append(row)

    w_tot = tw * 2
    h_tot = banner_h + sum(r.height for r in rows)
    out = Image.new("RGB", (w_tot, h_tot), (10, 12, 16))
    d = ImageDraw.Draw(out)
    d.rectangle([0, 0, w_tot, banner_h], fill=(16, 36, 68))
    d.text(
        (18, 10),
        f"SNAPFLARE LIVE WORKFLOW (MWC vivo Real Bursts): {res.total_ingested} Raw Shots -> {res.selected_count} Client Previews",
        fill=(255, 255, 255),
        font=f_hdr,
    )
    d.text(
        (18, 40),
        f"Culled: {res.culled_blink} Blinks + {res.culled_blur} Blurs + {res.culled_duplicate} Duplicates | "
        f"Retouch Compute Saved: {res.compute_saved_pct:.1f}% | Avg Cull: {res.avg_cull_ms_per_frame:.0f}ms/img | Avg Retouch: {res.avg_retouch_ms_per_winner:.0f}ms/winner",
        fill=(165, 225, 255),
        font=f_lbl,
    )
    y = banner_h
    for r in rows:
        out.paste(r, (0, y))
        y += r.height
    out.save(out_path, quality=90)


def main() -> None:
    parser = argparse.ArgumentParser(description="Run Snapflare E2E Live Workflow on real MWC Vivo bursts")
    parser.add_argument("--files", nargs="+", required=True, help="Ordered list of raw camera JPEG paths")
    parser.add_argument("--out-dir", type=Path, default=Path("ai-lab/private/experiment16_realtime_e2e"))
    parser.add_argument("--intensity", type=float, default=1.0)
    args = parser.parse_args()

    photo_paths = [Path(p) for p in args.files]
    args.out_dir.mkdir(parents=True, exist_ok=True)
    gallery_dir = args.out_dir / "client_gallery"

    pipe = SnapflareRealtimePipeline(
        yunet_path=Path("ai-lab/private/yunet.onnx"),
        face_landmarker_path=Path("scripts/blink/face_landmarker.task"),
        vivo_logo_path=Path("ai-lab/private/vivo_brand_logo.png"),
        retouch_opts=RetouchRequestOptions(
            preset="clean_tech_cool",
            intensity=args.intensity,
            brand_preset="vivo",
            enable_crop_2a=True,
            enable_screen_moire=True,
        ),
        max_burst_gap_sec=2.5,
        max_burst_span_sec=5.5,
        max_burst_size=7,
        burst_sim_threshold=0.85,
        watermark_text="SNAPFLARE · MWC LIVE PREVIEW",
    )

    res = pipe.process_stream(photo_paths, output_gallery_dir=gallery_dir, session_id="mwc-live-demo-01")

    print("\n================ SNAPFLARE E2E LIVE WORKFLOW SUMMARY ================")
    print(f"Total Camera Raw Shots : {res.total_ingested}")
    print(f"Detected Burst Groups  : {res.total_bursts}")
    print(f"Delivered to Client    : {res.selected_count} (V5.1.2 Retouched + SceneSynced + Watermarked)")
    print(f"Culled Automatically   : {res.culled_blink} BLINK, {res.culled_blur} BLUR, {res.culled_duplicate} DUPLICATE")
    print(f"Retouch Compute Saved  : {res.compute_saved_pct:.1f}%")
    print(f"Avg Stage 1/2 Cull     : {res.avg_cull_ms_per_frame:.1f} ms / raw frame")
    print(f"Avg Stage 3 Retouch    : {res.avg_retouch_ms_per_winner:.1f} ms / delivered winner")
    print(f"Total E2E Wall Time    : {res.total_wall_ms / 1000.0:.2f} s")
    for b in res.bursts:
        statuses = ", ".join(f"{d['photo_id']}:{d['status']}({d['burst_score']})" for d in b["decisions"])
        print(f"  Burst #{b['burst_id']:2d} (n={b['size']}): {statuses}")

    path_map = {p.stem: p for p in photo_paths}
    _render_burst_audit_board(res.bursts, path_map, args.out_dir / "exp16_burst_culling_audit.jpg")
    n_blink_pairs = _render_blink_proof_board(res.bursts, path_map, args.out_dir / "exp16_blink_proof_1to1.jpg")
    _render_client_gallery_board(res, args.out_dir / "exp16_client_gallery_live.jpg")

    report = {
        "session_id": res.session_id,
        "total_ingested": res.total_ingested,
        "total_bursts": res.total_bursts,
        "selected_count": res.selected_count,
        "culled_blink": res.culled_blink,
        "culled_blur": res.culled_blur,
        "culled_duplicate": res.culled_duplicate,
        "compute_saved_pct": res.compute_saved_pct,
        "total_wall_ms": res.total_wall_ms,
        "avg_cull_ms_per_frame": res.avg_cull_ms_per_frame,
        "avg_retouch_ms_per_winner": res.avg_retouch_ms_per_winner,
        "blink_proof_pairs": n_blink_pairs,
        "bursts": res.bursts,
        "delivered_gallery": res.delivered_gallery,
    }
    (args.out_dir / "results.json").write_text(json.dumps(report, indent=2, ensure_ascii=False))
    print(f"Saved audit boards & JSON to {args.out_dir} (blink 1:1 proof pairs={n_blink_pairs})")


if __name__ == "__main__":
    main()
