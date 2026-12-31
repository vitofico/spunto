"""Real SQLite conformance scenarios for two devices, retries and restores."""

import hashlib
import json
import uuid
from pathlib import Path

import pytest
from test_suggestions import proposal_host as proposal_host

from spunto.auth import tokens
from spunto.auth.tokens import Principal
from spunto.core.notes import Notes, sequence
from spunto.store.db import now_ms

pytestmark = pytest.mark.anyio
PASSWORD = "synthetic device password"
FIXTURES = Path(__file__).parents[2] / "spec" / "fixtures"
OWNER = Principal("test-owner", "session", "Synthetic owner", "full", private_ok=True)


async def signed(server, name="Synthetic phone"):
    if server.services.setup_code:
        await server.client.post(
            "/api/v1/setup", json={"code": server.services.setup_code, "password": PASSWORD}
        )
    response = await server.client.post(
        "/api/v1/auth/devices", json={"password": PASSWORD, "name": name}
    )
    assert response.status_code == 200
    return {"Authorization": "Bearer " + response.json()["token"]}


async def epoch(server):
    return (await server.client.get("/api/v1/meta")).json()["sync_epoch"]


async def push(server, headers, ops, value=None):
    response = await server.client.post(
        "/api/v1/sync/push",
        headers=headers,
        json={"epoch": value or await epoch(server), "ops": ops},
    )
    assert response.status_code == 200, response.text
    return response.json()["results"]


def op(kind, note_id, **fields):
    return {"op_id": str(uuid.uuid4()), "type": kind, "note_id": note_id, **fields}


async def test_password_devices_names_scope_hashes_and_backoff(server):
    headers = await signed(server)
    credential = await tokens.authenticate(server.services.store, headers["Authorization"][7:])
    assert credential.kind == "device" and credential.private_ok
    assert (await server.client.get("/api/v1/credentials", headers=headers)).status_code == 403
    async with server.services.store.read() as conn:
        row = (
            await conn.execute_fetchall("SELECT * FROM credential WHERE id=?", (credential.id,))
        )[0]
        assert row["name"] == "Synthetic phone" and row["client"] == "android"
        assert row["secret_hash"] not in headers["Authorization"]
    for _ in range(5):
        assert (
            await server.client.post(
                "/api/v1/auth/devices", json={"password": "wrong", "name": "Phone"}
            )
        ).status_code == 401
    assert (
        await server.client.post(
            "/api/v1/auth/devices", json={"password": PASSWORD, "name": "Phone"}
        )
    ).status_code == 429


async def test_signing_out_a_device_revokes_only_its_own_credential(server):
    phone, other = await signed(server), await signed(server, "Other phone")
    origin = {"Origin": server.services.settings.public_url}
    assert (await server.client.post("/api/v1/auth/logout", headers=phone)).status_code == 204
    gone = await server.client.post("/api/v1/auth/logout", headers=phone)
    assert gone.status_code == 401 and gone.json()["code"] == "unauthenticated"
    assert (await server.client.get("/api/v1/sync/pull", headers=phone)).status_code == 401
    assert (await server.client.get("/api/v1/sync/pull", headers=other)).status_code == 200
    names = [row["name"] for row in (await server.client.get("/api/v1/credentials")).json()]
    assert "Other phone" in names and "Synthetic phone" not in names
    bad = await server.client.post("/api/v1/auth/logout", headers={"Authorization": "Bearer nope"})
    assert bad.status_code == 401 and bad.headers["content-type"] == "application/problem+json"
    # The owner's browser session still signs out only itself, and needs its Origin to do so.
    assert (await server.client.post("/api/v1/auth/logout")).status_code == 403
    assert (await server.client.post("/api/v1/auth/logout", headers=origin)).status_code == 204
    assert (await server.client.get("/api/v1/sync/pull", headers=other)).status_code == 200


async def test_qr_session_origin_one_use_expiry_and_revocation(server):
    await signed(server)
    assert (await server.client.post("/api/v1/auth/pairing")).status_code == 403
    origin = {"Origin": server.services.settings.public_url}
    grant = (await server.client.post("/api/v1/auth/pairing", headers=origin)).json()
    async with server.services.store.read() as conn:
        row = (await conn.execute_fetchall("SELECT * FROM pairing"))[0]
        assert (
            row["code_hash"] != grant["code"] and row["expires_at"] - row["created_at"] == 300_000
        )
    body = {"code": grant["code"], "name": "Paired phone"}
    assert (await server.client.post("/api/v1/auth/pairing/exchange", json=body)).status_code == 200
    assert (await server.client.post("/api/v1/auth/pairing/exchange", json=body)).json()[
        "code"
    ] == "invalid_pairing_code"
    grant = (await server.client.post("/api/v1/auth/pairing", headers=origin)).json()
    async with server.services.store.write() as conn:
        await conn.execute("UPDATE pairing SET expires_at=?", (now_ms() - 1,))
    assert (
        await server.client.post(
            "/api/v1/auth/pairing/exchange", json={**body, "code": grant["code"]}
        )
    ).status_code == 401
    grant = (await server.client.post("/api/v1/auth/pairing", headers=origin)).json()
    await server.client.post("/api/v1/auth/logout", headers=origin)
    assert (
        await server.client.post(
            "/api/v1/auth/pairing/exchange", json={**body, "code": grant["code"]}
        )
    ).status_code == 401


async def test_push_order_partial_failures_atomic_retries_and_namespace(server):
    first, second = await signed(server), await signed(server, "Second phone")
    note_id = str(uuid.uuid7())
    create = op("note.create", note_id, body="synthetic #sync", private=True)
    results = await push(
        server,
        first,
        [
            create,
            op("note.update", note_id, base_version=1, body="updated #sync"),
            {"op_id": "bad", "type": "note.create"},
            op("note.flags", note_id, pinned=True, at=now_ms()),
        ],
    )
    assert [r["status"] for r in results] == ["applied", "applied", "rejected", "applied"]
    assert results[-1]["version"] == 3 and results[-1]["note"]["private"]
    duplicate = (await push(server, first, [create]))[0]
    assert duplicate["status"] == "duplicate" and duplicate["original"]["version"] == 1
    assert (await push(server, second, [create]))[0]["code"] == "id_conflict"
    async with server.services.store.read() as conn:
        assert (await conn.execute_fetchall("SELECT count(*) FROM note"))[0][0] == 1
        assert (await conn.execute_fetchall("SELECT count(*) FROM applied_op"))[0][0] == 3
    huge = (
        await push(server, first, [op("note.update", note_id, base_version=3, body="x" * 100001)])
    )[0]
    assert huge["code"] == "too_large"
    response = await server.client.post(
        "/api/v1/sync/push",
        headers=first,
        json={"epoch": await epoch(server), "ops": [create] * 101},
    )
    assert response.status_code == 422


@pytest.mark.parametrize(
    "scenario",
    json.loads((FIXTURES / "sync-scenarios.json").read_text())["scenarios"],
    ids=lambda row: row["name"],
)
async def test_two_offline_devices_shared_scenarios(server, scenario):
    first, second = await signed(server), await signed(server, "Second phone")
    note_id = str(uuid.uuid7())
    await push(server, first, [op("note.create", note_id, body=scenario["base"])])
    await push(server, first, [op("note.update", note_id, base_version=1, body=scenario["server"])])
    update = op("note.update", note_id, base_version=1, body=scenario["incoming"])
    result = (await push(server, second, [update]))[0]
    assert result["status"] == scenario["status"]
    # A retry of a conflicting write must not produce a second copy.
    repeated = (await push(server, second, [update]))[0]
    assert (
        repeated["status"] == "duplicate" and repeated["original"]["status"] == scenario["status"]
    )
    async with server.services.store.read() as conn:
        assert sorted(
            row[0] for row in await conn.execute_fetchall("SELECT body FROM note")
        ) == sorted(scenario["bodies"])


async def test_coalesced_base_revert_is_preserved_and_conflict_retry_is_idempotent(server):
    first, second = await signed(server), await signed(server, "Offline phone")
    note_id = str(uuid.uuid7())
    await push(server, first, [op("note.create", note_id, body="A")])
    await push(server, first, [op("note.update", note_id, base_version=1, body="B")])
    await push(server, first, [op("note.update", note_id, base_version=2, body="C")])
    update = op("note.update", note_id, base_version=2, body="A")
    result = (await push(server, second, [update]))[0]
    assert result["status"] == "conflict" and result["note"]["body"] == "A"
    repeated = (await push(server, second, [update]))[0]
    assert repeated["status"] == "duplicate"
    assert repeated["original"]["conflict_id"] == result["conflict_id"]
    async with server.services.store.read() as conn:
        assert sorted(row[0] for row in await conn.execute_fetchall("SELECT body FROM note")) == [
            "A",
            "C",
        ]


async def test_flags_use_action_time_and_clamp_future_clock(server):
    headers = await signed(server)
    note_id, now = str(uuid.uuid7()), now_ms()
    await push(server, headers, [op("note.create", note_id, body="Flags")])
    await push(server, headers, [op("note.flags", note_id, archived=True, at=now - 1000)])
    newer = (
        await push(server, headers, [op("note.flags", note_id, archived=False, at=now - 500)])
    )[0]
    older = (
        await push(server, headers, [op("note.flags", note_id, archived=True, at=now - 2000)])
    )[0]
    assert not older["note"]["archived"] and older["version"] == newer["version"]
    await push(server, headers, [op("note.flags", note_id, pinned=True, at=now + 1_000_000)])
    async with server.services.store.read() as conn:
        assert (await conn.execute_fetchall("SELECT pinned_clock FROM note"))[0][0] <= now_ms()


async def test_pull_pages_disabled_plugin_rows_private_notes_gzip_and_tombstones(server):
    headers = await signed(server)
    domain = Notes(server.services.store, OWNER)
    first = await domain.create("Private replica", private=True)
    second = await domain.create("Trashed replica")
    await domain.flags(second["id"], {"trashed": True})
    async with server.services.store.write() as conn:
        await conn.execute(
            "INSERT INTO annotation(plugin_id,note_id,kind,payload,change_seq,updated_at) "
            "VALUES ('tasks',?,'member:tasks',?,?,?)",
            (first["id"], '{"value":true}', await sequence(conn), now_ms()),
        )
        await conn.execute(
            "INSERT INTO suggestion(id,plugin_id,note_id,note_version,action,payload,confidence,"
            "reason,status,model,change_seq,created_at,decided_at,decided_by) "
            "VALUES (?, 'tasks', ?,1,'append_text',?,NULL,'',"
            "'pending',NULL,?,?,NULL,NULL)",
            (str(uuid.uuid7()), first["id"], '{"text":"Proposed"}', await sequence(conn), now_ms()),
        )
    plain = await server.client.get(
        "/api/v1/sync/pull?limit=2", headers={**headers, "Accept-Encoding": "identity"}
    )
    response = await server.client.get("/api/v1/sync/pull?limit=2", headers=headers)
    assert response.headers["content-encoding"] == "gzip"
    page = response.json()
    assert "content-encoding" not in plain.headers and plain.content == response.content
    assert plain.content == json.dumps(page, ensure_ascii=False, separators=(",", ":")).encode()
    assert len(page["items"]) == 2 and page["has_more"]
    following = (
        await server.client.get(
            "/api/v1/sync/pull", params={"cursor": page["cursor"]}, headers=headers
        )
    ).json()
    assert {item["kind"] for item in following["items"]} == {"annotation", "suggestion"}
    assert page["items"][0]["data"]["private"] and page["items"][1]["data"]["trashed"]
    await domain.flags(first["id"], {"trashed": True})
    await domain.delete(first["id"])
    deleted = (
        await server.client.get(
            "/api/v1/sync/pull", params={"cursor": following["cursor"]}, headers=headers
        )
    ).json()
    assert [item["data"]["kind"] for item in deleted["items"]] == [
        "suggestion",
        "annotation",
        "note",
    ]
    assert all(item["kind"] == "tombstone" for item in deleted["items"])
    assert (
        await server.client.get("/api/v1/sync/pull", params={"cursor": "bad"}, headers=headers)
    ).status_code == 422
    assert (
        await server.client.get(
            "/api/v1/sync/pull", params={"cursor": await epoch(server) + ".999999"}, headers=headers
        )
    ).status_code == 422


async def test_final_pull_page_passes_sequence_numbers_without_rows(server):
    headers = await signed(server)
    await Notes(server.services.store, OWNER).create("Synthetic synced note")
    async with server.services.store.write() as conn:  # what a plugin switch does
        await conn.execute("UPDATE meta SET value=CAST(value AS INTEGER)+1 WHERE key='change_seq'")
    page = (await server.client.get("/api/v1/sync/pull", headers=headers)).json()
    wait = (
        await server.client.get(
            "/api/v1/changes/wait",
            params={"cursor": page["cursor"], "plugins_rev": page["plugins_rev"], "timeout": 0},
            headers=headers,
        )
    ).json()
    assert wait["changed"] is False and wait["cursor"] == page["cursor"]
    again = (
        await server.client.get(
            "/api/v1/sync/pull", params={"cursor": page["cursor"]}, headers=headers
        )
    ).json()
    assert again["items"] == [] and again["cursor"] == page["cursor"]


async def test_sync_requires_device_and_epoch_restore_recovers_without_loss(server):
    headers = await signed(server)
    assert (await server.client.get("/api/v1/sync/pull")).status_code == 403
    old_epoch = await epoch(server)
    note_id = str(uuid.uuid7())
    await push(server, headers, [op("note.create", note_id, body="server restored text")])
    async with server.services.store.write() as conn:
        await conn.execute("UPDATE meta SET value='00000000' WHERE key='sync_epoch'")
    response = await server.client.post(
        "/api/v1/sync/push", headers=headers, json={"epoch": old_epoch, "ops": []}
    )
    assert response.status_code == 409 and response.json()["code"] == "resync_required"
    assert (
        await server.client.get(
            "/api/v1/sync/pull", headers=headers, params={"cursor": old_epoch + ".0"}
        )
    ).status_code == 409
    missing = str(uuid.uuid7())
    response = await server.client.post(
        "/api/v1/sync/reconcile",
        headers=headers,
        json={
            "epoch": "00000000",
            "notes": [
                {
                    "id": value,
                    "body_hash": hashlib.sha256(b"device survivor").hexdigest(),
                    "updated_at": "2099-01-01T00:00:00Z",
                }
                for value in [note_id, missing]
            ],
        },
    )
    assert response.json()["restore_ids"] == [note_id, missing]
    restored = await push(
        server,
        headers,
        [
            op("note.restore", note_id, body="device survivor", base_version=8),
            op("note.restore", missing, body="missing survivor"),
        ],
        "00000000",
    )
    assert [result["status"] for result in restored] == ["conflict", "applied"]
    async with server.services.store.read() as conn:
        assert sorted(row[0] for row in await conn.execute_fetchall("SELECT body FROM note")) == [
            "device survivor",
            "missing survivor",
            "server restored text",
        ]


async def test_sync_wire_golden(server, monkeypatch):
    """The Android DTO suite reads these exact, synthetic server payloads."""
    import os

    from spunto.api import sync
    from spunto.core import notes

    headers = await signed(server)
    moment = 1760000000000
    monkeypatch.setattr(sync, "now_ms", lambda: moment)
    monkeypatch.setattr(notes, "now_ms", lambda: moment)
    async with server.services.store.write() as conn:
        await conn.execute("UPDATE meta SET value='00000000' WHERE key='sync_epoch'")
        await conn.execute("UPDATE meta SET value='0' WHERE key IN ('change_seq','plugins_rev')")
    note_id = "01920000-0000-7000-8000-000000000001"
    operation = {
        "op_id": "00000000-0000-4000-8000-000000000001",
        "type": "note.create",
        "note_id": note_id,
        "body": "Synthetic offline note #fixture",
        "created_at": moment,
    }
    push_body = {"epoch": "00000000", "ops": [operation]}
    pushed = await server.client.post("/api/v1/sync/push", headers=headers, json=push_body)
    pulled = await server.client.get("/api/v1/sync/pull", headers=headers)
    reconcile_body = {
        "epoch": "00000000",
        "notes": [
            {
                "id": note_id,
                "body_hash": hashlib.sha256(operation["body"].encode()).hexdigest(),
                "updated_at": "2025-10-09T08:53:20.000Z",
            }
        ],
    }
    reconciled = await server.client.post(
        "/api/v1/sync/reconcile", headers=headers, json=reconcile_body
    )
    actual = {
        "format": 1,
        "synthetic": True,
        "push_request": push_body,
        "push_response": pushed.json(),
        "pull_response": pulled.json(),
        "reconcile_request": reconcile_body,
        "reconcile_response": reconciled.json(),
    }
    duplicate = await server.client.post("/api/v1/sync/push", headers=headers, json=push_body)
    copy_id = "01920000-0000-7000-8000-000000000002"
    monkeypatch.setattr(notes.uuid, "uuid7", lambda: uuid.UUID(copy_id))
    first_edit = {
        **operation,
        "op_id": "00000000-0000-4000-8000-000000000002",
        "type": "note.update",
        "base_version": 1,
        "body": operation["body"] + "\nServer append",
    }
    await server.client.post(
        "/api/v1/sync/push", headers=headers, json={"epoch": "00000000", "ops": [first_edit]}
    )
    merge_edit = {
        **first_edit,
        "op_id": "00000000-0000-4000-8000-000000000003",
        "body": "Synthetic OFFLINE note #fixture",
    }
    merged = await server.client.post(
        "/api/v1/sync/push", headers=headers, json={"epoch": "00000000", "ops": [merge_edit]}
    )
    conflict_edit = {
        **first_edit,
        "op_id": "00000000-0000-4000-8000-000000000004",
        "base_version": 2,
        "body": "Phone conflicting text",
    }
    conflicted = await server.client.post(
        "/api/v1/sync/push", headers=headers, json={"epoch": "00000000", "ops": [conflict_edit]}
    )
    rejected = await server.client.post(
        "/api/v1/sync/push",
        headers=headers,
        json={
            "epoch": "00000000",
            "ops": [{"op_id": "00000000-0000-4000-8000-000000000005", "type": "unsupported"}],
        },
    )
    async with server.services.store.write() as conn:
        await conn.execute(
            "INSERT INTO annotation(plugin_id,note_id,kind,payload,change_seq,updated_at) "
            "VALUES ('tasks',?,'member:tasks',?,?,?)",
            (note_id, '{"value":true}', await sequence(conn), moment),
        )
        await conn.execute(
            "INSERT INTO suggestion(id,plugin_id,note_id,note_version,action,payload,confidence,"
            "reason,status,model,change_seq,created_at,decided_at,decided_by) "
            "VALUES (?, 'tasks', ?,3,'append_text',?,NULL,'',"
            "'pending',NULL,?,?,NULL,NULL)",
            (
                "01920000-0000-7000-8000-000000000003",
                note_id,
                '{"text":"Proposal"}',
                await sequence(conn),
                moment,
            ),
        )
    outputs = await server.client.get(
        "/api/v1/sync/pull", headers=headers, params={"cursor": "00000000.4"}
    )
    domain = Notes(server.services.store, OWNER)
    await domain.flags(note_id, {"trashed": True})
    await domain.delete(note_id)
    tombstones = await server.client.get(
        "/api/v1/sync/pull", headers=headers, params={"cursor": outputs.json()["cursor"]}
    )
    actual.update(
        push_duplicate_response=duplicate.json(),
        push_merged_response=merged.json(),
        push_conflict_response=conflicted.json(),
        push_rejected_response=rejected.json(),
        pull_plugins_response=outputs.json(),
        pull_tombstone_response=tombstones.json(),
    )
    target = FIXTURES / "sync-api.json"
    if os.environ.get("UPDATE_SPUNTO_SYNC_FIXTURES") == "1":
        target.write_text(json.dumps(actual, ensure_ascii=False, indent=2) + "\n")
    assert actual == json.loads(target.read_text())


async def test_operation_failure_rolls_back_domain_receipt_and_change_sequence(server, monkeypatch):
    from spunto.api import sync
    from spunto.api.errors import Problem

    headers = await signed(server)
    failed_id, accepted_id = str(uuid.uuid7()), str(uuid.uuid7())
    original = sync.apply
    async with server.services.store.read() as conn:
        before = int(
            (await conn.execute_fetchall("SELECT value FROM meta WHERE key='change_seq'"))[0][0]
        )

    async def failing_after_write(conn, domain, operation):
        result = await original(conn, domain, operation)
        if operation.note_id == failed_id:
            raise Problem(422, "synthetic_failure", "Synthetic transactional failure.")
        return result

    monkeypatch.setattr(sync, "apply", failing_after_write)
    results = await push(
        server,
        headers,
        [
            op("note.create", failed_id, body="Rolled back"),
            op("note.create", accepted_id, body="Committed"),
        ],
    )
    assert [result["status"] for result in results] == ["rejected", "applied"]
    async with server.services.store.read() as conn:
        assert [row[0] for row in await conn.execute_fetchall("SELECT id FROM note")] == [
            accepted_id
        ]
        assert (await conn.execute_fetchall("SELECT count(*) FROM applied_op"))[0][0] == 1
        assert (await conn.execute_fetchall("SELECT value FROM meta WHERE key='change_seq'"))[0][
            0
        ] == str(before + 1)


async def test_pull_byte_budget_and_changes_during_paging(server):
    headers = await signed(server)
    ids = [str(uuid.uuid7()) for _ in range(7)]
    await push(server, headers, [op("note.create", note_id, body="界" * 100000) for note_id in ids])
    first = (await server.client.get("/api/v1/sync/pull", headers=headers)).json()
    assert len(first["items"]) == 6 and first["has_more"]
    assert len(json.dumps(first, ensure_ascii=False).encode()) < 2_000_000
    updated = (
        await push(
            server,
            headers,
            [op("note.update", ids[0], body="Changed during paging", base_version=1)],
        )
    )[0]
    following = (
        await server.client.get(
            "/api/v1/sync/pull", headers=headers, params={"cursor": first["cursor"]}
        )
    ).json()
    assert [item["data"]["id"] for item in following["items"]] == [ids[-1], ids[0]]
    assert following["items"][-1]["data"]["version"] == updated["version"]


async def test_offline_suggestions_append_and_replace_use_latest_note_and_receipts(
    server, proposal_host
):
    from spunto.core.suggestions import suggest
    from spunto.host.runtime import Ctx

    headers = await signed(server)
    host = proposal_host
    domain = Notes(server.services.store, OWNER)
    note = await domain.create("one\ntwo")
    proposal = await suggest(
        Ctx(host, "proposals"), note["id"], "replace_body", {"body": "one\nTWO"}, note_version=1
    )
    await domain.edit(note["id"], "ONE\ntwo", 1)
    result = (
        await push(
            server,
            headers,
            [
                {
                    "op_id": str(uuid.uuid4()),
                    "type": "suggestion.decide",
                    "suggestion_id": proposal["id"],
                    "decision": "accept",
                }
            ],
        )
    )[0]
    assert result["status"] == "merged" and result["note"]["body"] == "ONE\nTWO"
    append = await suggest(
        Ctx(host, "proposals"),
        note["id"],
        "append_text",
        {"text": "Owner approved"},
        note_version=result["version"],
    )
    decision = {
        "op_id": str(uuid.uuid4()),
        "type": "suggestion.decide",
        "suggestion_id": append["id"],
        "decision": "accept",
    }
    assert (await push(server, headers, [decision]))[0]["note"][
        "body"
    ] == "ONE\nTWO\n\nOwner approved"
    assert (await push(server, headers, [decision]))[0]["status"] == "duplicate"


@pytest.mark.parametrize(
    ("remote_edit", "reviewed_version", "expected_status"),
    [(False, 1, "applied"), (True, 1, "rejected"), (False, 2, "rejected")],
)
async def test_offline_reviewed_replacement_requires_matching_live_comparison(
    server, proposal_host, remote_edit, reviewed_version, expected_status
):
    from spunto.core.suggestions import suggest
    from spunto.host.runtime import Ctx

    headers = await signed(server)
    domain = Notes(server.services.store, OWNER)
    note = await domain.create("one\ntwo")
    proposal = await suggest(
        Ctx(proposal_host, "proposals"),
        note["id"],
        "replace_body",
        {"body": "one\nTWO"},
        note_version=1,
    )
    if remote_edit:
        await domain.edit(note["id"], "ONE\ntwo", 1)
    decision = {
        "op_id": str(uuid.uuid4()),
        "type": "suggestion.decide",
        "suggestion_id": proposal["id"],
        "decision": "accept",
        "reviewed_version": reviewed_version,
    }
    result = (await push(server, headers, [decision]))[0]
    assert result["status"] == expected_status
    if expected_status == "applied":
        assert result["note"]["body"] == "one\nTWO"
        assert (await push(server, headers, [decision]))[0]["status"] == "duplicate"
    else:
        assert result["code"] == "suggestion_stale"
        unchanged = await domain.get(note["id"])
        assert unchanged["body"] == ("ONE\ntwo" if remote_edit else "one\ntwo")
        assert unchanged["version"] == (2 if remote_edit else 1)


async def test_legacy_link_sync_uses_neutral_caption_and_rechecks_destination(server):
    headers = await signed(server)
    host = server.services.host
    await host.enable("links", permissions=host.manifests["links"]["permissions"])
    domain = Notes(host.store, OWNER)
    source = await domain.create("Source note")
    destination = await domain.create("Original link title")
    pill = await host.invoke_command(
        "links", "link", {"note_id": source["id"], "target_id": destination["id"]}, principal=OWNER
    )
    suggestion_id = pill["suggestion_id"]
    async with host.store.write() as conn:
        await conn.execute(
            "UPDATE suggestion SET payload=? WHERE id=?",
            (json.dumps({"text": f"[Original link title](/n/{destination['id']})"}), suggestion_id),
        )

    async def wire_suggestion():
        response = await server.client.get("/api/v1/sync/pull", headers=headers)
        assert response.status_code == 200
        return next(
            item["data"]
            for item in response.json()["items"]
            if item["kind"] == "suggestion" and item["data"]["id"] == suggestion_id
        )

    assert (await wire_suggestion())["payload"] == {
        "text": f"[Linked note](/n/{destination['id']})"
    }
    await domain.flags(destination["id"], {"trashed": True})
    redacted = await wire_suggestion()
    assert redacted["status"] == "superseded" and redacted["payload"] == {}
    result = await push(
        server,
        headers,
        [
            {
                "op_id": str(uuid.uuid4()),
                "type": "suggestion.decide",
                "suggestion_id": suggestion_id,
                "decision": "accept",
            }
        ],
    )
    assert result[0]["status"] == "rejected" and result[0]["code"] == "not_found"
    assert (await domain.get(source["id"]))["version"] == source["version"]


async def test_restore_reconcile_flag_only_change_and_preserve_newer_server_flags(server):
    from spunto.core.notes import iso

    headers = await signed(server)
    note_id, now = str(uuid.uuid7()), now_ms()
    await push(server, headers, [op("note.create", note_id, body="Unchanged text")])
    local = (
        await push(
            server, headers, [op("note.flags", note_id, archived=True, private=True, at=now)]
        )
    )[0]["note"]
    # A synthetic old-backup state has the same body and older flags/version.
    async with server.services.store.write() as conn:
        await conn.execute(
            "UPDATE note SET version=1,archived_at=NULL,private=0,archived_clock=0,"
            "private_clock=0,updated_at=? WHERE id=?",
            (now - 1000, note_id),
        )
        await conn.execute("DELETE FROM note_revision WHERE note_id=? AND version>1", (note_id,))
        await conn.execute("UPDATE meta SET value='00000000' WHERE key='sync_epoch'")
    manifest = {
        "epoch": "00000000",
        "notes": [
            {"id": note_id, "body_hash": local["body_hash"], "updated_at": local["updated_at"]}
        ],
    }
    assert (
        await server.client.post("/api/v1/sync/reconcile", headers=headers, json=manifest)
    ).json()["restore_ids"] == [note_id]
    # A device can edit within the same millisecond. Hash disagreement needs a restore.
    manifest["notes"][0].update(updated_at=iso(now - 1000), body_hash="0" * 64)
    equal_time = await server.client.post("/api/v1/sync/reconcile", headers=headers, json=manifest)
    assert equal_time.json()["restore_ids"] == [note_id]
    manifest["notes"][0].update(updated_at=local["updated_at"], body_hash=local["body_hash"])
    restored = (
        await push(
            server,
            headers,
            [
                op(
                    "note.restore",
                    note_id,
                    body=local["body"],
                    base_version=local["version"],
                    archived=True,
                    private=True,
                    archived_at=now,
                    private_at=now,
                )
            ],
            "00000000",
        )
    )[0]["note"]
    assert restored["archived"] and restored["private"]
    assert restored["flag_times"]["archived"] == now
    newer = (
        await push(
            server, headers, [op("note.flags", note_id, archived=False, at=now_ms())], "00000000"
        )
    )[0]["note"]
    old = (
        await push(
            server,
            headers,
            [
                op(
                    "note.restore",
                    note_id,
                    body=local["body"],
                    archived=True,
                    private=True,
                    archived_at=now - 1,
                    private_at=now,
                )
            ],
            "00000000",
        )
    )[0]["note"]
    assert not old["archived"] and old["private"]
    assert old["flag_times"]["archived"] == newer["flag_times"]["archived"]
    manifest["notes"][0]["updated_at"] = iso(now - 2000)
    assert (
        await server.client.post("/api/v1/sync/reconcile", headers=headers, json=manifest)
    ).json()["restore_ids"] == []


async def test_restore_respects_known_purge_but_recovers_when_backup_lacks_tombstone(server):
    headers = await signed(server)
    domain = Notes(server.services.store, OWNER)
    note = await domain.create("Synthetic purge")
    await domain.flags(note["id"], {"trashed": True})
    await domain.delete(note["id"])
    manifest = {
        "epoch": await epoch(server),
        "notes": [
            {"id": note["id"], "body_hash": note["body_hash"], "updated_at": note["updated_at"]}
        ],
    }
    assert (
        await server.client.post("/api/v1/sync/reconcile", headers=headers, json=manifest)
    ).json()["restore_ids"] == []
    restore = op("note.restore", note["id"], body=note["body"])
    assert (await push(server, headers, [restore]))[0]["code"] == "not_found"
    async with server.services.store.write() as conn:
        await conn.execute("DELETE FROM tombstone WHERE kind='note' AND id=?", (note["id"],))
    assert (
        await server.client.post("/api/v1/sync/reconcile", headers=headers, json=manifest)
    ).json()["restore_ids"] == [note["id"]]
    assert (await push(server, headers, [restore]))[0]["status"] == "applied"


async def test_restore_keeps_machine_and_origin_provenance_without_ai_feedback(server):
    headers = await signed(server)
    machine_id, owner_id = str(uuid.uuid7()), str(uuid.uuid7())
    results = await push(
        server,
        headers,
        [
            op(
                "note.restore",
                machine_id,
                body="Synthetic saved Ask answer",
                source={"kind": "plugin", "ref": "ask"},
                machine=True,
                origin="plugin",
            ),
            op(
                "note.restore",
                owner_id,
                body="Synthetic owner note",
                source={"kind": "android"},
                machine=False,
                origin="owner",
            ),
            op(
                "note.restore",
                str(uuid.uuid7()),
                body="Invalid machine",
                machine=True,
                origin="owner",
            ),
            op(
                "note.restore",
                str(uuid.uuid7()),
                body="Missing metadata",
                source={"kind": "plugin", "ref": "ask"},
            ),
        ],
    )
    assert [result["status"] for result in results] == [
        "applied",
        "applied",
        "rejected",
        "rejected",
    ]
    assert results[0]["note"]["machine"] and results[0]["note"]["origin"] == "plugin"
    assert not results[1]["note"]["machine"] and results[1]["note"]["origin"] == "owner"
    async with server.services.store.read() as conn:
        assert (
            await conn.execute_fetchall("SELECT machine,origin FROM note WHERE id=?", (machine_id,))
        )[0][:] == (1, "plugin")
        assert not await conn.execute_fetchall(
            "SELECT id FROM job WHERE plugin_id='core' AND kind='embed' AND note_id=?",
            (machine_id,),
        )
    adopted = (
        await push(
            server,
            headers,
            [op("note.update", machine_id, base_version=1, body="Owner adopted and edited")],
        )
    )[0]
    assert not adopted["note"]["machine"] and adopted["note"]["origin"] == "plugin"


async def test_latest_agent_actor_round_trips_rest_sync_and_owner_adoption(server):
    headers = await signed(server)
    response = await server.client.post(
        "/api/v1/notes",
        headers={"Origin": server.services.settings.public_url},
        json={"body": "Synthetic owner note"},
    )
    assert response.status_code == 201
    note = response.json()
    assert note["origin"] == "owner" and not note["updated_via_agent"]
    _, token = await tokens.create(
        server.services.store, name="Synthetic agent", client="script", scope="write"
    )
    edited = await server.client.patch(
        f"/api/v1/notes/{note['id']}",
        headers={"Authorization": f"Bearer {token}", "If-Match": '"1"'},
        json={"body": "Synthetic owner note with an agent edit"},
    )
    assert edited.status_code == 200
    assert edited.json()["updated_via_agent"] and edited.json()["origin"] == "owner"
    agent_pull = (await server.client.get("/api/v1/sync/pull", headers=headers)).json()
    assert agent_pull["items"][0]["data"]["updated_via_agent"]
    adopted = (
        await push(
            server,
            headers,
            [op("note.update", note["id"], base_version=2, body="Owner adopted and edited")],
        )
    )[0]
    assert not adopted["note"]["updated_via_agent"]
    owner_pull = (
        await server.client.get(
            "/api/v1/sync/pull", headers=headers, params={"cursor": agent_pull["cursor"]}
        )
    ).json()
    assert not owner_pull["items"][0]["data"]["updated_via_agent"]
    assert not (await server.client.get(f"/api/v1/notes/{note['id']}")).json()["updated_via_agent"]


async def test_explicit_machine_adoption_preserves_private_text_authorship_and_syncs(server):
    phone = await signed(server)
    client, store = server.client, server.services.store
    note_id = str(uuid.uuid7())
    [restored] = await push(
        server,
        phone,
        [
            op(
                "note.restore",
                note_id,
                body="# Synthetic generated note\n\n#example",
                private=True,
                source={"kind": "plugin", "ref": "ask"},
                machine=True,
                origin="plugin",
            ),
        ],
    )
    assert restored["status"] == "applied"
    host_manifest = (await client.get("/api/v1/plugins/manifest", headers=phone)).json()
    assert "note_adoption" in host_manifest["features"]
    assert all(p["id"] != "agent-inbox" for p in host_manifest["plugins"])
    _, token = await tokens.create(
        store, name="Synthetic agent", client="script", scope="write", private_ok=True
    )
    pat = {"Authorization": f"Bearer {token}"}
    note_path = f"/api/v1/notes/{note_id}"
    appended = await client.post(note_path + "/append", headers=pat, json={"text": "Agent edit"})
    assert appended.status_code == 200, appended.text
    before = appended.json()
    assert before["machine"] and before["updated_via_agent"]
    seed = (await client.get("/api/v1/sync/pull", headers=phone)).json()
    payload = {"base_version": before["version"]}
    adopted = note_path + "/adopt"
    assert (await client.post(adopted, headers=pat, json=payload)).status_code == 403
    assert (await client.post(adopted, json=payload)).status_code == 403
    assert (
        await client.post(adopted, headers=phone, json={"base_version": True})
    ).status_code == 422
    stale = await client.post(adopted, headers=phone, json={"base_version": 1})
    assert stale.status_code == 409 and stale.json()["code"] == "version_conflict"
    response = await client.post(adopted, headers=phone, json=payload)
    assert response.status_code == 200, response.text
    after = response.json()
    assert not after["machine"] and after["version"] == before["version"] + 1
    for field in ("body", "title", "source", "origin", "updated_via_agent", "private"):
        assert after[field] == before[field], field
    assert (await client.post(adopted, headers=pat, json=payload)).status_code == 403
    assert (await client.post(adopted, headers=phone, json=payload)).status_code == 409
    repeated = await client.post(adopted, headers=phone, json={"base_version": after["version"]})
    assert repeated.status_code == 409 and repeated.json()["code"] == "note_not_machine_written"
    synced = (
        await client.get("/api/v1/sync/pull", headers=phone, params={"cursor": seed["cursor"]})
    ).json()
    [item] = [item for item in synced["items"] if item["kind"] == "note"]
    assert item["data"]["id"] == note_id and not item["data"]["machine"]
    assert item["data"]["updated_via_agent"] and item["data"]["private"]
    await client.post(note_path + "/append", headers=pat, json={"text": "Another agent edit"})
    history = (await client.get(note_path + "/revisions", headers=phone)).json()
    assert [entry["change_kind"] for entry in history] == ["append", "adopt", "append", "create"]
    assert history[1]["body"] == history[2]["body"] == before["body"]
    assert history[1]["changed_by"] != history[2]["changed_by"]


async def test_agent_acceptance_syncs_membership_and_agent_edit_syncs_removal(server):
    phone = await signed(server)
    client, store = server.client, server.services.store
    plugin = "/api/v1/plugins/agent-inbox"
    origin = {"Origin": server.services.settings.public_url}
    enabled = await client.post(
        plugin + "/enable", headers=origin, json={"permissions": ["notes.read", "annotate"]}
    )
    assert enabled.status_code == 200, enabled.text
    assert (
        "agent_review_versioned"
        in (await client.get("/api/v1/plugins/manifest", headers=phone)).json()["features"]
    )
    _, token = await tokens.create(store, name="Synthetic agent", client="script", scope="write")
    pat = {"Authorization": f"Bearer {token}"}
    draft = await client.post("/api/v1/notes", headers=pat, json={"body": "Synthetic draft"})
    assert draft.status_code == 201, draft.text
    note = draft.json()
    seed = (await client.get("/api/v1/sync/pull", headers=phone)).json()
    receipt = await client.post(
        plugin + "/commands/mark-reviewed",
        headers={**phone, "Accept-Language": "it"},
        json={"note_id": note["id"], "base_version": note["version"]},
    )
    assert receipt.status_code == 200 and receipt.json()["text"] == "Nota accettata"
    reviewed = (
        await client.get("/api/v1/sync/pull", headers=phone, params={"cursor": seed["cursor"]})
    ).json()
    [membership] = reviewed["items"]
    identity = f"agent-inbox/{note['id']}/member:reviewed"
    assert membership["kind"] == "annotation" and membership["data"]["id"] == identity
    changed = await client.post(
        f"/api/v1/notes/{note['id']}/append", headers=pat, json={"text": "New unreviewed text"}
    )
    assert changed.status_code == 200
    pending = (
        await client.get("/api/v1/sync/pull", headers=phone, params={"cursor": reviewed["cursor"]})
    ).json()
    assert any(
        change["kind"] == "tombstone" and change["data"]["id"] == identity
        for change in pending["items"]
    )
    inbox = await client.get("/api/v1/notes?view=agent-inbox/reviewed", headers=phone)
    assert [n["id"] for n in inbox.json()["notes"]] == [note["id"]]


@pytest.mark.parametrize("kind", ["note.create", "note.restore"])
@pytest.mark.parametrize("clock_field", ["private_at", "at", "created_at"])
async def test_private_offline_insertion_does_not_defeat_later_unprivate_action(
    server, kind, clock_field
):
    headers = await signed(server)
    note_id, now = str(uuid.uuid7()), now_ms()
    created, changed = now - 10_000, now - 1_000
    insertion = op(
        kind, note_id, body="Synthetic offline privacy", private=True, created_at=created
    )
    insertion[clock_field] = created
    results = await push(
        server, headers, [insertion, op("note.flags", note_id, private=False, at=changed)]
    )
    assert [result["status"] for result in results] == ["applied", "applied"]
    assert results[0]["note"]["flag_times"]["private"] == created
    assert not results[1]["note"]["private"]
    assert results[1]["note"]["flag_times"]["private"] == changed
    async with server.services.store.read() as conn:
        row = (
            await conn.execute_fetchall(
                "SELECT private,private_clock FROM note WHERE id=?", (note_id,)
            )
        )[0]
        assert tuple(row) == (0, changed)


async def test_offline_accept_undo_order_replay_and_revision_refusal(server, proposal_host):
    from spunto.host.runtime import Ctx

    headers = await signed(server)
    domain = Notes(server.services.store, OWNER)
    note = await domain.create("Original body")
    proposal = await Ctx(proposal_host, "proposals").notes.suggest(
        note["id"], "append_text", {"text": "Approved addition"}
    )
    accept, undo = [
        {
            "op_id": str(uuid.uuid4()),
            "type": "suggestion.decide",
            "suggestion_id": proposal["id"],
            "decision": decision,
        }
        for decision in ("accept", "undo")
    ]
    first = await push(server, headers, [accept, undo])
    assert [r["status"] for r in first] == ["applied", "applied"]
    assert first[0]["note"]["body"] == "Original body\n\nApproved addition"
    assert first[1]["note"]["body"] == note["body"]
    replay = await push(server, headers, [accept, undo])
    assert [r["status"] for r in replay] == ["duplicate", "duplicate"]
    assert [r["original"] for r in replay] == [
        {k: v for k, v in result.items() if k != "op_id"} for result in first
    ]

    proposal = await Ctx(proposal_host, "proposals").notes.suggest(
        note["id"], "add_label", {"path": "example"}
    )
    for decision in (accept, undo):
        decision.update(op_id=str(uuid.uuid4()), suggestion_id=proposal["id"])
    accepted = (await push(server, headers, [accept]))[0]
    await domain.edit(note["id"], "Independent edit\n#example", accepted["version"])
    refused = (await push(server, headers, [undo]))[0]
    assert refused["status"] == "rejected" and refused["code"] == "suggestion_undo_stale"
    assert (await domain.get(note["id"]))["body"] == "Independent edit\n#example"


async def test_restore_without_base_of_a_changed_note_keeps_both_bodies(server):
    first, second = await signed(server), await signed(server, "Second phone")
    note_id = str(uuid.uuid7())
    await push(server, first, [op("note.create", note_id, body="Base")])
    await push(server, first, [op("note.update", note_id, base_version=1, body="Server text")])
    result = (await push(server, second, [op("note.restore", note_id, body="Device text")]))[0]
    assert result["status"] == "conflict"
    async with server.services.store.read() as conn:
        rows = await conn.execute_fetchall("SELECT body FROM note ORDER BY body")
    assert [row[0] for row in rows] == ["Device text", "Server text"]


async def test_decision_capture_syncs_atomically_and_retries_after_enable(server):
    headers = await signed(server)
    host = server.services.host
    journal = "decision-journal"
    note_id = str(uuid.uuid7())
    create = op("note.create", note_id, body="mobile #decision", decision_journal={})
    invalid = op("note.update", note_id, body="draft", base_version=1, decision_journal={})
    failed, invalid_result = await push(server, headers, [create, invalid])
    assert failed["code"] == "plugin_disabled"
    assert invalid_result["code"] == "invalid_operation"
    await host.enable(journal, permissions=host.manifests[journal]["permissions"])
    saved, replay = await push(server, headers, [create, create])
    assert saved["status"] == "applied" and replay["status"] == "duplicate"
    assert replay["original"]["note"] == saved["note"]
    note = saved["note"]
    assert note["id"] == note_id and note["source"]["kind"] == "android"
    assert {item["kind"] for item in note["annotations"]} == {"panel", "member:journal"}
    pulled = (await server.client.get("/api/v1/sync/pull", headers=headers)).json()
    assert [item["data"]["id"] for item in pulled["items"] if item["kind"] == "note"] == [note_id]
    assert {item["data"]["kind"] for item in pulled["items"] if item["kind"] == "annotation"} == {
        "member:journal",
        "panel",
    }


async def test_phone_pushed_label_rename_is_applied_by_the_server(server, proposal_host):
    from spunto.host.runtime import Ctx

    headers = await signed(server)
    domain = Notes(server.services.store, OWNER)
    note = await domain.create("Draft #frasi/brevi")
    other = await domain.create("Dialogue #frasi")
    proposal = await Ctx(proposal_host, "proposals").notes.suggest(
        None, "label_change", {"old": "frasi", "new": "passages"}
    )
    decision = {
        "op_id": str(uuid.uuid4()),
        "type": "suggestion.decide",
        "suggestion_id": proposal["id"],
        "decision": "accept",
    }
    assert (await push(server, headers, [decision]))[0]["status"] == "applied"
    assert (await domain.get(note["id"]))["labels"] == ["passages/brevi"]
    assert (await domain.get(other["id"]))["labels"] == ["passages"]


@pytest.mark.parametrize("base_version", [5, 2])
async def test_reconcile_divergent_branch_despite_newer_server_timestamp(server, base_version):
    headers = await signed(server)
    note_id = str(uuid.uuid7())
    await push(server, headers, [op("note.create", note_id, body="Snapshot")])
    await push(server, headers, [op("note.update", note_id, body="Web branch", base_version=1)])
    manifest = {
        "epoch": await epoch(server),
        "notes": [
            {
                "id": note_id,
                "body_hash": hashlib.sha256(b"Phone edit").hexdigest(),
                "updated_at": "2024-01-01T00:00:00Z",
                "base_version": base_version,
                "base_hash": hashlib.sha256(b"Phone branch").hexdigest(),
            }
        ],
    }
    result = await server.client.post("/api/v1/sync/reconcile", headers=headers, json=manifest)
    assert result.json()["restore_ids"] == result.json()["unverified_ids"] == [note_id]
    operation = op("note.restore", note_id, body="Phone edit")
    first = (await push(server, headers, [operation]))[0]
    second = (await push(server, headers, [operation]))[0]
    assert first["status"] == "conflict"
    assert second["original"]["conflict_id"] == first["conflict_id"]
    assert (await Notes(server.services.store, OWNER).get(note_id))["body"] == "Web branch"
    assert first["note"]["body"] == "Phone edit"

    # A retained, matching ancestor is sufficient for ordinary three-way merge.
    manifest["notes"][0].update(base_version=1, base_hash=hashlib.sha256(b"Snapshot").hexdigest())
    result = await server.client.post("/api/v1/sync/reconcile", headers=headers, json=manifest)
    assert result.json()["restore_ids"] == []


async def assert_batched_note_pull(store, principal, monkeypatch):
    from types import SimpleNamespace

    from spunto.api.sync import Reconcile, pull, reconcile

    domain = Notes(store, principal)
    ids = []
    async with store.write() as conn:
        for index in range(500):
            note_id = str(uuid.uuid7())
            ids.append(note_id)
            await domain._insert(
                conn, f"Note {index} #sample", note_id, now_ms(), {"kind": "android"}, False
            )
    async with store.read() as conn:
        connection = type(conn)
    reads = []
    original = connection.execute_fetchall

    async def counted(self, query, *args, **kwargs):
        if any(
            name in query
            for name in ("FROM note WHERE", "FROM label l", "FROM credential", "FROM note_revision")
        ):
            reads.append(query)
        return await original(self, query, *args, **kwargs)

    monkeypatch.setattr(connection, "execute_fetchall", counted)
    result = await pull(
        SimpleNamespace(headers={}), principal, SimpleNamespace(store=store, hosted=None), limit=500
    )
    page = json.loads(result.body)
    assert [item["data"]["id"] for item in page["items"]] == ids
    assert all(item["data"]["labels"] == ["sample"] for item in page["items"])
    assert not page["has_more"]
    assert 0 < len(reads) <= 18

    # A branch with a reused version must not disguise itself among valid ancestors.
    async with store.write() as conn:
        for note_id in ids[:3]:
            await domain.edit_in_transaction(conn, note_id, "Later server words", 1)
    manifest = Reconcile.model_validate(
        {
            "epoch": page["epoch"],
            "notes": [
                {
                    "id": note_id,
                    "updated_at": "2024-01-01T00:00:00Z",
                    "body_hash": hashlib.sha256(b"Phone words").hexdigest(),
                    "base_version": 1,
                    "base_hash": hashlib.sha256(
                        b"Different" if index == 1 else f"Note {index} #sample".encode()
                    ).hexdigest(),
                }
                for index, note_id in enumerate(ids[:3])
            ],
        }
    )
    reads.clear()
    response = await reconcile(manifest, principal, SimpleNamespace(store=store))
    assert response.restore_ids == response.unverified_ids == ids[1:2]
    assert sum("FROM note_revision" in query for query in reads) == 1


async def test_sqlite_pull_batches_note_rows_labels_and_actors(server, monkeypatch):
    await signed(server)
    await assert_batched_note_pull(server.services.store, OWNER, monkeypatch)


async def test_long_offline_cursor_still_receives_note_and_output_deletions(server):
    from spunto.jobs.maintenance import DAY_MS, prune

    headers = await signed(server)
    domain = Notes(server.services.store, OWNER)
    note = await domain.create("Synthetic long offline note")
    async with domain.store.write() as conn:
        await conn.execute(
            "INSERT INTO annotation(plugin_id,note_id,kind,payload,change_seq,updated_at) "
            "VALUES('synthetic-retention',?,'member:review','{}',?,?)",
            (note["id"], await sequence(conn), now_ms()),
        )
    before = (await server.client.get("/api/v1/sync/pull", headers=headers)).json()["cursor"]
    await domain.flags(note["id"], {"trashed": True})
    await domain.delete(note["id"])
    await prune(domain.store, server.services.settings, now=now_ms() + 181 * DAY_MS)
    pulled = await server.client.get(
        "/api/v1/sync/pull", headers=headers, params={"cursor": before}
    )
    assert pulled.status_code == 200
    deleted = {(item["data"]["kind"], item["data"]["id"]) for item in pulled.json()["items"]}
    assert ("note", note["id"]) in deleted
    assert ("annotation", f"synthetic-retention/{note['id']}/member:review") in deleted


async def test_device_create_and_conflict_receipts_survive_long_lost_acknowledgement(server):
    from spunto.jobs.maintenance import DAY_MS, prune

    headers = await signed(server)
    identity = str(uuid.uuid7())
    create = op("note.create", identity, body="Synthetic initial words")
    created = (await push(server, headers, [create]))[0]
    domain = Notes(server.services.store, OWNER)
    await domain.edit(identity, "Synthetic changed elsewhere", 1)
    conflict = op("note.update", identity, body="Synthetic phone words", base_version=1)
    conflicted = (await push(server, headers, [conflict]))[0]
    assert conflicted["status"] == "conflict"
    await prune(domain.store, server.services.settings, now=now_ms() + 181 * DAY_MS)
    repeated = await push(server, headers, [create, conflict])
    assert [row["status"] for row in repeated] == ["duplicate", "duplicate"]
    assert repeated[0]["original"] == {k: v for k, v in created.items() if k != "op_id"}
    assert repeated[1]["original"] == {k: v for k, v in conflicted.items() if k != "op_id"}
    async with domain.store.read() as conn:
        copies = await conn.execute_fetchall("SELECT id FROM note WHERE conflict_of=?", (identity,))
    assert [row["id"] for row in copies] == [conflicted["conflict_id"]]


async def test_reconcile_batches_full_manifest_and_preserves_input_order(server):
    import hashlib
    from datetime import UTC, datetime

    headers = await signed(server)
    domain = Notes(server.services.store, OWNER)
    kept = await domain.create("Synthetic retained manifest note")
    purged = await domain.create("Synthetic purged manifest note")
    await domain.flags(purged["id"], {"trashed": True})
    await domain.delete(purged["id"])
    missing = [str(uuid.uuid7()) for _ in range(998)]
    note_ids = missing[:500] + [kept["id"], purged["id"]] + missing[500:]
    notes = [
        {
            "id": identity,
            "body_hash": hashlib.sha256(b"Synthetic device words").hexdigest(),
            "updated_at": datetime.now(UTC).isoformat(),
        }
        for identity in note_ids
    ]
    response = await server.client.post(
        "/api/v1/sync/reconcile",
        headers=headers,
        json={"epoch": await epoch(server), "notes": notes},
    )
    assert response.status_code == 200
    assert response.json()["restore_ids"] == [
        identity for identity in note_ids if identity != purged["id"]
    ]


async def test_revoked_device_receipts_no_longer_retain_note_bodies(server):
    from spunto.jobs.maintenance import DAY_MS, prune

    headers = await signed(server)
    action = op("note.create", str(uuid.uuid7()), body="Synthetic revocation test")
    await push(server, headers, [action])
    store = server.services.store
    async with store.write() as conn:
        await conn.execute("UPDATE credential SET revoked_at=? WHERE kind='device'", (now_ms(),))
    await prune(store, server.services.settings, now=now_ms() + 31 * DAY_MS)
    async with store.read() as conn:
        assert not await conn.execute_fetchall(
            "SELECT result FROM applied_op WHERE op_id=?", (action["op_id"],)
        )


async def test_largest_batch_passes_the_request_size_limit(server):
    headers = await signed(server)
    ops = [op("unknown", str(uuid.uuid7()), body="\U0001f600" * 100_000) for _ in range(100)]
    results = await push(server, headers, ops)
    assert len(results) == 100
