"""Synthetic startup checks share capacity only inside one account authority."""

import asyncio
from types import SimpleNamespace
from unittest.mock import AsyncMock

import pytest

from spunto.ai.gateway import StartupProbes
from spunto.ai.profiles import Profile
from spunto.hosted import Hosted


@pytest.mark.anyio
async def test_identical_owner_checks_share_but_other_owner_and_credentials_do_not():
    manager = object.__new__(Hosted)
    manager._startup_health = {}
    manager._startup_probes = StartupProbes()
    probe = AsyncMock(return_value=[{"ok": True}])

    def runtime(owner, key="one"):
        settings = SimpleNamespace(
            ai_bindings={"chat": "local"},
            ai_profiles={
                "local": Profile(
                    name="local", base_url="http://localhost/v1", chat_model="same", api_key=key
                )
            },
        )
        gateway = SimpleNamespace(
            settings=settings,
            quota=SimpleNamespace(user_id=owner),
            generation=0,
            health_check=probe,
            health=[],
        )
        return SimpleNamespace(ai=gateway, host=SimpleNamespace(refresh_ai=AsyncMock()))

    spaces = [runtime("alice") for _ in range(100)]
    await asyncio.gather(*(manager._check_ai(space) for space in spaces))
    assert probe.await_count == 1
    assert all(space.ai.health == [{"ok": True}] for space in spaces)
    await manager._check_ai(runtime("bob"))
    await manager._check_ai(runtime("alice", "two"))
    assert probe.await_count == 3
