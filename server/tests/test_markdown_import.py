"""Synthetic portable archives, owner-edit fencing and real-SQLite round trips."""

import io
import stat
import uuid
import zipfile
from pathlib import Path

import pytest

from spunto.auth.tokens import Principal
from spunto.core.attachments import Attachments, write_attachment
from spunto.core.export import build_zip, notes_markdown
from spunto.core.notes import Notes
from spunto.core.plugin_notes import PluginNotes
from spunto.host import Ctx
from spunto.host.plugin import ContextError
from spunto.host.testing import harness
from spunto.plugins import markdown_import as importer

pytestmark = pytest.mark.anyio
OWNER = Principal("owner-test", "session", "Owner", "full", private_ok=True)


def archive(files):
    output = io.BytesIO()
    with zipfile.ZipFile(output, "w", zipfile.ZIP_DEFLATED) as zip_file:
        for name, content in files.items():
            zip_file.writestr(name, content)
    return output.getvalue()


def contents(data):
    with zipfile.ZipFile(io.BytesIO(data)) as zip_file:
        return {name: zip_file.read(name) for name in zip_file.namelist()}


@pytest.fixture
async def target(server, tmp_path):
    directory = tmp_path / "import-target"
    settings = server.services.settings.model_copy(
        update={
            "data_dir": directory,
            "attachments_dir": directory / "attachments",
            "backup_dir": directory / "backups",
        }
    )
    async with harness(
        directory,
        settings,
        catalog=[Path(importer.__file__).parent],
        notes_factory=PluginNotes,
        attachments_factory=Attachments,
    ) as host:
        assert host.manifests["markdown-import"]["default"] == "off"
        await host.enable("markdown-import", host.manifests["markdown-import"]["permissions"])
        yield Ctx(host, "markdown-import", principal=OWNER)


async def test_enqueue_commit_survives_receipt_failure_restart_and_preview_expiry(
    tmp_path, settings, monkeypatch
):
    import uuid

    from spunto.host.storage import Records
    from spunto.host.testing import FakeClock

    directory = tmp_path / "durable-import"
    config = settings.model_copy(update={"data_dir": directory})
    catalog = [Path(importer.__file__).parent]
    clock = FakeClock()
    archive_id = str(uuid.uuid4())
    content = archive({"synthetic.md": "Synthetic durable import"})
    bundle = importer.read_zip(content)
    async with harness(
        directory, config, catalog=catalog, notes_factory=PluginNotes, clock=clock
    ) as host:
        await host.enable("markdown-import", host.manifests["markdown-import"]["permissions"])
        ctx = Ctx(host, "markdown-import", principal=OWNER)
        staging = directory / "imports"
        staging.mkdir()
        (staging / f"{archive_id}.zip").write_bytes(content)
        await ctx.storage.records.put(
            "uploads",
            archive_id,
            {"created": clock(), "digest": bundle.digest, "previewed": True},
        )
        original = Records.put

        async def fail_receipt(self, collection, record_id, data, **kwargs):
            if collection == "uploads" and data.get("queued"):
                raise OSError("synthetic receipt-write crash")
            return await original(self, collection, record_id, data, **kwargs)

        with monkeypatch.context() as patch:
            patch.setattr(Records, "put", fail_receipt)
            with pytest.raises(OSError, match="synthetic receipt-write crash"):
                await importer.import_upload(ctx, archive_id)
        async with host.store.read() as conn:
            rows = await conn.execute_fetchall("SELECT id FROM job WHERE kind='job:import'")
        assert len(rows) == 1
        job_id = rows[0]["id"]
    clock.advance(86_400_001)
    async with harness(
        directory, config, catalog=catalog, notes_factory=PluginNotes, clock=clock
    ) as host:
        ctx = Ctx(host, "markdown-import", principal=OWNER)
        assert "already queued" in (await importer.import_upload(ctx, archive_id))[0]["text"]
        async with host.store.read() as conn:
            rows = await conn.execute_fetchall("SELECT id FROM job WHERE kind='job:import'")
        assert [r["id"] for r in rows] == [job_id]
        await importer.import_job(ctx, archive_id)
        async with host.store.read() as conn:
            notes = await conn.execute_fetchall("SELECT body FROM note")
        assert [n["body"] for n in notes] == ["Synthetic durable import"]
        assert not (directory / "imports" / f"{archive_id}.zip").exists()


@pytest.mark.parametrize(
    "name",
    [
        "../escape.md",
        "/escape.md",
        "C:/escape.md",
        "a/../escape.md",
        "a\\escape.md",
        "./escape.md",
        "a//escape.md",
    ],
)
def test_zip_paths_never_extract_or_escape(name):
    with pytest.raises(ValueError, match="unsafe path"):
        importer.read_zip(archive({name: "Synthetic words"}))


def test_zip_rejects_symlinks_and_expansion_before_note_writes(monkeypatch):
    stream = io.BytesIO()
    with zipfile.ZipFile(stream, "w") as zip_file:
        entry = zipfile.ZipInfo("linked.md")
        entry.create_system = 3
        entry.external_attr = (stat.S_IFLNK | 0o777) << 16
        zip_file.writestr(entry, "/etc/passwd")
    with pytest.raises(ValueError, match="symbolic links"):
        importer.read_zip(stream.getvalue())
    monkeypatch.setattr(importer, "MAX_EXPANDED_BYTES", 10)
    with pytest.raises(ValueError, match="expanded"):
        importer.read_zip(archive({"note.md": "Synthetic words are too long"}))


def test_frontmatter_vault_tags_dates_and_literal_unsafe_yaml():
    note = importer.prepare(
        "vault/note.md",
        b"---\ncreated: 2026-10-13\ntags:\n  - Ideas\n  - project/spunto\n"
        b"ignored: !!python/object:os.system\n---\n\nOwner words.\n",
        1_800_000_000_000,
    )
    assert note["body"].startswith("\nOwner words.")
    assert note["body"].endswith("#Ideas #project/spunto")
    assert note["import_metadata"] is None
    assert importer.local_target("vault/note.md", "../image.png") == "image.png"
    assert importer.local_target("vault/note.md", "https://example.org/image.png") is None
    with pytest.raises(ValueError, match="escapes"):
        importer.local_target("note.md", "../../secret.txt")


def test_folder_import_rejects_symlink_and_ignores_hidden_configuration(tmp_path):
    (tmp_path / "note.md").write_text("Synthetic owner note", encoding="utf-8")
    (tmp_path / ".obsidian").mkdir()
    (tmp_path / ".obsidian/config.json").write_text("{}")
    assert set(importer.read_path(tmp_path).files) == {"note.md"}
    (tmp_path / "linked.md").symlink_to(tmp_path / "note.md")
    with pytest.raises(ValueError, match="symbolic link"):
        importer.read_path(tmp_path)


async def test_preview_idempotency_owner_edits_and_changed_attachment(target):
    body = "Synthetic #Ideas\n![diagram](../diagram.png)"
    first = importer.read_zip(
        archive({"notes/note.md": body, "diagram.png": b"\x89PNG\r\n\x1a\nsynthetic-one"})
    )
    dry = await importer.run_import(target, first)
    assert dry["notes"] == 1 and dry["attachments"] == 1 and dry["created"] == 0
    assert (await target.notes.lookup_import("file:notes/note.md")) is None
    assert (await importer.run_import(target, first, dry_run=False))["created"] == 1
    old = await target.notes.lookup_import("file:notes/note.md")
    assert "/a/" in old["body"] and "../diagram.png" not in old["body"]
    assert (await importer.run_import(target, first, dry_run=False))["unchanged"] == 1
    second = importer.read_zip(
        archive({"notes/note.md": body, "diagram.png": b"\x89PNG\r\n\x1a\nsynthetic-two"})
    )
    assert (await importer.run_import(target, second, dry_run=False))["updated"] == 1
    current = await target.notes.lookup_import("file:notes/note.md")
    await Notes(target._host.store, OWNER).edit(
        current["id"], "Owner edit survives import", base_version=current["version"]
    )
    assert (await importer.run_import(target, first, dry_run=False))["skipped_owner_edits"] == 1
    assert (await target.notes.lookup_import("file:notes/note.md"))[
        "body"
    ] == "Owner edit survives import"


async def test_own_export_round_trip_body_flags_sources_ids_and_attachments(server, target):
    store, settings = server.services.store, server.services.settings
    core = Notes(store, OWNER)
    attachment = await write_attachment(
        store,
        settings,
        b"\x89PNG\r\n\x1a\nsynthetic-image",
        filename="diagram.png",
        mime="image/png",
    )
    ids = [str(uuid.uuid7()) for _ in range(4)]
    bodies = [
        "#Ideas\r\n\r\n![diagram](" + attachment["url"] + ")\r\n",
        "Later #IDEAS words",
        "A private archived original",
        "Machine external words",
    ]
    async with store.write() as conn:
        for index, (identifier, body) in enumerate(zip(ids, bodies, strict=True)):
            await core._insert(
                conn,
                body,
                identifier,
                1_792_000_000_000 + index,
                {"kind": "android", "ref": "dictation"},
                index == 2,
                origin="external" if index == 3 else "owner",
                machine=index == 3,
                conflict_of=ids[0] if index == 1 else None,
            )
        await conn.execute("UPDATE note SET pinned=1 WHERE id=?", (ids[0],))
        await conn.execute("UPDATE note SET archived_at=updated_at WHERE id=?", (ids[2],))
        await conn.execute("UPDATE note SET trashed_at=updated_at WHERE id=?", (ids[3],))
    original_path = build_zip(settings, OWNER)
    try:
        original = original_path.read_bytes()
    finally:
        original_path.unlink()
    assert (await importer.run_import(target, importer.read_zip(original), dry_run=False))[
        "created"
    ] == 4
    restored_path = build_zip(target._host.settings, OWNER)
    try:
        restored = restored_path.read_bytes()
    finally:
        restored_path.unlink()
    assert contents(restored) == contents(original)


async def test_disable_and_agent_authority_fail_closed(target):
    source = importer.read_zip(archive({"note.md": "Synthetic original"}))
    agent = Ctx(
        target._host, "markdown-import", principal=Principal("agent", "pat", "Script", "write")
    )
    with pytest.raises(ContextError, match="owner_import"):
        await importer.run_import(agent, source, dry_run=False)
    await target._host.disable("markdown-import")
    with pytest.raises(ContextError, match="plugin_disabled"):
        await importer.run_import(target, source, dry_run=False)


async def test_invalid_second_note_validated_before_first_write(target):
    source = importer.read_zip(archive({"first.md": "Synthetic valid", "second.md": b"\xff"}))
    with pytest.raises(ValueError, match="UTF-8"):
        await importer.run_import(target, source, dry_run=False)
    async with target._host.store.read() as conn:
        assert (await conn.execute_fetchall("SELECT count(*) FROM note"))[0][0] == 0


async def test_changed_own_export_updates_privacy_and_provenance_atomically(target):
    identifier = str(uuid.uuid7())
    note = {
        "id": identifier,
        "body": "Synthetic original #Ideas",
        "labels": ["Ideas"],
        "created_at": "2026-10-13T10:00:00Z",
        "updated_at": "2026-10-13T10:00:00Z",
        "pinned": False,
        "archived": False,
        "trashed": False,
        "private": False,
        "source": {"kind": "web", "ref": None},
        "origin": "owner",
        "machine": False,
        "conflict_of": None,
    }
    first = importer.read_zip(archive({"note.md": notes_markdown(note)}))
    assert (await importer.run_import(target, first, dry_run=False))["created"] == 1
    changed = {
        **note,
        "body": "Synthetic changed #IDEAS",
        "private": True,
        "machine": True,
        "origin": "external",
        "source": {
            "kind": "import",
            "ref": "synthetic-source",
            "url": "https://example.invalid/source",
        },
        "updated_at": "2026-10-14T10:00:00Z",
    }
    source = importer.read_zip(archive({"note.md": notes_markdown(changed)}))
    assert (await importer.run_import(target, source, dry_run=False))["updated"] == 1
    restored = await target.notes.lookup_import("spunto:" + identifier)
    assert restored["body"] == changed["body"]
    assert restored["private"] and restored["machine"] and restored["origin"] == "external"
    assert restored["source"] == changed["source"]
    assert restored["labels"] == ["Ideas"]
    assert (await importer.run_import(target, source, dry_run=False))["unchanged"] == 1


async def test_oversized_attachment_filename_rejected_before_any_note_write(target):
    filename = "x" * 256 + ".png"
    source = importer.read_zip(
        archive(
            {
                "first.md": "Synthetic valid first",
                "second.md": f"Synthetic image ![diagram]({filename})",
                filename: b"\x89PNG\r\n\x1a\nsynthetic-image",
            }
        )
    )
    with pytest.raises(ValueError, match="filename exceeds"):
        await importer.run_import(target, source, dry_run=False)
    async with target._host.store.read() as conn:
        assert (await conn.execute_fetchall("SELECT count(*) FROM note"))[0][0] == 0


def test_report_reads_as_counts_and_sizes():
    report = {
        "notes": 1,
        "attachments": 2,
        "attachment_bytes": 2_400_000,
        "created": 1,
        "updated": 0,
        "unchanged": 0,
        "skipped_owner_edits": 1,
        "missing_links": 0,
    }
    assert importer.report_output(report)[0]["text"] == (
        "1 note and 2 attachments (2.4 MB). Created 1, updated 0, unchanged 0. "
        "Kept 1 existing note as it was."
    )
    assert [importer.size(value) for value in (1, 999, 1000, 12_000_000)] == [
        "1 byte",
        "999 bytes",
        "1 KB",
        "12 MB",
    ]


async def test_obsidian_titles_links_tags_and_app_metadata(target):
    source = importer.read_zip(
        archive(
            {
                "vault/notes/Field notes.md": (
                    "---\ntags:\n  - idea/research\ntrashed: true\n---\n"
                    "A draft with [[Library/Source|a source]], ![[photo.png]], and `[[literal]]`.\n"
                    "Missing [[Nowhere]]."
                ),
                "vault/Library/Source.md": "# Source\n\nSynthetic second note.",
                "vault/assets/photo.png": b"\x89PNG\r\n\x1a\nsynthetic-photo",
                "vault/.obsidian/workspace.md": "Synthetic generated configuration",
            }
        ),
        "obsidian",
    )
    # A vault can have one wrapping folder and wiki links are vault-root relative.
    report = await importer.run_import(target, source)
    assert report["planned"] == {
        "created": 2,
        "updated": 0,
        "unchanged": 0,
        "skipped_owner_edits": 0,
    }
    assert report["attachments"] == 1 and report["missing_links"] == 1
    assert (await importer.run_import(target, source, dry_run=False))["created"] == 2
    note = await target.notes.lookup_import("obsidian-file:vault/notes/Field notes.md")
    linked = await target.notes.lookup_import("obsidian-file:vault/Library/Source.md")
    assert note["title"] == "Field notes"
    assert note["labels"] == ["idea/research"] and not note["trashed"]
    assert f"[a source](/n/{linked['id']})" in note["body"]
    assert "![photo.png](/a/" in note["body"]
    assert "`[[literal]]`" in note["body"] and "[[Nowhere]]" in note["body"]
    assert (await importer.run_import(target, source))["planned"]["unchanged"] == 2


async def test_notion_page_ids_remain_stable_after_rename(target):
    page_id = "f" * 32
    target_id = "a" * 32
    nested_target = f"Subpage/Another note {target_id}.md"
    first = importer.read_zip(
        archive(
            {
                f"Page title {page_id}.md": (
                    f"Body [nested page](Subpage/Another%20note%20{target_id}.md)\n"
                    "[attachment](Subpage/Diagram.png)"
                ),
                nested_target: "Subpage body.",
                "Subpage/Database.csv": "Name,Property\nExample,A",
                "Subpage/Diagram.png": b"\x89PNG\r\n\x1a\nsynthetic-image",
            }
        ),
        "notion",
    )
    preview = await importer.run_import(target, first)
    assert preview["unsupported_items"] == preview["attachments"] == 1
    assert (await importer.run_import(target, first, dry_run=False))["created"] == 2
    note = await target.notes.lookup_import(f"notion:{page_id}")
    linked = await target.notes.lookup_import(f"notion:{target_id}")
    assert note["title"] == "Page title"
    assert f"[nested page](/n/{linked['id']})" in note["body"]
    assert "[attachment](/a/" in note["body"]
    rename = importer.read_zip(archive({f"Renamed page {page_id}.md": "Page changed."}), "notion")
    assert (await importer.run_import(target, rename))["planned"]["updated"] == 1
    assert (await importer.run_import(target, rename, dry_run=False))["updated"] == 1
    latest = await target.notes.lookup_import(f"notion:{page_id}")
    assert latest["id"] == note["id"] and latest["title"] == "Renamed page"


def test_enex_rejects_internal_dtd_without_reading_entities():
    source = b"""<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE en-export [<!ENTITY sample "synthetic text">]>
<en-export><note><title>&sample;</title></note></en-export>"""
    with pytest.raises(ValueError, match="unsupported XML declaration"):
        importer.read_upload(source, "evernote")


async def test_retry_after_first_receipt_write_failure_preserves_owner_edit(target, monkeypatch):
    from spunto.host.storage import Records

    first = importer.read_zip(archive({"note.md": "Synthetic import before edit"}))
    original = Records.put

    async def fail_receipt(self, collection, *args, **kwargs):
        if collection == "imports":
            raise OSError("synthetic interrupted receipt")
        return await original(self, collection, *args, **kwargs)

    with monkeypatch.context() as patch:
        patch.setattr(Records, "put", fail_receipt)
        with pytest.raises(OSError, match="interrupted receipt"):
            await importer.run_import(target, first, dry_run=False)

    note = await target.notes.lookup_import("file:note.md")
    core = Notes(target._host.store, OWNER)
    await core.edit(note["id"], "Owner's preserved text", base_version=note["version"])
    later = importer.read_zip(archive({"note.md": "Synthetic updated import"}))
    assert (await importer.run_import(target, later))["planned"]["skipped_owner_edits"] == 1
    assert (await importer.run_import(target, later, dry_run=False))["skipped_owner_edits"] == 1
    assert (await target.notes.lookup_import("file:note.md"))["body"] == "Owner's preserved text"


async def test_spunto_export_media_and_cross_year_links(server, target, tmp_path):
    import hashlib

    settings, store = server.services.settings, server.services.store
    data = b"\x89PNG\r\n\x1a\n" + b"p" * 6_000_000
    item = await write_attachment(store, settings, data, filename="large.png", mime="image/png")
    notes = Notes(store, OWNER)
    one, two, outside = (str(uuid.uuid7()) for _ in range(3))
    first = f"First [other](/n/{two})\n\n`[sample](/n/{two})` [outside](/n/{outside})"
    await notes.create(first, id=one, created_at=1_640_995_200_000)
    await notes.create(
        f"Second [first](/n/{one}) ![large]({item['url']})", id=two, created_at=1_672_531_200_000
    )
    path = build_zip(settings, OWNER)
    try:
        regular = importer.read_zip(path.read_bytes())
        assert (await importer.run_import(target, regular))["attachment_bytes"] == len(data)
        bodies = [raw.decode() for name, raw in regular.files.items() if name.endswith(".md")]
        assert any("[other](../2023/" in text for text in bodies)
        assert any("[first](../2022/" in text for text in bodies)
        source = importer.read_spunto(path, tmp_path, settings.max_upload_bytes)
        assert len(source.media) == 1
        assert (await importer.run_import(target, source, dry_run=False))["created"] == 2
        imported = Notes(target._host.store, OWNER)
        assert (await imported.get(one))["body"] == first
        assert f"[first](/n/{one})" in (await imported.get(two))["body"]
        digest = hashlib.sha256(data).hexdigest()
        assert (
            target._host.settings.attachments_dir / digest[:2] / digest[2:4] / digest
        ).read_bytes() == data
        with pytest.raises(ValueError):
            importer.read_zip(archive({"media.png": data, "other.md": "Test"}))
    finally:
        path.unlink()


async def test_bulk_operator_import_exceeds_ordinary_note_count(target, tmp_path, monkeypatch):
    import json
    import os

    count = int(os.environ.get("IMPORT_TEST_NOTE_COUNT", "11"))
    if count <= 10000:
        monkeypatch.setattr(importer, "MAX_NOTES", 10)
    print("Bulk import fixture size", count)
    path = tmp_path / "bulk.zip"
    ids = set()
    with zipfile.ZipFile(path, "w", compression=zipfile.ZIP_DEFLATED) as output:
        for i in range(count):
            note_id = str(uuid.uuid7())
            ids.add(note_id)
            stamp = "2025-01-01T00:00:00.000Z"
            note = dict(
                id=note_id,
                body=f"Entry {i}",
                created_at=stamp,
                updated_at=stamp,
                labels=[],
                pinned=False,
                archived=False,
                source={"kind": "web", "ref": None},
                origin="owner",
            )
            output.writestr(f"notes/2025/2025-01-01-entry-{note_id}.md", notes_markdown(note))
        output.writestr(
            "manifest.json",
            json.dumps({"format": "spunto-markdown/1", "notes": count, "attachments": 0}),
        )
    with pytest.raises(ValueError):
        importer.read_zip(path.read_bytes())
    source = importer.read_spunto(path, tmp_path, 20_000_000)
    assert (await importer.run_import(target, source))["planned"]["created"] == count
    assert (await importer.run_import(target, source, dry_run=False))["created"] == count
    async with target._host.store.read() as conn:
        actual = [row[0] for row in await conn.execute_fetchall("SELECT id FROM note")]
        assert set(actual) == ids and len(actual) == count


async def test_configured_attachment_limit_round_trip(server, target):
    import hashlib

    settings = server.services.settings
    data = b"\x89PNG\r\n\x1a\n" + b"0" * 6_000_000
    attached = await write_attachment(
        server.services.store, settings, data, filename="large.png", mime="image/png"
    )
    await Notes(server.services.store, OWNER).create(f"![large]({attached['url']})")
    path = build_zip(settings, OWNER)
    try:
        exported = path.read_bytes()
    finally:
        path.unlink()
    with pytest.raises(ValueError, match="import limit"):
        importer.read_upload(exported, "markdown", max_attachment_bytes=5_000_000)
    source = importer.read_upload(exported, "markdown", max_attachment_bytes=20_000_000)
    assets = [body for name, body in source.files.items() if not name.endswith(".md")]
    assert hashlib.sha256(assets[0]).digest() == hashlib.sha256(data).digest()
    assert (await importer.run_import(target, source, dry_run=False))["created"] == 1


async def test_export_reports_missing_and_corrupt_assets_and_strict_refuses(server, target):
    import json
    import zipfile

    from spunto.core.export import export_is_partial

    settings = server.services.settings
    attached = await write_attachment(
        server.services.store, settings, b"synthetic file", filename="file.txt", mime="text/plain"
    )
    note = await Notes(server.services.store, OWNER).create(f"[file]({attached['url']})")
    digest = attached["sha256"]
    original = settings.attachments_dir / digest[:2] / digest[2:4] / digest
    original.write_bytes(b"corrupt")
    for remove in (False, True):
        if remove:
            original.unlink()
        path = build_zip(settings, OWNER)
        try:
            assert export_is_partial(path)
            report = await importer.run_import(target, importer.read_zip(path.read_bytes()))
            assert report["missing_links"] == 1
            assert report["files"][0]["problems"] == [
                {"reason": "missing_link", "target": attached["url"]}
            ]
            with zipfile.ZipFile(path) as archive:
                manifest = json.loads(archive.read("export-manifest.json"))
                assert manifest["complete"] is False
                assert manifest["omissions"][0]["note_id"] == note["id"]
        finally:
            path.unlink()
        with pytest.raises(ValueError, match="missing or corrupt"):
            build_zip(settings, OWNER, strict=True)


async def test_import_preview_identifies_missing_link_and_owner_edit(target):
    source = importer.read_zip(archive({"first.md": "Example [missing](gone.png)"}))
    report = await importer.run_import(target, source)
    assert report["files"] == [
        {
            "file": "first.md",
            "note_id": report["files"][0]["note_id"],
            "outcome": "created",
            "problems": [{"reason": "missing_link", "target": "gone.png"}],
        }
    ]
    assert report["missing_links"] == 1
    assert report["files_truncated"] is False


async def test_multipart_transfer_preflight_interrupt_resume_and_cross_part_links(
    server, target, tmp_path, monkeypatch
):
    import spunto.core.transfer as transfer

    settings = server.services.settings
    core = Notes(server.services.store, OWNER)
    first = await core.create("First transfer source")
    second = await core.create(f"Second [source](/n/{first['id']})")
    exported = build_zip(settings, OWNER)
    directory = tmp_path / "parts"
    try:
        inventory = transfer.split_export(exported, directory, part_notes=1)
    finally:
        exported.unlink()
    assert inventory["notes"] == 2 and len(inventory["parts"]) == 2
    preview = await transfer.import_parts(target, directory)
    assert preview["completed_parts"] == 0
    original = transfer.run_import
    calls = 0

    async def interrupted(*args, **kwargs):
        nonlocal calls
        if not kwargs.get("dry_run", True):
            calls += 1
            if calls == 2:
                raise RuntimeError("synthetic interruption")
        return await original(*args, **kwargs)

    monkeypatch.setattr(transfer, "run_import", interrupted)
    with pytest.raises(RuntimeError, match="synthetic interruption"):
        await transfer.import_parts(target, directory, dry_run=False)
    monkeypatch.setattr(transfer, "run_import", original)
    resumed = await transfer.import_parts(target, directory, dry_run=False)
    assert resumed["completed_parts"] == 2
    imported = Notes(target._host.store, OWNER)
    assert (await imported.get(second["id"]))["body"] == f"Second [source](/n/{first['id']})"
    assert len((await imported.list())["notes"]) == 2
    # Changed bytes are rejected even when a part already has a completion receipt.
    (directory / inventory["parts"][0]["file"]).write_bytes(b"corrupt")
    with pytest.raises(ValueError, match="missing or changed"):
        await transfer.import_parts(target, directory, dry_run=False)


def test_transfer_splits_twelve_thousand_notes_with_cross_part_links(tmp_path):
    import json

    from spunto.core.transfer import split_export

    source = tmp_path / "large-export.zip"
    identifiers = [
        str(uuid.UUID(int=(1_600_000_000_000 << 80) + i, version=7)) for i in range(12_000)
    ]
    with zipfile.ZipFile(source, "w", zipfile.ZIP_DEFLATED) as output:
        for i, identifier in enumerate(identifiers):
            record = {
                "id": identifier,
                "created_at": "2020-09-13T12:26:40Z",
                "updated_at": "2020-09-13T12:26:40Z",
                "labels": [],
                "pinned": False,
                "archived": False,
                "source": {"kind": "api", "ref": None},
                "origin": "owner",
                "body": f"Note {i} [next](/n/{identifiers[(i + 1) % len(identifiers)]})",
            }
            output.writestr(f"notes/{identifier}.md", notes_markdown(record))
    directory = tmp_path / "large-parts"
    inventory = split_export(source, directory, part_notes=1000)
    assert inventory["notes"] == 12_000 and len(inventory["parts"]) == 12
    assert json.loads((directory / "transfer.json").read_text()) == inventory
    found = set()
    for part in inventory["parts"]:
        bundle = importer.read_zip((directory / part["file"]).read_bytes())
        assert len(bundle.files) == 1000
        for name, body in bundle.files.items():
            prepared = importer.prepare(name, body, 1_800_000_000_000)
            found.add(prepared["id"])
            assert "[next](/n/" in prepared["body"]
    assert found == set(identifiers)


async def test_keyset_staging_export_matches_sqlite_export(server, monkeypatch):
    from contextlib import asynccontextmanager

    from spunto.core.postgres_export import build_postgres_zip

    core = Notes(server.services.store, OWNER)
    for i in range(105):
        await core.create(f"Staged portable note {i} #stage")
    original_read = server.services.store.read
    statements = []

    class Observed:
        def __init__(self, conn):
            self.conn = conn

        async def execute_fetchall(self, statement, args=()):
            statements.append(statement)
            return await self.conn.execute_fetchall(statement, args)

    @asynccontextmanager
    async def observed():
        async with original_read() as conn:
            yield Observed(conn)

    monkeypatch.setattr(server.services.store, "read", observed)
    staged = await build_postgres_zip(server.services, OWNER)
    direct = build_zip(server.services.settings, OWNER)
    try:
        with zipfile.ZipFile(staged) as first, zipfile.ZipFile(direct) as second:
            assert first.namelist() == second.namelist()
            assert {name: first.read(name) for name in first.namelist()} == {
                name: second.read(name) for name in second.namelist()
            }
        assert not any("OFFSET" in statement for statement in statements)
        assert any("WHERE (id) > (?)" in statement for statement in statements)
    finally:
        staged.unlink()
        direct.unlink()


async def test_maximum_non_bmp_note_round_trips_zip_folder_and_transfer(server, target, tmp_path):
    from spunto.core.transfer import import_parts, split_export

    body = "😀" * 100_000
    original = await Notes(server.services.store, OWNER).create(body)
    exported = build_zip(server.services.settings, OWNER)
    try:
        data = exported.read_bytes()
        source = importer.read_zip(data)
        markdown = next(value for name, value in source.files.items() if name.endswith(".md"))
        assert len(markdown) > 400_000
        assert (await importer.run_import(target, source, dry_run=False))["created"] == 1
        assert (await Notes(target._host.store, OWNER).get(original["id"]))["body"] == body
        folder = tmp_path / "folder"
        folder.mkdir()
        (folder / "note.md").write_bytes(markdown)
        assert (
            importer.prepare(
                "note.md", importer.read_path(folder).files["note.md"], 1_800_000_000_000
            )["body"]
            == body
        )
        directory = tmp_path / "unicode-parts"
        split_export(exported, directory, part_notes=1)
        assert (await import_parts(target, directory, dry_run=False))["completed_parts"] == 1
    finally:
        exported.unlink()
    too_long = importer.read_zip(archive({"long.md": "😀" * 100_001}))
    with pytest.raises(ValueError, match="100,000"):
        importer.prepare("long.md", too_long.files["long.md"], 1_800_000_000_000)


async def test_import_preflights_destination_file_policy_before_any_note_write(target):
    from types import SimpleNamespace
    from unittest.mock import AsyncMock

    target._host.store._root = SimpleNamespace(
        account_policy=SimpleNamespace(workspace=AsyncMock(return_value={"file_bytes": 3}))
    )
    target._host.store._context = ("synthetic-space", "owner", "owner")
    source = importer.read_zip(
        archive(
            {
                "first.md": "First valid note",
                "second.md": "Asset [data](data.bin)",
                "data.bin": b"1234",
            }
        )
    )
    with pytest.raises(ValueError, match="configured upload limit"):
        await importer.run_import(target, source, dry_run=False)
    async with target._host.store.read() as conn:
        assert (await conn.execute_fetchall("SELECT count(*) FROM note"))[0][0] == 0


async def test_portable_markdown_attachment_stays_opaque_across_export_split_import(
    server, target, tmp_path
):
    import hashlib
    import re

    from spunto.core.transfer import import_parts, split_export

    data = b"A Markdown attachment, not a note.\n" + b"x" * 600_000
    attached = await write_attachment(
        server.services.store,
        server.services.settings,
        data,
        filename="research.md",
        mime="text/markdown",
    )
    note = await Notes(server.services.store, OWNER).create(f"Read [research]({attached['url']})")
    exported = build_zip(server.services.settings, OWNER)
    directory = tmp_path / "markdown-asset-parts"
    try:
        direct = importer.read_zip(exported.read_bytes())
        assert direct.portable is True
        assert (await importer.run_import(target, direct))["notes"] == 1
        inventory = split_export(exported, directory, part_notes=1)
    finally:
        exported.unlink()
    assert inventory["notes"] == 1 and len(inventory["parts"]) == 1
    part = directory / inventory["parts"][0]["file"]
    with zipfile.ZipFile(part) as archive_file:
        asset_names = [name for name in archive_file.namelist() if name.startswith("attachments/")]
        assert len(asset_names) == 1 and asset_names[0].endswith(".md")
        assert archive_file.read(asset_names[0]) == data
    result = await import_parts(target, directory, dry_run=False)
    assert result["notes"] == 1
    core = Notes(target._host.store, OWNER)
    imported = await core.get(note["id"])
    assert re.fullmatch(r"Read \[research\]\(/a/[0-9a-f-]{36}\)", imported["body"])
    assert len((await core.list())["notes"]) == 1
    digest = hashlib.sha256(data).hexdigest()
    settings = target._host.settings
    assert (settings.attachments_dir / digest[:2] / digest[2:4] / digest).read_bytes() == data
    with pytest.raises(ValueError, match="import limit"):
        importer.read_zip(part.read_bytes(), max_attachment_bytes=100)


@pytest.mark.parametrize("source_format", ["markdown", "obsidian"])
async def test_generic_attachment_directory_markdown_remains_an_ordinary_note(
    target, source_format
):
    source = importer.read_zip(
        archive(
            {"notes/first.md": "First generic note", "attachments/second.md": "Second generic note"}
        ),
        source_format,
    )
    assert source.portable is False
    assert (await importer.run_import(target, source, dry_run=False))["created"] == 2


async def test_mixed_generic_and_exported_note_layout_does_not_drop_root_note(
    server, target, tmp_path
):
    from spunto.core.transfer import split_export

    note = await Notes(server.services.store, OWNER).create("Exported note in mixed archive")
    content = archive({"notes/exported.md": notes_markdown(note), "root.md": "Generic root note"})
    source = importer.read_zip(content)
    assert source.portable is False
    assert (await importer.run_import(target, source, dry_run=False))["created"] == 2
    path = tmp_path / "mixed.zip"
    path.write_bytes(content)
    with pytest.raises(ValueError, match="only notes/ and attachments/"):
        split_export(path, tmp_path / "mixed-parts")


def test_portable_paths_preserve_nonlink_prose_and_multiline_references():
    from spunto.core.export import _rewrite_links

    path = "/n/0192aaaa-aaaa-7aaa-aaaa-aaaaaaaaaaaa"
    body = f"[x][one] <{path}>\n\n[one]:\n  {path}"
    assert _rewrite_links(body, {path: "new.md"}) == f"[x][one] <{path}>\n\n[one]:\n  new.md"


def test_frontmatter_empty_decomposed_and_unclosed_fence():
    from spunto.core.text import labels

    def imported(header, body):
        return importer.prepare("a.md", f"---\n{header}---\n{body}".encode(), 1_800_000_000_000)[
            "body"
        ]

    assert imported("", "hello") == "hello"
    note = imported("tags: [Cafe\u0301]\n", "~~~\ncode")
    assert [t.path for t in labels(note)] == ["Café"]
    assert note.endswith("~~~\ncode")


def test_evernote_inline_spacing_newlines_and_tasks():

    from spunto.core.render import render_markdown
    from spunto.plugins.markdown_import.evernote import Markdown, xml_tree

    source = xml_tree(
        "<en-note>a<b> b </b>c<pre>a<br/>b</pre><div>before<en-todo/>item</div></en-note>",
        "en-note",
    )
    html = render_markdown(Markdown({}).children(source))
    assert "a <strong>b</strong> c" in html
    assert "a\nb" in html
    assert 'type="checkbox"' in html


async def test_link_preflight_uses_saved_body_and_preserves_fragment(target):
    src = importer.Bundle({"a.md": "[x](café.md#section)".encode(), "café.md": b"Note"}, "digest")
    await importer.run_import(target, src, dry_run=False)
    first = await target.notes.lookup_import("file:a.md")
    second = await target.notes.lookup_import("file:café.md")
    saved = await Notes(target._host.store, OWNER).get(first["id"])
    assert saved["body"] == f"[x](/n/{second['id']}#section)"
    oversized = importer.Bundle(
        {"large.md": b"x" * 99980 + b" [ref](b.md)", "b.md": b"Note"}, "digest"
    )
    for dry in (True, False):
        with pytest.raises(ValueError, match="100,000"):
            await importer.run_import(target, oversized, dry_run=dry)
    assert await target.notes.lookup_import("file:b.md") is None


async def test_native_export_with_long_label_header_and_expanded_link(server, target):
    notes = Notes(server.services.store, OWNER)
    other = await notes.create("y" * 72)
    tags = " ".join("#" + "t" * 120 + str(i) for i in range(140))
    body = (
        tags
        + "\n"
        + "x" * (100000 - len(tags) - 1 - len(f" [ref](/n/{other['id']})"))
        + f" [ref](/n/{other['id']})"
    )
    source = await notes.create(body)
    exported = build_zip(server.services.settings, OWNER)
    try:
        bundle = importer.read_zip(exported.read_bytes())
        assert (await importer.run_import(target, bundle))["planned"]["created"] == 2
        await importer.run_import(target, bundle, dry_run=False)
        assert (await Notes(target._host.store, OWNER).get(source["id"]))["body"] == body
    finally:
        exported.unlink()
