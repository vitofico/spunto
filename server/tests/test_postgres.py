"""Real PostgreSQL contract tests; run against an operator-owned disposable database."""

import asyncio
import hashlib
import json
import os
import uuid
from contextlib import asynccontextmanager

import httpx
import psycopg
import pytest

from spunto.ai.gateway import Gateway
from spunto.ai.profiles import Profile
from spunto.ai.vectors import VectorIndex
from spunto.api.errors import Problem
from spunto.auth.tokens import Principal
from spunto.core.notes import Notes
from spunto.core.plugin_notes import PluginNotes
from spunto.host import Ctx, Host
from spunto.store.db import now_ms
from spunto.store.postgres import PostgresStore, _qmarks, _translate

pytestmark = [pytest.mark.anyio, pytest.mark.postgres]


async def test_commit_cancellation_preserves_data_and_dispatches_event(pg, monkeypatch):
    root, bounds, _, _, _ = pg
    bound = bounds[0]
    commit_started, release_commit = asyncio.Event(), asyncio.Event()
    dispatched = []
    original = bound._transaction

    @asynccontextmanager
    async def delayed_exit(*, readonly):
        async with original(readonly=readonly) as connection:
            yield connection
            if not readonly:
                commit_started.set()
                await release_commit.wait()

    async def sink(event, **metadata):
        dispatched.append(event)

    monkeypatch.setattr(bound, "_transaction", delayed_exit)
    bound.event_sink = sink

    async def save():
        async with bound.write() as connection:
            await connection.execute("INSERT INTO setting(key,value) VALUES('commit-test','saved')")
            bound.emit("note.created", "synthetic-note", 1)

    task = asyncio.create_task(save())
    await commit_started.wait()
    task.cancel()
    release_commit.set()
    with pytest.raises(asyncio.CancelledError):
        await task
    await root.drain_events()
    async with bound.read() as connection:
        assert (
            await connection.execute_fetchall("SELECT value FROM setting WHERE key='commit-test'")
        )[0][0] == "saved"
    assert dispatched == ["note.created"]


async def test_child_event_registry_is_drained_by_root(pg):
    root, _, users, spaces, _ = pg
    child = root.for_workspace(spaces[0], users[0], "owner")
    entered, release = asyncio.Event(), asyncio.Event()

    async def sink(event, **metadata):
        entered.set()
        await release.wait()

    child.event_sink = sink
    async with child.write() as connection:
        await connection.execute("INSERT INTO setting(key,value) VALUES('child-event','saved')")
        child.emit("note.created", "synthetic-note", 1)
    await entered.wait()
    drain = asyncio.create_task(root.drain_events())
    await asyncio.sleep(0)
    assert not drain.done()
    release.set()
    await drain
    assert not root._dispatch_tasks


@pytest.fixture
async def pg(pg_admin_url):
    runtime = os.environ.get("SPUNTO_TEST_POSTGRES_URL")
    admin = pg_admin_url
    if not runtime or not admin:
        pytest.skip("Set disposable SPUNTO_TEST_POSTGRES_URL and SPUNTO_TEST_POSTGRES_ADMIN_URL")
    store = await PostgresStore.open(runtime, admin_url=admin, max_size=1)
    users, spaces = [uuid.uuid4().hex for _ in range(2)], [uuid.uuid4().hex for _ in range(2)]
    async with await psycopg.AsyncConnection.connect(admin) as connection:
        for user, space in zip(users, spaces, strict=True):
            await connection.execute(
                "INSERT INTO public.spunto_account(id,issuer,subject) VALUES(%s,%s,%s)",
                (user, "https://synthetic.invalid", user),
            )
            await connection.execute(
                "INSERT INTO public.spunto_workspace(id,name,created_by,created_at) "
                "VALUES(%s,%s,%s,%s)",
                (space, "Synthetic workspace", user, now_ms()),
            )
            await connection.execute(
                "INSERT INTO public.spunto_membership VALUES(%s,%s,'owner')", (space, user)
            )
    bounds = [
        store.for_workspace(space, user, "owner") for user, space in zip(users, spaces, strict=True)
    ]
    for bound in bounds:
        await bound.initialize_workspace()
    try:
        yield store, bounds, users, spaces, runtime
    finally:
        await store.close()
        async with await psycopg.AsyncConnection.connect(admin) as connection:
            for space in spaces:
                await connection.execute(
                    "DELETE FROM public.spunto_workspace WHERE id=%s", (space,)
                )
            for user in users:
                await connection.execute("DELETE FROM public.spunto_account WHERE id=%s", (user,))


def notes(store, user):
    return Notes(store, Principal(user, "session", "Synthetic user", "full", private_ok=True))


async def test_postgres_error_detail_never_contains_note_values(pg):
    _, bounds, _, _, _ = pg
    secret = "synthetic private note that must never appear in an exception"
    with pytest.raises(psycopg.errors.NotNullViolation) as error:
        async with bounds[0].write() as connection:
            await connection.execute(
                "INSERT INTO note(id,body) VALUES (?,?)", (uuid.uuid4().hex, secret)
            )
    assert secret not in str(error.value)
    assert "23502" in str(error.value)
    assert error.value.diag.message_detail is None


async def test_notes_create_edit_list_search_revisions_flags_and_delete(pg):
    _, bounds, users, _, _ = pg
    domain = notes(bounds[0], users[0])
    created = await domain.create("Caffè planning\n- [ ] Call Marco #project/spunto")
    assert created["labels"] == ["project/spunto"]
    assert created["open_tasks"] == 1
    assert (await domain.list())["notes"][0]["id"] == created["id"]
    assert (await domain.search("caffe plan #project"))["hits"][0]["id"] == created["id"]
    assert (await domain.search('"Call Marco"'))["hits"][0]["id"] == created["id"]
    question = "What did Marco plan? #project"
    assert not (await domain.search(question, mode="keyword"))["hits"]
    recalled = await domain.search(question, mode="keyword", match_any=True)
    assert recalled["hits"][0]["id"] == created["id"]
    edited = await domain.edit(created["id"], "Replacement #new", created["version"])
    assert edited["version"] == 2 and edited["labels"] == ["new"]
    assert not (await domain.search("Marco"))["hits"]
    assert (await domain.search("Replac"))["hits"][0]["id"] == created["id"]
    assert [label["path"] for label in (await domain.labels())["labels"]] == ["new"]
    async with bounds[0].read() as connection:
        revisions = await connection.execute_fetchall(
            "SELECT version FROM note_revision ORDER BY version"
        )
        assert [row[0] for row in revisions] == [1, 2]
    private = await domain.flags(created["id"], {"private": True})
    assert private["private"]
    await domain.flags(created["id"], {"trashed": True})
    await domain.delete(created["id"])
    assert not (await domain.list(view="all"))["notes"]

    strong = await domain.create("Synthetic budget plan plan plan")
    weak = await domain.create("Synthetic budget plan beside unrelated filler words")
    ranked = await domain.search("plan")
    assert [hit["id"] for hit in ranked["hits"]] == [strong["id"], weak["id"]]


async def test_postgres_label_plugins_read_vocabulary_and_reach_model(pg, pg_admin_url, settings):
    root, bounds, users, spaces, _ = pg
    domain = notes(bounds[0], users[0])
    await domain.create("Synthetic project vocabulary #project/spunto")
    target = await domain.create("Synthetic notes need useful labels")
    await domain.create("Another synthetic note for clustering")
    principal = Principal(users[0], "session", "Synthetic owner", "full", private_ok=True)
    profile = Profile(
        name="fixture",
        base_url="http://provider.synthetic/v1",
        chat_model="fixture-chat",
        embed_model="fixture-embed",
        rate_per_min=100000,
    )
    configured = settings.model_copy(
        update={
            "ai_profiles": {"fixture": profile},
            "ai_chat_profile": "fixture",
            "ai_embed_profile": "fixture",
        }
    )
    purposes = []

    def provider(request):
        body = json.loads(request.content)
        prompt = body["messages"][1]["content"]
        if "Suggest up to three" in prompt:
            purposes.append("labels")
            answer = {"labels": [{"path": "project/spunto", "confidence": 0.95}]}
        else:
            purposes.append("gardener")
            answer = {"proposals": []}
        return httpx.Response(
            200,
            json={
                "choices": [{"finish_reason": "stop", "message": {"content": json.dumps(answer)}}]
            },
        )

    gateway = Gateway(bounds[0], configured, transport=httpx.MockTransport(provider))
    host = Host(
        bounds[0],
        configured,
        notes_factory=PluginNotes,
        gateway=gateway,
        vectors=VectorIndex(bounds[0], gateway),
    )
    try:
        await host.discover()
        for plugin in ("label-suggestions", "label-gardener"):
            await host.enable(plugin, host.manifests[plugin]["permissions"])
        vocabulary = await Ctx(host, "label-suggestions", principal=principal).notes.labels()
        assert vocabulary["labels"] == [{"path": "project/spunto", "count": 1}]
        result = await host.invoke_command(
            "label-suggestions", "suggest-now", {"note_id": target["id"]}, principal=principal
        )
        assert "1 suggestions to review" in result["text"]
        result = await host.invoke_command("label-gardener", "review-now", principal=principal)
        assert result["text"].startswith("No new label changes to review.")
        assert purposes == ["labels", "gardener"]
        assert (await domain.get(target["id"]))["labels"] == []

        # Credentials are resolved against the real hosted account and membership.
        # Both capture clients may apply quietly, while a shared member's note stays pending.
        async with await psycopg.AsyncConnection.connect(pg_admin_url) as connection:
            await connection.execute(
                "INSERT INTO public.spunto_membership VALUES(%s,%s,'editor')",
                (spaces[0], users[1]),
            )
        member = root.for_workspace(spaces[0], users[1], "editor")
        captures = []
        second_editor_credential = Principal(
            uuid.uuid4().hex,
            "device",
            "Synthetic editor's phone",
            "full",
            private_ok=True,
            user_id=users[1],
            workspace_role="editor",
        )
        for scope, kind, expected in [
            (bounds[0], "session", "accepted"),
            (bounds[0], "device", "accepted"),
            (member, "session", "pending"),
        ]:
            actor = Principal(
                uuid.uuid4().hex,
                kind,
                "Synthetic author",
                "full",
                private_ok=True,
                user_id=users[1] if scope is member else users[0],
                workspace_role="editor" if scope is member else "owner",
            )
            async with scope.write() as conn:
                await conn.execute(
                    "INSERT INTO credential(id,kind,name,scope,created_at) VALUES(?,?,?,?,?)",
                    (actor.id, kind, actor.name, actor.scope, now_ms()),
                )
            authored = await Notes(scope, actor).create("Synthetic note reserved for tag action")
            captures.append((authored, expected, actor))
        await host.set_settings("label-suggestions", {"change_mode": "automatic"})
        from spunto.core.suggestions import decide
        from spunto.plugins import label_suggestions

        ctx = Ctx(host, "label-suggestions")
        editor_notes = Notes(member, second_editor_credential)
        for authored, expected, actor in [*captures, (target, "pending", None)]:
            result = await label_suggestions.saved(
                ctx, authored["id"], authored["version"], force=True
            )
            assert result[0]["status"] == expected
            current = await domain.get(authored["id"])
            assert bool(current["labels"]) == (expected == "accepted")
            if expected == "accepted":
                assert current["suggestions"][0]["receipt"]["note_version"] == current["version"]
                assert (await editor_notes.get(authored["id"]))["suggestions"] == []
                with pytest.raises(Problem) as forbidden:
                    await decide(member, second_editor_credential, result[0]["id"], "undo")
                assert forbidden.value.code == "suggestion_decision_forbidden"
                undone = await decide(bounds[0], principal, result[0]["id"], "undo")
                assert undone["result"]["body"] == authored["body"]
            elif actor:
                accepted = await decide(member, actor, result[0]["id"], "accept")
                assert accepted["suggestion"]["receipt"]["undoable"]
                assert (await editor_notes.get(authored["id"]))["suggestions"][0]["receipt"][
                    "undoable"
                ]
                undone = await decide(member, second_editor_credential, result[0]["id"], "undo")
                assert undone["result"]["body"] == authored["body"]
    finally:
        await host.close()
        await gateway.close()


async def test_postgres_ask_transcript_follow_up_and_atomic_evidence_save(
    pg, settings, monkeypatch
):
    from ai_fake import FakeProvider

    from spunto.plugins import ask

    _, bounds, users, _, _ = pg
    domain = notes(bounds[0], users[0])
    target = await domain.create("# Rehearsal recording\n" + "routine context " * 1500)
    outside = await notes(bounds[1], users[1]).create("PRIVATE-OTHER-SPACE contralto rehearsal")
    principal = Principal(users[0], "session", "Synthetic owner", "full", private_ok=True)
    provider = FakeProvider()
    profile = Profile(
        name="fixture",
        base_url="http://provider.synthetic/v1",
        chat_model="fixture-chat",
        embed_model="fixture-embed",
        rate_per_min=100000,
    )
    configured = settings.model_copy(
        update={
            "ai_profiles": {"fixture": profile},
            "ai_chat_profile": "fixture",
            "ai_embed_profile": "fixture",
        }
    )
    gateway = Gateway(bounds[0], configured, transport=httpx.ASGITransport(provider.app))
    vectors = VectorIndex(bounds[0], gateway)
    host = Host(bounds[0], configured, notes_factory=PluginNotes, gateway=gateway, vectors=vectors)
    await host.discover()
    try:
        await host.enable("ask", permissions=host.manifests["ask"]["permissions"])
        async with bounds[0].write() as conn:
            await conn.execute(
                "UPDATE plugin SET state='enabled',switch='on' WHERE id='voice-memos'"
            )
            await conn.execute(
                "INSERT INTO note_text(plugin_id,note_id,text,updated_at) "
                "VALUES ('voice-memos',?,?,1)",
                (target["id"], "The contralto rehearsal starts at 18:45."),
            )
            await domain._index(conn, await domain._row(conn, target["id"]))
        await vectors.sync_routes({"ask": "fixture"})
        await vectors.backfill()
        provider.ask_answer = {
            "found": True,
            "answer": "The contralto rehearsal starts at 18:45. [1]",
            "citations": [target["id"]],
        }
        ctx = Ctx(host, "ask", principal=principal)
        allocated = await ask.ask(ctx, start=True)
        continuation = next(item["args"] for item in allocated["items"] if item.get("id") == "ask")
        first = await ask.ask(ctx, "When is the contralto rehearsal?", **continuation)
        content = provider.chat_bodies[0]["messages"][1]["content"]
        assert "18:45" in content and outside["id"] not in content
        assert "PRIVATE-OTHER-SPACE" not in content
        save = next(item["args"] for item in first["items"] if item.get("id") == "save-answer")
        assert (await ask.save_answer(ctx, **save))["type"] == "notes"
        continuation = next(item["args"] for item in first["items"] if item.get("id") == "ask")
        second = await ask.ask(ctx, "What time again?", **continuation)
        save = next(item["args"] for item in second["items"] if item.get("id") == "save-answer")
        create = PluginNotes.create

        async def edit_transcript_before_create(self, *args, **kwargs):
            async with bounds[0].write() as conn:
                await conn.execute(
                    "UPDATE note_text SET text='The rehearsal moved to 20:00.' WHERE note_id=?",
                    (target["id"],),
                )
            return await create(self, *args, **kwargs)

        monkeypatch.setattr(PluginNotes, "create", edit_transcript_before_create)
        with pytest.raises(Problem) as error:
            await ask.save_answer(ctx, **save)
        assert error.value.code == "version_conflict"
        assert len([note for note in (await domain.list())["notes"] if note["machine"]]) == 1
    finally:
        await host.close()
        await gateway.close()


async def test_workspace_isolation_connection_reuse_and_readonly(pg):
    root, bounds, users, spaces, runtime = pg
    first, second = [notes(bound, user) for bound, user in zip(bounds, users, strict=True)]
    a = await first.create("Workspace alpha secret #alpha")
    b = await second.create("Workspace beta secret #beta")
    for _ in range(3):
        assert [n["id"] for n in (await first.list())["notes"]] == [a["id"]]
        assert [n["id"] for n in (await second.list())["notes"]] == [b["id"]]
        assert not (await first.search("beta"))["hits"]
    with pytest.raises(Problem) as error:
        await first.get(b["id"])
    assert error.value.status == 404
    viewer = root.for_workspace(spaces[0], users[0], "viewer")
    with pytest.raises(PermissionError):
        await notes(viewer, users[0]).create("Forbidden")
    with pytest.raises(psycopg.errors.ReadOnlySqlTransaction):
        async with bounds[0].read() as connection:
            await connection.execute("DELETE FROM note")
    with pytest.raises(RuntimeError):
        async with root.read():
            pass
    with pytest.raises(ValueError):
        bounds[0].for_workspace(spaces[1], users[1], "owner")
    # The very same pooled physical connection has no workspace after rollback/commit.
    async with root._pool.connection() as connection:
        assert not (await (await connection.execute("SELECT id FROM spunto.note")).fetchall())
        context = await (
            await connection.execute("SELECT current_setting('spunto.workspace_id',true)")
        ).fetchone()
        assert context[0] in (None, "")
    # SQL without an application WHERE is still isolated by the runtime role's RLS.
    async with await psycopg.AsyncConnection.connect(runtime) as connection:
        await connection.execute(
            "SELECT set_config('spunto.workspace_id',%s,true),"
            "set_config('spunto.user_id',%s,true),set_config('spunto.role','viewer',true)",
            (spaces[0], users[0]),
        )
        assert await (await connection.execute("SELECT id FROM spunto.note")).fetchall() == [
            (a["id"],)
        ]
        assert (await connection.execute("DELETE FROM spunto.note")).rowcount == 0
        await connection.rollback()
        with pytest.raises(psycopg.errors.InsufficientPrivilege):
            await connection.execute("SELECT * FROM public.spunto_account")


async def test_events_are_transaction_scoped_and_rollback_does_not_dispatch(pg):
    _, bounds, _, _, _ = pg
    received = []

    async def sink(event, **kwargs):
        received.append((event, kwargs))

    bounds[0].event_sink = sink
    async with bounds[0].write():
        bounds[0].emit("note.saved", "synthetic", 1, private=False)
    await bounds[0].drain_events()
    assert [item[0] for item in received] == ["note.saved"]
    with pytest.raises(ValueError):
        async with bounds[0].write():
            bounds[0].emit("note.saved", "rollback", 2)
            raise ValueError("synthetic rollback")
    await bounds[0].drain_events()
    assert len(received) == 1


async def test_composite_keys_allow_same_plugin_keys_and_reject_cross_workspace_links(pg):
    _, bounds, users, _, _ = pg
    await asyncio.gather(
        *[
            notes(bound, user).create("A shared label #same")
            for bound, user in zip(bounds, users, strict=True)
        ]
    )
    for bound in bounds:
        async with bound.write() as connection:
            await connection.execute(
                "INSERT OR REPLACE INTO plugin_kv(plugin_id,key,value) "
                "VALUES('synthetic','key','1')"
            )
            await connection.execute(
                "INSERT OR REPLACE INTO plugin_kv(plugin_id,key,value) "
                "VALUES('synthetic','key','2')"
            )
        async with bound.read() as connection:
            assert (await connection.execute_fetchall("SELECT value FROM plugin_kv"))[0][0] == "2"
    other = (await notes(bounds[1], users[1]).list())["notes"][0]["id"]
    with pytest.raises(psycopg.errors.ForeignKeyViolation):
        async with bounds[0].write() as connection:
            await connection.execute(
                "INSERT INTO note_revision(note_id,version,body,change_kind,changed_by,"
                "changed_at) "
                "VALUES(?,1,'body','edit','synthetic',1)",
                (other,),
            )


def test_parameter_translation_preserves_literals():
    assert _qmarks("SELECT '?',?, 'What?'") == "SELECT '?',%s, 'What?'"
    sql, args, _ = _translate(
        "INSERT OR IGNORE INTO label(key,path,created_at) VALUES(?,?,?)", ["x", "X", 1]
    )
    assert sql.endswith("ON CONFLICT DO NOTHING RETURNING id")
    assert args == ["x", "X", 1]


def test_ranked_search_translation_preserves_query_parameters():
    sql, args, _ = _translate(
        "SELECT id FROM (SELECT n.id,n.updated_at,note_fts.rank AS score FROM note n"
        " JOIN note_fts ON note_fts.rowid=n.rowid WHERE note_fts MATCH ? AND n.trashed_at IS NULL"
        " AND note_fts.rank MATCH 'bm25(2.0,1.0,0.5)' ORDER BY note_fts.rank LIMIT 50) AS ranked"
        " ORDER BY score,updated_at DESC,id DESC",
        ["plan"],
    )
    assert "note_fts.rank" not in sql
    assert sql.count("%s") == len(args) == 3
    assert len(set(args)) == 1


async def test_pgvector_privacy_retrieval_model_switch_and_workspace_isolation(pg):
    from test_vectors import Embeddings

    from spunto.ai.vectors import VectorIndex

    _, bounds, users, _, _ = pg
    first, second = [notes(bound, user) for bound, user in zip(bounds, users, strict=True)]
    coffee = await first.create("Coffee in Rome")
    tea = await first.create("Tea in London")
    await first.create("Coffee private", private=True)
    other = await second.create("Coffee from another workspace")
    gateway = Embeddings()
    index = VectorIndex(bounds[0], gateway)
    await index.sync_routes({"semantic-search": "local"})
    await index.backfill()
    hits = await index.nearest(text="caffè", k=5)
    assert hits[0]["id"] == coffee["id"]
    assert {hit["id"] for hit in hits} == {coffee["id"], tea["id"]}
    assert other["id"] not in {hit["id"] for hit in hits}
    chunk_hits = await index.nearest(text="caffè", k=5, include_chunks=True)
    assert chunk_hits[0]["id"] == coffee["id"]
    assert chunk_hits[0]["chunks"] == [
        {
            "ordinal": 0,
            "text_hash": hashlib.sha256(b"Coffee in Rome").hexdigest(),
        }
    ]
    assert [hit["id"] for hit in await index.nearest(note_id=coffee["id"])] == [tea["id"]]
    old = (await index.status())["routes"][0]["active_key"]
    gateway.profile = gateway.profile.model_copy(update={"embed_model": "two"})
    await index.sync_routes({"semantic-search": "local"})
    await index.index_note(coffee["id"])
    assert (await index.status())["routes"][0]["active_key"] == old
    await index.index_note(tea["id"])
    assert (await index.status())["routes"][0]["active_key"] != old
    await first.flags(coffee["id"], {"private": True})
    assert [hit["id"] for hit in await index.nearest(text="caffè")] == [tea["id"]]
    async with bounds[0].read() as connection:
        assert not await connection.execute_fetchall(
            "SELECT chunk_id FROM chunk_vector WHERE model_key=?", (old,)
        )
    await index.reindex(drop=True)
    await index.backfill()
    assert [hit["id"] for hit in await index.nearest(text="tea")] == [tea["id"]]


async def test_pgvector_removed_active_model_replacement_preserves_other_workspace(pg):
    from test_vectors import Embeddings, removed_model_migration

    from spunto.ai.vectors import VectorIndex

    _, bounds, users, _, _ = pg
    other_notes = notes(bounds[1], users[1])
    other = await other_notes.create("Coffee in another workspace")
    other_index = VectorIndex(bounds[1], Embeddings())
    await other_index.sync_routes({"semantic-search": "local"})
    await other_index.backfill()
    other_status = await other_index.status()
    async with bounds[1].read() as connection:
        rows = await connection.execute_fetchall(
            "SELECT model_key,chunk_id,embedding FROM chunk_vector ORDER BY chunk_id"
        )
        other_vectors = [(row[0], row[1], row[2]) for row in rows]
    gateway = Embeddings()
    index = VectorIndex(bounds[0], gateway)
    old, _ = await removed_model_migration(notes(bounds[0], users[0]), bounds[0], index, gateway)
    assert other_status["routes"][0]["active_key"] == old
    assert await other_index.status() == other_status
    assert [row["id"] for row in await other_index.nearest(text="caffè")] == [other["id"]]
    async with bounds[1].read() as connection:
        rows = await connection.execute_fetchall(
            "SELECT model_key,chunk_id,embedding FROM chunk_vector ORDER BY chunk_id"
        )
        assert [(row[0], row[1], row[2]) for row in rows] == other_vectors
    async with bounds[0].read() as connection:
        assert not await connection.execute_fetchall(
            "SELECT chunk_id FROM chunk_vector WHERE model_key=?", (old,)
        )


async def test_host_storage_and_job_upsert_use_existing_domain_apis(pg, settings):
    from spunto.host.runtime import Host

    _, bounds, _, _, _ = pg
    host = Host(bounds[0], settings)
    first = await host._queue("synthetic", "job:work", {"value": 1}, priority=5)
    again = await host._queue("synthetic", "job:work", {"value": 2}, priority=0)
    assert type(first) is int and again == first
    async with bounds[0].read() as connection:
        rows = await connection.execute_fetchall(
            "SELECT priority,args FROM job WHERE id=?", (first,)
        )
        assert rows[0]["priority"] == 0 and '"value": 2' in rows[0]["args"]


async def test_host_catalog_lifecycle_and_core_lease_claims(pg, settings):
    from spunto.host.runtime import Host

    _, bounds, _, _, _ = pg
    hosts = [Host(bound, settings) for bound in bounds]
    try:
        for host in hosts:
            await host.discover()
            assert host.catalog()
            await host.enqueue_core("reindex")
            claimed = await host._claim()
            assert claimed["plugin_id"] == "core" and claimed["run_receipt"]
            async with host.store.write() as connection:
                await host._delete_job(connection, claimed)
            assert not await host._claim()
    finally:
        for host in hosts:
            await host.close()


async def test_slow_job_keeps_its_lease_and_a_stopped_worker_loses_it(pg, settings):
    from spunto.host import job_queue
    from spunto.host.runtime import Host
    from spunto.host.testing import FakeClock

    _, bounds, _, _, _ = pg
    clock, started, release, runs = FakeClock(), asyncio.Event(), asyncio.Event(), []
    host = Host(bounds[0], settings, clock=clock, catalog=[])

    async def slow():
        runs.append(True)
        started.set()
        await release.wait()

    async def lease():
        async with host.store.read() as conn:
            rows = await conn.execute_fetchall("SELECT lease_until FROM job WHERE kind='slow'")
        return rows[0][0] if rows else None

    host.register_core("slow", slow)
    await host.enqueue_core("slow")
    await host.start()
    try:
        async with asyncio.timeout(10):
            await started.wait()
            for _ in range(6):
                clock.advance(job_queue.RENEW_SECONDS * 1000)
                host._wake.set()
                while await lease() != clock() + job_queue.LEASE_SECONDS * 1000:  # noqa: ASYNC110
                    await asyncio.sleep(0.01)
            # Another process looks for abandoned work after twelve minutes.
            assert not await job_queue.claim(host.store, ["core"], clock(), 1)
            release.set()
            while await lease() is not None:  # noqa: ASYNC110
                await asyncio.sleep(0.01)
        assert len(runs) == 1
        release.clear()
        started.clear()
        await host.enqueue_core("slow")
        async with asyncio.timeout(10):
            await started.wait()
        host._closed = True
        host._wake.set()
        await host._worker
        clock.advance(job_queue.LEASE_SECONDS * 1000)
        assert len(await job_queue.claim(host.store, ["core"], clock(), 1)) == 1
    finally:
        await host.close()


async def test_host_counter_json_archive_and_ai_stat_upserts(pg):
    _, bounds, _, _, _ = pg
    async with bounds[0].write() as connection:
        for _ in range(2):
            await connection.execute(
                "INSERT INTO plugin_kv(plugin_id,key,value) VALUES('synthetic','host:counter','1') "
                "ON CONFLICT(plugin_id,key) DO UPDATE SET "
                "value=CAST(CAST(value AS INTEGER)+CAST(excluded.value AS INTEGER) AS TEXT)"
            )
            await connection.execute(
                "INSERT INTO ai_stat(day,plugin_id,capability,outcome,n,input_tokens,"
                "output_tokens) VALUES('2026-10-18','synthetic','chat','ok',1,7,2) "
                "ON CONFLICT(day,plugin_id,capability,outcome) DO UPDATE SET "
                "n=ai_stat.n+1,input_tokens=ai_stat.input_tokens+excluded.input_tokens,"
                "output_tokens=ai_stat.output_tokens+excluded.output_tokens"
            )
        await connection.execute(
            "INSERT INTO job(plugin_id,kind,args,priority,status,run_after,created_at,updated_at) "
            "VALUES('synthetic','job:archive',?,0,'queued',0,0,0)",
            ('{"archive_id":"synthetic"}',),
        )
    async with bounds[0].read() as connection:
        assert (await connection.execute_fetchall("SELECT value FROM plugin_kv"))[0][0] == "2"
        stat = await connection.execute_fetchall("SELECT n,input_tokens,output_tokens FROM ai_stat")
        assert tuple(stat[0]) == (2, 14, 4)
        assert (
            await connection.execute_fetchall(
                "SELECT kind FROM job WHERE json_extract(args,'$.archive_id')=?", ("synthetic",)
            )
        )[0][0] == "job:archive"


async def test_cancelled_writer_rolls_back_and_pool_context_does_not_leak(pg):
    root, bounds, _, _, _ = pg
    started = asyncio.Event()

    async def cancelled():
        async with bounds[0].write() as connection:
            await connection.execute(
                "INSERT INTO setting(key,value) VALUES('cancelled','synthetic')"
            )
            bounds[0].emit("note.saved", "cancelled", 1)
            started.set()
            await asyncio.Event().wait()

    task = asyncio.create_task(cancelled())
    await started.wait()
    task.cancel()
    with pytest.raises(asyncio.CancelledError):
        await task
    async with bounds[0].read() as connection:
        assert not await connection.execute_fetchall(
            "SELECT value FROM setting WHERE key='cancelled'"
        )
    async with root._pool.connection() as connection:
        assert (await (await connection.execute("SELECT count(*) FROM spunto.setting")).fetchone())[
            0
        ] == 0


async def test_runtime_rejects_admin_role_and_direct_cross_workspace_writes(pg):
    from spunto.errors import OperatorError

    _, bounds, users, spaces, runtime = pg
    with pytest.raises(OperatorError, match="restricted PostgreSQL runtime role"):
        await PostgresStore.open(os.environ["SPUNTO_TEST_POSTGRES_ADMIN_URL"])
    await notes(bounds[0], users[0]).create("Scoped note")
    async with await psycopg.AsyncConnection.connect(runtime) as connection:
        await connection.execute(
            "SELECT set_config('spunto.workspace_id',%s,true),"
            "set_config('spunto.user_id',%s,true),set_config('spunto.role','owner',true)",
            (spaces[0], users[0]),
        )
        with pytest.raises(psycopg.errors.InsufficientPrivilege):
            await connection.execute(
                "INSERT INTO spunto.setting(workspace_id,key,value) VALUES(%s,%s,%s)",
                (spaces[1], "cross", "forbidden"),
            )


async def test_postgres_batch_serialization_keeps_scoped_plugin_metadata(pg):
    from note_serialization import assert_batch_serialization

    _, bounds, users, _, _ = pg
    await notes(bounds[1], users[1]).create("Synthetic batch other workspace #Hidden")
    await assert_batch_serialization(notes(bounds[0], users[0]))


@pytest.mark.parametrize("transactional", [False, True])
async def test_postgres_missing_coalesced_ancestor_preserves_reverted_text(pg, transactional):
    _, bounds, users, _, _ = pg
    domain = notes(bounds[0], users[0])
    note = await domain.create("A")
    await domain.edit(note["id"], "B", 1)
    await domain.edit(note["id"], "C", 2)
    assert [revision["version"] for revision in await domain.revisions(note["id"])] == [3, 1]
    if transactional:
        async with bounds[0].write() as conn:
            result = await domain.edit_in_transaction(conn, note["id"], "A", 2)
    else:
        result = await domain.edit(note["id"], "A", 2)
    assert result["conflict"] is True and result["version"] == 3
    assert (await domain.get(note["id"]))["body"] == "C"
    copy = await domain.get(result["conflict_id"])
    assert copy["body"] == "A" and copy["conflict_of"] == note["id"]


async def test_decision_manager_paginates_prioritizes_due_and_stays_in_its_workspace(pg, settings):
    _, bounds, users, _, _ = pg
    hosts = [Host(store, settings, notes_factory=PluginNotes) for store in bounds]
    authorities = [
        Principal(user, "session", "Synthetic owner", "full", private_ok=True) for user in users
    ]
    journal = "decision-journal"

    async def record(index, body, due=""):
        response = await hosts[index].invoke_command(
            journal,
            "record-decision",
            {"decision": body, "review_on": due},
            principal=authorities[index],
        )
        return response["ids"][0]

    try:
        for host in hosts:
            await host.discover()
            await host.enable(journal, host.manifests[journal]["permissions"])
        due = await record(0, "Check synthetic postage", "2000-01-01")
        foreign = await record(1, "Check synthetic postage", "1999-01-01")
        for index in range(11):
            await record(0, f"Newer choice {index}")
        first = await hosts[0].invoke_command(
            journal, "journal", {"manager": True}, principal=authorities[0]
        )
        assert first["items"][0]["items"][0]["id"] == due and foreign not in json.dumps(first)
        next_page = await hosts[0].invoke_command(
            journal, "journal", first["items"][1]["args"], principal=authorities[0]
        )
        assert len(next_page["items"][0]["items"]) == 2
        search = await hosts[0].invoke_command(
            journal,
            "journal",
            {"manager": True, "query": "postage", "due": True},
            principal=authorities[0],
        )
        assert [ref["id"] for ref in search["items"][0]["items"]] == [due]
    finally:
        for host in hosts:
            await host.close()


async def test_postgres_named_insert_and_event_contract(pg):
    from store_contract import assert_event_behavior, assert_insert_behavior

    _, bounds, users, _, _ = pg
    await assert_insert_behavior(
        bounds[0], Principal(users[0], "session", "Synthetic", "full", private_ok=True)
    )
    await assert_event_behavior(bounds[0])


async def test_postgres_flags_keep_the_index(pg, monkeypatch):
    from store_contract import assert_flags_keep_the_index

    _, bounds, users, _, _ = pg
    principal = Principal(users[0], "session", "Synthetic", "full", private_ok=True)
    await assert_flags_keep_the_index(bounds[0], principal, monkeypatch)


async def test_transaction_setup_is_one_statement_with_the_same_guarantees(pg, monkeypatch):
    _, bounds, users, spaces, runtime = pg
    original, sent = psycopg.AsyncConnection.execute, []

    async def recorded(self, query, *args, **kwargs):
        sent.append(query)
        return await original(self, query, *args, **kwargs)

    monkeypatch.setattr(psycopg.AsyncConnection, "execute", recorded)
    state = (
        "SELECT current_setting('search_path'),current_setting('spunto.workspace_id'),"
        "current_setting('spunto.user_id'),current_setting('spunto.role'),"
        "current_setting('transaction_isolation'),current_setting('transaction_read_only')"
    )
    async with bounds[0].read() as conn:
        assert len(sent) == 2 and sent[0].startswith("SET TRANSACTION")
        row = (await conn.execute_fetchall(state))[0]
        assert row[0].replace(" ", "") == "pg_catalog,spunto"
        assert tuple(row)[1:] == (spaces[0], users[0], "owner", "repeatable read", "on")
    sent.clear()
    async with bounds[0].write() as conn:
        assert len(sent) == 1
        row = (await conn.execute_fetchall(state))[0]
        assert tuple(row)[1:] == (spaces[0], users[0], "owner", "read committed", "off")
        # Another replica waits for this space's writer, and only for this space's.
        async with await psycopg.AsyncConnection.connect(runtime) as other:
            lock = "SELECT pg_try_advisory_xact_lock(hashtextextended(%s,0))"
            free = [(await (await other.execute(lock, (s,))).fetchone())[0] for s in spaces]
        assert free == [False, True]


async def test_waiting_writer_sees_what_the_previous_writer_committed(pg):
    _, _, users, spaces, runtime = pg
    stores = [await PostgresStore.open(runtime, max_size=1) for _ in range(2)]
    try:
        first, second = (s.for_workspace(spaces[0], users[0], "owner") for s in stores)

        async def add(store):
            async with store.write() as conn:
                rows = await conn.execute_fetchall("SELECT value FROM setting WHERE key='counter'")
                await asyncio.sleep(0.05)
                await conn.execute(
                    "INSERT OR REPLACE INTO setting(key,value) VALUES('counter',?)",
                    (str(int(rows[0][0]) + 1 if rows else 1),),
                )

        await asyncio.gather(*(add(store) for store in (first, second) * 4))
        async with first.read() as conn:
            rows = await conn.execute_fetchall("SELECT value FROM setting WHERE key='counter'")
        assert rows[0][0] == "8"
    finally:
        for store in stores:
            await store.close()


async def test_scoped_pgvector_search_ranks_inside_labels_and_collection(pg):
    from test_vectors import Embeddings

    _, bounds, users, _, _ = pg
    first, second = [notes(bound, user) for bound, user in zip(bounds, users, strict=True)]
    for _ in range(55):
        await first.create("Coffee repeated distractor #other")
    target = await first.create("Tea and the requested plan #focus/child")
    await second.create("Coffee in another workspace #focus")
    index = VectorIndex(bounds[0], Embeddings())
    await index.sync_routes({"ask": "local"})
    await index.backfill()
    assert [row["id"] for row in await index.nearest(text="coffee", labels=["focus"])] == [
        target["id"]
    ]
    assert [row["id"] for row in await index.nearest(text="coffee", note_ids=[target["id"]])] == [
        target["id"]
    ]
    assert (await first.search("plan", mode="keyword", note_ids=[target["id"]]))["hits"][0][
        "id"
    ] == target["id"]
