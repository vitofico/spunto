"""Whole SQLite recovery with original storage unavailable, including media and history."""

import hashlib
import shutil
from contextlib import asynccontextmanager
from datetime import UTC, datetime

import httpx
import pytest

from spunto.config import Settings
from spunto.jobs.backup import backup_now, restore
from spunto.main import create_app, startup
from spunto.store.snapshot import verify_checksum

PASSWORD = "Synthetic recovery fixture password only"
PNG = bytes.fromhex(
    "89504e470d0a1a0a0000000d4948445200000001000000010804000000b51c0c02"
    "0000000b49444154789c6364f80f00010501012718e3660000000049454e44ae426082"
)


@asynccontextmanager
async def running(settings):
    async with startup(settings) as services:
        async with httpx.AsyncClient(
            transport=httpx.ASGITransport(app=create_app(services)),
            base_url=settings.public_url,
            headers={"Origin": settings.public_url},
        ) as client:
            login = await client.post("/api/v1/auth/login", json={"password": PASSWORD})
            assert login.status_code == 204, login.text
            yield client


@pytest.mark.anyio
async def test_fresh_volume_recovery_restores_revisions_search_and_attachment_bytes(tmp_path, env):
    source = Settings(
        public_url="http://spunto.test:8080", data_dir=tmp_path / "source", owner_password=PASSWORD
    )
    async with running(source) as client:
        upload = await client.post(
            "/api/v1/attachments", files={"file": ("fixture.png", PNG, "image/png")}
        )
        assert upload.status_code == 200, upload.text
        media = upload.json()["id"]
        body = f"Synthetic recovery searchable phrase #recovery\n![fixture](/a/{media})"
        made = await client.post("/api/v1/notes", json={"body": body})
        assert made.status_code == 201, made.text
        note = made.json()
        edited = await client.patch(
            "/api/v1/notes/" + note["id"],
            headers={"If-Match": f'"{note["version"]}"'},
            json={"body": body + "\nPreserved second revision"},
        )
        assert edited.status_code == 200, edited.text
        expected = edited.json()
        revisions = (await client.get(f"/api/v1/notes/{note['id']}/revisions")).json()
        snapshot = backup_now(source, datetime(2026, 12, 11, 12, 0, tzinfo=UTC))
        verify_checksum(snapshot)
    recovered = Settings(
        public_url=source.public_url, data_dir=tmp_path / "recovered", owner_password=PASSWORD
    )
    shutil.copytree(source.backup_dir, recovered.backup_dir)
    shutil.copytree(source.attachments_dir, recovered.attachments_dir)
    # No running process or original path remains available to satisfy a read.
    source.data_dir.rename(tmp_path / "disconnected-source")
    summary = restore(recovered, recovered.backup_dir / snapshot.name)
    assert "Missing referenced attachment files: none" in summary
    async with running(recovered) as client:
        actual = (await client.get(f"/api/v1/notes/{note['id']}")).json()
        assert actual["body"] == expected["body"]
        assert actual["version"] == expected["version"]
        assert (await client.get(f"/api/v1/notes/{note['id']}/revisions")).json() == revisions
        download = await client.get("/a/" + media)
        assert download.status_code == 200
        assert hashlib.sha256(download.content).digest() == hashlib.sha256(PNG).digest()
        search = await client.get("/api/v1/search", params={"q": "searchable"})
        assert search.status_code == 200
        assert note["id"] in search.text
