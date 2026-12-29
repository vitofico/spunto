"""Bounded owner imports. Bulk operator exports stage blobs using generated filenames."""

import asyncio
import hashlib
import io
import json
import mimetypes
import posixpath
import re
import stat
import uuid
import weakref
import zipfile
from contextlib import contextmanager
from dataclasses import dataclass, field
from datetime import UTC, datetime
from pathlib import Path, PurePosixPath
from typing import Literal, NotRequired, TypedDict
from urllib.parse import unquote, urlsplit

from markdown_it import MarkdownIt

from spunto.api.errors import Problem
from spunto.api.notes import Source
from spunto.core.export import _rewrite_links
from spunto.core.notes import MAX_BODY
from spunto.core.text import label_key, labels, title_of
from spunto.host import Ctx, Plugin
from spunto.host.language import language, tr, use_language
from spunto.host.plugin import ContextError

from .evernote import convert, markdown_literal
from .vault import VaultLinks

plugin = Plugin("markdown-import")
STAGING_LOCKS = weakref.WeakKeyDictionary()


def staging_lock(host):
    return STAGING_LOCKS.setdefault(host, asyncio.Lock())


MAX_ARCHIVE_BYTES = 20_000_000
MAX_EXPANDED_BYTES = 64_000_000
MAX_MEMBERS = 20_000
MAX_NOTES = 10_000
MAX_ATTACHMENT_BYTES = 20_000_000
ORDINARY_ATTACHMENT_BYTES = 5_000_000
# UTF-8 needs up to four bytes per codepoint, including front matter. The
# decoded body and front-matter limits below remain separate and unchanged.
MAX_FRONT_MATTER_CHARS = MAX_BODY * 3
MAX_MARKDOWN_BYTES = 4 * (MAX_BODY + MAX_FRONT_MATTER_CHARS) + 32
ImportFormat = Literal["markdown", "obsidian", "notion", "evernote"]
NOTION_PAGE = re.compile(r"(?P<title>.+) (?P<id>[0-9a-f]{32})$", re.IGNORECASE)
EXPORT_FIELDS = {
    "id",
    "created",
    "updated",
    "labels",
    "pinned",
    "archived",
    "trashed",
    "private",
    "source",
    "origin",
    "machine",
    "conflict_of",
}


@dataclass
class Bundle:
    files: dict[str, bytes]
    digest: str
    format: ImportFormat = "markdown"
    unsupported: int = 0
    missing: int = 0
    portable: bool = False
    omissions: dict[str, set[str]] = field(default_factory=dict)
    native: bool = False
    media: dict[str, tuple[Path, int, bytes]] = field(default_factory=dict)

    def media_size(self, name):
        return self.media[name][1] if name in self.media else len(self.files[name])

    def media_bytes(self, name):
        if name not in self.media:
            return self.files[name]
        path, size, expected = self.media[name]
        with path.open("rb") as stream:
            data = stream.read(size + 1)
        if len(data) != size or hashlib.sha256(data).digest() != expected:
            raise ValueError("A staged attachment changed before import")
        return data


def is_note_member(name: str, *, portable: bool = False) -> bool:
    """Portable assets retain their extension; only notes/ holds note documents."""
    return name.lower().endswith(".md") and (not portable or name.startswith("notes/"))


def _portable_header(data: bytes) -> bool:
    # Header-only detection avoids treating a generic notes/ folder as a portable
    # export. Full UTF-8/front-matter validation still happens before any writes.
    prefix = data[: 4 * MAX_FRONT_MATTER_CHARS + 32].decode("utf-8-sig", errors="ignore")
    try:
        metadata, _ = frontmatter(prefix)
    except ValueError:
        return False
    return EXPORT_FIELDS <= metadata.keys()


def member_name(name: str) -> str:
    """A portable relative path; reject aliases and platform-specific escapes."""
    parts = PurePosixPath(name).parts
    if (
        not name
        or "\\" in name
        or "\x00" in name
        or ":" in name
        or name.startswith("/")
        or any(part in {".", ".."} for part in parts)
        or str(PurePosixPath(name)) != name.rstrip("/")
    ):
        raise ValueError("The archive contains an unsafe path")
    return name.rstrip("/")


def bundle(
    files: dict[str, bytes],
    source_format: ImportFormat = "markdown",
    *,
    max_attachment_bytes=MAX_ATTACHMENT_BYTES,
) -> Bundle:
    if len(files) > MAX_MEMBERS or sum(map(len, files.values())) > MAX_EXPANDED_BYTES:
        raise ValueError("The import exceeds 20,000 files or 64 MB expanded")
    portable_candidates = [name for name in files if is_note_member(name, portable=True)]
    portable = (
        source_format == "markdown"
        and bool(portable_candidates)
        and all(
            name.startswith("attachments/")
            or is_note_member(name, portable=True)
            or name == "export-manifest.json"
            for name in files
        )
        and all(_portable_header(files[name]) for name in portable_candidates)
    )
    if not portable:
        max_attachment_bytes = min(ORDINARY_ATTACHMENT_BYTES, max_attachment_bytes)
    notes = [name for name in files if is_note_member(name, portable=portable)]
    if any(
        len(data)
        > (MAX_MARKDOWN_BYTES if is_note_member(name, portable=portable) else max_attachment_bytes)
        for name, data in files.items()
    ):
        raise ValueError("A note or attachment exceeds its import limit")
    if not notes or len(notes) > MAX_NOTES:
        raise ValueError("Choose an import with 1 to 10,000 Markdown notes")
    digest = hashlib.sha256()
    for name, data in sorted(files.items()):
        digest.update(name.encode())
        digest.update(b"\0")
        digest.update(hashlib.sha256(data).digest())
    result = Bundle(files, digest.hexdigest(), source_format, portable=portable)
    if portable and "export-manifest.json" in files:
        try:
            previous = json.loads(files["export-manifest.json"])
            result.omissions = _omissions(previous["omissions"])
        except KeyError, TypeError, RecursionError, ValueError:
            raise ValueError("Invalid Spunto export omissions") from None
    return result


def _omissions(references) -> dict[str, set[str]]:
    """Only keep opaque, validated identifiers from the export's omissions list."""
    if not isinstance(references, list):
        raise ValueError("Invalid Spunto export omissions")
    result = {}
    for item in references:
        if not isinstance(item, dict):
            raise ValueError("Invalid Spunto export omissions")
        note, asset = item.get("note_id"), item.get("attachment_id")
        if not all(
            isinstance(value, str) and re.fullmatch(r"[a-fA-F0-9-]{36}", value)
            for value in (note, asset)
        ):
            raise ValueError("Invalid Spunto export omissions")
        result.setdefault(note, set()).add(asset)
    return result


def _native_manifest(archive):
    try:
        info = archive.getinfo("manifest.json")
        if info.file_size > ORDINARY_ATTACHMENT_BYTES or info.flag_bits & 1:
            return None
        value = json.loads(archive.read(info))
    except KeyError, ValueError, RecursionError:
        return None
    return value if isinstance(value, dict) and value.get("format") == "spunto-markdown/1" else None


def _spunto_archive(archive, manifest, *, directory=None, attachment_limit=20_000_000):
    """Validate Spunto layout and content-addressed media before applying ordinary import rules."""
    bulk = directory is not None
    limit = 100_000 if bulk else MAX_NOTES
    infos = archive.infolist()
    if len(infos) > (200_000 if bulk else MAX_MEMBERS):
        raise ValueError("Too many files in the Spunto export")
    expanded = markdown_size = 0
    files, media = {}, {}
    seen = set()
    digest = hashlib.sha256()
    for info in sorted(infos, key=lambda entry: entry.filename):
        name = member_name(info.filename)
        if (
            name in seen
            or info.is_dir()
            or info.flag_bits & 1
            or stat.S_IFMT(info.external_attr >> 16) not in {0, stat.S_IFREG}
        ):
            raise ValueError("Invalid Spunto export member")
        seen.add(name)
        expanded += info.file_size
        if expanded > (8_000_000_000 if bulk else MAX_EXPANDED_BYTES):
            raise ValueError("The Spunto export exceeds its expanded size limit")
        if name in {"manifest.json", "export-manifest.json"}:
            continue
        if re.fullmatch(r"notes/[0-9]{4}/[^/]+\.md", name):
            markdown_size += info.file_size
            if (
                len(files) >= limit
                or info.file_size > 1_000_000
                or markdown_size > MAX_EXPANDED_BYTES
            ):
                raise ValueError("The Spunto export exceeds its Markdown limit")
            raw = archive.read(info)
            files[name] = raw
            fingerprint = hashlib.sha256(raw).digest()
        else:
            match = re.fullmatch(r"attachments/([0-9a-f]{64})(?:\.[a-z0-9]{1,10})?", name)
            if not match or info.file_size > attachment_limit:
                raise ValueError("Invalid Spunto attachment or file above the import limit")
            hasher = hashlib.sha256()
            target = directory / str(len(media)) if bulk else None
            size = 0
            with archive.open(info) as source, target.open("xb") if bulk else io.BytesIO() as sink:
                while chunk := source.read(64 * 1024):
                    size += len(chunk)
                    if size > info.file_size:
                        raise ValueError("Invalid attachment size")
                    hasher.update(chunk)
                    sink.write(chunk)
                if size != info.file_size or hasher.hexdigest() != match[1]:
                    raise ValueError("Invalid Spunto attachment checksum")
                fingerprint = hasher.digest()
                if bulk:
                    media[name] = (target, size, fingerprint)
                else:
                    files[name] = sink.getvalue()
        digest.update(name.encode() + b"\0" + fingerprint)
    count = sum(name.startswith("notes/") for name in files)
    if (
        not count
        or count != manifest.get("notes")
        or len(seen - {"manifest.json", "export-manifest.json"}) - count
        != manifest.get("attachments")
    ):
        raise ValueError("The Spunto manifest does not match the archive")
    omissions = _omissions(manifest.get("missing_attachments", []))
    if "export-manifest.json" in seen and not omissions:
        raise ValueError("Incomplete Spunto export manifest")
    return Bundle(
        files, digest.hexdigest(), native=True, portable=True, media=media, omissions=omissions
    )


def read_spunto(path, directory, attachment_limit):
    """Explicit operator path for large archives. No user-supplied path is extracted."""
    if path.is_symlink() or not path.is_file() or path.stat().st_size > 8_000_000_000:
        raise ValueError("Choose a regular Spunto export ZIP up to 8 GB")
    try:
        with zipfile.ZipFile(path) as archive:
            manifest = _native_manifest(archive)
            if manifest is None:
                raise ValueError("Choose a Spunto Markdown export with its manifest")
            return _spunto_archive(
                archive, manifest, directory=directory, attachment_limit=attachment_limit
            )
    except zipfile.BadZipFile, RuntimeError, NotImplementedError:
        raise ValueError("Choose a valid Spunto ZIP archive") from None


def read_zip(
    data: bytes,
    source_format: ImportFormat = "markdown",
    *,
    max_attachment_bytes=MAX_ATTACHMENT_BYTES,
) -> Bundle:
    if not isinstance(data, bytes) or not data or len(data) > MAX_ARCHIVE_BYTES:
        raise ValueError("Choose a ZIP of at most 20 MB")
    files = {}
    try:
        with zipfile.ZipFile(io.BytesIO(data)) as archive:
            if source_format == "markdown" and (manifest := _native_manifest(archive)):
                return _spunto_archive(archive, manifest, attachment_limit=max_attachment_bytes)
            infos = archive.infolist()
            if len(infos) > MAX_MEMBERS:
                raise ValueError("The archive contains more than 20,000 entries")
            expanded = 0
            for info in infos:
                name = member_name(info.filename)
                mode = info.external_attr >> 16
                if info.flag_bits & 1 or stat.S_ISLNK(mode):
                    raise ValueError("Encrypted files and symbolic links are not supported")
                if info.is_dir() or (
                    source_format == "obsidian"
                    and any(part.startswith(".") or part == "__MACOSX" for part in name.split("/"))
                ):
                    continue
                if stat.S_IFMT(mode) not in {0, stat.S_IFREG}:
                    raise ValueError("The archive contains a special file")
                if name in files:
                    raise ValueError("The archive contains duplicate paths")
                expanded += info.file_size
                if expanded > MAX_EXPANDED_BYTES:
                    raise ValueError("The archive exceeds 64 MB expanded")
                maximum = (
                    max(MAX_MARKDOWN_BYTES, max_attachment_bytes)
                    if is_note_member(name)
                    else max_attachment_bytes
                )
                if info.file_size > maximum:
                    raise ValueError("A note or attachment exceeds its import limit")
                with archive.open(info) as stream:
                    content = stream.read(maximum + 1)
                if len(content) > maximum or len(content) != info.file_size:
                    raise ValueError("The archive has an invalid file size")
                files[name] = content
    except zipfile.BadZipFile, RuntimeError, NotImplementedError:
        raise ValueError("Choose a valid, unencrypted ZIP archive") from None
    if (
        source_format == "notion"
        and files
        and not any(name.lower().endswith(".md") for name in files)
    ):
        raise ValueError("Choose a Notion Markdown & CSV export containing Markdown pages")
    return bundle(files, source_format, max_attachment_bytes=max_attachment_bytes)


def read_upload(
    data: bytes, source_format: ImportFormat, *, max_attachment_bytes=MAX_ATTACHMENT_BYTES
) -> Bundle:
    if source_format != "evernote":
        return read_zip(data, source_format, max_attachment_bytes=max_attachment_bytes)
    if not data or len(data) > MAX_ARCHIVE_BYTES:
        raise ValueError("Choose an import file of at most 20 MB")
    files, unsupported, missing = convert(
        data,
        max_notes=MAX_NOTES,
        max_attachment_bytes=max_attachment_bytes,
        max_expanded_bytes=MAX_EXPANDED_BYTES,
    )
    result = bundle(files, source_format, max_attachment_bytes=max_attachment_bytes)
    result.digest = hashlib.sha256(data).hexdigest()
    result.unsupported = unsupported
    result.missing = missing
    return result


def read_path(
    path: Path,
    source_format: ImportFormat = "markdown",
    *,
    max_attachment_bytes=MAX_ATTACHMENT_BYTES,
) -> Bundle:
    """Only the operator CLI supplies a path. No API accepts a filesystem path."""
    if path.is_symlink():
        raise ValueError("Choose a regular import file or folder")
    if path.is_file():
        if path.suffix.lower() == ".enex":
            source_format = "evernote"
        with path.open("rb") as stream:
            data = stream.read(MAX_ARCHIVE_BYTES + 1)
        return read_upload(data, source_format, max_attachment_bytes=max_attachment_bytes)
    if not path.is_dir() or source_format == "evernote":
        raise ValueError("Choose an existing ZIP, ENEX file or Markdown folder")
    files = {}
    expanded = 0
    for entry in path.rglob("*"):
        relative = entry.relative_to(path)
        if any(part.startswith(".") for part in relative.parts):
            continue
        if entry.is_symlink():
            raise ValueError("The folder contains a symbolic link")
        if entry.is_dir():
            continue
        if not entry.is_file():
            raise ValueError("The folder contains a special file")
        name = member_name(relative.as_posix())
        maximum = (
            max(MAX_MARKDOWN_BYTES, max_attachment_bytes)
            if is_note_member(name)
            else max_attachment_bytes
        )
        size = entry.stat().st_size
        expanded += size
        if size > maximum or expanded > MAX_EXPANDED_BYTES or len(files) >= MAX_MEMBERS:
            raise ValueError("The folder exceeds its file or expanded-size limit")
        with entry.open("rb") as stream:
            content = stream.read(maximum + 1)
        if len(content) > maximum:
            raise ValueError("A file changed while reading the import")
        files[name] = content
    return bundle(files, source_format, max_attachment_bytes=max_attachment_bytes)


def scalar(value: str):
    """JSON export values plus the safe scalar/list subset used by common vaults."""
    value = value.strip()
    try:
        return json.loads(value)
    except ValueError:
        if value.startswith("[") and value.endswith("]"):
            return [scalar(part) for part in value[1:-1].split(",") if part.strip()]
        if value.startswith("'") and value.endswith("'"):
            return value[1:-1].replace("''", "'")
        return value


def frontmatter(document: str) -> tuple[dict, str]:
    if not document.startswith("---\n"):
        return {}, document
    end = document.find("\n---\n", 3)
    if end < 0 or end > MAX_FRONT_MATTER_CHARS:
        raise ValueError("A note has invalid or oversized front matter")
    metadata = {}
    last = None
    for line in document[4:end].splitlines():
        if not line.strip() or line.lstrip().startswith("#"):
            continue
        if line.startswith(("  - ", "- ")) and last:
            values = metadata[last]
            if values == "":
                values = metadata[last] = []
            if isinstance(values, list):
                values.append(scalar(line.strip()[2:]))
            continue
        if ":" not in line or line.startswith((" ", "\t")):
            continue  # Unsupported YAML remains a best-effort metadata import.
        key, value = line.split(":", 1)
        if key in metadata:
            raise ValueError("A note has duplicate front-matter fields")
        metadata[key] = scalar(value)
        last = key
    body = document[end + 5 :]
    # The exporter emits one blank separator before the unchanged body.
    if EXPORT_FIELDS <= metadata.keys() and body.startswith("\n"):
        body = body[1:]
    return metadata, body


def milliseconds(value, fallback: int) -> int:
    if value is None:
        return fallback
    if type(value) is int:
        return value * 1000 if value < 100_000_000_000 else value
    if not isinstance(value, str):
        raise ValueError("A note has an invalid timestamp")
    try:
        moment = datetime.fromisoformat(value.replace("Z", "+00:00"))
        if moment.tzinfo is None:
            moment = moment.replace(tzinfo=UTC)
        return int(moment.timestamp() * 1000)
    except ValueError, OverflowError:
        raise ValueError("A note has an invalid timestamp") from None


def destinations(body: str) -> set[str]:
    found = set()
    for token in MarkdownIt().parse(body):
        for child in token.children or []:
            if child.type in {"image", "link_open"}:
                target = child.attrGet("src" if child.type == "image" else "href")
                if isinstance(target, str):
                    found.add(target)
    return found


def _suffix(url: str) -> str:
    parsed = urlsplit(url)
    return ("?" + parsed.query if parsed.query else "") + (
        "#" + parsed.fragment if parsed.fragment else ""
    )


def local_target(note_path: str, url: str) -> str | None:
    parsed = urlsplit(url)
    if parsed.scheme or parsed.netloc or not parsed.path or parsed.path.startswith("/"):
        return None
    path = unquote(parsed.path)
    if "\\" in path or "\x00" in path:
        raise ValueError("A note has an unsafe attachment link")
    target = posixpath.normpath(posixpath.join(posixpath.dirname(note_path), path))
    if target.startswith("../") or target in {"..", "."} or target.startswith("/"):
        raise ValueError("A note link escapes the import folder")
    return target


def prepare(name: str, data: bytes, now: int, source_format: ImportFormat = "markdown") -> dict:
    try:
        document = data.decode("utf-8-sig")
    except UnicodeDecodeError:
        raise ValueError("Markdown notes must use UTF-8") from None
    if document.startswith("---\r\n"):
        document = document.replace("\r\n", "\n")
    metadata, body = frontmatter(document)
    own = source_format == "markdown" and EXPORT_FIELDS <= metadata.keys()
    created = milliseconds(
        metadata.get("created", metadata.get("created_at", metadata.get("date"))), now
    )
    updated = milliseconds(metadata.get("updated", metadata.get("updated_at")), created)
    if any(not 0 <= timestamp <= now + 86_400_000 for timestamp in (created, updated)):
        raise ValueError("A note has an invalid or future timestamp")
    if own:
        if set(metadata) != EXPORT_FIELDS:
            raise ValueError("The Spunto export has unknown metadata fields")
        try:
            identifier = uuid.UUID(metadata["id"])
            if identifier.version != 7:
                raise ValueError
        except ValueError, TypeError, AttributeError:
            raise ValueError("The Spunto export has an invalid note ID") from None
        if any(
            type(metadata[key]) is not bool
            for key in ("pinned", "archived", "trashed", "private", "machine")
        ):
            raise ValueError("The Spunto export has invalid flags")
        expected = {item.key for item in labels(body)}
        try:
            exported = {label_key(item) for item in metadata["labels"]}
        except ValueError, TypeError:
            exported = None
        if not isinstance(metadata["labels"], list) or exported != expected:
            raise ValueError("The Spunto export labels do not match its body")
        try:
            Source.model_validate(metadata["source"])
        except ValueError:
            raise ValueError("The Spunto export has invalid provenance") from None
        if metadata["origin"] not in {"owner", "agent", "external", "plugin"}:
            raise ValueError("The Spunto export has invalid provenance")
        if metadata["conflict_of"] is not None:
            try:
                if uuid.UUID(metadata["conflict_of"]).version != 7:
                    raise ValueError
            except ValueError, TypeError, AttributeError:
                raise ValueError("The Spunto export has an invalid conflict reference") from None
        key = "spunto:" + str(identifier)
        restored = {key: metadata[key] for key in ("source", "origin", "machine", "conflict_of")}
        restored["labels"] = metadata["labels"]
    else:
        identifier = None
        key = "file:" + name
        restored = None
        if source_format in {"obsidian", "notion"}:
            filename = PurePosixPath(name).stem
            page = NOTION_PAGE.fullmatch(filename) if source_format == "notion" else None
            title = page["title"] if page else filename
            explicit_title = metadata.get("title")
            if isinstance(explicit_title, str) and explicit_title.strip():
                title = explicit_title
            title = " ".join(title.split())
            if title and title_of(body, limit=len(title) + 1) != title:
                body = "# " + markdown_literal(title) + "\n\n" + body
            key = "notion:" + page["id"].lower() if page else f"{source_format}-file:{name}"
        if source_format == "evernote":
            key = "evernote:" + name.partition("/")[0]
        tags = metadata.get("tags", metadata.get("labels", []))
        if isinstance(tags, str):
            tags = re.split(r"[,\s]+", tags)
        if not isinstance(tags, list) or len(tags) > 500:
            raise ValueError("A note has invalid front-matter tags")
        existing = {item.key for item in labels(body)}
        appended = []
        for tag in tags:
            if not isinstance(tag, str):
                continue
            tag = tag.removeprefix("#")
            recognized = labels("#" + tag)
            if (
                len(recognized) == 1
                and recognized[0].end == len(tag) + 1
                and recognized[0].key not in existing
            ):
                appended.append("#" + recognized[0].path)
                existing.add(recognized[0].key)
        if appended:
            tag_line = " ".join(appended)
            candidate = body + "\n\n" + tag_line
            body = (
                candidate
                if existing <= {token.key for token in labels(candidate)}
                else tag_line + "\n\n" + body
            )
    if len(body) > MAX_BODY and not own:
        raise ValueError("A note exceeds 100,000 characters")
    if len(key) > 200:
        key = key.partition(":")[0] + "-sha256:" + hashlib.sha256(key.encode()).hexdigest()
    allow_flags = source_format == "markdown"
    return {
        "name": name,
        "body": body,
        "created_at": created,
        "updated_at": updated,
        "id": str(identifier) if identifier else None,
        "import_key": key,
        "pinned": allow_flags and metadata.get("pinned") is True,
        "archived": allow_flags and metadata.get("archived") is True,
        "trashed": allow_flags and metadata.get("trashed") is True,
        "private": allow_flags and metadata.get("private") is True,
        "import_metadata": restored,
    }


class NoteProblem(Problem, ValueError):
    """One note stops the whole archive, so the message says which."""


@contextmanager
def naming(name: str):
    try:
        yield
    except ValueError as error:
        name = name if len(name) <= 120 else "…" + name[-119:]
        raise NoteProblem(422, "import_note_invalid", f"{name}: {tr(str(error))}.") from None


class ImportReport(TypedDict):
    notes: int
    attachments: int
    attachment_bytes: int
    created: int
    updated: int
    unchanged: int
    skipped_owner_edits: int
    missing_links: int
    unsupported_items: int
    failed_notes: int
    digest: str
    files: list[dict]
    files_truncated: bool
    planned: NotRequired[dict[str, int]]


async def run_import(ctx: Ctx, source: Bundle, *, dry_run: bool = True) -> ImportReport:
    if ctx.principal is not None and not ctx.principal.owner or ctx.unattended:
        raise ContextError("owner_import_required")
    now = ctx.clock()
    code = language()

    def prepare_notes():
        vault = VaultLinks(source.files) if source.format == "obsidian" else None
        missing = source.missing
        prepared = []
        for name, data in sorted(source.files.items()):
            if is_note_member(name, portable=source.portable):
                # Worker threads do not inherit the language of the request.
                with use_language(code), naming(name):
                    note = prepare(name, data, now, source.format)
                    if source.native and (
                        note["import_metadata"] is None
                        or not name.endswith("-" + note["id"] + ".md")
                    ):
                        raise ValueError("A Spunto note does not match its exported ID")
                if vault is not None and note["import_metadata"] is None:
                    note["body"], unresolved = vault.rewrite(name, note["body"])
                    missing += unresolved
                prepared.append(note)
        return prepared, missing

    prepared, missing = await ctx.to_thread(prepare_notes)
    keys = [note["import_key"] for note in prepared]
    if len(keys) != len(set(keys)):
        raise ValueError("The import contains duplicate note IDs")
    report: ImportReport = {
        "notes": len(prepared),
        "attachments": 0,
        "attachment_bytes": 0,
        "created": 0,
        "updated": 0,
        "unchanged": 0,
        "skipped_owner_edits": 0,
        "missing_links": missing,
        "unsupported_items": source.unsupported,
        "failed_notes": 0,
        "digest": source.digest,
        "files": [],
        "files_truncated": False,
    }
    if source.omissions.keys() - {note["id"] for note in prepared}:
        raise ValueError("The export refers to an unavailable note")
    plans = []
    note_ids = {}
    file_hashes = {}
    for note in prepared:
        old = await ctx.notes.lookup_import(note["import_key"])
        state = await ctx.storage.records.get("imports", note["import_key"])
        if not note["id"]:
            created = note["created_at"]
            if not 0 <= created < 2**48:
                raise ValueError("A note has an invalid timestamp")
            note["id"] = (
                old["id"]
                if old
                else str(uuid.UUID(int=(created << 80) | (uuid.uuid7().int & ((1 << 80) - 1))))
            )
        note_ids[note["name"]] = note["id"]
        targets = {}
        omitted_assets = source.omissions.get(note["id"], set())
        report["missing_links"] += len(omitted_assets)
        problems = [
            {"reason": "missing_link", "target": "/a/" + asset}
            for asset in sorted(omitted_assets)[:20]
        ]
        for url in await ctx.to_thread(destinations, note["body"]):
            with naming(note["name"]):
                target = local_target(note["name"], url)
            if target is None:
                continue
            if target not in source.files and target not in source.media:
                report["missing_links"] += 1
                if len(problems) < 20:
                    problems.append({"reason": "missing_link", "target": target})
                continue
            targets[url] = target
        # Preflight the exact size after resolving links, before any writes.
        # Attachment URLs have the same /a/ + UUID shape for each upload.
        projected = {
            url: ("/n/" + note_ids[target] if target in note_ids else "/a/" + "0" * 36)
            + _suffix(url)
            for url, target in targets.items()
        }
        rewritten = await ctx.to_thread(_rewrite_links, note["body"], projected)
        with naming(note["name"]):
            if len(rewritten) > MAX_BODY:
                raise ValueError("A note exceeds 100,000 characters after resolving links")
        fingerprint = hashlib.sha256()
        fingerprint.update(source.files[note["name"]])
        if source.format in {"obsidian", "notion"}:
            fingerprint.update(note["body"].encode())
        for target in sorted(set(targets.values())):
            fingerprint.update(target.encode())
            if target not in file_hashes:
                file_hashes[target] = (
                    source.media[target][2]
                    if target in source.media
                    else hashlib.sha256(source.files[target]).digest()
                )
            fingerprint.update(file_hashes[target])
        digest = fingerprint.hexdigest()
        note["_import_problems"] = problems
        plans.append((note, old, state, digest, targets))
    attachment_names = {
        target for *_, targets in plans for target in targets.values() if target not in note_ids
    }
    if any(len(PurePosixPath(name).name) > 255 for name in attachment_names):
        raise ValueError("An attachment filename exceeds 255 characters")
    maximum = ctx._host.settings.max_upload_bytes
    if not source.portable:
        maximum = min(ORDINARY_ATTACHMENT_BYTES, maximum)
    store = ctx._host.store
    if attachment_names and (
        policy := getattr(getattr(store, "_root", None), "account_policy", None)
    ):
        limits = await policy.workspace(store._context[0])
        if limits.get("file_bytes") is not None:
            maximum = min(maximum, limits["file_bytes"])
    if any(source.media_size(name) > maximum for name in attachment_names):
        raise ValueError("An attachment exceeds the configured upload limit")
    report["attachments"] = len(attachment_names)
    report["attachment_bytes"] = sum(source.media_size(name) for name in attachment_names)
    if source.format == "notion":
        report["unsupported_items"] += sum(
            name.lower().endswith((".csv", ".zip")) and name not in attachment_names
            for name in source.files
        )
    planned: dict[str, int] = {}
    if dry_run:
        planned = dict.fromkeys(("created", "updated", "unchanged", "skipped_owner_edits"), 0)
        report["planned"] = planned
    attached_urls = {}
    for note, old, state, digest, targets in plans:
        # A failed first receipt leaves no proof that an existing note is safe to update.
        if (old and not state) or (state and (old is None or old["version"] != state["version"])):
            outcome = "skipped_owner_edits"
        elif old and state and state["digest"] == digest:
            outcome = "unchanged"
        else:
            outcome = "updated" if old else "created"
        if dry_run:
            planned[outcome] += 1
            entry = {
                "file": note["name"],
                "note_id": note["id"],
                "outcome": outcome,
                "problems": note.pop("_import_problems", []),
            }
            # The persisted report shares the plugin's 64 KB storage contract.
            if (
                len(report["files"]) < 500
                and len(json.dumps([*report["files"], entry], ensure_ascii=False).encode())
                <= 48_000
            ):
                report["files"].append(entry)
            else:
                report["files_truncated"] = True
            continue
        note.pop("_import_problems", None)
        if outcome in {"skipped_owner_edits", "unchanged"}:
            report[outcome] += 1
            continue
        # Imported notes updated by the owner are never replaced on a later import.
        replacements = {}
        for url, target in targets.items():
            if target in note_ids:
                replacements[url] = "/n/" + note_ids[target] + _suffix(url)
            else:
                if target not in attached_urls:
                    attached = await ctx.attachments.write(
                        await ctx.to_thread(source.media_bytes, target),
                        filename=PurePosixPath(target).name,
                        mime=mimetypes.guess_type(target)[0],
                    )
                    attached_urls[target] = attached["url"]
                replacements[url] = attached_urls[target] + _suffix(url)
        body = _rewrite_links(note["body"], replacements)
        if old:
            saved = await ctx.notes.update_own(
                old["id"],
                body,
                updated_at=note["updated_at"],
                pinned=note["pinned"],
                archived=note["archived"],
                trashed=note["trashed"],
                private=note["private"] if note["import_metadata"] is not None else None,
                import_metadata=note["import_metadata"],
            )
            if saved is None:
                report["skipped_owner_edits"] += 1
                continue
            report["updated"] += 1
        else:
            saved = await ctx.notes.create(
                **{key: value for key, value in note.items() if key != "name"} | {"body": body}
            )
            report["created"] += 1
        await ctx.storage.records.put(
            "imports",
            note["import_key"],
            {"digest": digest, "version": saved["version"]},
            note_id=saved["id"],
            key=note["import_key"],
        )
    if not dry_run:
        await ctx.storage.kv.set("last_report", report)
    return report


def size(value: int) -> str:
    for unit, scale in (("GB", 10**9), ("MB", 10**6), ("KB", 10**3)):
        if value >= scale:
            amount = value / scale
            text = f"{amount:.1f}" if amount < 10 else f"{amount:.0f}"
            return f"{text.removesuffix('.0')} {unit}"
    return tr("{count} byte" if value == 1 else "{count} bytes", count=value)


def report_output(report: dict) -> list[dict]:
    notes, attachments = report["notes"], report["attachments"]
    text = tr(
        "{notes} and {attachments} ({size}). "
        "Created {created}, updated {updated}, unchanged {unchanged}.",
        notes=tr("{count} note" if notes == 1 else "{count} notes", count=notes),
        attachments=tr(
            "{count} attachment" if attachments == 1 else "{count} attachments", count=attachments
        ),
        size=size(report["attachment_bytes"]),
        created=report["created"],
        updated=report["updated"],
        unchanged=report["unchanged"],
    )
    if kept := report["skipped_owner_edits"]:
        text += " " + tr(
            "Kept {count} existing note as it was."
            if kept == 1
            else "Kept {count} existing notes as they were.",
            count=kept,
        )
    if missing := report["missing_links"]:
        text += " " + tr(
            "{count} local link could not be found."
            if missing == 1
            else "{count} local links could not be found.",
            count=missing,
        )
    if omitted := report.get("unsupported_items"):
        text += " " + tr("Skipped unsupported items: {count}.", count=omitted)
    return [{"type": "text", "text": text}]


@plugin.route("report")
async def report(ctx: Ctx):
    stored = await ctx.storage.kv.get("last_report")
    # Earlier versions stored previews here too; only a preview says what it planned.
    return (
        report_output(stored)
        if stored and "planned" not in stored
        else [{"type": "text", "text": tr("Upload an export file to preview the import first.")}]
    )


async def staged(ctx: Ctx, archive_id: str) -> tuple[Bundle, dict, Path]:
    async with staging_lock(ctx._host):
        return await _staged(ctx, archive_id)


async def _staged(ctx: Ctx, archive_id: str) -> tuple[Bundle, dict, Path]:
    try:
        if str(uuid.UUID(archive_id)) != archive_id:
            raise ValueError
    except ValueError, TypeError, AttributeError:
        raise ValueError("Upload an export file to preview the import first") from None
    metadata = await ctx.storage.records.get("uploads", archive_id)
    # The durable job is the consent receipt even if a process failed between
    # enqueue's commit and the optional preview-record update.
    ctx.check()
    async with ctx._host.store.read() as conn:
        jobs = await conn.execute_fetchall(
            "SELECT id FROM job WHERE plugin_id=? AND kind='job:import' "
            "AND status IN ('queued','running') AND json_extract(args,'$.archive_id')=?",
            (ctx.plugin_id, archive_id),
        )
    ctx.check()
    if metadata and jobs:
        metadata = {**metadata, "queued": True, "job_id": jobs[0]["id"]}
    if not metadata or (
        not metadata.get("queued") and ctx.clock() - metadata["created"] > 86_400_000
    ):
        raise ValueError("The import preview expired; upload the export file again")
    source_format = metadata.get("format", "markdown")
    if source_format not in ("markdown", "obsidian", "notion", "evernote"):
        raise ValueError("The staged import format is unavailable")
    suffix = ".enex" if source_format == "evernote" else ".zip"
    path = ctx._host.settings.data_dir / "imports" / (archive_id + suffix)

    def read_staged():
        with path.open("rb") as stream:
            return read_upload(
                stream.read(MAX_ARCHIVE_BYTES + 1),
                source_format,
                max_attachment_bytes=ctx._host.settings.max_upload_bytes,
            )

    try:
        source = await ctx.to_thread(read_staged)
    except OSError:
        raise ValueError("Upload the export file again; its staged file is unavailable") from None
    if source.digest != metadata["digest"]:
        raise ValueError("The staged import changed; upload the export file again")
    return source, metadata, path


@plugin.job("import")
async def import_job(ctx: Ctx, archive_id: str) -> None:
    source, metadata, path = await staged(ctx, archive_id)
    if not metadata.get("previewed"):
        raise ValueError("Preview the export file before importing")
    await run_import(ctx, source, dry_run=False)
    await ctx.to_thread(path.unlink, missing_ok=True)
    await ctx.storage.records.delete("uploads", archive_id)


@plugin.route("import", method="POST", write=True)
async def import_upload(ctx: Ctx, archive_id: str) -> list[dict]:
    async with staging_lock(ctx._host):
        _, metadata, _ = await _staged(ctx, archive_id)
        if not metadata.get("previewed"):
            raise ValueError("Preview the export file before importing")
        if metadata.get("queued"):
            return [{"type": "text", "text": tr("This import is already queued.")}]
        job_id = await ctx.enqueue("import", {"archive_id": archive_id})
        await ctx.storage.records.put(
            "uploads", archive_id, {**metadata, "queued": True, "job_id": job_id}
        )
    await ctx.storage.kv.set("last_job", job_id)
    return [{"type": "text", "text": tr("Import queued. The report updates when it finishes.")}]
