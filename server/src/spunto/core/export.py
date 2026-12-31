"""Portable Markdown, shared by ZIP export and note:// resources."""

import hashlib
import json
import logging
import os
import re
import shutil
import sqlite3
import tempfile
import time
import zipfile
from pathlib import Path
from urllib.parse import unquote

from markdown_it import MarkdownIt

from spunto.auth.tokens import Principal
from spunto.config import Settings
from spunto.core.notes import iso
from spunto.core.text import _code_mask, fold
from spunto.store.db import DB_NAME

log = logging.getLogger(__name__)


def _rewrite_links(body: str, replacements: dict[str, str]) -> str:
    if not replacements:
        return body
    parser = MarkdownIt()
    aliases = dict(replacements)
    for url, value in replacements.items():
        raw = unquote(url)
        if parser.normalizeLink(raw) == url:
            aliases[raw] = value
    urls = "|".join(re.escape(url) for url in sorted(aliases, key=len, reverse=True))
    protected = _code_mask(body)
    destinations = set()
    for token in parser.parse(body):
        for child in token.children or []:
            if child.type == "link_open":
                destinations.add(child.attrGet("href"))
            if child.type == "image":
                destinations.add(child.attrGet("src"))
    edits = []
    brackets = []
    inline = re.compile(r"\([ \t\n]*<?(?P<url>" + urls + r")>?(?=[\s)])")
    for at, char in enumerate(body):
        if protected[at]:
            continue
        back = at
        while back and body[back - 1] == "\\":
            back -= 1
        if (at - back) % 2:
            continue
        if char == "[":
            brackets.append(at)
        elif char == "]" and brackets:
            brackets.pop()
            match = inline.match(body, at + 1)
            if (
                match
                and parser.normalizeLink(match["url"]) in destinations
                and match["url"] in aliases
            ):
                start, end = match.span("url")
                edits.append((start, end, aliases[match["url"]]))
        elif char == "\n" and at and body[at - 1] == "\n":
            brackets.clear()
    reference = re.compile(
        r"(?m)^ {0,3}\[[^\n\]]+\]:[ \t]*(?:\n[ \t]*)?<?(?P<url>" + urls + r")(?=[\s>]|$)"
    )
    for match in reference.finditer(body):
        if parser.normalizeLink(match["url"]) in destinations and match["url"] in aliases:
            start, end = match.span("url")
            if not protected[start]:
                edits.append((start, end, aliases[match["url"]]))
    for match in re.finditer(r"<(?P<url>" + urls + r")>", body):
        start, end = match.span("url")
        if any(left <= start and right >= end for left, right, _ in edits):
            continue
        if (
            not protected[start]
            and match["url"] in destinations
            and re.match(r"[a-zA-Z][a-zA-Z0-9+.-]{1,31}:", match["url"])
        ):
            back = match.start()
            while back and body[back - 1] == "\\":
                back -= 1
            if (match.start() - back) % 2 == 0:
                label = re.sub(r"([\\\[\]*_`])", r"\\\1", match["url"])
                edits.append(
                    (match.start(), match.end(), f"[{label}]({replacements[match['url']]})")
                )
    for start, end, value in sorted(set(edits), reverse=True):
        body = body[:start] + value + body[end:]
    return body


def notes_markdown(note: dict) -> str:
    front = {
        "id": note["id"],
        "created": note["created_at"],
        "updated": note["updated_at"],
        "labels": note["labels"],
        "pinned": note["pinned"],
        "archived": note["archived"],
        "trashed": note.get("trashed", False),
        "private": note.get("private", False),
        "source": note["source"],
        "origin": note["origin"],
        "machine": note.get("machine", False),
        "conflict_of": note.get("conflict_of"),
    }
    # JSON values are YAML 1.2 scalars/collections and safely quote arbitrary owner text.
    return (
        "---\n"
        + "\n".join(
            f"{key}: {json.dumps(value, ensure_ascii=False)}" for key, value in front.items()
        )
        + "\n---\n\n"
        + note["body"]
    )


def export_directory(settings: Settings) -> Path:
    """Archives are staged beside the data: /tmp is often a small part of memory."""
    directory = settings.data_dir / "exports"
    directory.mkdir(parents=True, exist_ok=True, mode=0o700)
    return directory


def clear_exports(data_dir: Path, *, older_than_s: float = 0) -> None:
    """Remove the copies of notes that an export left behind when the process was killed."""
    limit = time.time() - older_than_s
    for directory in (data_dir / "exports", *data_dir.glob("workspaces/*/exports")):
        for path in directory.glob("*"):
            try:
                if path.stat().st_mtime > limit:
                    continue
                if path.is_dir():
                    shutil.rmtree(path)
                else:
                    path.unlink()
            except OSError:
                log.warning("code=export_cleanup_failed")


def _compression(mime: str) -> int:
    """Photos, recordings and archives do not shrink; uncompressed WAV does."""
    packed = mime.startswith(("image/", "audio/", "video/")) and "wav" not in mime
    return (
        zipfile.ZIP_STORED
        if packed or mime in {"application/zip", "application/pdf"}
        else zipfile.ZIP_DEFLATED
    )


def build_zip(
    settings: Settings,
    principal: Principal,
    *,
    directory: Path | None = None,
    strict=False,
    exclude_private=False,
    summary=None,
) -> Path:
    handle = tempfile.NamedTemporaryFile(
        prefix="spunto-export-",
        suffix=".zip",
        dir=directory or export_directory(settings),
        delete=False,
    )
    output = Path(handle.name)
    handle.close()
    conn = sqlite3.connect(f"file:{settings.data_dir / DB_NAME}?mode=ro", uri=True)
    conn.row_factory = sqlite3.Row
    try:
        conn.execute("BEGIN")
        conditions = []
        if not principal.external_ok:
            conditions.append("origin!='external'")
        excluded = 0
        if principal.private_ok and exclude_private:
            excluded = conn.execute(
                "SELECT COUNT(*) FROM note WHERE private=1 AND (? OR origin!='external')",
                (principal.external_ok,),
            ).fetchone()[0]
        if not principal.private_ok or exclude_private:
            conditions.append("private=0")
        where = " WHERE " + " AND ".join(conditions) if conditions else ""
        filenames = {}
        for row in conn.execute("SELECT id,title,created_at FROM note" + where):  # noqa: S608
            created = iso(row["created_at"])
            slug = re.sub(r"[^a-z0-9]+", "-", fold(row["title"])).strip("-")[:72] or "note"
            filenames[row["id"]] = f"notes/{created[:4]}/{created[:10]}-{slug}-{row['id']}.md"
        with zipfile.ZipFile(output, "w", zipfile.ZIP_DEFLATED) as archive:
            copied = set()
            omissions = []
            verified = {}
            # Visibility fragments are fixed above, never supplied by a caller.
            for row in conn.execute("SELECT * FROM note" + where + " ORDER BY created_at,id"):  # noqa: S608
                created = iso(row["created_at"])
                filename = filenames[row["id"]]
                body = row["body"]
                replacements = {
                    f"/n/{note_id}": os.path.relpath(filenames[note_id], Path(filename).parent)
                    for note_id in set(re.findall(r"/n/([0-9a-fA-F-]{36})", body))
                    if note_id in filenames
                }
                for attachment in conn.execute(
                    (
                        "SELECT a.* FROM attachment a JOIN note_attachment na ON "
                        "na.attachment_id=a.id WHERE na.note_id=?"
                    ),
                    (row["id"],),
                ):
                    digest = attachment["sha256"]
                    if not isinstance(digest, str) or not re.fullmatch(r"[0-9a-f]{64}", digest):
                        omissions.append(
                            {
                                "note_id": row["id"],
                                "attachment_id": attachment["id"],
                                "reason": "invalid_digest",
                            }
                        )
                        continue
                    original = settings.attachments_dir / digest[:2] / digest[2:4] / digest
                    if digest not in verified:
                        try:
                            with original.open("rb") as asset:
                                verified[digest] = (
                                    None
                                    if hashlib.file_digest(asset, "sha256").hexdigest() == digest
                                    else "corrupt"
                                )
                        except FileNotFoundError:
                            verified[digest] = "missing"
                        except OSError:
                            verified[digest] = "unreadable"
                    if verified[digest] is not None:
                        omissions.append(
                            {
                                "note_id": row["id"],
                                "attachment_id": attachment["id"],
                                "reason": verified[digest],
                            }
                        )
                        continue
                    suffix = Path(attachment["filename"] or "").suffix.lower()
                    suffix = suffix if re.fullmatch(r"\.[a-z0-9]{1,10}", suffix) else ""
                    member = f"attachments/{digest}{suffix}"
                    if member not in copied:
                        archive.write(original, member, _compression(attachment["mime"]))
                        copied.add(member)
                    replacements[f"/a/{attachment['id']}"] = os.path.relpath(
                        member, Path(filename).parent
                    )
                body = _rewrite_links(body, replacements)
                source = {"kind": row["source_kind"], "ref": row["source_ref"]}
                if row["source_url"]:
                    source["url"] = row["source_url"]
                note = {
                    "id": row["id"],
                    "body": body,
                    "created_at": created,
                    "updated_at": iso(row["updated_at"]),
                    "labels": [
                        label[0]
                        for label in conn.execute(
                            (
                                "SELECT l.path FROM label l JOIN note_label nl ON nl.label_id=l.id "
                                "WHERE nl.note_id=? ORDER BY l.id"
                            ),
                            (row["id"],),
                        )
                    ],
                    "pinned": bool(row["pinned"]),
                    "archived": row["archived_at"] is not None,
                    "trashed": row["trashed_at"] is not None,
                    "private": bool(row["private"]),
                    "source": source,
                    "origin": row["origin"],
                    "machine": bool(row["machine"]),
                    "conflict_of": row["conflict_of"] if row["conflict_of"] in filenames else None,
                }
                archive.writestr(filename, notes_markdown(note))
            if omissions:
                if strict:
                    raise ValueError("Export contains missing or corrupt attachments")
                archive.writestr(
                    "export-manifest.json",
                    json.dumps(
                        {"version": 1, "complete": False, "omissions": omissions},
                        ensure_ascii=False,
                    ),
                )
            missing = [
                {"note_id": item["note_id"], "attachment_id": item["attachment_id"]}
                for item in omissions
            ]
            manifest = {
                "format": "spunto-markdown/1",
                "notes": len(filenames),
                "attachments": len(copied),
                "includes_private": principal.private_ok and not exclude_private,
                "excluded_private": excluded,
                "missing_attachments": missing,
            }
            archive.writestr("manifest.json", json.dumps(manifest, sort_keys=True))
            if summary is not None:
                summary.update(excluded_private=excluded, missing_attachments=len(missing))
        return output
    except BaseException:
        output.unlink(missing_ok=True)
        raise
    finally:
        conn.close()
