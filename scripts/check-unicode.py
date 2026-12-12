"""Reproduce the data in the Android Unicode tables from CPython 3.14."""
import json
from pathlib import Path
import re
import sys
import unicodedata as u

ROOT = Path(__file__).resolve().parents[1] / "android/core/model/src/main/kotlin/io/theficos/spunto/core/model"


def verify(root):
    if u.unidata_version != "16.0.0":
        raise RuntimeError(f"Expected Unicode 16.0.0, got {u.unidata_version}. Run via uv run --project server.")
    characters = range(sys.maxunicode + 1)
    for name, mapping in (
        ("CaseFold", {c: c.casefold() for c in map(chr, characters) if c.casefold() != c}),
        ("CompatibilityNormalization", {
            c: u.normalize("NFKD", c) for c in map(chr, characters)
            if u.normalize("NFKD", c) != u.ucd_3_2_0.normalize("NFKD", c)
        }),
    ):
        lines = (root / f"{name}.kt").read_text().split("mapOf(\n", 1)[1].split("\n)", 1)[0].splitlines()
        actual = [tuple(json.loads(x) for x in line.strip().removesuffix(",").split(" to ")) for line in lines]
        if actual != list(mapping.items()):
            delta = set(mapping.items()).symmetric_difference(actual)
            raise ValueError(f"{name} has {len(delta)} differences or changed ordering: {sorted(delta)[:3]!r}")
    labels = (root / "LabelCharacters.kt").read_text()
    for name, predicate in (("letter", str.isalpha), ("digit", str.isdigit)):
        ranges = labels.split(f"{name}Ranges=intArrayOf(\n", 1)[1].split("\n)", 1)[0]
        values = [int(x) for x in re.findall(r"\d+", ranges)]
        expected = []
        for point in characters:
            if predicate(chr(point)):
                if expected and expected[-1] == point - 1:
                    expected[-1] = point
                else:
                    expected.extend((point, point))
        if values != expected:
            raise ValueError(f"Different {name} ranges in LabelCharacters.kt")


if __name__ == "__main__":
    verify(ROOT)
