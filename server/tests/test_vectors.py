"""Real sqlite-vec fixtures exercise atomic privacy and coherent model replacement."""

import asyncio
import json
import math
from contextlib import asynccontextmanager

import pytest

from spunto.ai.errors import AIError
from spunto.ai.profiles import Profile
from spunto.ai.vectors import VectorIndex, VectorUnavailable, chunks, table_name, vector_blob
from spunto.auth.tokens import Principal
from spunto.core.notes import Notes
from spunto.store.db import Store, connect
from spunto.store.migrations import migrate


class Embeddings:
    def __init__(self):
        self.profile = Profile(
            name="local", base_url="http://localhost:11434/v1", embed_model="one"
        )
        self.calls = []
        self.invalid = False
        self.pause = None

    def embedding_profile(self, profile=None):
        return profile if isinstance(profile, Profile) else self.profile

    async def dimension(self, profile=None):
        return 3 if profile.embed_model == "one" else 4

    async def embed(self, texts, *, profile, kind, notes=None, **kwargs):
        self.calls.append((profile.embed_model, kind, texts, notes))
        if self.pause:
            self.pause[0].set()
            await self.pause[1].wait()
        if self.invalid:
            return [[math.nan, 1, 2] for _ in texts]
        vectors = []
        for text in texts:
            lowered = text.lower()
            category = 0 if any(word in lowered for word in ("coffee", "caffè")) else 1
            value = [0.1, 0.1, 0.1]
            value[category] = 1
            if profile.embed_model != "one":
                value.append(0.2)
            vectors.append(value)
        return vectors


@asynccontextmanager
async def indexed(tmp_path):
    path = tmp_path / "spunto.db"
    migrate(path, tmp_path / "snapshots")
    store = await Store.open(path)
    assert store.vector_available
    gateway = Embeddings()
    index = VectorIndex(store, gateway)
    notes = Notes(store, Principal("test-owner", "session", "Owner", "full", private_ok=True))
    try:
        yield notes, store, index, gateway, path
    finally:
        await store.close()


@pytest.mark.anyio
async def test_retrieval_privacy_trash_purge_and_adoption(tmp_path):
    async with indexed(tmp_path) as (notes, store, index, gateway, path):
        coffee = await notes.create("# Coffee\n\nA caffè in Rome #travel")
        tea = await notes.create("Tea in London")
        private = await notes.create("coffee secret", private=True)
        machine = await notes.create("coffee generated")
        async with store.write() as conn:
            await conn.execute("UPDATE note SET machine=1 WHERE id=?", (machine["id"],))
        await index.sync_routes({"related": "local"})
        await index.backfill()
        result = await index.nearest(text="caffè", k=5)
        assert result[0]["id"] == coffee["id"]
        assert {row["id"] for row in result} == {coffee["id"], tea["id"]}
        assert all(
            call[3][0]["id"] != private["id"] for call in gateway.calls if call[1] == "document"
        )
        await notes.flags(coffee["id"], {"private": True})
        async with store.read() as conn:
            assert not await conn.execute_fetchall(
                "SELECT * FROM chunk WHERE note_id=?", (coffee["id"],)
            )
        await notes.flags(tea["id"], {"trashed": True})
        await notes.delete(tea["id"])
        assert not await index.nearest(text="tea")
        await notes.edit(machine["id"], "Coffee adopted", base_version=1)
        await index.index_note(machine["id"])
        assert not await index.nearest(note_id=machine["id"])
        async with store.read() as conn:
            assert await conn.execute_fetchall(
                "SELECT id FROM chunk WHERE note_id=?", (machine["id"],)
            )
        # Startup/CLI connections have the extension too, with loading disabled again.
        conn = connect(path)
        assert conn.execute("SELECT vec_version()").fetchone()[0] == "v0.1.9"
        conn.close()


@pytest.mark.anyio
async def test_model_switch_searches_old_then_atomically_activates(tmp_path):
    async with indexed(tmp_path) as (notes, store, index, gateway, _):
        first = await notes.create("Coffee")
        second = await notes.create("Tea")
        await index.sync_routes({"semantic-search": "local"})
        await index.backfill()
        old = (await index.status())["routes"][0]["active_key"]
        gateway.profile = gateway.profile.model_copy(update={"embed_model": "two"})
        await index.sync_routes({"semantic-search": "local"})
        pending = (await index.status())["routes"][0]
        assert pending["active_key"] == old != pending["target_key"]
        assert (await index.nearest(text="caffè"))[0]["id"] == first["id"]
        assert gateway.calls[-1][:2] == ("one", "query")
        await index.index_note(first["id"])
        assert (await index.status())["routes"][0]["active_key"] == old
        await index.index_note(second["id"])
        active = (await index.status())["routes"][0]
        assert active["active_key"] == active["target_key"] != old
        assert (await index.nearest(text="caffè"))[0]["id"] == first["id"]
        assert gateway.calls[-1][:2] == ("two", "query")
        async with store.read() as conn:
            assert not await conn.execute_fetchall(
                "SELECT name FROM sqlite_master WHERE name=?", (table_name(old),)
            )


async def removed_model_migration(notes, store, index, gateway):
    """Exercise the same replacement contract on sqlite-vec and shared pgvector."""
    first = await notes.create("Coffee in Rome")
    second = await notes.create("Tea in London")
    await index.sync_routes({"semantic-search": "local"})
    await index.backfill()
    old = await index.active_key()
    assert (await index.nearest(text="caffè"))[0]["id"] == first["id"]
    async with store.read() as conn:
        old_vectors = [
            row[0]
            for row in await conn.execute_fetchall(
                f"SELECT v.embedding FROM {table_name(old)} v ORDER BY v.rowid"  # noqa: S608
            )
        ]
    gateway.profile = gateway.profile.model_copy(
        update={
            "embed_model": "two",
            "embed_query_prefix": "new query: ",
            "embed_document_prefix": "new document: ",
        }
    )
    await index.sync_routes({"semantic-search": "local"})
    pending = (await index.status())["routes"][0]
    target = pending["target_key"]
    assert pending["active_key"] == old != target
    async with store.read() as conn:
        descriptor = json.loads(
            (
                await conn.execute_fetchall(
                    "SELECT descriptor FROM embedding_model WHERE model_key=?", (target,)
                )
            )[0][0]
        )
    assert descriptor["dimension"] == 4  # Synthetic model two; model one has three dimensions.
    assert descriptor["embed_query_prefix"] == "new query: "
    assert descriptor["embed_document_prefix"] == "new document: "
    # The historical descriptor remains usable while its provider still has that model.
    assert (await index.nearest(text="coffee"))[0]["id"] == first["id"]
    assert gateway.calls[-1][:2] == ("one", "query")
    original_embed = gateway.embed
    calls = []

    async def removed_old(texts, **kwargs):
        model = kwargs["profile"]
        calls.append((model.embed_model, kwargs["kind"], model.embed_document_prefix))
        if model.embed_model == "one":
            raise AIError("provider", "ai_provider_http_error", status=404)
        return await original_embed(texts, **kwargs)

    gateway.embed = removed_old
    first = await notes.edit(first["id"], "Coffee edited once", base_version=first["version"])
    third = await notes.create("Caffè in Florence")
    await index.index_note(first["id"])
    assert (await index.status())["routes"][0]["active_key"] == old
    async with store.read() as conn:
        assert [
            row[0]
            for row in await conn.execute_fetchall(
                f"SELECT v.embedding FROM {table_name(old)} v ORDER BY v.rowid"  # noqa: S608
            )
        ] == old_vectors
    # Cached queries keep using the coherent historical index, not new-dimension vectors.
    assert (await index.nearest(text="caffè"))[0]["id"] == first["id"]
    first = await notes.edit(first["id"], "Coffee edited twice", base_version=first["version"])
    await index.index_note(second["id"])
    await index.index_note(third["id"])
    assert (await index.status())["routes"][0]["active_key"] == old
    # A fresh note and intervening edit must both be indexed before activation.
    await index.index_note(first["id"])
    active = (await index.status())["routes"][0]
    assert active["active_key"] == active["target_key"] == target
    assert {row["id"] for row in await index.nearest(text="caffè")} == {
        first["id"],
        second["id"],
        third["id"],
    }
    assert gateway.calls[-1][:2] == ("two", "query")
    assert all(prefix == "new document: " for model, _, prefix in calls if model == "two")
    assert any(model == "one" for model, _, _ in calls)
    async with store.read() as conn:
        assert not await conn.execute_fetchall(
            "SELECT model_key FROM embedding_model WHERE model_key=?", (old,)
        )
        assert not await conn.execute_fetchall("SELECT id FROM chunk WHERE model_key=?", (old,))
    return old, target


@pytest.mark.anyio
async def test_removed_active_model_does_not_block_coherent_replacement(tmp_path):
    async with indexed(tmp_path) as (notes, store, index, gateway, _):
        old, _ = await removed_model_migration(notes, store, index, gateway)
        async with store.read() as conn:
            assert not await conn.execute_fetchall(
                "SELECT name FROM sqlite_master WHERE name=?", (table_name(old),)
            )


@pytest.mark.anyio
async def test_unavailable_target_does_not_update_either_index(tmp_path):
    async with indexed(tmp_path) as (notes, store, index, gateway, _):
        note = await notes.create("Coffee")
        await index.sync_routes({"related": "local"})
        await index.backfill()
        old = await index.active_key()
        gateway.profile = gateway.profile.model_copy(update={"embed_model": "two"})
        await index.sync_routes({"related": "local"})
        target = (await index.status())["routes"][0]["target_key"]
        await notes.edit(note["id"], "Coffee edited", base_version=note["version"])

        async def unavailable_target(*args, **kwargs):
            assert kwargs["profile"].embed_model == "two"
            raise AIError("provider", "ai_provider_http_error", status=404)

        gateway.embed = unavailable_target
        with pytest.raises(AIError):
            await index.index_note(note["id"])
        assert await index.active_key() == old
        async with store.read() as conn:
            assert not await conn.execute_fetchall(
                "SELECT note_id FROM embedding_note WHERE model_key=?", (target,)
            )
            old_note = await conn.execute_fetchall(
                "SELECT body_hash FROM embedding_note WHERE model_key=?", (old,)
            )
            assert old_note[0][0] == note["body_hash"]


@pytest.mark.anyio
@pytest.mark.parametrize("change", ["private", "generation"])
async def test_replacement_keeps_privacy_and_generation_fences(tmp_path, change):
    async with indexed(tmp_path) as (notes, store, index, gateway, _):
        note = await notes.create("Coffee")
        await index.sync_routes({"related": "local"})
        await index.backfill()
        gateway.profile = gateway.profile.model_copy(update={"embed_model": "two"})
        await index.sync_routes({"related": "local"})
        target = (await index.status())["routes"][0]["target_key"]
        await notes.edit(note["id"], "Coffee edited", base_version=note["version"])
        started, resume = asyncio.Event(), asyncio.Event()
        original_embed = gateway.embed

        async def blocked_target(texts, **kwargs):
            if kwargs["profile"].embed_model == "one":
                raise AIError("provider", "ai_provider_http_error", status=404)
            started.set()
            await resume.wait()
            return await original_embed(texts, **kwargs)

        gateway.embed = blocked_target
        pending = asyncio.create_task(index.index_note(note["id"]))
        await started.wait()
        if change == "private":
            await notes.flags(note["id"], {"private": True})
        else:
            index.set_routes(index.routes, force=True)
        resume.set()
        if change == "generation":
            with pytest.raises(VectorUnavailable):
                await pending
        else:
            await pending
        async with store.read() as conn:
            assert not await conn.execute_fetchall(
                "SELECT note_id FROM embedding_note WHERE model_key=?", (target,)
            )
            if change == "private":
                assert not await conn.execute_fetchall("SELECT id FROM chunk")


@pytest.mark.anyio
async def test_hot_selection_fences_activation_waiting_for_the_writer(tmp_path):
    async with indexed(tmp_path) as (notes, store, index, gateway, _):
        first = await notes.create("Coffee")
        second = await notes.create("Tea")
        await index.sync_routes({"related": "local"})
        await index.backfill()
        old = await index.active_key()
        gateway.profile = gateway.profile.model_copy(update={"embed_model": "two"})
        await index.sync_routes({"related": "local"})
        await index.index_note(first["id"])
        entered, resume = asyncio.Event(), asyncio.Event()
        original_activate, original_write = index._activate, store.write
        activating_task = None

        async def mark_activation(**kwargs):
            nonlocal activating_task
            activating_task = asyncio.current_task()
            try:
                await original_activate(**kwargs)
            finally:
                activating_task = None

        @asynccontextmanager
        async def delayed_writer():
            if asyncio.current_task() is activating_task:
                entered.set()
                await resume.wait()
            async with original_write() as connection:
                yield connection

        index._activate, store.write = mark_activation, delayed_writer
        pending = asyncio.create_task(index.index_note(second["id"]))
        await entered.wait()
        index.set_routes(index.routes, force=True)
        resume.set()
        with pytest.raises(VectorUnavailable):
            await pending
        assert await index.active_key() == old
        # Complete target rows remain reusable by a current-generation refresh.
        await index._activate()
        assert await index.active_key() != old


@pytest.mark.anyio
async def test_invalid_batch_and_disable_write_nothing(tmp_path):
    async with indexed(tmp_path) as (notes, store, index, gateway, _):
        note = await notes.create("Coffee")
        await index.sync_routes({"related": "local"})
        gateway.invalid = True
        with pytest.raises(ValueError, match="embedding_invalid"):
            await index.index_note(note["id"])
        async with store.read() as conn:
            assert not await conn.execute_fetchall("SELECT * FROM chunk")
        gateway.invalid = False
        started, resume = asyncio.Event(), asyncio.Event()
        gateway.pause = started, resume
        task = asyncio.create_task(index.index_note(note["id"]))
        await started.wait()
        await index.sync_routes({})
        resume.set()
        with pytest.raises(VectorUnavailable):
            await task
        async with store.read() as conn:
            assert not await conn.execute_fetchall("SELECT * FROM chunk")


@pytest.mark.anyio
async def test_privacy_changed_while_embedding_cannot_repopulate(tmp_path):
    async with indexed(tmp_path) as (notes, store, index, gateway, _):
        note = await notes.create("Coffee")
        await index.sync_routes({"related": "local"})
        started, resume = asyncio.Event(), asyncio.Event()
        gateway.pause = started, resume
        task = asyncio.create_task(index.index_note(note["id"]))
        await started.wait()
        await notes.flags(note["id"], {"private": True})
        resume.set()
        await task
        async with store.read() as conn:
            assert not await conn.execute_fetchall("SELECT * FROM chunk")


def test_chunk_plain_text_overlap_and_validation():
    assert chunks("# Hello\n\n**Coffee** [book](https://example.org) #travel") == [
        "Hello\n\nCoffee book travel"
    ]
    paragraphs = [f"Paragraph {i}: " + "x" * 400 for i in range(6)]
    split = chunks("\n\n".join(paragraphs))
    assert len(split) > 1
    assert split[0].split("\n\n")[-1] == split[1].split("\n\n")[0]
    with pytest.raises(ValueError):
        vector_blob([0, 0], 2)
    with pytest.raises(ValueError):
        table_name("malicious;DROP TABLE note")


@pytest.mark.anyio
async def test_all_batches_validate_before_any_chunk_is_written(tmp_path):
    async with indexed(tmp_path) as (notes, store, index, gateway, _):
        note = await notes.create("\n\n".join(f"P{i} " + "x" * 600 for i in range(70)))
        await index.sync_routes({"related": "local"})
        original = gateway.embed
        calls = 0

        async def embed(texts, **kwargs):
            nonlocal calls
            calls += 1
            assert len(texts) <= 32
            if calls == 3:
                return [[1, 2] for _ in texts]
            return await original(texts, **kwargs)

        gateway.embed = embed
        with pytest.raises(ValueError, match="embedding_dimension_mismatch"):
            await index.index_note(note["id"])
        assert calls == 3
        async with store.read() as conn:
            assert not await conn.execute_fetchall("SELECT * FROM chunk")
            assert not await conn.execute_fetchall("SELECT * FROM embedding_note")


@pytest.mark.anyio
async def test_multi_route_dimensions_and_external_filter(tmp_path):
    async with indexed(tmp_path) as (notes, store, index, gateway, _):
        own = await notes.create("Coffee owner")
        external = await notes.create("Coffee sender")
        async with store.write() as conn:
            await conn.execute("UPDATE note SET origin='external' WHERE id=?", (external["id"],))
        alternate = gateway.profile.model_copy(update={"name": "alternate", "embed_model": "two"})
        original = gateway.embedding_profile
        gateway.embedding_profile = lambda profile=None: (
            alternate if profile == "alternate" else original(profile)
        )
        await index.sync_routes({"related": "local", "semantic-search": "alternate"})
        await index.backfill()
        assert len((await index.status())["routes"]) == 2
        for name in ("local", "alternate"):
            hits = await index.nearest(text="caffè", profile=name, external_ok=False)
            assert [row["id"] for row in hits] == [own["id"]]
        assert [call[0] for call in gateway.calls if call[1] == "query"] == ["one", "two"]


@pytest.mark.anyio
async def test_restart_pending_switch_and_on_demand_final_note(tmp_path):
    async with indexed(tmp_path) as (notes, store, index, gateway, _):
        first = await notes.create("Coffee")
        second = await notes.create("Tea")
        await index.sync_routes({"related": "local"})
        await index.backfill()
        old = (await index.status())["routes"][0]["active_key"]
        gateway.profile = gateway.profile.model_copy(update={"embed_model": "two"})
        await index.sync_routes({"related": "local"})
        await index.index_note(first["id"])
        # An intervening edit must prevent completing the switch with stale target rows.
        await notes.edit(first["id"], "Coffee edited", base_version=1)
        await index.index_note(second["id"])
        assert (await index.status())["routes"][0]["active_key"] == old
        restarted = VectorIndex(store, gateway)
        await restarted.sync_routes({"related": "local"})
        assert (await restarted.nearest(text="caffè"))[0]["id"] == first["id"]
        assert gateway.calls[-1][:2] == ("one", "query")
        hits = await restarted.nearest(note_id=first["id"])
        assert hits[0]["id"] == second["id"]
        assert (await restarted.status())["routes"][0]["active_key"] != old


@pytest.mark.anyio
async def test_drop_disabled_removes_vectors_and_descriptors(tmp_path):
    async with indexed(tmp_path) as (notes, store, index, gateway, _):
        await notes.create("Coffee")
        await index.sync_routes({"related": "local"})
        await index.backfill()
        await index.sync_routes({})
        calls = len(gateway.calls)
        with pytest.raises(VectorUnavailable):
            await index.nearest(text="coffee")
        await index.reindex(drop=True)
        assert len(gateway.calls) == calls
        async with store.read() as conn:
            for table in ("chunk", "embedding_note", "embedding_route", "embedding_model"):
                assert not await conn.execute_fetchall(f"SELECT * FROM {table}")  # noqa: S608
            assert not await conn.execute_fetchall(
                "SELECT name FROM sqlite_master WHERE name GLOB 'chunk_vec_*'"
            )


@pytest.mark.anyio
async def test_seed_conflict_family_and_eligibility_filtered_in_core(tmp_path):
    async with indexed(tmp_path) as (notes, store, index, gateway, _):
        seed = await notes.create("Coffee seed")
        sibling = await notes.create("Coffee sibling")
        other = await notes.create("Coffee other")
        async with store.write() as conn:
            await conn.execute(
                "UPDATE note SET conflict_of=? WHERE id=?", (seed["id"], sibling["id"])
            )
        await index.sync_routes({"related": "local"})
        await index.backfill()
        for note_id in (seed["id"], sibling["id"]):
            assert [row["id"] for row in await index.nearest(note_id=note_id, k=5)] == [other["id"]]
        await notes.flags(seed["id"], {"private": True})
        with pytest.raises(VectorUnavailable):
            await index.nearest(note_id=seed["id"])


@pytest.mark.anyio
async def test_query_lease_retains_old_table_until_knn_finishes_during_activation(tmp_path):
    async with indexed(tmp_path) as (notes, store, index, gateway, _):
        first = await notes.create("Coffee")
        await notes.create("Tea")
        await index.sync_routes({"semantic-search": "local"})
        await index.backfill()
        old = await index.active_key()
        gateway.profile = gateway.profile.model_copy(update={"embed_model": "two"})
        await index.sync_routes({"semantic-search": "local"})
        target = (await index.status())["routes"][0]["target_key"]
        captured, release = asyncio.Event(), asyncio.Event()
        original_routes = index._routes
        count = 0

        async def pause_after_current_route(profile=None):
            nonlocal count
            value = await original_routes(profile)
            count += 1
            # Text nearest reads route once, then again immediately before KNN.
            if count == 2:
                captured.set()
                await release.wait()
            return value

        index._routes = pause_after_current_route
        query = asyncio.create_task(index.nearest(text="caffè"))
        await captured.wait()
        await index.backfill()
        assert await index.active_key() == target
        async with store.read() as conn:
            assert await conn.execute_fetchall(
                "SELECT name FROM sqlite_master WHERE name=?", (table_name(old),)
            )
        release.set()
        assert (await query)[0]["id"] == first["id"]
        assert not index._users
        async with store.read() as conn:
            assert not await conn.execute_fetchall(
                "SELECT name FROM sqlite_master WHERE name=?", (table_name(old),)
            )
        assert (
            gateway.calls[-1][0] == "two"
        )  # Backfill used the new dimension; paused query retained old bytes.


@pytest.mark.anyio
async def test_parallel_index_plans_pin_model_fk_until_all_old_writes_finish(tmp_path):
    async with indexed(tmp_path) as (notes, store, index, gateway, _):
        first = await notes.create("Coffee")
        await notes.create("Tea")
        await index.sync_routes({"semantic-search": "local"})
        await index.backfill()
        old = await index.active_key()
        gateway.profile = gateway.profile.model_copy(update={"embed_model": "two"})
        await index.sync_routes({"semantic-search": "local"})
        # Both indexing tasks must embed old+new plans. Pause only the first old request.
        await notes.edit(first["id"], "Coffee edited", base_version=first["version"])
        captured, release = asyncio.Event(), asyncio.Event()
        original_embed = gateway.embed
        paused = False

        async def pause_first_old(texts, **kwargs):
            nonlocal paused
            if kwargs["profile"].embed_model == "one" and not paused:
                paused = True
                captured.set()
                await release.wait()
            return await original_embed(texts, **kwargs)

        gateway.embed = pause_first_old
        pending = asyncio.create_task(index.index_note(first["id"]))
        await captured.wait()
        await index.backfill()
        assert await index.active_key() != old
        async with store.read() as conn:
            assert await conn.execute_fetchall(
                "SELECT model_key FROM embedding_model WHERE model_key=?", (old,)
            )
        release.set()
        await pending
        assert not index._users
        async with store.read() as conn:
            assert not await conn.execute_fetchall(
                "SELECT model_key FROM embedding_model WHERE model_key=?", (old,)
            )
            assert not await conn.execute_fetchall("PRAGMA foreign_key_check")
        assert (await index.nearest(text="coffee"))[0]["id"] == first["id"]


@pytest.mark.anyio
async def test_explicit_drop_invalidates_pending_query_then_retires_pinned_table(tmp_path):
    async with indexed(tmp_path) as (notes, store, index, gateway, _):
        await notes.create("Coffee")
        await index.sync_routes({"related": "local"})
        await index.backfill()
        old = await index.active_key()
        captured, release = asyncio.Event(), asyncio.Event()
        original_embed = gateway.embed

        async def pause_query(texts, **kwargs):
            if kwargs["kind"] == "query":
                captured.set()
                await release.wait()
            return await original_embed(texts, **kwargs)

        gateway.embed = pause_query
        query = asyncio.create_task(index.nearest(text="coffee"))
        await captured.wait()
        await index.sync_routes({})
        await index.reindex(drop=True)
        release.set()
        with pytest.raises(VectorUnavailable):
            await query
        assert not index._users
        async with store.read() as conn:
            assert not await conn.execute_fetchall(
                "SELECT name FROM sqlite_master WHERE name=?", (table_name(old),)
            )
            assert not await conn.execute_fetchall("SELECT * FROM embedding_model")


@pytest.mark.anyio
async def test_current_backlog_and_exact_reuse_after_edit_and_reorder(tmp_path, monkeypatch):
    async with indexed(tmp_path) as (notes, _, index, gateway, _):
        parts = [f"paragraph {i} " + "x" * 700 for i in range(20)]
        note = await notes.create("\n\n".join(parts))
        await index.sync_routes({"related": "local"})
        await index.backfill()
        assert sum(len(call[2]) for call in gateway.calls) == 20
        gateway.calls.clear()
        queued = []

        async def batch(ids, guard):
            guard()
            queued.extend(ids)

        async def no_activation(**kwargs):
            pytest.fail("active route must not be scanned again")

        index.enqueue_batch = batch
        monkeypatch.setattr(index, "_activate", no_activation)
        await index.backlog()
        await index.index_note(note["id"])
        assert queued == [] and gateway.calls == []
        parts[5] = "coffee " + "x" * 700
        note = await notes.edit(note["id"], "\n\n".join(parts), note["version"])
        await index.backlog()
        assert queued == [note["id"]]
        await index.index_note(note["id"])
        assert [item for call in gateway.calls for item in call[2]] == [parts[5]]
        gateway.calls.clear()
        await notes.edit(note["id"], "\n\n".join([parts[0], *reversed(parts)]), note["version"])
        await index.index_note(note["id"])
        assert not gateway.calls


@pytest.mark.anyio
async def test_edit_reuses_unchanged_chunk_vectors_and_keeps_ordinals(tmp_path):
    import hashlib

    async with indexed(tmp_path) as (notes, store, index, gateway, _):
        body = "\n\n".join(character * 900 for character in "abcd")
        note = await notes.create(body)
        await index.sync_routes({"related": "local"})
        await index.backfill()
        gateway.calls.clear()
        changed = body.replace("b" * 900, "z" * 900)
        await notes.edit(note["id"], changed, base_version=note["version"])
        await index.index_note(note["id"])
        document_inputs = [
            text for call in gateway.calls if call[1] == "document" for text in call[2]
        ]
        assert document_inputs == ["z" * 900]
        async with store.read() as conn:
            rows = await conn.execute_fetchall(
                "SELECT ordinal,text_hash FROM chunk WHERE note_id=? ORDER BY ordinal",
                (note["id"],),
            )
        assert [row["text_hash"] for row in rows] == [
            hashlib.sha256(text.encode()).hexdigest() for text in chunks(changed)
        ]
        await notes.flags(note["id"], {"private": True})
        async with store.read() as conn:
            assert not await conn.execute_fetchall(
                "SELECT id FROM chunk WHERE note_id=?", (note["id"],)
            )


@pytest.mark.anyio
async def test_scoped_vector_ranking_finds_sources_beyond_global_candidate_limit(tmp_path):
    async with indexed(tmp_path) as (notes, store, index, gateway, _):
        for _ in range(55):
            await notes.create("Coffee repeated distractor #other")
        target = await notes.create("Tea and the requested plan #focus/child")
        await index.sync_routes({"ask": "local"})
        await index.backfill()
        global_ids = {row["id"] for row in await index.nearest(text="coffee", k=50)}
        assert target["id"] not in global_ids
        assert [
            row["id"] for row in await index.nearest(text="coffee", k=50, labels=["focus"])
        ] == [target["id"]]
        assert [
            row["id"] for row in await index.nearest(text="coffee", k=50, note_ids=[target["id"]])
        ] == [target["id"]]
        assert (await notes.search("plan", mode="keyword", note_ids=[target["id"]]))["hits"][0][
            "id"
        ] == target["id"]
        assert not await index.nearest(text="coffee", note_ids=[])


@pytest.mark.anyio
@pytest.mark.parametrize(("seed_chunks", "corpus_notes"), [(1, 10), (12, 10), (1, 100), (12, 100)])
async def test_exact_related_workload_keeps_full_seed_recall(
    tmp_path, seed_chunks, corpus_notes, monkeypatch
):
    from contextlib import asynccontextmanager

    async with indexed(tmp_path) as (notes, store, index, gateway, _):
        seed = await notes.create("\n\n".join(chr(97 + i) * 900 for i in range(seed_chunks)))
        for i in range(corpus_notes):
            await notes.create(f"Coffee corpus note {i}")
        await index.sync_routes({"related": "local"})
        await index.backfill()
        queries = 0
        original = store.read

        class Counted:
            def __init__(self, conn):
                self.conn = conn

            async def execute_fetchall(self, statement, args=()):
                nonlocal queries
                queries += "v.embedding MATCH ?" in statement
                return await self.conn.execute_fetchall(statement, args)

        @asynccontextmanager
        async def counted():
            async with original() as conn:
                yield Counted(conn)

        monkeypatch.setattr(store, "read", counted)
        result = await index.nearest(note_id=seed["id"], k=5)
        assert result
        assert queries == len(chunks(seed["body"]))


def test_scoped_postgres_distance_translation_keeps_vector_and_scope_arguments():
    from spunto.store.postgres import _translate

    key = "a" * 64
    vector = vector_blob([1.0, 0.1, 0.1], 3)
    sql, args, _ = _translate(
        f"SELECT n.id,vec_distance_cosine(v.embedding,?) AS distance FROM {table_name(key)} v "  # noqa: S608
        "JOIN chunk c ON c.id=v.rowid JOIN note n ON n.id=c.note_id "
        "WHERE c.model_key=? AND n.id IN (?) ORDER BY distance LIMIT ?",
        [vector, key, "allowed-note", 50],
    )
    assert "vec_distance_cosine" not in sql and "v.embedding <=> CAST(%s AS vector)" in sql
    assert sql.count("%s") == len(args) == 4
    assert args[1:] == [key, "allowed-note", 50]
    import struct

    assert isinstance(args[0], str)
    assert json.loads(args[0]) == list(struct.unpack("<3f", vector))


@pytest.mark.anyio
async def test_first_hosted_route_reuses_startup_dimension_only_once(tmp_path):
    from unittest.mock import AsyncMock

    from spunto.ai.gateway import StartupProbes

    async with indexed(tmp_path) as (_, _, index, gateway, _):
        pool = StartupProbes()
        gateway._probe = AsyncMock(return_value=3)
        gateway.dimension = AsyncMock(return_value=3)
        await pool.run(gateway, "embed", gateway.profile)
        index.startup_probes = pool
        try:
            await index.sync_routes({"related": "local"})
            assert gateway._probe.await_count == 1
            assert not gateway.dimension.await_count
            await index.sync_routes({"related": "local"})
            assert gateway.dimension.await_count == 1
        finally:
            await pool.close()


@pytest.mark.anyio
@pytest.mark.parametrize("crowd", [0, 60])
async def test_long_note_finds_neighbours_behind_similar_chunks(tmp_path, crowd):
    async with indexed(tmp_path) as (notes, store, index, gateway, _):
        body = "\n\n".join("coffee " + str(i) + " " + "a" * 900 for i in range(40))
        seed = await notes.create(body)
        # Another long note can fill the first answer as well.
        long = await notes.create("\n\n".join(["coffee " + "b" * 900] * crowd)) if crowd else None
        other = await notes.create("Tea about something close")
        await index.sync_routes({"related": "local"})
        await index.backfill()
        found = [row["id"] for row in await index.nearest(note_id=seed["id"], k=5)]
        assert found == [*([long["id"]] if long else []), other["id"]]
