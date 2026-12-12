"""Operator-only, bounded portable transfer parts and durable resume receipts."""

import hashlib
import json
import re
import zipfile
from pathlib import Path

from spunto.core.export import _rewrite_links
from spunto.plugins.markdown_import import (
    MAX_ARCHIVE_BYTES,
    MAX_EXPANDED_BYTES,
    MAX_MARKDOWN_BYTES,
    MAX_MEMBERS,
    MAX_NOTES,
    destinations,
    is_note_member,
    local_target,
    member_name,
    prepare,
    read_zip,
    run_import,
)
from spunto.store.db import now_ms


def digest_file(path):
    with path.open("rb") as stream:
        return hashlib.file_digest(stream, "sha256").hexdigest()


def split_export(archive_path: Path, directory: Path, *, part_notes=1000):
    """Split a completed Spunto export; publish the inventory only when complete."""
    if type(part_notes) is not int or not 1 <= part_notes <= MAX_NOTES:
        raise ValueError("part_notes must be 1 to 10,000")
    directory.mkdir(parents=True, exist_ok=True)
    if any(directory.iterdir()):
        raise ValueError("Choose an empty transfer output directory")
    parts, created = [], []
    try:
        with zipfile.ZipFile(archive_path) as source:
            entries = source.infolist()
            names = [member_name(info.filename) for info in entries if not info.is_dir()]
            if len(names) != len(set(names)) or "export-manifest.json" in names:
                raise ValueError("Choose a complete Spunto export without duplicate paths")
            if any(
                not (
                    name == "manifest.json"
                    or name.startswith("attachments/")
                    or is_note_member(name, portable=True)
                )
                for name in names
            ):
                raise ValueError(
                    "Choose a portable export containing only notes/ and attachments/ members"
                )
            info = {entry.filename: entry for entry in entries}
            note_names = sorted(name for name in names if is_note_member(name, portable=True))
            if not note_names:
                raise ValueError("The export has no notes")
            note_ids = {}
            for name in note_names:
                if info[name].file_size > MAX_MARKDOWN_BYTES:
                    raise ValueError("A note exceeds the import limit")
                note = prepare(name, source.read(name), now_ms(), "markdown")
                if note["import_metadata"] is None:
                    raise ValueError("Multipart transfer requires a Spunto Markdown export")
                note_ids[name] = note["id"]
            if len(set(note_ids.values())) != len(note_ids):
                raise ValueError("The export contains duplicate note identities")

            def write_group(group):
                if (
                    sum(info[name].file_size for name in group) > MAX_EXPANDED_BYTES
                    and len(group) > 1
                ):
                    middle = len(group) // 2
                    write_group(group[:middle])
                    write_group(group[middle:])
                    return
                files = {}
                for name in group:
                    text = source.read(name).decode("utf-8")
                    replacements = {}
                    for url in destinations(text):
                        target = local_target(name, url)
                        if target is None:
                            continue
                        if target in note_ids:
                            replacements[url] = "/n/" + note_ids[target]
                        elif target in info:
                            if info[target].file_size > MAX_EXPANDED_BYTES:
                                raise ValueError("An asset exceeds the expanded transfer limit")
                            if target not in files:
                                if (
                                    sum(map(len, files.values())) + info[target].file_size
                                    > MAX_EXPANDED_BYTES
                                    or len(files) >= MAX_MEMBERS
                                ):
                                    files.clear()
                                    if len(group) == 1:
                                        raise ValueError(
                                            "One note and its dependencies cannot fit "
                                            "the import limits"
                                        )
                                    middle = len(group) // 2
                                    write_group(group[:middle])
                                    write_group(group[middle:])
                                    return
                                files[target] = source.read(target)
                        else:
                            raise ValueError("The export contains an unresolved local dependency")
                    content = _rewrite_links(text, replacements).encode()
                    if (
                        sum(map(len, files.values())) + len(content) > MAX_EXPANDED_BYTES
                        or len(files) >= MAX_MEMBERS
                    ):
                        files.clear()
                        if len(group) == 1:
                            raise ValueError(
                                "One note and its dependencies cannot fit the import limits"
                            )
                        middle = len(group) // 2
                        write_group(group[:middle])
                        write_group(group[middle:])
                        return
                    files[name] = content
                path = directory / f"part-{len(parts) + 1:05d}.zip"
                expanded = sum(len(data) for data in files.values())
                if expanded <= MAX_EXPANDED_BYTES:
                    with zipfile.ZipFile(path, "w", zipfile.ZIP_DEFLATED) as output:
                        for name, data in sorted(files.items()):
                            output.writestr(name, data)
                if expanded > MAX_EXPANDED_BYTES or path.stat().st_size > MAX_ARCHIVE_BYTES:
                    path.unlink(missing_ok=True)
                    if len(group) == 1:
                        raise ValueError(
                            "One note and its dependencies cannot fit the import limits"
                        )
                    middle = len(group) // 2
                    write_group(group[:middle])
                    write_group(group[middle:])
                    return
                created.append(path)
                parts.append({"file": path.name, "sha256": digest_file(path), "notes": len(group)})

            for start in range(0, len(note_names), part_notes):
                write_group(note_names[start : start + part_notes])
        inventory = {
            "version": 1,
            "transfer_id": digest_file(archive_path),
            "notes": len(note_names),
            "parts": parts,
        }
        manifest = directory / "transfer.json"
        partial = directory / ".transfer.json.partial"
        partial.write_text(json.dumps(inventory, ensure_ascii=False))
        partial.replace(manifest)
        return inventory
    except BaseException as error:
        for path in created:
            path.unlink(missing_ok=True)
        if isinstance(error, (OSError, zipfile.BadZipFile)):
            raise ValueError("The portable export could not be read or staged") from None
        raise


async def import_parts(ctx, directory: Path, *, dry_run=True):
    """Preflight every part before writing; per-note receipts survive interrupted parts."""
    manifest_path = directory / "transfer.json"
    try:
        if manifest_path.stat().st_size > 16_000_000:
            raise ValueError("The transfer manifest is too large")
        manifest = json.loads(await ctx.to_thread(manifest_path.read_text))
    except OSError:
        raise ValueError("The transfer manifest is unavailable") from None
    if not isinstance(manifest, dict):
        raise ValueError("Invalid transfer manifest")
    parts = manifest.get("parts")
    transfer_id = manifest.get("transfer_id", "")
    if (
        manifest.get("version") != 1
        or not isinstance(transfer_id, str)
        or not re.fullmatch(r"[a-f0-9]{64}", transfer_id)
        or not isinstance(parts, list)
        or not 1 <= len(parts) <= 10_000
    ):
        raise ValueError("Invalid transfer manifest")
    paths, seen, note_ids = [], set(), set()
    for part in parts:
        if not isinstance(part, dict):
            raise ValueError("Invalid transfer part inventory")
        name = part.get("file", "")
        if (
            not isinstance(name, str)
            or not re.fullmatch(r"part-[0-9]{5}\.zip", name)
            or name in seen
        ):
            raise ValueError("Invalid or repeated transfer part")
        seen.add(name)
        path = directory / name
        if not path.is_file() or path.is_symlink() or path.stat().st_size > MAX_ARCHIVE_BYTES:
            raise ValueError("Invalid transfer part size or type")
        if await ctx.to_thread(digest_file, path) != part.get("sha256"):
            raise ValueError("A transfer part is missing or changed")
        data = await ctx.to_thread(path.read_bytes)
        source = await ctx.to_thread(
            read_zip, data, max_attachment_bytes=ctx._host.settings.max_upload_bytes
        )
        if not source.portable:
            raise ValueError("Transfer parts must use the portable export layout")
        notes = [
            prepare(name, data, ctx.clock(), "markdown")
            for name, data in source.files.items()
            if is_note_member(name, portable=True)
        ]
        if len(notes) != part.get("notes") or any(
            note["import_metadata"] is None for note in notes
        ):
            raise ValueError("Transfer note inventory does not match")
        ids = {note["id"] for note in notes}
        if len(ids) != len(notes) or note_ids & ids:
            raise ValueError("Duplicate transfer note identity")
        note_ids.update(ids)
        # Includes destination upload-policy validation before the first write.
        await run_import(ctx, source, dry_run=True)
        paths.append(path)
        ctx._borrowed_notes.clear()
    if len(note_ids) != manifest.get("notes"):
        raise ValueError("Transfer note count does not match")
    completed = 0
    for path, part in zip(paths, parts, strict=True):
        receipt_id = transfer_id + ":" + path.stem
        receipt = await ctx.storage.records.get("transfers", receipt_id)
        if receipt and receipt.get("sha256") == part["sha256"]:
            completed += 1
            continue
        if not dry_run:
            if await ctx.to_thread(digest_file, path) != part["sha256"]:
                raise ValueError("A transfer part changed after preflight")
            data = await ctx.to_thread(path.read_bytes)
            source = await ctx.to_thread(
                read_zip, data, max_attachment_bytes=ctx._host.settings.max_upload_bytes
            )
            report = await run_import(ctx, source, dry_run=False)
            if report["failed_notes"]:
                raise ValueError("A transfer part did not finish")
            await ctx.storage.records.put(
                "transfers", receipt_id, {"sha256": part["sha256"], "notes": part["notes"]}
            )
            completed += 1
            ctx._borrowed_notes.clear()
    return {
        "transfer_id": transfer_id,
        "notes": len(note_ids),
        "parts": len(parts),
        "completed_parts": completed,
        "dry_run": dry_run,
    }
