"""Behavioral write/event contract shared by real SQLite and PostgreSQL stores."""

import asyncio
import uuid

import pytest

from spunto.core.notes import Notes


async def assert_insert_behavior(store, principal):
    domain = Notes(store, principal)
    note = await domain.create("Synthetic contract create")
    note = await domain.edit(note["id"], "Synthetic contract replacement", note["version"])
    attachment_id = str(uuid.uuid7())
    async with store.write() as conn:
        # Reverse schema order deliberately: caller names, not an adapter mirror, own the values.
        await conn.execute(
            "INSERT INTO attachment(created_at,height,width,filename,size,mime,sha256,id) "
            "VALUES(1,NULL,NULL,'synthetic.bin',3,'application/octet-stream',?,?)",
            ("a" * 64, attachment_id),
        )
        await conn.execute(
            "INSERT OR REPLACE INTO plugin_kv(value,key,plugin_id) VALUES('first','key','contract')"
        )
        await conn.execute(
            "INSERT OR REPLACE INTO plugin_kv(plugin_id,key,value) "
            "VALUES('contract','key','second')"
        )
        await conn.execute(
            "INSERT OR IGNORE INTO plugin_kv(plugin_id,key,value) "
            "VALUES('contract','key','ignored')"
        )
        await conn.execute(
            "INSERT INTO note_attachment(attachment_id,note_id) VALUES(?,?)",
            (attachment_id, note["id"]),
        )
    async with store.read() as conn:
        row = (
            await conn.execute_fetchall("SELECT value FROM plugin_kv WHERE plugin_id='contract'")
        )[0]
        assert row[0] == "second"
        row = (
            await conn.execute_fetchall(
                "SELECT filename,size FROM attachment WHERE id=?", (attachment_id,)
            )
        )[0]
        assert tuple(row) == ("synthetic.bin", 3)
        assert (
            len(
                await conn.execute_fetchall(
                    "SELECT version FROM note_revision WHERE note_id=?", (note["id"],)
                )
            )
            >= 1
        )
    linked_body = f"Synthetic replacement #contract\n[File](/a/{attachment_id})"
    await domain.edit(note["id"], linked_body, note["version"])
    assert (await domain.get(note["id"]))["body"] == linked_body
    async with store.read() as conn:
        assert (
            len(
                await conn.execute_fetchall(
                    "SELECT attachment_id FROM note_attachment WHERE note_id=?", (note["id"],)
                )
            )
            == 1
        )
        assert (
            len(
                await conn.execute_fetchall(
                    "SELECT label_id FROM note_label WHERE note_id=?", (note["id"],)
                )
            )
            == 1
        )


async def assert_event_behavior(store):
    original_sink = store.event_sink
    events = []

    async def legacy(event, note_id=None, note_version=None):
        events.append((event, note_id, note_version))

    store.event_sink = legacy
    try:
        async with store.write():
            store.emit("note.created", "synthetic", 1, private=True)
        await store.drain_events()
        assert events == [("note.created", "synthetic", 1)]
        with pytest.raises(RuntimeError, match="rollback"):
            async with store.write():
                store.emit("note.edited", "synthetic", 2)
                raise RuntimeError("rollback")
        await store.drain_events()
        assert events == [("note.created", "synthetic", 1)]
        started, release = asyncio.Event(), asyncio.Event()
        seen = []

        async def current(event, **metadata):
            started.set()
            await release.wait()
            seen.append((event, metadata["private"]))

        store.event_sink = current
        async with store.write():
            store.emit("note.edited", "synthetic", 3, private=True)
        await started.wait()
        drain = asyncio.create_task(store.drain_events())
        release.set()
        await drain
        assert seen == [("note.edited", True)]
        assert not store._dispatch_tasks
    finally:
        store.event_sink = original_sink
