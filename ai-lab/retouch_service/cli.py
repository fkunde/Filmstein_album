"""CLI tool for single-photo or folder batch retouching using Snapflare Engine V4.4."""
from __future__ import annotations

import argparse
import json
from pathlib import Path

from .pipeline import RetouchEngineAdapter, RetouchRequestOptions


def main() -> None:
    parser = argparse.ArgumentParser(description="Snapflare AI Retouch CLI (V4.4)")
    parser.add_argument("input", type=Path, help="Input JPEG/PNG file (never overwritten)")
    parser.add_argument("-o", "--output", type=Path, required=True, help="Output JPEG path")
    parser.add_argument("--json", type=Path, default=None, help="Optional output path for explainable params JSON")
    parser.add_argument("--yunet", type=Path, default=Path("ai-lab/private/yunet.onnx"))
    parser.add_argument("--preset", default="clean_tech_cool")
    parser.add_argument("--xmp", type=str, default=None, help="Optional Lightroom .xmp preset path")
    parser.add_argument("--xmp-strength", type=float, default=0.75)
    parser.add_argument("--skin-smooth", type=float, default=0.46)
    parser.add_argument("--brand", default=None, choices=[None, "dji", "vivo"])
    parser.add_argument("--no-crop", action="store_true")
    parser.add_argument("--max-edge", type=int, default=1920)
    args = parser.parse_args()

    if args.input.resolve() == args.output.resolve():
        raise SystemExit("Refusing to overwrite original input image.")

    adapter = RetouchEngineAdapter(yunet_path=args.yunet)
    opts = RetouchRequestOptions(
        max_edge=args.max_edge,
        preset=args.preset,
        xmp_path=args.xmp,
        xmp_strength=args.xmp_strength,
        skin_smooth_strength=args.skin_smooth,
        brand_preset=args.brand,
        enable_crop_2a=not args.no_crop,
    )
    res = adapter.process_bytes(args.input.read_bytes(), opts)
    args.output.parent.mkdir(parents=True, exist_ok=True)
    args.output.write_bytes(res.jpeg_bytes)
    if args.json:
        args.json.parent.mkdir(parents=True, exist_ok=True)
        args.json.write_text(
            json.dumps(
                {"timing_ms": res.timing_ms, "qc": res.qc, "params": res.params},
                ensure_ascii=False,
                indent=2,
            ),
            encoding="utf-8",
        )
    print(
        f"OK {args.output} ({res.width}x{res.height}, {len(res.jpeg_bytes)//1024} KB) "
        f"in {res.timing_ms['total']} ms | QC={'PASS' if res.qc['passed'] else res.qc['warnings']}"
    )


if __name__ == "__main__":
    main()
