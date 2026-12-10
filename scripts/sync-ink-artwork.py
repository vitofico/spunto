#!/usr/bin/env python3
"""Copy the canonical ink exports without changing their pixels."""

import argparse
import base64
import random
import re
import shutil
import subprocess
from pathlib import Path
from xml.etree import ElementTree

root = Path(__file__).resolve().parents[1]
parser = argparse.ArgumentParser(description=__doc__)
parser.add_argument("--check", action="store_true")
parser.add_argument(
    "--render-ochre",
    action="store_true",
    help="Render the transparent print with ImageMagick.",
)
args = parser.parse_args()
check = args.check
if check and args.render_ochre:
    parser.error("--check and --render-ochre are mutually exclusive")
encoded = root / "branding/spunto-woodgrain.webp"
wrapper = root / "branding/spunto-woodgrain-mask.svg"
embedded = re.search(
    r'href="data:image/webp;base64,([^"]+)"', wrapper.read_text()
).group(1)
if base64.b64decode(embedded) != encoded.read_bytes():
    raise SystemExit("The SVG mask must embed the canonical compressed ink export.")
print_source = root / "branding/spunto-ochre-print.svg"
print_mask = print_source.with_suffix(".webp")
if args.render_ochre:
    width, height = 700, 265
    resize = f"{width}x{height}!"

    def svg_alpha(source):
        return subprocess.run(
            [
                "magick",
                "-background",
                "none",
                "svg:-",
                "-resize",
                resize,
                "-alpha",
                "extract",
                "-depth",
                "8",
                "gray:-",
            ],
            input=source,
            check=True,
            capture_output=True,
        ).stdout

    alpha = svg_alpha(print_source.read_bytes())
    ElementTree.register_namespace("", "http://www.w3.org/2000/svg")
    outline = ElementTree.fromstring(print_source.read_bytes())
    for path in list(outline):
        if path.get("id") != "stroke":
            outline.remove(path)
    stroke = svg_alpha(ElementTree.tostring(outline))
    woodgrain = subprocess.run(
        [
            "magick",
            str(encoded),
            "-crop",
            "640x540+384+0",
            "+repage",
            "-background",
            "white",
            "-alpha",
            "remove",
            "-resize",
            resize,
            "-colorspace",
            "gray",
            "-depth",
            "8",
            "gray:-",
        ],
        check=True,
        capture_output=True,
    ).stdout
    if not len(alpha) == len(stroke) == len(woodgrain) == width * height:
        raise SystemExit("Unexpected Red Ochre artwork dimensions.")
    grain = random.Random(20261210)
    pixels = bytearray([255] * (len(alpha) * 2))
    for index, opacity in enumerate(alpha):
        # Impress a trace of the existing woodgrain into the broad cut only.
        opacity -= (stroke[index] * (255 - woodgrain[index])) // (5 * 255)
        if opacity and grain.random() < 0.14:
            opacity = opacity * grain.choice((182, 199, 222, 239)) // 255
        pixels[index * 2 + 1] = opacity
    header = f"P7\nWIDTH {width}\nHEIGHT {height}\nDEPTH 2\nMAXVAL 255\nTUPLTYPE GRAYSCALE_ALPHA\nENDHDR\n"
    subprocess.run(
        [
            "magick",
            "pam:-",
            "-define",
            "webp:lossless=true",
            "-define",
            "webp:method=6",
            str(print_mask),
        ],
        input=header.encode() + pixels,
        check=True,
    )
exports = {
    root / "web/public/spunto-woodgrain.webp": encoded,
    root / "web/public/spunto-woodgrain-mask.svg": wrapper,
    root
    / "android/core/design/src/main/res/drawable-nodpi/spunto_woodgrain.webp": encoded,
    root / "web/public/spunto-ochre-print.webp": print_mask,
    root
    / "android/core/design/src/main/res/drawable-nodpi/spunto_ochre_print.webp": print_mask,
}
for target, source in exports.items():
    if check:
        if not target.exists() or target.read_bytes() != source.read_bytes():
            raise SystemExit(f"Ink artwork export differs: {target.relative_to(root)}")
    else:
        target.parent.mkdir(parents=True, exist_ok=True)
        shutil.copyfile(source, target)
print(
    f"Ink artwork exports {'match' if check else 'synchronized'} ({len(exports)} files)"
)
