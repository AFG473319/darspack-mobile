#!/usr/bin/env python3
"""Derive clean app-only images from raw emulator captures.

Raw captures are full-screen emulator screencaps. The status bar
is hidden at capture time, and the gesture-navigation pill (which
immersive mode does not hide on this profile) is painted over by
extending the last content row downward -- no app pixels are
cropped away. --top/--bottom remain as manual crop knobs for
profiles where bars show (see shots/README.md). Raw captures are
kept untouched for bug diagnosis.

Also builds contact-sheet.png: a labeled thumbnail grid of the
clean set for a quick whole-app overview.

Usage: python3 shots/crop.py --raw shots-out/raw --out shots-out/clean
"""

from __future__ import annotations

import argparse
import sys
from pathlib import Path

from PIL import Image, ImageDraw, ImageFont

DEFAULT_FONT_CANDIDATES = [
    "/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf",
    "/usr/share/fonts/truetype/liberation/LiberationSans-Regular.ttf",
]


def load_font(size: int) -> ImageFont.ImageFont:
    for candidate in DEFAULT_FONT_CANDIDATES:
        if Path(candidate).exists():
            return ImageFont.truetype(candidate, size)
    return ImageFont.load_default()


def fit_font(draw: ImageDraw.ImageDraw, text: str, max_width: int, start_size: int = 20):
    size = start_size
    while size > 10:
        font = load_font(size)
        if draw.textlength(text, font=font) <= max_width:
            return font
        size -= 2
    return load_font(10)


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--raw", required=True, help="directory of raw captures")
    parser.add_argument("--out", required=True, help="directory for clean images")
    parser.add_argument("--top", type=int, default=0, help="pixels cropped from the top")
    parser.add_argument("--bottom", type=int, default=0, help="pixels cropped from the bottom")
    parser.add_argument(
        "--pill-rows",
        type=int,
        default=36,
        help="bottom rows edge-extended to paint over the gesture pill (0 disables)",
    )
    parser.add_argument("--cols", type=int, default=6, help="contact-sheet columns")
    parser.add_argument("--thumb-width", type=int, default=270, help="contact-sheet thumbnail width")
    args = parser.parse_args()

    raw_dir = Path(args.raw)
    out_dir = Path(args.out)
    out_dir.mkdir(parents=True, exist_ok=True)

    raws = sorted(raw_dir.glob("*.png"))
    if not raws:
        print(f"no raw captures in {raw_dir}", file=sys.stderr)
        return 1

    cleaned: list[tuple[str, str, Path]] = []  # (scene id, palette, clean path)
    expected_size: tuple[int, int] | None = None
    for raw_path in raws:
        with Image.open(raw_path) as img:
            width, height = img.size
            if expected_size is None:
                expected_size = (width, height)
            elif (width, height) != expected_size:
                print(
                    f"warning: {raw_path.name} is {width}x{height}, expected {expected_size}",
                    file=sys.stderr,
                )
            top = max(0, min(args.top, height // 4))
            bottom = max(0, min(args.bottom, height // 4))
            clean = img.crop((0, top, width, height - bottom)) if (top or bottom) else img.copy()
            # Paint over the gesture-navigation pill by extending the
            # last content row downward (skipped when --bottom already
            # cropped the pill zone away).
            if args.bottom == 0 and args.pill_rows > 0 and clean.height > args.pill_rows + 1:
                edge_row = clean.crop(
                    (0, clean.height - args.pill_rows - 1, clean.width, clean.height - args.pill_rows)
                )
                for dy in range(args.pill_rows):
                    clean.paste(edge_row, (0, clean.height - args.pill_rows + dy))
            out_path = out_dir / raw_path.name
            clean.save(out_path)
        stem = raw_path.stem
        scene_id, _, palette = stem.partition("__")
        cleaned.append((scene_id, palette or "dark", out_path))

    print(f"wrote {len(cleaned)} clean images to {out_dir}")

    # Contact sheet over the clean set.
    cols = max(1, args.cols)
    thumb_paths = [path for _, _, path in cleaned]
    thumbs: list[Image.Image] = []
    thumb_height = 0
    for path in thumb_paths:
        with Image.open(path) as img:
            ratio = args.thumb_width / img.width
            thumb_height = round(img.height * ratio)
            thumbs.append(img.resize((args.thumb_width, thumb_height), Image.LANCZOS))
    rows = (len(thumbs) + cols - 1) // cols
    pad = 12
    label_height = 44
    sheet_width = cols * args.thumb_width + (cols + 1) * pad
    sheet_height = rows * (thumb_height + label_height) + (rows + 1) * pad
    sheet = Image.new("RGB", (sheet_width, sheet_height), (17, 17, 17))
    draw = ImageDraw.Draw(sheet)
    for index, ((scene_id, palette, _), thumb) in enumerate(zip(cleaned, thumbs)):
        col = index % cols
        row = index // cols
        x = pad + col * (args.thumb_width + pad)
        y = pad + row * (thumb_height + label_height + pad)
        sheet.paste(thumb, (x, y))
        for line_no, line in enumerate((scene_id, palette)):
            font = fit_font(draw, line, args.thumb_width - 8)
            draw.text((x + 4, y + thumb_height + 4 + line_no * 20), line, fill=(220, 220, 220), font=font)
        thumb.close()

    sheet_path = out_dir / "contact-sheet.png"
    sheet.save(sheet_path)
    print(f"wrote contact sheet {sheet_path} ({sheet_width}x{sheet_height})")
    return 0


if __name__ == "__main__":
    sys.exit(main())
