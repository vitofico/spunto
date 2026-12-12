#!/usr/bin/env python3
"""Check generated contracts against the working tree without retaining rewrites."""

from pathlib import Path
import shutil
import subprocess
import tempfile
import sys

ROOT = Path(__file__).resolve().parents[1]
OUTPUTS = (
    "web/src/lib/openapi.json",
    "web/src/lib/api-types.ts",
    "web/src/lib/theme-catalog.ts",
    "web/src/styles/tokens.css",
    "web/src/styles/theme-previews.css",
    "server/src/spunto/host/theme_tokens.json",
    "server/src/spunto/host/theme_catalog.json",
    "android/core/design/src/main/java/io/theficos/spunto/core/design/Tokens.kt",
)


def main() -> int:
    with tempfile.TemporaryDirectory(prefix="spunto-contracts-") as directory:
        stage = Path(directory)
        for name in OUTPUTS:
            (stage / name).parent.mkdir(parents=True, exist_ok=True)
        for name in ("web/package.json", "web/.prettierignore", "web/tokens.json",
                     "android/core/design/generate-tokens.py"):
            shutil.copyfile(ROOT / name, stage / name)
        shutil.copytree(ROOT / "web/scripts", stage / "web/scripts")
        for name in ("web/node_modules", "server/.venv"):
            (stage / name).symlink_to(ROOT / name, target_is_directory=True)
        # Import the real app while directing every generated file to the stage.
        shutil.copytree(ROOT / "server/src", stage / "server/src",
                        dirs_exist_ok=True, ignore=shutil.ignore_patterns("__pycache__"))
        for command in (
            ["npm", "run", "--offline", "generate:api"],
            ["npm", "run", "--offline", "generate:tokens"],
            [sys.executable, "../android/core/design/generate-tokens.py"],
        ):
            if "generate:tokens" in command:
                for name in OUTPUTS:
                    if name.startswith("server/"):
                        (stage / name).unlink(missing_ok=True)
            subprocess.run(command, cwd=stage / "web", check=True)
        changed = [
            name for name in OUTPUTS if not (ROOT / name).is_file()
            or not (stage / name).is_file() or (ROOT / name).read_bytes() != (stage / name).read_bytes()
        ]
        if changed:
            print("Generated files are stale:\n" + "\n".join(changed), file=sys.stderr)
            print(
                "Run pnpm generate:api && pnpm generate:tokens from web/, then "
                "python3 android/core/design/generate-tokens.py from the root.",
                file=sys.stderr,
            )
            return 1
        return 0


if __name__ == "__main__":
    sys.exit(main())
