"""Batched device pages use the same domain contract on a workspace-bound store."""

import pytest
from test_postgres import notes
from test_postgres import pg as pg
from test_sync import assert_batched_note_pull

pytestmark = [pytest.mark.anyio, pytest.mark.postgres]


async def test_postgres_batched_note_page(pg, monkeypatch):
    _, bounds, users, _, _ = pg
    await assert_batched_note_pull(bounds[0], notes(bounds[0], users[0]).principal, monkeypatch)
