#!/usr/bin/env python3
"""Reject new ty diagnostics at the sync/store boundary without hiding the older backlog."""

import argparse
import subprocess
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
PATHS = (
    "src/spunto/api/sync.py",
    "src/spunto/store/db.py",
    "src/spunto/store/postgres.py",
    "src/spunto/store/sqlite_import.py",
    "src/spunto/store/events.py",
)


def check(paths=PATHS):
    server = ROOT / "server"
    return subprocess.run(
        [
            str(server / ".venv/bin/ty"),
            "check",
            "--baseline",
            "ty-baseline.json",
            "--output-format",
            "concise",
            *paths,
        ],
        cwd=server,
        check=False,
    ).returncode


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument(
        "paths", nargs="*", help="Override checked paths for a focused experiment"
    )
    args = parser.parse_args()
    raise SystemExit(check(args.paths or PATHS))
