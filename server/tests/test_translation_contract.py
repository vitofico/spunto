"""Caller-named insert columns and shared post-commit behavior on a migrated real store."""

import pytest
from store_contract import (
    assert_event_behavior,
    assert_flags_keep_the_index,
    assert_insert_behavior,
)

from spunto.auth.tokens import Principal
from spunto.store.postgres import _translate


@pytest.mark.anyio
async def test_sqlite_named_insert_and_event_contract(server):
    await assert_insert_behavior(
        server.services.store,
        Principal("synthetic-contract", "session", "Synthetic", "full", private_ok=True),
    )
    await assert_event_behavior(server.services.store)


@pytest.mark.anyio
async def test_sqlite_flags_keep_the_index(server, monkeypatch):
    principal = Principal("synthetic-contract", "session", "Synthetic", "full", private_ok=True)
    await assert_flags_keep_the_index(server.services.store, principal, monkeypatch)


def test_adapter_requires_caller_named_columns():
    with pytest.raises(ValueError, match="must name its columns"):
        _translate("INSERT INTO setting VALUES('key','value')")
    statement, values, _ = _translate(
        "INSERT OR REPLACE INTO setting(value,key) VALUES(?,?)", ("value", "key")
    )
    assert "setting(value,key)" in statement
    assert "value=excluded.value" in statement
    assert values == ["value", "key"]
