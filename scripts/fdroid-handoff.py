"""Write a new, commit-pinned F-Droid submission file outside the tagged checkout."""
import argparse
import importlib.util
import json
from pathlib import Path
import subprocess

SPEC = importlib.util.spec_from_file_location("android_release", Path(__file__).with_name("android-release.py"))
release = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(release)


def pinned(recipe, receipt, verified):
    version, code, tag = (verified[k] for k in ("versionName", "versionCode", "tag"))
    expected = [f"  - versionName: {version}", f"    versionCode: {code}", f"    commit: {tag}",
                f"  - {verified['certificateSha256']}", f"CurrentVersion: {version}", f"CurrentVersionCode: {code}"]
    if receipt != verified or any(recipe.splitlines().count(line) != 1 for line in expected):
        raise ValueError("The tag, signed APK, receipt and tagged recipe must agree.")
    return recipe.replace(f"    commit: {tag}\n", f"    commit: {verified['sourceCommit']}\n")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("directory", type=Path, help="Downloaded APK and android-version.json")
    parser.add_argument("output", type=Path)
    args = parser.parse_args()
    root = Path.cwd()
    if args.output.resolve().is_relative_to(root.resolve()):
        parser.error("Choose a new file outside the checkout.")
    receipt = json.loads((args.directory / "android-version.json").read_text())
    version = release.VERSION.read_version((root / "android/gradle.properties").read_text())
    apk = args.directory / f"spunto-{version['versionName']}.apk"
    verified = release.release_record(
        root, apk,
        subprocess.check_output(["aapt", "dump", "badging", apk], text=True),
        subprocess.check_output(["apksigner", "verify", "--verbose", "--print-certs", apk], text=True),
        tag=version["tag"], certificate_file=release.ROOT / "spec/android-release-certificate.sha256",
    )
    recipe = (root / "distribution/fdroid/metadata/io.theficos.spunto.yml").read_text()
    content = pinned(recipe, receipt, verified)
    with args.output.open("x") as output:
        output.write(content)


if __name__ == "__main__":
    main()
