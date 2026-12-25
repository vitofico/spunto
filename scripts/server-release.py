#!/usr/bin/env python3
"""Allocate immutable server versions and verify multi-platform image provenance."""

import argparse
import datetime
import json
import re
from pathlib import Path

DAILY = re.compile(r"[0-9]{4}\.[0-9]{2}\.[0-9]{2}\.[1-9][0-9]*")
LEGACY = re.compile(r"[0-9]{4}\.(?:0[1-9]|1[0-2])\.(?:0|[1-9][0-9]*)")
IMAGE = "ghcr.io/vitofico/spunto-server"
PLATFORMS = {"linux/amd64", "linux/arm64"}


class ReleaseError(ValueError):
    pass


def version_key(tag):
    # In the transition month even the highest legacy counter predates day 1.
    if LEGACY.fullmatch(tag):
        year, month, micro = map(int, tag.split("."))
        return year, month, 0, micro
    if DAILY.fullmatch(tag):
        year, month, day, run = map(int, tag.split("."))
        try:
            datetime.date(year, month, day)
        except ValueError:
            return None
        return year, month, day, run
    return None


def pages(value):
    if not isinstance(value, list):
        raise ReleaseError("Version inventory must be a JSON array.")
    for page in value:
        if isinstance(page, list):
            yield from pages(page)
        elif isinstance(page, dict):
            yield page
        else:
            raise ReleaseError("Malformed version inventory entry.")


def pick(date_text, refs, packages, android_version=None):
    date = datetime.date.fromisoformat(date_text)
    if date.isoformat() != date_text:
        raise ReleaseError("Use a canonical YYYY-MM-DD release date.")
    day = date_text.replace("-", ".")
    highest = 0
    tags = []
    if android_version is not None:
        if not DAILY.fullmatch(android_version) or version_key(android_version) is None:
            raise ReleaseError("Invalid Android source version.")
        tags.append(android_version)
    for ref in pages(refs):
        if not isinstance(ref.get("ref"), str):
            raise ReleaseError("Malformed Git tag inventory.")
        tags.append(ref["ref"].removeprefix("refs/tags/").removeprefix("android/"))
    for package in pages(packages):
        container = package.get("metadata", {}).get("container", {})
        values = container.get("tags")
        if not isinstance(values, list) or any(not isinstance(x, str) for x in values):
            raise ReleaseError("Malformed container tag inventory.")
        tags.extend(values)
    for tag in tags:
        if tag.startswith(day + ".") and DAILY.fullmatch(tag):
            highest = max(highest, int(tag.rsplit(".", 1)[1]))
    return f"{day}.{highest + 1}"


def verify(manifest, configs, version, source):
    if version_key(version) is None or not re.fullmatch(r"[0-9a-f]{40}", source):
        raise ReleaseError("Require a server CalVer and full source commit.")
    digest = manifest.get("digest", "")
    if not re.fullmatch(r"sha256:[0-9a-f]{64}", digest):
        raise ReleaseError("Published image must have a SHA-256 index digest.")
    platforms = {
        f"{entry.get('platform', {}).get('os')}/{entry.get('platform', {}).get('architecture')}"
        for entry in manifest.get("manifests", [])
        if entry.get("annotations", {}).get("vnd.docker.reference.type")
        != "attestation-manifest"
    }
    if not PLATFORMS <= platforms:
        raise ReleaseError("Image index must contain Linux amd64 and arm64.")
    for platform in PLATFORMS:
        config = configs.get(platform, {})
        labels = config.get("config", {}).get("Labels", {})
        if (
            f"{config.get('os')}/{config.get('architecture')}" != platform
            or labels.get("org.opencontainers.image.version") != version
            or labels.get("org.opencontainers.image.revision") != source
            or labels.get("org.opencontainers.image.source")
            != "https://github.com/vitofico/spunto"
        ):
            raise ReleaseError(f"Image source/version differs on {platform}.")
    return {
        "version": version,
        "sourceCommit": source,
        "imageDigest": digest,
        "image": IMAGE,
        "platforms": sorted(PLATFORMS),
    }


def newest(refs):
    versions = []
    for ref in pages(refs):
        if not isinstance(ref.get("ref"), str):
            raise ReleaseError("Malformed Git tag inventory.")
        tag = ref["ref"].removeprefix("refs/tags/")
        if version_key(tag) is not None:
            versions.append(tag)
    if not versions:
        raise ReleaseError("No published server tag exists.")
    return max(versions, key=version_key)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    commands = parser.add_subparsers(dest="command", required=True)
    allocate = commands.add_parser("pick")
    allocate.add_argument("--date", required=True)
    allocate.add_argument("--android-version", required=True)
    allocate.add_argument("--git-refs", required=True, type=Path)
    allocate.add_argument("--package-versions", required=True, type=Path)
    validate = commands.add_parser("validate")
    validate.add_argument("--version", required=True)
    check = commands.add_parser("verify")
    check.add_argument("--manifest", required=True, type=Path)
    check.add_argument("--configs", required=True, type=Path)
    check.add_argument("--version", required=True)
    check.add_argument("--source", required=True)
    check.add_argument("--output", required=True, type=Path)
    latest = commands.add_parser("newest")
    latest.add_argument("--git-refs", required=True, type=Path)
    args = parser.parse_args()
    try:
        if args.command == "pick":
            print(
                pick(
                    args.date,
                    json.loads(args.git_refs.read_text()),
                    json.loads(args.package_versions.read_text()),
                    args.android_version,
                )
            )
        elif args.command == "validate":
            if version_key(args.version) is None:
                raise ReleaseError("Use an existing server CalVer tag.")
        elif args.command == "newest":
            print(newest(json.loads(args.git_refs.read_text())))
        else:
            record = verify(
                json.loads(args.manifest.read_text()),
                json.loads(args.configs.read_text()),
                args.version,
                args.source,
            )
            payload = json.dumps(record, sort_keys=True, indent=2) + "\n"
            if args.output.exists() and args.output.read_text() != payload:
                raise ReleaseError(
                    "Existing image receipt differs; refusing replacement."
                )
            args.output.write_text(payload)
            print(payload, end="")
    except (ValueError, OSError, KeyError, TypeError) as error:
        parser.exit(1, str(error) + "\n")


if __name__ == "__main__":
    main()
