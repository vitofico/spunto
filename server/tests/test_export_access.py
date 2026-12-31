"""Owner-facing export, monitoring, CLI credentials and offline reference contracts."""

import asyncio
import hashlib
import io
import json
import tempfile
import uuid
import zipfile
from contextlib import closing
from datetime import UTC, datetime, timedelta
from html.parser import HTMLParser

import pytest
from conftest import PUBLIC_URL

from spunto import cli
from spunto.api.notes import zip_download
from spunto.jobs.backup import backup_now
from spunto.store.db import DB_NAME, connect, now_ms
from spunto.store.migrations import migrate

pytestmark = pytest.mark.anyio
ORIGIN = {"Origin": PUBLIC_URL}


@pytest.fixture
async def owner(server):
    response = await server.client.post(
        "/api/v1/setup",
        json={
            "code": server.services.setup_code,
            "password": "export owner password",
        },
    )
    assert response.status_code == 204
    return server


async def save(owner, body, **options):
    response = await owner.client.post(
        "/api/v1/notes", json={"body": body, **options}, headers=ORIGIN
    )
    assert response.status_code == 201, response.text
    return response.json()


async def flags(owner, note, **values):
    response = await owner.client.post(
        f"/api/v1/notes/{note['id']}/flags", json=values, headers=ORIGIN
    )
    assert response.status_code == 200, response.text


async def token(owner, **options):
    response = await owner.client.post(
        "/api/v1/tokens", json={"name": "Export client", **options}, headers=ORIGIN
    )
    assert response.status_code == 201, response.text
    return response.json()


def markdown_records(content):
    with zipfile.ZipFile(io.BytesIO(content)) as archive:
        records = {}
        for name in archive.namelist():
            if not name.startswith("notes/"):
                continue
            document = archive.read(name).decode()
            assert document.startswith("---\n")
            front, body = document[4:].split("\n---\n\n", 1)
            metadata = {
                key: json.loads(value)
                for key, value in (line.split(": ", 1) for line in front.splitlines())
            }
            records[metadata["id"]] = (name, metadata, body)
        return records


async def test_export_is_a_portable_archive_with_unchanged_markdown_and_unique_names(owner):
    body = '# Shared title\n\nQuotes " and é.\n\n#Ideas #project/spunto\n```\n#not-a-label\n```\n'
    first = await save(owner, body)
    second = await save(owner, body)
    archived = await save(owner, "Archived words #past")
    trashed = await save(owner, "Trashed words #past")
    private = await save(owner, "Private words", private=True)
    await flags(owner, first, pinned=True)
    await flags(owner, archived, archived=True)
    await flags(owner, trashed, trashed=True)
    response = await owner.client.get("/api/v1/export")
    assert response.status_code == 200
    assert response.headers["content-type"] == "application/zip"
    assert response.headers["content-disposition"] == 'attachment; filename="spunto-notes.zip"'
    records = markdown_records(response.content)
    assert set(records) == {first["id"], second["id"], archived["id"], trashed["id"], private["id"]}
    assert len({record[0] for record in records.values()}) == 5
    name, metadata, exported_body = records[first["id"]]
    assert name.startswith("notes/" + first["created_at"][:4] + "/")
    assert first["id"] in name and exported_body == body
    assert metadata == {
        "id": first["id"],
        "created": first["created_at"],
        "updated": metadata["updated"],
        "labels": ["Ideas", "project/spunto"],
        "pinned": True,
        "archived": False,
        "trashed": False,
        "private": False,
        "source": first["source"],
        "origin": "owner",
        "machine": False,
        "conflict_of": None,
    }
    assert metadata["updated"].endswith("Z")
    assert records[archived["id"]][1]["archived"] is True
    assert records[trashed["id"]][1]["trashed"] is True
    assert records[private["id"]][1]["private"] is True
    # Exporting never rewrites the database's Markdown.
    assert (await owner.client.get(f"/api/v1/notes/{first['id']}")).json()["body"] == body


async def test_export_token_visibility_defaults_and_opt_ins_include_archived_and_trash(owner):
    public = await save(owner, "Public")
    private = await save(owner, "Private", private=True)
    outside = await save(owner, "Outside")
    archived = await save(owner, "Archived")
    trashed = await save(owner, "Trashed")
    await flags(owner, archived, archived=True)
    await flags(owner, trashed, trashed=True)
    async with owner.services.store.write() as connection:
        await connection.execute("UPDATE note SET origin='external' WHERE id=?", (outside["id"],))
    defaults = await token(owner)
    restricted = await token(owner, external_ok=False)
    private_allowed = await token(owner, private_ok=True, external_ok=False)
    everyone = await token(owner, private_ok=True)
    cases = [
        (defaults, {public["id"], outside["id"], archived["id"], trashed["id"]}),
        (restricted, {public["id"], archived["id"], trashed["id"]}),
        (private_allowed, {public["id"], private["id"], archived["id"], trashed["id"]}),
        (everyone, {public["id"], private["id"], outside["id"], archived["id"], trashed["id"]}),
    ]
    for credential, expected in cases:
        response = await owner.client.get(
            "/api/v1/export", headers={"Authorization": "Bearer " + credential["token"]}
        )
        assert response.status_code == 200
        assert set(markdown_records(response.content)) == expected


async def test_attachment_export_uses_sharded_files_and_only_rewrites_markdown_destinations(owner):
    attachment_id = str(uuid.uuid7())
    attachment_bytes = b"a portable attachment"
    digest = hashlib.sha256(attachment_bytes).hexdigest()
    original = owner.services.settings.attachments_dir / digest[:2] / digest[2:4] / digest
    original.parent.mkdir(parents=True)
    original.write_bytes(attachment_bytes)
    url = f"/a/{attachment_id}"
    body = (
        f'Attachment examples\n\n![image]({url})\n[download]({url} "caption")\n'
        f"[reference][asset]\n\n[asset]: {url}\n\n"
        f"Literal {url} should remain unchanged.\n`{url}`\n\n"
        f"```markdown\n[not a link]({url})\n```\n\n"
        f"[different]({url}-suffix)\n[remote](https://example.test{url})\n"
    )
    first = await save(owner, body)
    second = await save(owner, f"Another reference\n\n[download]({url})")
    async with owner.services.store.write() as connection:
        await connection.execute(
            "INSERT INTO attachment(id,sha256,mime,size,filename,created_at) VALUES(?,?,?,?,?,0)",
            (attachment_id, digest, "text/plain", len(attachment_bytes), "readme.txt"),
        )
        for note in (first, second):
            await connection.execute(
                "INSERT INTO note_attachment(note_id,attachment_id) VALUES(?,?)",
                (note["id"], attachment_id),
            )
    response = await owner.client.get("/api/v1/export")
    assert response.status_code == 200
    records = markdown_records(response.content)
    relative = f"../../attachments/{digest}.txt"
    expected = body.replace(f"![image]({url})", f"![image]({relative})")
    expected = expected.replace(f'[download]({url} "caption")', f'[download]({relative} "caption")')
    expected = expected.replace(f"[asset]: {url}", f"[asset]: {relative}")
    assert records[first["id"]][2] == expected
    assert records[second["id"]][2] == f"Another reference\n\n[download]({relative})"
    with zipfile.ZipFile(io.BytesIO(response.content)) as archive:
        assert archive.read(f"attachments/{digest}.txt") == attachment_bytes
        assert [name for name in archive.namelist() if name.startswith("attachments/")] == [
            f"attachments/{digest}.txt"
        ]
    assert (await owner.client.get(f"/api/v1/notes/{first['id']}")).json()["body"] == body


async def test_rest_token_defaults_expiry_and_credential_metadata_show_the_secret_once(owner):
    minted = await token(owner)
    secret = minted["token"].split("_", 3)[3]
    async with owner.services.store.read() as connection:
        row = dict(
            (
                await connection.execute_fetchall(
                    "SELECT * FROM credential WHERE id=?", (minted["id"],)
                )
            )[0]
        )
    assert (
        row["scope"],
        row["client"],
        row["private_ok"],
        row["external_ok"],
        row["expires_at"],
    ) == ("read", "script", 0, 1, None)
    assert row["secret_hash"] == hashlib.sha256(secret.encode()).hexdigest()
    assert secret not in repr(row) and minted["token"] not in repr(row)
    listing = (await owner.client.get("/api/v1/credentials")).json()
    metadata = next(item for item in listing if item["id"] == minted["id"])
    assert metadata["kind"] == "pat" and metadata["name"] == "Export client"
    assert metadata["created_at"].endswith("Z") and metadata["last_used_at"] is None
    assert minted["token"] not in json.dumps(listing) and "secret_hash" not in json.dumps(listing)
    bearer = {"Authorization": "Bearer " + minted["token"]}
    assert (await owner.client.get("/api/v1/notes", headers=bearer)).status_code == 200
    listing = (await owner.client.get("/api/v1/credentials")).json()
    assert next(item for item in listing if item["id"] == minted["id"])["last_used_at"].endswith(
        "Z"
    )
    expiry = datetime.now(UTC) + timedelta(days=1)
    expiring = await token(
        owner,
        client="codex",
        scope="write",
        private_ok=True,
        external_ok=False,
        expires_at=expiry.isoformat(),
    )
    listing = (await owner.client.get("/api/v1/credentials")).json()
    assert next(item for item in listing if item["id"] == expiring["id"])[
        "expires_at"
    ] == expiry.isoformat(timespec="milliseconds").replace("+00:00", "Z")
    async with owner.services.store.write() as connection:
        await connection.execute("UPDATE credential SET expires_at=1 WHERE id=?", (expiring["id"],))
    assert (
        await owner.client.get(
            "/api/v1/notes", headers={"Authorization": "Bearer " + expiring["token"]}
        )
    ).status_code == 401
    assert expiring["id"] not in {
        item["id"] for item in (await owner.client.get("/api/v1/credentials")).json()
    }
    assert (
        await owner.client.delete("/api/v1/credentials/" + minted["id"], headers=ORIGIN)
    ).status_code == 204
    assert (await owner.client.get("/api/v1/notes", headers=bearer)).status_code == 401


@pytest.mark.parametrize("expiry", ["2000-01-01T00:00:00Z", "2030-01-01T00:00:00"])
async def test_rest_token_expiry_rejects_past_and_unzoned_values(owner, expiry):
    response = await owner.client.post(
        "/api/v1/tokens", json={"name": "Invalid expiry", "expires_at": expiry}, headers=ORIGIN
    )
    assert response.status_code == 422
    async with owner.services.store.read() as connection:
        assert not await connection.execute_fetchall("SELECT id FROM credential WHERE kind='pat'")


async def test_status_token_monitors_counts_and_backup_without_exposing_note_content(owner):
    note = await save(owner, "private-body-monitor-sentinel", private=True)
    await flags(owner, note, trashed=True)
    status = await token(owner, client="monitor", scope="status")
    snapshot = await asyncio.to_thread(backup_now, owner.services.settings)
    response = await owner.client.get(
        "/api/v1/status", headers={"Authorization": "Bearer " + status["token"]}
    )
    assert response.status_code == 200
    report = response.json()
    assert (
        report["database"]["notes"]
        == report["database"]["private_notes"]
        == report["database"]["trashed_notes"]
        == 1
    )
    assert report["database"]["size_bytes"] > 0 and report["uptime_seconds"] >= 0
    from spunto.store.migrations import LATEST

    assert report["backend"] == "sqlite" and report["schema"] == LATEST
    assert report["backup"]["size_bytes"] == snapshot.stat().st_size
    assert report["backup"]["incomplete"] == 0
    assert report["backup"]["last_at"].endswith("Z") and report["backup"]["age_hours"] >= 0
    assert (
        "private-body-monitor-sentinel" not in response.text and "secret_hash" not in response.text
    )
    for path in ("/api/v1/export", "/api/v1/notes/" + note["id"], "/api/v1/labels"):
        assert (
            await owner.client.get(path, headers={"Authorization": "Bearer " + status["token"]})
        ).status_code == 403
    assert (await owner.client.get("/api/v1/status")).status_code == 200


@pytest.fixture
def cli_logging(monkeypatch):
    monkeypatch.setattr(cli.logs, "configure", lambda level, fmt: None)


def test_cli_token_requires_a_database_and_finished_setup(env, settings, capsys, cli_logging):
    assert cli.main(["token", "create", "--name", "Before setup"]) == 1
    assert "finish owner setup" in capsys.readouterr().err
    settings.data_dir.mkdir(parents=True)
    migrate(settings.data_dir / DB_NAME, settings.backup_dir / "pre-migration")
    assert cli.main(["token", "create", "--name", "Before setup"]) == 1
    assert "Finish owner setup" in capsys.readouterr().err
    with closing(connect(settings.data_dir / DB_NAME)) as connection:
        assert connection.execute("SELECT count(*) FROM credential").fetchone()[0] == 0


async def test_cli_token_flags_and_expiry_match_the_http_credential_contract(
    owner, capsys, cli_logging
):
    expiry = datetime.now(UTC) + timedelta(days=2)
    result = await asyncio.to_thread(
        cli.main,
        [
            "token",
            "create",
            "--name",
            "Terminal agent",
            "--client",
            "codex",
            "--scope",
            "write",
            "--private",
            "--no-external",
            "--expires-at",
            expiry.isoformat(),
        ],
    )
    assert result == 0
    minted = capsys.readouterr().out.strip()
    assert minted.startswith("spunto_pat_") and "\n" not in minted
    credential_id, secret = minted.split("_", 3)[2:]
    async with owner.services.store.read() as connection:
        row = dict(
            (
                await connection.execute_fetchall(
                    "SELECT * FROM credential WHERE id=?", (credential_id,)
                )
            )[0]
        )
    assert (row["name"], row["client"], row["scope"], row["private_ok"], row["external_ok"]) == (
        "Terminal agent",
        "codex",
        "write",
        1,
        0,
    )
    assert row["expires_at"] == int(expiry.timestamp() * 1000)
    assert row["secret_hash"] == hashlib.sha256(secret.encode()).hexdigest()
    assert (
        await owner.client.get("/api/v1/notes", headers={"Authorization": "Bearer " + minted})
    ).status_code == 200
    assert await asyncio.to_thread(cli.main, ["token", "create", "--name", "Default script"]) == 0
    default = capsys.readouterr().out.strip()
    assert default != minted and default.startswith("spunto_pat_")
    async with owner.services.store.read() as connection:
        row = (
            await connection.execute_fetchall(
                "SELECT scope,client,private_ok,external_ok,expires_at FROM credential WHERE id=?",
                (default.split("_", 3)[2],),
            )
        )[0]
    assert tuple(row) == ("read", "script", 0, 1, None)


@pytest.mark.parametrize("expiry", ["not-a-date", "2000-01-01T00:00:00Z", "2030-01-01T00:00:00"])
async def test_cli_rejects_unsafe_expiry_without_creating_tokens(
    owner, capsys, cli_logging, expiry
):
    result = await asyncio.to_thread(
        cli.main, ["token", "create", "--name", "Invalid expiry", "--expires-at", expiry]
    )
    assert result == 1 and "--expires-at must be a future" in capsys.readouterr().err
    async with owner.services.store.read() as connection:
        assert not await connection.execute_fetchall("SELECT id FROM credential WHERE kind='pat'")


class Assets(HTMLParser):
    def __init__(self):
        super().__init__()
        self.sources = []
        self.scripts = []

    def handle_starttag(self, tag, attrs):
        values = dict(attrs)
        if tag == "script":
            self.scripts.append(values.get("src"))
        if tag in {"script", "link", "img", "iframe"}:
            self.sources.extend(values[key] for key in ("src", "href") if key in values)


async def test_reference_is_static_offline_and_openapi_describes_note_responses(server):
    response = await server.client.get("/api/v1/docs")
    assert response.status_code == 200 and response.headers["content-type"].startswith("text/html")
    assets = Assets()
    assets.feed(response.text)
    assert not assets.scripts and not assets.sources
    assert "Not encrypted" in response.text and "/api/v1/openapi.json" in response.text
    assert response.headers["referrer-policy"] == "same-origin"
    assert response.headers["x-content-type-options"] == "nosniff"
    assert "script-src 'self'" in response.headers["content-security-policy"]
    assert "frame-ancestors 'none'" in response.headers["content-security-policy"]
    document = (await server.client.get("/api/v1/openapi.json")).json()
    assert "/api/v1/notifications" not in document["paths"]
    assert (await server.client.get("/api/v1/notifications")).status_code == 404
    note = document["components"]["schemas"]["Note"]
    assert {"id", "body", "version", "labels", "source", "origin", "private", "created_at"} <= set(
        note["properties"]
    )
    for path, method, status, model in (
        ("/api/v1/notes", "post", "201", "Note"),
        ("/api/v1/notes/{id}", "get", "200", "NoteDetail"),
    ):
        schema = document["paths"][path][method]["responses"][status]["content"][
            "application/json"
        ]["schema"]
        assert schema["$ref"] == f"#/components/schemas/{model}"
    detail = document["components"]["schemas"]["NoteDetail"]
    additions = {"agent_review", "note_tool_inputs"}
    assert set(detail["properties"]) == set(note["properties"]) | additions
    assert additions.isdisjoint(detail["required"])
    assert (
        document["paths"]["/api/v1/search"]["get"]["responses"]["200"]["content"][
            "application/json"
        ]["schema"]["$ref"]
        == "#/components/schemas/SearchPage"
    )


async def test_export_scope_and_omissions_are_reported_for_included_notes_only(owner):
    from spunto.core.attachments import path_for, write_attachment

    store, settings = owner.services.store, owner.services.settings
    media = [
        await write_attachment(store, settings, data, filename="item.txt", mime="text/plain")
        for data in (b"shared", b"private", b"missing")
    ]
    shared, private, missing = media
    visible = await save(owner, f"[one]({shared['url']}) [three]({missing['url']})")
    hidden = await save(
        owner, f"[common]({shared['url']}) [secret]({private['url']})", private=True
    )
    file = path_for(settings.attachments_dir, missing["sha256"])
    file.unlink()
    response = await owner.client.get("/api/v1/export?exclude_private=true")
    assert response.headers["X-Spunto-Excluded-Private"] == "1"
    assert response.headers["X-Spunto-Missing-Attachments"] == "1"
    with zipfile.ZipFile(io.BytesIO(response.content)) as archive:
        manifest = json.loads(archive.read("manifest.json"))
        assert manifest["includes_private"] is False
        assert manifest["missing_attachments"] == [
            {"note_id": visible["id"], "attachment_id": missing["id"]}
        ]
        assert [p for p in archive.namelist() if p.startswith("attachments/")] == [
            f"attachments/{shared['sha256']}.txt"
        ]
        assert hidden["id"] not in str(archive.namelist())
        assert private["sha256"] not in str(manifest)
    file.write_bytes(b"missing")
    full = await owner.client.get("/api/v1/export")
    assert full.headers["X-Spunto-Missing-Attachments"] == "0"
    assert set(markdown_records(full.content)) == {hidden["id"], visible["id"]}


async def test_hosted_export_stages_keyset_pages_on_one_worker(owner, monkeypatch):
    import threading
    from contextlib import asynccontextmanager
    from types import SimpleNamespace

    from spunto.auth.tokens import Principal
    from spunto.core.attachments import write_attachment
    from spunto.core.postgres_export import _Stage, build_postgres_zip

    store = owner.services.store
    attachment = await write_attachment(
        store, owner.services.settings, b"sample", filename="sample.png", mime="image/png"
    )
    body = f"#a #b #c ![image]({attachment['url']})"
    ids = {str(uuid.uuid7()) for _ in range(105)}
    async with store.write() as conn:
        await conn.executemany(
            "INSERT INTO note(id,body,title,body_hash,version,change_seq,created_at,updated_at,"
            "source_kind,origin,created_by,updated_by)"
            " VALUES (?,?,'test',?,1,1,1,1,'api','owner','tester','tester')",
            [(key, body, hashlib.sha256(body.encode()).hexdigest()) for key in ids],
        )
        await conn.executemany(
            "INSERT INTO label(id,key,path,created_at) VALUES (?,?,?,1)",
            [(1, "a", "a"), (2, "b", "b"), (3, "c", "c")],
        )
        await conn.execute(
            "INSERT INTO note_label SELECT note.id,label.id FROM note CROSS JOIN label"
        )
        await conn.execute("INSERT INTO note_attachment SELECT id,? FROM note", (attachment["id"],))

    queries = []
    workers = set()
    insert = _Stage.insert

    def measure(stage, table, columns, rows):
        workers.add(threading.get_ident())
        assert len(rows) <= 100
        return insert(stage, table, columns, rows)

    monkeypatch.setattr(_Stage, "insert", measure)

    @asynccontextmanager
    async def read():
        async with store.read() as conn:

            async def query(sql, params):
                queries.append(sql)
                return await conn.execute_fetchall(sql, params)

            yield SimpleNamespace(execute_fetchall=query)

    services = SimpleNamespace(settings=owner.services.settings, store=SimpleNamespace(read=read))
    path = await build_postgres_zip(services, Principal("tester", "session", "Tester", "full"))
    try:
        records = markdown_records(path.read_bytes())
        assert set(records) == ids
        for _, metadata, text in records.values():
            assert metadata["labels"] == ["a", "b", "c"]
            assert text == body.replace(
                attachment["url"], f"../../attachments/{attachment['sha256']}.png"
            )
        assert all("OFFSET" not in sql for sql in queries)
        assert any("WHERE (note_id,label_id) > (?,?)" in sql for sql in queries)
        assert len(workers) == 1 and threading.get_ident() not in workers
    finally:
        path.unlink()


async def test_cancelled_hosted_export_discards_snapshot_and_finished_zip(owner, monkeypatch):
    import threading

    from spunto.auth.tokens import Principal
    from spunto.core.postgres_export import _Stage, build_postgres_zip

    await save(owner, "Cancelled export")
    loop = asyncio.get_running_loop()
    ready = asyncio.Event()
    release = threading.Event()
    paths = []
    finish = _Stage.finish

    def wait_for_cancellation(stage, *args):
        path = finish(stage, *args)
        paths.extend((stage.directory, path))
        loop.call_soon_threadsafe(ready.set)
        assert release.wait(10)
        return path

    monkeypatch.setattr(_Stage, "finish", wait_for_cancellation)
    task = asyncio.create_task(
        build_postgres_zip(owner.services, Principal("tester", "session", "Tester", "full"))
    )
    try:
        await asyncio.wait_for(ready.wait(), timeout=10)
        task.cancel()
    finally:
        release.set()
    with pytest.raises(asyncio.CancelledError):
        await task
    assert len(paths) == 2 and not any(path.exists() for path in paths)


async def test_ways_in_leave_out_idle_browsers_and_expired_tokens(owner):
    idle, expired = await token(owner), await token(owner)
    phone, current = await token(owner), await token(owner)
    long_ago = now_ms() - 31 * 86_400_000
    async with owner.services.store.write() as connection:
        for item, kind in ((idle, "session"), (phone, "device")):
            await connection.execute(
                "UPDATE credential SET kind=?,last_used_at=? WHERE id=?",
                (kind, long_ago, item["id"]),
            )
        await connection.execute(
            "UPDATE credential SET expires_at=? WHERE id=?",
            (now_ms() - 86_400_000, expired["id"]),
        )
    listed = (await owner.client.get("/api/v1/credentials")).json()
    status = (await owner.client.get("/api/v1/status")).json()["credentials"]
    for answer in (listed, status):
        ids = {item["id"] for item in answer}
        assert {phone["id"], current["id"]} <= ids
        assert not {idle["id"], expired["id"]} & ids


async def test_export_stores_photos_as_they_are_and_deflates_text(owner):
    photo = b"\xff\xd8\xff" + b"synthetic photo" * 100
    links = []
    for name, data, mime in (
        ("photo.jpg", photo, "image/jpeg"),
        ("sound.wav", b"RIFF" + bytes(2000), "audio/wav"),
        ("table.csv", b"a,b\n" * 500, "text/csv"),
    ):
        uploaded = await owner.client.post(
            "/api/v1/attachments", files={"file": (name, data, mime)}, headers=ORIGIN
        )
        assert uploaded.status_code == 200, uploaded.text
        links.append(uploaded.json()["snippet"])
    await save(owner, "\n".join(links))
    exported = await owner.client.get("/api/v1/export")
    with zipfile.ZipFile(io.BytesIO(exported.content)) as archive:
        assert archive.testzip() is None
        kinds = {info.filename.rsplit(".", 1)[1]: info.compress_type for info in archive.infolist()}
        [member] = [name for name in archive.namelist() if name.endswith(".jpg")]
        assert archive.read(member) == photo
    assert kinds.pop("jpg") == zipfile.ZIP_STORED
    assert {"md", "wav", "csv"} <= set(kinds) and set(kinds.values()) == {zipfile.ZIP_DEFLATED}


async def test_export_leaves_no_archive_behind_and_states_its_length(owner, tmp_path, monkeypatch):
    monkeypatch.setattr(tempfile, "tempdir", str(tmp_path))
    await save(owner, "Exported sentinel")
    exported = await owner.client.get("/api/v1/export")
    assert int(exported.headers["content-length"]) == len(exported.content)
    with zipfile.ZipFile(io.BytesIO(exported.content)) as archive:
        assert archive.testzip() is None
    # A client that is gone before the first chunk never starts the stream.
    archive = tmp_path / "spunto-export-abandoned.zip"
    archive.write_bytes(b"private notes")
    response = zip_download(archive, "spunto-notes.zip")
    assert not list(tmp_path.glob("spunto-export-*"))
    await response.body_iterator.aclose()


async def test_export_uses_the_data_volume_and_startup_clears_leftovers(env, tmp_path, monkeypatch):
    from conftest import run_server

    from spunto.core.export import clear_exports

    # A small in-memory /tmp cannot hold a library.
    monkeypatch.setattr(tempfile, "tempdir", str(tmp_path / "absent"))
    async with run_server() as server:
        data = server.services.settings.data_dir
        answer = await server.client.post(
            "/api/v1/setup",
            json={"code": server.services.setup_code, "password": "synthetic export owner"},
        )
        assert answer.status_code == 204
        await save(server, "Exported beside the data")
        exported = await server.client.get("/api/v1/export")
        assert len(markdown_records(exported.content)) == 1
        directory = data / "exports"
        assert directory.stat().st_mode & 0o777 == 0o700 and not list(directory.iterdir())
    (directory / "spunto-export-killed.zip").write_bytes(b"private notes")
    snapshot = data / "workspaces/space/exports/spunto-export-snapshot-killed"
    snapshot.mkdir(parents=True)
    (snapshot / "spunto.db").write_bytes(b"private notes")
    clear_exports(data, older_than_s=86_400)  # another server may still be writing these
    assert snapshot.exists() and list(directory.iterdir())
    async with run_server():
        assert not snapshot.exists() and not list(directory.iterdir())


def test_unicode_line_breaks_do_not_hide_links_from_the_export():
    from spunto.core.export import _rewrite_links

    body = "one\u2028two\u2028three [i](/n/ID)\n\n```\n[i](/n/ID)\n```\n"
    assert _rewrite_links(body, {"/n/ID": "other.md"}) == body.replace("/n/ID", "other.md", 1)
