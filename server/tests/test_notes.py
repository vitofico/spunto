"""M1 contracts through real SQLite and the REST boundary."""

import hashlib
import uuid

import pytest
from conftest import PUBLIC_URL

from spunto.api.errors import Problem
from spunto.auth import tokens
from spunto.auth.tokens import Principal
from spunto.core.notes import Notes
from spunto.store.db import now_ms

pytestmark = pytest.mark.anyio
ORIGIN = {"Origin": PUBLIC_URL}


@pytest.fixture
def domain(server):
    return Notes(
        server.services.store,
        Principal("owner-one", "session", "Owner", "full", private_ok=True),
    )


@pytest.fixture
async def signed_in(server):
    response = await server.client.post(
        "/api/v1/setup",
        json={"code": server.services.setup_code, "password": "correct horse battery"},
    )
    assert response.status_code == 204
    return server


async def bearer(server, scope="read", **options):
    _, token = await tokens.create(
        server.services.store, name="Test client", client="script", scope=scope, **options
    )
    return {"Authorization": "Bearer " + token}


async def post_note(server, body="An idea", **options):
    response = await server.client.post(
        "/api/v1/notes", json={"body": body, **options}, headers=ORIGIN
    )
    assert response.status_code == 201, response.text
    return response.json()


async def test_agent_review_detail_tracks_the_exact_pending_batch(signed_in):
    server = signed_in
    client = server.client
    plugin = "/api/v1/plugins/agent-inbox"
    enabled = await client.post(
        plugin + "/enable", headers=ORIGIN, json={"permissions": ["notes.read", "annotate"]}
    )
    assert enabled.status_code == 200, enabled.text
    manifest = (await client.get("/api/v1/plugins/manifest")).json()
    entry = next(item for item in manifest["plugins"] if item["id"] == "agent-inbox")
    assert entry["origin"] == entry["source_kind"] == "bundled"
    first_agent = await bearer(server, "write", private_ok=True)
    second_agent = await bearer(server, "write", private_ok=True)
    start = await post_note(server, "Original private note", private=True)
    path = f"/api/v1/notes/{start['id']}"

    async def append(agent, text, path=path):
        response = await client.post(path + "/append", headers=agent, json={"text": text})
        assert response.status_code == 200, response.text
        return response.json()

    async def review(version, note_id=start["id"]):
        return await client.post(
            plugin + "/commands/mark-reviewed",
            headers=ORIGIN,
            json={"note_id": note_id, "base_version": version},
        )

    assert "agent_review" not in (await client.get(path)).json()
    first = await append(first_agent, "First agent edit")
    second = await append(first_agent, "Second same-agent edit")
    assert first["version"] not in {
        r["version"] for r in (await client.get(path + "/revisions")).json()
    }
    pinned = await client.post(path + "/flags", headers=ORIGIN, json={"pinned": True})
    assert pinned.status_code == 200, pinned.text
    latest = await append(second_agent, "Third edit from another agent")
    before = {"version": start["version"], "body": start["body"]}
    detail = (await client.get(path)).json()
    assert detail["agent_review"] == {"kind": "edited", "before": before}
    assert detail["body"] == latest["body"] and detail["version"] == latest["version"]
    assert not any(detail["note_tool_inputs"].values())
    tool_inputs = {"agent_review", "note_tool_inputs"}
    assert tool_inputs.isdisjoint((await client.get(path, headers=first_agent)).json())
    assert tool_inputs.isdisjoint((await client.get("/api/v1/notes")).json()["notes"][0])
    stale = await review(second["version"])
    assert stale.status_code == 409 and stale.json()["code"] == "version_conflict"
    assert (await review(latest["version"])).status_code == 200
    assert "agent_review" not in (await client.get(path)).json()
    await append(second_agent, "Edit after acceptance using the same token")
    detail = (await client.get(path)).json()
    assert detail["agent_review"]["before"] == {
        "version": latest["version"],
        "body": latest["body"],
    }
    edited = await client.patch(
        path,
        headers={**ORIGIN, "If-Match": f'"{detail["version"]}"'},
        json={"body": "Owner's new text"},
    )
    assert edited.status_code == 200, edited.text
    assert "agent_review" not in (await client.get(path)).json()
    await append(first_agent, "Edit after a human write")
    assert (await client.get(path)).json()["agent_review"]["before"] == {
        "version": edited.json()["version"],
        "body": edited.json()["body"],
    }

    created = (
        await client.post("/api/v1/notes", headers=first_agent, json={"body": "Agent creation"})
    ).json()
    created_path = f"/api/v1/notes/{created['id']}"
    draft = await append(second_agent, "Edit before initial review", created_path)
    assert (await client.get(created_path)).json()["agent_review"] == {
        "kind": "created",
        "before": None,
    }
    assert (await review(draft["version"], created["id"])).status_code == 200
    await append(second_agent, "Edit after initial review", created_path)
    assert (await client.get(created_path)).json()["agent_review"] == {
        "kind": "edited",
        "before": {"version": draft["version"], "body": draft["body"]},
    }


async def test_agent_review_handles_expired_and_unknown_legacy_bases(signed_in):
    from spunto.core.agent_review import forget_base
    from spunto.jobs.maintenance import prune

    server = signed_in
    client, store = server.client, server.services.store
    plugin = "/api/v1/plugins/agent-inbox"
    enabled = await client.post(
        plugin + "/enable", headers=ORIGIN, json={"permissions": ["notes.read", "annotate"]}
    )
    assert enabled.status_code == 200, enabled.text
    # Alternate credentials so these writes create more than twenty retained revisions.
    agents = [await bearer(server, "write"), await bearer(server, "write")]
    base = await post_note(server, "Original owner text")
    path = f"/api/v1/notes/{base['id']}"
    for index in range(22):
        appended = await client.post(
            path + "/append", headers=agents[index % 2], json={"text": f"Agent edit {index}"}
        )
        assert appended.status_code == 200, appended.text
    assert (await client.get(path)).json()["agent_review"]["before"]["body"] == base["body"]
    now = now_ms() + (server.services.settings.revision_days + 1) * 86_400_000
    await prune(store, server.services.settings, now=now)
    history = (await client.get(path + "/revisions")).json()
    assert len(history) == 20 and base["version"] not in {row["version"] for row in history}
    assert (await client.get(path)).json()["agent_review"] == {"kind": "edited", "before": None}

    # Missing state from a pre-upgrade edit cannot be reconstructed from history.
    async with store.write() as connection:
        await forget_base(connection, base["id"])
    appended = await client.post(
        path + "/append", headers=agents[0], json={"text": "One more edit"}
    )
    assert appended.status_code == 200, appended.text
    detail = (await client.get(path)).json()
    assert detail["agent_review"] == {"kind": "edited", "before": None}
    accepted = await client.post(
        plugin + "/commands/mark-reviewed",
        headers=ORIGIN,
        json={"note_id": base["id"], "base_version": detail["version"]},
    )
    assert accepted.status_code == 200, accepted.text
    assert "agent_review" not in (await client.get(path)).json()


async def test_domain_save_derives_labels_search_title_hash_and_real_tasks_atomically(domain):
    body = (
        "# Plan\n- [ ] Call Marco\n- [x] Buy milk\n```\n"
        "- [ ] Not a task #hidden\n```\n#Idea #project/spunto"
    )
    note = await domain.create(body)
    assert uuid.UUID(note["id"]).version == 7
    assert note["title"] == "Plan"
    assert note["labels"] == ["Idea", "project/spunto"]
    assert note["open_tasks"] == 1
    assert note["source"]["kind"] == "api"
    assert note["origin"] == "owner"
    assert (await domain.search("Marco #project"))["hits"][0]["id"] == note["id"]
    async with domain.store.read() as connection:
        row = (
            await connection.execute_fetchall(
                "SELECT body_hash FROM note WHERE id=?", (note["id"],)
            )
        )[0]
    assert row["body_hash"] == hashlib.sha256(body.encode()).hexdigest()
    changed = await domain.edit(note["id"], "Replacement #new", note["version"])
    assert changed["labels"] == ["new"]
    assert not (await domain.search("Marco"))["hits"]
    assert (await domain.search("Replacement #new"))["hits"][0]["id"] == note["id"]
    assert [label["path"] for label in (await domain.labels())["labels"]] == ["new"]
    with pytest.raises(Problem):
        await domain.append(note["id"], "x" * 100_001)
    unchanged = await domain.get(note["id"])
    assert unchanged["body"] == changed["body"] and unchanged["version"] == changed["version"]


async def test_domain_coalescing_keeps_baseline_and_other_credentials_break_session(domain):
    note = await domain.create("Baseline")
    second = await domain.edit(note["id"], "First edit", 1)
    third = await domain.edit(note["id"], "Second edit", second["version"])
    assert [(r["version"], r["body"]) for r in await domain.revisions(note["id"])] == [
        (third["version"], "Second edit"),
        (1, "Baseline"),
    ]
    agent = Notes(domain.store, Principal("agent", "pat", "Agent", "write"))
    appended = await agent.append(note["id"], "Agent addition")
    after_agent = await domain.edit(note["id"], "Owner after agent", appended["version"])
    history = await domain.revisions(note["id"])
    assert {r["version"] for r in history} == {
        1,
        third["version"],
        appended["version"],
        after_agent["version"],
    }
    restored = await domain.restore_revision(note["id"], 1)
    assert restored["body"] == "Baseline"
    assert restored["version"] > after_agent["version"]
    assert (await domain.revisions(note["id"]))[0]["change_kind"] == "restore"


@pytest.mark.parametrize("transactional", [False, True])
@pytest.mark.parametrize("submitted", ["A", "C"])
async def test_missing_coalesced_ancestor_preserves_revert_or_identical_body(
    domain, transactional, submitted
):
    note = await domain.create("A")
    await domain.edit(note["id"], "B", 1)
    await domain.edit(note["id"], "C", 2)
    assert [revision["version"] for revision in await domain.revisions(note["id"])] == [3, 1]
    stale = Notes(
        domain.store, Principal("other-device", "device", "Phone", "full", private_ok=True)
    )
    if transactional:
        async with domain.store.write() as conn:
            result = await stale.edit_in_transaction(conn, note["id"], submitted, 2)
    else:
        result = await stale.edit(note["id"], submitted, 2)
    assert (await domain.get(note["id"]))["body"] == "C"
    if submitted == "A":
        assert result["conflict"] is True
        copy = await domain.get(result["conflict_id"])
        assert copy["body"] == submitted and copy["conflict_of"] == note["id"]
        assert result["version"] == 3
    else:
        assert result["merged"] is True and not result.get("conflict")
    async with domain.store.read() as conn:
        assert (await conn.execute_fetchall("SELECT count(*) FROM note"))[0][0] == (
            2 if submitted == "A" else 1
        )


@pytest.mark.parametrize("transactional", [False, True])
async def test_identical_body_with_future_base_still_requires_reconciliation(domain, transactional):
    note = await domain.create("Unchanged body")
    with pytest.raises(Problem) as failure:
        if transactional:
            async with domain.store.write() as conn:
                await domain.edit_in_transaction(conn, note["id"], note["body"], 2)
        else:
            await domain.edit(note["id"], note["body"], 2)
    assert failure.value.code == "resync_required"
    assert (await domain.get(note["id"]))["version"] == 1


async def test_domain_stale_edit_merges_adjacent_lines_and_conflict_preserves_bodies(domain):
    note = await domain.create(
        "a\nb\n", source={"kind": "share", "ref": "browser", "url": "https://example.org"}
    )
    agent = Notes(domain.store, Principal("agent", "pat", "Agent", "write"))
    await agent.append(note["id"], "Added by agent", separator="line")
    clean = await domain.edit(note["id"], "A\nb\n", 1)
    assert clean["merged"] is True
    assert "A\n" in clean["body"] and "Added by agent" in clean["body"]
    separate = await domain.create("Original line")
    current = await domain.edit(separate["id"], "Owner's full text", 1)
    conflict = await agent.edit(separate["id"], "Agent's full text", 1)
    assert conflict["conflict"] is True
    assert (await domain.get(separate["id"]))["body"] == current["body"]
    copy = await domain.get(conflict["conflict_id"])
    assert copy["body"] == "Agent's full text"
    assert copy["conflict_of"] == separate["id"]
    assert copy["source"] == separate["source"]
    assert copy["created_at"] == separate["created_at"]
    with pytest.raises(Problem) as failure:
        await domain.edit(separate["id"], "Future", current["version"] + 1)
    assert failure.value.code == "resync_required"


async def test_domain_flag_clock_clamps_future_and_old_arrivals_cannot_override(
    domain, monkeypatch
):
    note = await domain.create("Flag test")
    tick = now_ms()
    monkeypatch.setattr("spunto.core.notes.now_ms", lambda: tick)
    await domain.flags(note["id"], {"archived": True}, {"archived": tick + 86_400_000})
    async with domain.store.read() as connection:
        row = (
            await connection.execute_fetchall(
                "SELECT archived_clock FROM note WHERE id=?", (note["id"],)
            )
        )[0]
    assert row["archived_clock"] == tick
    monkeypatch.setattr("spunto.core.notes.now_ms", lambda: tick + 1)
    latest = await domain.flags(note["id"], {"archived": False}, {"archived": tick + 1})
    stale = await domain.flags(note["id"], {"archived": True}, {"archived": tick - 1})
    assert latest["archived"] is False
    assert stale["archived"] is False and stale["version"] == latest["version"]
    tied = await domain.flags(note["id"], {"archived": True}, {"archived": tick + 1})
    assert tied["archived"] is True


async def test_domain_namespace_rename_merge_remove_and_rollback(domain):
    note = await domain.create("#work #work/x #workout `#work`")
    target = await domain.create("#job")
    assert await domain.rewrite_label("work", "job") == 1
    rewritten = await domain.get(note["id"])
    assert rewritten["body"] == "#job #job/x #workout `#work`"
    vocabulary = {label["path"]: label for label in (await domain.labels())["labels"]}
    assert vocabulary["job"]["count"] == 2 and vocabulary["job"]["own_count"] == 2
    assert vocabulary["job/x"]["count"] == 1
    assert await domain.rewrite_label("job", None) == 2
    assert (await domain.get(note["id"]))["body"] == "  #workout `#work`"
    assert (await domain.get(target["id"]))["body"] == ""
    shallow = await domain.create("#a/one")
    deep = await domain.create("#a/b/c/d/e")
    with pytest.raises((ValueError, Problem)):
        await domain.rewrite_label("a", "x/y")
    assert (await domain.get(shallow["id"]))["body"] == shallow["body"]
    assert (await domain.get(deep["id"]))["body"] == deep["body"]


async def test_domain_private_external_visibility_applies_to_every_read_and_replay(domain):
    public = await domain.create("Visible unique #public")
    private = await domain.create("Private unique #private", private=True)
    external = await domain.create("External unique #external")
    # Seed the origin an external ingestion plugin will assign, without implementing that plugin.
    async with domain.store.write() as connection:
        await connection.execute("UPDATE note SET origin='external' WHERE id=?", (external["id"],))
    reader = Notes(domain.store, Principal("reader", "pat", "Reader", "read", external_ok=False))
    assert [n["id"] for n in (await reader.list())["notes"]] == [public["id"]]
    assert [n["id"] for n in (await reader.search("unique"))["hits"]] == [public["id"]]
    assert [label["path"] for label in (await reader.labels())["labels"]] == ["public"]
    for hidden in (private, external):
        for read in (reader.get, reader.revisions):
            with pytest.raises(Problem) as failure:
                await read(hidden["id"])
            assert failure.value.status == 404
    writer = Notes(domain.store, Principal("writer", "pat", "Writer", "write"))
    created = await writer.create("My captured text", op_id="request-id")
    await domain.flags(created["id"], {"private": True})
    with pytest.raises(Problem) as failure:
        await writer.create("My captured text", op_id="request-id")
    assert failure.value.status == 404


async def test_domain_search_unicode_literal_input_and_namespace_filters(domain):
    match = await domain.create("Perché Straße ﬁnestra l’idea #project/spunto")
    await domain.create("Ordinary OR near title words #other")
    for query in ("perche", "Straße", "strasse", "ﬁnestra", "finestra", "l’idea"):
        assert [n["id"] for n in (await domain.search(query + " #project"))["hits"]] == [
            match["id"]
        ]
    assert not (await domain.search('" OR NEAR(foo) title:x* -y'))["hits"]
    assert (await domain.search("#project", labels=["project/spunto"]))["hits"][0]["id"] == match[
        "id"
    ]


async def test_domain_search_with_only_punctuation_matches_nothing(domain):
    labelled = await domain.create("Garden plan #home")
    await domain.create("Another note")
    for query in ("%_*?", "***", "#", " - "):
        assert (await domain.search(query))["hits"] == []
    assert len((await domain.search(""))["hits"]) == 2
    assert [n["id"] for n in (await domain.search("#home ***"))["hits"]] == [labelled["id"]]


async def test_domain_relevance_puts_the_newer_note_first_when_scores_tie(domain):
    older = await domain.create("Duplicate thought about gardens")
    newer = await domain.create("Duplicate thought about gardens")
    async with domain.store.write() as connection:
        await connection.execute(
            "UPDATE note SET updated_at=updated_at-60000 WHERE id=?", (older["id"],)
        )
    hits = (await domain.search("gardens"))["hits"]
    assert [n["id"] for n in hits] == [newer["id"], older["id"]]


async def test_domain_relevance_paging_keeps_original_matches_when_bm25_corpus_changes(domain):
    original = [
        await domain.create(body)
        for body in ["query query", "query " + "long " * 100, "query " + "words " * 100]
    ]
    first = await domain.search("query", limit=1)
    seen = [n["id"] for n in first["hits"]]
    cursor = first["next_cursor"]
    for _ in range(10):
        await domain.create("x")
    for _ in range(5):
        if not cursor:
            break
        page = await domain.search("query", limit=1, cursor=cursor)
        seen.extend(n["id"] for n in page["hits"])
        cursor = page["next_cursor"]
    assert cursor is None
    assert len(seen) == len(set(seen)) == 3
    assert set(seen) == {n["id"] for n in original}


async def test_domain_retention_purges_trash_and_keeps_latest_twenty_revisions(domain, server):
    from spunto.jobs.maintenance import prune

    discarded = await domain.create("Discarded searchterm")
    await domain.flags(discarded["id"], {"trashed": True})
    retained = await domain.create("Baseline for old device", op_id="retention-retry")
    other = Notes(
        domain.store, Principal("owner-two", "session", "Other device", "full", private_ok=True)
    )
    version = retained["version"]
    for number in range(25):
        editor = other if number % 2 == 0 else domain
        version = (await editor.edit(retained["id"], f"Retained text {number}", version))["version"]
    counts = await prune(domain.store, server.services.settings, now=now_ms() + 181 * 86_400_000)
    assert counts["notes"] == 1 and counts["operations"] == 1 and counts["revisions"] == 6
    history = await domain.revisions(retained["id"])
    assert len(history) == 20 and history[0]["version"] == version
    assert all(revision["version"] != 1 for revision in history)
    with pytest.raises(Problem) as failure:
        await domain.get(discarded["id"], include_trashed=True)
    assert failure.value.status == 404
    async with domain.store.read() as connection:
        rows = await connection.execute_fetchall(
            "SELECT change_seq FROM tombstone WHERE kind='note' AND id=?", (discarded["id"],)
        )
    assert len(rows) == 1
    assert not (await domain.search("Discarded", include_archived=True))["hits"]
    for transactional in (False, True):
        body = f"Old device's complete text (transactional={transactional})"
        if transactional:
            async with domain.store.write() as conn:
                conflict = await domain.edit_in_transaction(conn, retained["id"], body, 1)
        else:
            conflict = await domain.edit(retained["id"], body, 1)
        assert conflict["conflict"] is True
        assert (await domain.get(retained["id"]))["body"] == "Retained text 24"
        assert (await domain.get(conflict["conflict_id"]))["body"] == body


async def test_rest_creation_and_input_validation(signed_in):
    server = signed_in
    note = await post_note(server, "First line #Idea", created_at="2026-01-01T12:34:56Z")
    assert uuid.UUID(note["id"]).version == 7
    assert note["created_at"] == "2026-01-01T12:34:56.000Z"
    future = uuid.UUID(int=((now_ms() + 2 * 86_400_000) << 80) | (7 << 76) | (2 << 62) | 123)
    for changes in (
        {"id": str(uuid.uuid4())},
        {"id": str(future)},
        {"body": ""},
        {"created_at": "2026-01-01T12:00:00"},
        {"unknown": True},
    ):
        response = await server.client.post(
            "/api/v1/notes", json={"body": "Invalid", **changes}, headers=ORIGIN
        )
        assert response.status_code == 422, response.text
        assert response.headers["content-type"].startswith("application/problem+json")
    duplicate_id = await server.client.post(
        "/api/v1/notes", json={"id": note["id"], "body": "Duplicate"}, headers=ORIGIN
    )
    assert duplicate_id.status_code == 409
    op_id = str(uuid.uuid4())
    headers = {**ORIGIN, "Idempotency-Key": op_id}
    first = await server.client.post("/api/v1/notes", json={"body": "Retry safe"}, headers=headers)
    again = await server.client.post("/api/v1/notes", json={"body": "Retry safe"}, headers=headers)
    assert first.status_code == again.status_code == 201
    assert first.json()["id"] == again.json()["id"]


async def test_rest_versions_conflict_and_owner_revision_restore(signed_in):
    server = signed_in
    original = await post_note(server, "Original")
    url = "/api/v1/notes/" + original["id"]
    absent = await server.client.patch(url, json={"body": "Missing version"}, headers=ORIGIN)
    assert absent.status_code == 428
    edited = await server.client.patch(
        url, json={"body": "Owner text"}, headers={**ORIGIN, "If-Match": '"1"'}
    )
    assert edited.status_code == 200
    stale = await server.client.patch(
        url, json={"body": "Other full text"}, headers={**ORIGIN, "If-Match": '"1"'}
    )
    assert stale.status_code == 409 and stale.json()["code"] == "version_conflict"
    copy = (await server.client.get("/api/v1/notes/" + stale.json()["conflict_id"])).json()
    assert copy["body"] == "Other full text" and copy["conflict_of"] == original["id"]
    assert (await server.client.get(url)).json()["body"] == "Owner text"
    restored = await server.client.post(url + "/revisions/1/restore", headers=ORIGIN)
    assert restored.status_code == 200 and restored.json()["body"] == "Original"
    assert restored.json()["version"] > edited.json()["version"]


async def test_rest_cookie_csrf_and_read_status_token_boundaries(signed_in):
    server = signed_in
    note = await post_note(server)
    url = "/api/v1/notes/" + note["id"]
    for headers in ({}, {"Origin": "https://foreign.test"}):
        response = await server.client.post(
            url + "/append", json={"text": "Blocked"}, headers=headers
        )
        assert response.status_code == 403 and response.json()["code"] == "origin_mismatch"
    read = await bearer(server)
    assert (await server.client.get(url, headers=read)).status_code == 200
    rejected = await server.client.post(url + "/append", json={"text": "Blocked"}, headers=read)
    assert rejected.status_code == 403 and rejected.json()["code"] == "read_only_token"
    write = await bearer(server, "write")
    appended = await server.client.post(
        url + "/append", json={"text": "Bearer append"}, headers=write
    )
    assert appended.status_code == 200 and appended.json()["body"].endswith("Bearer append")
    status = await bearer(server, "status")
    status_response = await server.client.get("/api/v1/status", headers=status)
    assert status_response.status_code == 200
    assert status_response.json()["database"]["notes"] == 1
    assert (await server.client.get("/api/v1/status", headers=read)).status_code == 403
    for path in (url, "/api/v1/notes", "/api/v1/search", "/api/v1/labels", url + "/revisions"):
        response = await server.client.get(path, headers=status)
        assert response.status_code == 403 and response.json()["code"] == "status_only_token"
    server.client.cookies.clear()
    query_token = await server.client.get(
        url, params={"token": read["Authorization"].split(" ", 1)[1]}
    )
    assert query_token.status_code == 401


async def test_rest_token_cannot_delete_restore_or_rewrite_vocabulary(signed_in):
    server = signed_in
    note = await post_note(server, "#work Text")
    url = "/api/v1/notes/" + note["id"]
    premature = await server.client.delete(url, headers=ORIGIN)
    assert premature.status_code == 409 and premature.json()["code"] == "not_trashed"
    await server.client.post(url + "/flags", json={"trashed": True}, headers=ORIGIN)
    write = await bearer(server, "write")
    restricted = (
        ("DELETE", url, None),
        ("POST", "/api/v1/trash/empty", None),
        ("POST", url + "/revisions/1/restore", None),
        ("POST", "/api/v1/labels/rename", {"from": "work", "to": "job"}),
        ("POST", "/api/v1/labels/remove", {"path": "work"}),
    )
    session_cookies = dict(server.client.cookies)
    for with_cookie in (True, False):
        if not with_cookie:
            server.client.cookies.clear()
        for method, path, payload in restricted:
            response = await server.client.request(
                method, path, json=payload, headers={**write, **ORIGIN}
            )
            assert response.status_code == 403 and response.json()["code"] == "session_required"
    server.client.cookies.update(session_cookies)
    assert (await server.client.get(url)).json()["body"] == note["body"]
    assert (await server.client.delete(url, headers=ORIGIN)).status_code == 204
    assert (await server.client.get(url)).status_code == 404
    async with server.services.store.read() as connection:
        tombstone = await connection.execute_fetchall(
            "SELECT * FROM tombstone WHERE kind='note' AND id=?", (note["id"],)
        )
    assert len(tombstone) == 1
    recreate = await server.client.post(
        "/api/v1/notes", json={"id": note["id"], "body": "Return"}, headers=ORIGIN
    )
    assert recreate.status_code == 409


async def test_rest_private_external_notes_and_label_counts_are_hidden_until_token_opt_in(
    signed_in,
):
    server = signed_in
    public = await post_note(server, "Visible query #public")
    private = await post_note(server, "Private query #secret", private=True)
    external = await post_note(server, "External query #outside")
    async with server.services.store.write() as connection:
        await connection.execute("UPDATE note SET origin='external' WHERE id=?", (external["id"],))
    limited = await bearer(server, external_ok=False)
    for path, array in (("/api/v1/notes", "notes"), ("/api/v1/search?q=query", "hits")):
        response = await server.client.get(path, headers=limited)
        assert response.status_code == 200
        assert [n["id"] for n in response.json()[array]] == [public["id"]]
    vocabulary = (await server.client.get("/api/v1/labels", headers=limited)).json()
    assert vocabulary["labels"] == [{"path": "public", "count": 1, "own_count": 1}]
    for note in (private, external):
        for suffix in ("", "/revisions"):
            assert (
                await server.client.get("/api/v1/notes/" + note["id"] + suffix, headers=limited)
            ).status_code == 404
    permitted = await bearer(server, private_ok=True, external_ok=True)
    all_notes = await server.client.get("/api/v1/notes", headers=permitted)
    assert {n["id"] for n in all_notes.json()["notes"]} == {
        public["id"],
        private["id"],
        external["id"],
    }


async def test_rest_label_counts_leave_out_archived_notes_like_label_views(signed_in, domain):
    server = signed_in
    await post_note(server, "Live #keep/child")
    archived = await post_note(server, "Old #keep")
    only_archived = await post_note(server, "Old too #gone")
    for note in (archived, only_archived):
        flagged = await server.client.post(
            "/api/v1/notes/" + note["id"] + "/flags", json={"archived": True}, headers=ORIGIN
        )
        assert flagged.status_code == 200
    rail = (await server.client.get("/api/v1/labels")).json()
    assert rail["labels"] == [
        {"path": "keep", "count": 1, "own_count": 0},
        {"path": "keep/child", "count": 1, "own_count": 1},
    ]
    view = (await server.client.get("/api/v1/notes", params={"label": "keep"})).json()
    assert len(view["notes"]) == rail["labels"][0]["count"]
    # Plugins and agents still see the whole vocabulary, archived notes included.
    vocabulary = {label["path"]: label["count"] for label in (await domain.labels())["labels"]}
    assert vocabulary == {"gone": 1, "keep": 2, "keep/child": 1}


async def test_rest_tokens_are_shown_once_owner_managed_and_revocable(signed_in):
    server = signed_in
    minted = await server.client.post(
        "/api/v1/tokens", json={"name": "Script", "scope": "read"}, headers=ORIGIN
    )
    assert minted.status_code == 201
    data = minted.json()
    header = {"Authorization": "Bearer " + data["token"]}
    listing = (await server.client.get("/api/v1/credentials")).json()
    assert data["id"] in {item["id"] for item in listing}
    assert all("token" not in item and "secret_hash" not in item for item in listing)
    async with server.services.store.read() as connection:
        row = (
            await connection.execute_fetchall(
                "SELECT secret_hash FROM credential WHERE id=?", (data["id"],)
            )
        )[0]
    assert len(row["secret_hash"]) == 64 and row["secret_hash"] not in data["token"]
    note = await post_note(server)
    assert (
        await server.client.get("/api/v1/notes/" + note["id"], headers=header)
    ).status_code == 200
    write = await bearer(server, "write")
    session_cookies = dict(server.client.cookies)
    for with_cookie in (True, False):
        if not with_cookie:
            server.client.cookies.clear()
        for method, path, body in (
            ("POST", "/api/v1/tokens", {"name": "Forbidden"}),
            ("DELETE", "/api/v1/credentials/" + data["id"], None),
        ):
            blocked = await server.client.request(
                method, path, json=body, headers={**ORIGIN, **write}
            )
            assert blocked.status_code == 403 and blocked.json()["code"] == "session_required"
    server.client.cookies.update(session_cookies)
    revoked = await server.client.delete("/api/v1/credentials/" + data["id"], headers=ORIGIN)
    assert revoked.status_code == 204
    assert (
        await server.client.get("/api/v1/notes/" + note["id"], headers=header)
    ).status_code == 401
    expired = await bearer(server, expires_at=now_ms() - 1)
    assert (
        await server.client.get("/api/v1/notes/" + note["id"], headers=expired)
    ).status_code == 401


async def test_rest_dates_pinned_keyset_and_arrivals(signed_in):
    server = signed_in
    originals = [
        await post_note(
            server, f"Note {day} #project/spunto", created_at=f"2026-01-0{day}T12:00:00Z"
        )
        for day in range(1, 5)
    ]
    await server.client.post(
        "/api/v1/notes/" + originals[0]["id"] + "/flags", json={"pinned": True}, headers=ORIGIN
    )
    first = (await server.client.get("/api/v1/notes", params={"limit": 1})).json()
    assert first["notes"][0]["id"] == originals[0]["id"]
    await post_note(server, "New arrival")
    seen, cursor = [first["notes"][0]["id"]], first["next_cursor"]
    for _ in range(10):
        if not cursor:
            break
        page = (
            await server.client.get("/api/v1/notes", params={"limit": 1, "cursor": cursor})
        ).json()
        seen.extend(n["id"] for n in page["notes"])
        cursor = page.get("next_cursor")
    assert cursor is None and len(seen) == len(set(seen))
    assert {n["id"] for n in originals}.issubset(seen)
    filtered = await server.client.get(
        "/api/v1/search", params={"q": "#project", "from": "2026-01-02", "to": "2026-01-03"}
    )
    assert {n["id"] for n in filtered.json()["hits"]} == {originals[1]["id"], originals[2]["id"]}
    wrong_query = await server.client.get(
        "/api/v1/notes", params={"view": "archive", "cursor": first["next_cursor"]}
    )
    assert wrong_query.status_code == 422


async def test_rest_render_is_sanitized_and_remote_images_are_links(signed_in):
    server = signed_in
    body = '<script>alert("bad")</script>\n\n[click](javascript:alert(1))\n\n![remote](https://external.test/image.png)\n\n![local](/a/0192f3c4-7a1e-7c3b-9e55-1d2f0a9b8c7d)'
    note = await post_note(server, body)
    response = await server.client.get("/api/v1/notes/" + note["id"], params={"render": "html"})
    assert response.status_code == 200
    rendered = response.json()["html"]
    assert "<script" not in rendered and 'href="javascript:' not in rendered
    assert '<a href="https://external.test/image.png"' in rendered
    assert '<img src="https://external.test' not in rendered
    assert '<img src="/a/' in rendered


async def test_rest_unfinished_fence_label_error_keeps_note_unchanged(signed_in):
    server = signed_in
    note = await post_note(server, "```\nExample")
    writer = Notes(server.services.store, Principal("agent", "pat", "Agent", "write"))
    with pytest.raises(Problem) as failure:
        await writer.set_labels(note["id"], ["work"], [])
    assert failure.value.status == 422
    stored = (await server.client.get("/api/v1/notes/" + note["id"])).json()
    assert stored["body"] == note["body"] and stored["version"] == note["version"]


async def test_rest_invalid_descendant_rename_rolls_back_the_entire_vocabulary_change(signed_in):
    server = signed_in
    shallow = await post_note(server, "#a/one")
    deep = await post_note(server, "#a/b/c/d/e")
    rejected = await server.client.post(
        "/api/v1/labels/rename", json={"from": "a", "to": "x/y"}, headers=ORIGIN
    )
    assert rejected.status_code == 422 and rejected.json()["code"] == "validation_failed"
    for original in (shallow, deep):
        unchanged = (await server.client.get("/api/v1/notes/" + original["id"])).json()
        assert unchanged["body"] == original["body"] and unchanged["version"] == original["version"]
    vocabulary = (await server.client.get("/api/v1/labels")).json()["labels"]
    assert "x" not in {entry["path"] for entry in vocabulary}


async def test_batch_serialization_keeps_metadata_plugin_caps_and_private_references(domain):
    from note_serialization import assert_batch_serialization

    await assert_batch_serialization(domain)


async def test_note_pages_have_bounded_related_reads(domain, monkeypatch):
    import aiosqlite

    for index in range(12):
        await domain.create(f"Synthetic page {index} #first #second")
    await domain.store.drain_events()
    original = aiosqlite.Connection.execute_fetchall
    queries = []

    async def counted(conn, sql, *args, **kwargs):
        queries.append(sql)
        return await original(conn, sql, *args, **kwargs)

    monkeypatch.setattr(aiosqlite.Connection, "execute_fetchall", counted)
    counts = {}
    for limit in (5, 10):
        queries.clear()
        page = await domain.list(limit=limit)
        assert len(page["notes"]) == limit and page["next_cursor"]
        counts["list", limit] = len(queries)
        for query in ("Synthetic", ""):
            queries.clear()
            result = await domain.search(query, limit=limit, mode="keyword")
            assert len(result["hits"]) == limit and result["next_cursor"]
            counts[query, limit] = len(queries)
    for kind, bound in (("list", 5), ("Synthetic", 6), ("", 6)):
        assert counts[kind, 5] == counts[kind, 10] <= bound
    queries.clear()
    assert (await domain.list(labels=["missing"]))["notes"] == []
    assert len(queries) == 1


async def test_body_edits_preserve_existing_label_links_and_refresh_search(domain, monkeypatch):
    note = await domain.create("Before #First #Second")
    await domain.store.drain_events()
    changes = []
    previous_sink = domain.store.event_sink

    def record(event, *args, **kwargs):
        changes.append(event)
        if previous_sink:
            return previous_sink(event, *args, **kwargs)

    monkeypatch.setattr(domain.store, "event_sink", record)

    async def label_rows():
        async with domain.store.read() as conn:
            return [
                tuple(row)
                for row in await conn.execute_fetchall(
                    "SELECT l.id,l.key,l.path,l.created_at FROM label l JOIN note_label nl "
                    "ON nl.label_id=l.id WHERE nl.note_id=? ORDER BY l.id",
                    (note["id"],),
                )
            ]

    before = await label_rows()
    edited = await domain.edit(note["id"], "After #second #FIRST", 1)
    await domain.store.drain_events()
    assert edited["labels"] == ["First", "Second"] and await label_rows() == before
    assert "labels.changed" not in changes
    assert [hit["id"] for hit in (await domain.search("After"))["hits"]] == [note["id"]]
    assert (await domain.search("Before"))["hits"] == []
    changes.clear()
    relabelled = await domain.edit(note["id"], "After #Third", edited["version"])
    await domain.store.drain_events()
    assert relabelled["labels"] == ["Third"] and await label_rows() != before
    assert changes.count("labels.changed") == 1


async def test_cached_web_conflict_and_stale_restore(signed_in):
    server = signed_in
    original = await post_note(server, "Original")
    url = "/api/v1/notes/" + original["id"]
    headers = {**ORIGIN, "If-Match": '"1"'}
    assert (
        await server.client.patch(url, headers=headers, json={"body": "Other"})
    ).status_code == 200
    headers["Idempotency-Key"] = str(uuid.uuid4())
    copies = []
    for _ in range(3):
        response = await server.client.patch(url, headers=headers, json={"body": "My draft"})
        assert response.status_code == 409
        copies.append(response.json()["conflict_id"])
    assert len(set(copies)) == 1
    assert len((await server.client.get("/api/v1/notes")).json()["notes"]) == 2
    mismatch = await server.client.patch(url, headers=headers, json={"body": "Different"})
    assert mismatch.json()["code"] == "idempotency_mismatch"
    headers["Idempotency-Key"] = str(uuid.uuid4())
    second = await server.client.patch(url, headers=headers, json={"body": "Different"})
    assert second.json()["conflict_id"] != copies[0]
    restore = url + "/revisions/1/restore"
    stale = await server.client.post(restore + "?expected_version=1", headers=ORIGIN)
    assert stale.status_code == 409 and stale.json()["code"] == "version_conflict"
    assert (await server.client.get(url)).json()["version"] == 2
    restored = await server.client.post(restore + "?expected_version=2", headers=ORIGIN)
    assert restored.json()["body"] == "Original" and restored.json()["version"] == 3
    stale = await server.client.post(
        url + "/flags?expected_version=2", headers=ORIGIN, json={"trashed": True}
    )
    assert stale.status_code == 409 and not (await server.client.get(url)).json()["trashed"]


@pytest.mark.parametrize("count", [2, 3, 299, 300])
async def test_owner_tools_preserve_thresholds_without_entry_modules(domain, count, monkeypatch):
    import sys

    modules = [
        f"spunto.plugins.{plugin}"
        for plugin in ("image_text", "voice_memos", "label_suggestions", "title_summary")
    ]
    for module in modules:
        monkeypatch.delitem(sys.modules, module, raising=False)
    note = await domain.create("word " * count)
    tools = (await domain.get(note["id"], note_tools=True))["note_tool_inputs"]
    assert tools == {
        "image": False,
        "audio": False,
        "link": False,
        "title_summary": count >= 300,
        "labels": count >= 3,
        "short_text": True,
    }
    assert all(name not in sys.modules for name in modules)


async def test_daily_entries_converge_across_devices_and_midnight(signed_in):
    import asyncio
    from datetime import UTC, datetime

    devices = [
        Notes(signed_in.services.store, Principal(name, "device", name, "full", private_ok=True))
        for name in ("left", "right")
    ]

    async def send(index):
        captured = datetime(
            2026,
            1,
            1 if index < 5 else 2,
            23 if index < 5 else 0 if index < 7 else 5,
            index,
            tzinfo=UTC,
        )
        return await devices[index % 2].daily_entry(
            str(uuid.UUID(int=index + 1)),
            captured.date().replace(day=1 if index < 7 else 2),
            captured,
            f"Entry {index}!",
        )

    indices = [*range(9, -1, -2), *range(8, -1, -2)]
    first = await asyncio.gather(*(send(i) for i in indices))
    again = await asyncio.gather(*(send(i) for i in indices))
    assert first == again
    assert len({row["id"] for row in first}) == 2
    for i, receipt in zip(indices, first, strict=True):
        note = await devices[0].get(receipt["id"])
        assert note["body"].count(f"Entry {i}!") == 1
        assert note["body"].startswith("# 2026-01-0" + ("1" if i < 7 else "2"))
    request = {
        "entry_id": str(uuid.uuid4()),
        "day": "2026-01-01",
        "captured_at": "2026-01-02T00:31:00+01:00",
        "text": "shared clock",
    }
    path = "/api/v1/notes/daily-entry"
    saved = await signed_in.client.post(path, json=request, headers=ORIGIN)
    assert saved.status_code == 200 and saved.json()["id"] == first[-1]["id"]
    replay = await signed_in.client.post(path, json=request, headers=ORIGIN)
    assert replay.json() == saved.json()
    mismatch = await signed_in.client.post(
        path, json={**request, "text": "Changed"}, headers=ORIGIN
    )
    assert mismatch.status_code == 409 and mismatch.json()["code"] == "idempotency_mismatch"


async def test_page_batches_nested_references_and_preserves_order(domain, monkeypatch):
    import json
    from dataclasses import replace

    import aiosqlite

    plain = await domain.create("Visible")
    private = await domain.create("Private", private=True)
    trash = await domain.create("Trash")
    await domain.flags(trash["id"], {"trashed": True})
    ids = [plain["id"], private["id"], trash["id"], str(uuid.uuid7()), plain["id"]]
    parents = [await domain.create(f"Parent {index}") for index in range(10)]
    async with domain.store.write() as conn:
        await conn.execute(
            "INSERT INTO plugin(id,version,kind,switch,state,position) "
            "VALUES ('refs','1','server','on','enabled',0)"
        )
        for parent in parents:
            await conn.execute(
                "INSERT INTO annotation(plugin_id,note_id,kind,payload,change_seq,updated_at) "
                "VALUES ('refs',?,'panel',?,1,?)",
                (
                    parent["id"],
                    json.dumps(
                        {
                            "items": [
                                {"type": "notes", "ids": ids},
                                {"type": "notes", "ids": [ids[2]]},
                            ]
                        }
                    ),
                    now_ms(),
                ),
            )
    original = aiosqlite.Connection.execute_fetchall
    queries = []

    async def count(conn, sql, *args, **kwargs):
        queries.append(sql)
        return await original(conn, sql, *args, **kwargs)

    monkeypatch.setattr(aiosqlite.Connection, "execute_fetchall", count)
    for allowed in (False, True):
        reader = Notes(domain.store, replace(domain.principal, private_ok=allowed))
        for limit in (5, 10):
            queries.clear()
            hits = (await reader.search("Parent", mode="keyword", limit=limit))["hits"]
            assert len(queries) <= 7 and len(hits) == limit
            expected = [ids[0], ids[1], ids[0]] if allowed else [ids[0], ids[0]]
            for hit in hits:
                assert hit["annotations"][0]["payload"]["items"] == [
                    {"type": "notes", "ids": expected}
                ]


@pytest.mark.parametrize("transactional", [False, True])
async def test_exact_merge_over_body_limit_preserves_each_valid_body(domain, transactional):
    note = await domain.create("one\ntwo")
    current = "a" * 60_000 + "\ntwo"
    incoming = "one\n" + "b" * 60_000
    await domain.edit(note["id"], current, 1)
    if transactional:
        async with domain.store.write() as conn:
            result = await domain.edit_in_transaction(conn, note["id"], incoming, 1)
    else:
        result = await domain.edit(note["id"], incoming, 1)
    assert result["conflict"]
    assert (await domain.get(note["id"]))["body"] == current
    assert (await domain.get(result["conflict_id"]))["body"] == incoming


async def test_racing_rest_edit_retries_merge_against_latest_snapshot(domain, monkeypatch):
    note = await domain.create("one\ntwo")
    original = domain._merge_body
    seen = []

    async def raced(row, *args):
        seen.append(row["version"])
        decision = await original(row, *args)
        if len(seen) == 1:
            await domain.append(note["id"], "third", separator="line")
        return decision

    monkeypatch.setattr(domain, "_merge_body", raced)
    result = await domain.edit(note["id"], "ONE\ntwo", 1)
    assert seen == [1, 2]
    assert result["body"] == "ONE\ntwo\nthird" and result["merged"]


async def test_restore_refuses_unreviewed_new_head(domain):
    note = await domain.create("Original")
    review = await domain.edit(note["id"], "Reviewed", note["version"])
    later = await domain.edit(note["id"], "Newer", review["version"])
    with pytest.raises(Problem) as failure:
        await domain.restore_revision(note["id"], 1, expected_version=review["version"])
    assert failure.value.code == "version_conflict"
    assert (await domain.get(note["id"]))["body"] == "Newer"
    restored = await domain.restore_revision(note["id"], 1, expected_version=later["version"])
    assert restored["body"] == "Original"


async def test_label_selection_is_indexed_and_fenced(domain, monkeypatch):
    from spunto.core import notes

    source = await domain.create("Test #Café_X #café_x/idea `#café_x`")
    await domain.create("Unrelated #caféZX/idea #café_xmore")
    assert (await domain.labels("cafe_x"))["labels"] == [
        {"path": "Café_X", "count": 1, "own_count": 1},
        {"path": "café_x/idea", "count": 1, "own_count": 1},
        {"path": "café_xmore", "count": 1, "own_count": 1},
    ]
    preview = await domain.label_impact("CAFÉ_X", "changed")
    assert preview["notes"] == 1
    assert preview["samples"] == [
        {
            "id": source["id"],
            "before": source["body"],
            "after": "Test #changed #changed/idea `#café_x`",
        }
    ]
    await domain.edit(source["id"], "Updated #café_x", 1)
    with pytest.raises(Problem) as failure:
        await domain.rewrite_label("CAFÉ_X", "changed", expected_revision=preview["revision"])
    assert failure.value.code == "label_changed"
    fresh = await domain.label_impact("CAFÉ_X", "changed")
    seen = []
    rewrite = notes.rewrite_labels

    def track(body, *args):
        seen.append(body)
        return rewrite(body, *args)

    monkeypatch.setattr(notes, "rewrite_labels", track)
    assert await domain.rewrite_label("CAFÉ_X", "changed", expected_revision=fresh["revision"]) == 1
    assert seen == ["Updated #café_x"]


@pytest.mark.parametrize("include_archived", [True, False])
async def test_recent_search_can_page_without_sorting_the_library(domain, include_archived):
    async with domain.store.read() as conn:
        plan = await conn.execute_fetchall(
            "EXPLAIN QUERY PLAN SELECT n.id,n.created_at FROM note n "  # noqa: S608
            "WHERE n.private=0 AND n.trashed_at IS NULL "
            + ("" if include_archived else "AND n.archived_at IS NULL ")
            + "AND (n.created_at,n.id)<(?,?) ORDER BY n.created_at DESC,n.id DESC LIMIT ?",
            (now_ms(), str(uuid.uuid7()), 51),
        )
    assert any("note_recent" in row[3] for row in plan)
    assert all("TEMP B-TREE" not in row[3] for row in plan)


async def test_repeated_flag_keeps_trash_date_version_and_history(domain, monkeypatch):
    async def trashed_at():
        async with domain.store.read() as conn:
            return (await conn.execute_fetchall("SELECT trashed_at FROM note"))[0][0]

    note = await domain.create("Already in the trash")
    events = []
    tick = now_ms()
    monkeypatch.setattr("spunto.core.notes.now_ms", lambda: tick)
    trashed = await domain.flags(note["id"], {"trashed": True, "archived": True})
    since = tick
    revisions = await domain.revisions(note["id"])
    monkeypatch.setattr(domain.store, "emit", lambda *args, **kwargs: events.append(args))
    tick += 3 * 86_400_000
    again = await domain.flags(note["id"], {"trashed": True, "archived": True})
    assert await trashed_at() == since
    assert (again["version"], again["change_seq"]) == (trashed["version"], trashed["change_seq"])
    assert await domain.revisions(note["id"]) == revisions and not events
    # The repeat still settles what a delayed, older change may do.
    stale = await domain.flags(note["id"], {"trashed": False}, {"trashed": tick - 1})
    assert stale["trashed"] is True
    # A real change beside a repeated flag leaves the repeated one's date alone.
    mixed = await domain.flags(note["id"], {"trashed": True, "archived": False})
    assert await trashed_at() == since and mixed["trashed"] and not mixed["archived"]
    assert mixed["version"] > trashed["version"]
    assert "note.trashed" not in [event for event, *_ in events]


async def test_full_note_says_so_instead_of_an_impossible_length(signed_in, domain):
    from datetime import UTC, datetime

    from spunto.core.notes import MAX_BODY

    note = await domain.create("x" * (MAX_BODY - 10))
    path = f"/api/v1/notes/{note['id']}/append"
    refused = await signed_in.client.post(path, json={"text": "y" * 20}, headers=ORIGIN)
    assert refused.status_code == 422 and refused.json()["code"] == "note_full"
    assert "Start a new note" in refused.json()["detail"]
    fits = await signed_in.client.post(path, json={"text": "y" * 8}, headers=ORIGIN)
    assert fits.status_code == 200 and len(fits.json()["body"]) == MAX_BODY
    captured = datetime(2026, 1, 1, 9, tzinfo=UTC)
    entry = {"day": captured.date(), "captured_at": captured}
    daily = await domain.daily_entry(str(uuid.uuid4()), text="First", **entry)
    await domain.append(daily["id"], "z" * (MAX_BODY - 100))
    with pytest.raises(Problem) as failure:
        await domain.daily_entry(str(uuid.uuid4()), text="Later " * 30, **entry)
    assert failure.value.code == "note_full"


async def test_reused_create_key_needs_the_same_request(domain):
    import json

    first = await domain.create("Saved once", op_id="create-key")
    assert await domain.create("Saved once", op_id="create-key") == first
    assert "request_fingerprint" not in first
    for body, options in (("Another thought", {}), ("Saved once", {"private": True})):
        with pytest.raises(Problem) as failure:
            await domain.create(body, op_id="create-key", **options)
        assert (failure.value.status, failure.value.code) == (409, "idempotency_mismatch")
    # Receipts written by earlier versions carry no fingerprint and still replay.
    async with domain.store.write() as conn:
        await conn.execute(
            "UPDATE applied_op SET result=? WHERE op_id='create-key'", (json.dumps(first),)
        )
    assert await domain.create("Anything", op_id="create-key") == first
