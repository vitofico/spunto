"""Synthetic hosted workspace coordination without provider or database traffic."""

import asyncio
from types import SimpleNamespace
from unittest.mock import AsyncMock

import pytest

from spunto.ai.gateway import Gateway, StartupProbes
from spunto.ai.profiles import Profile
from spunto.ai.queue import ProfileQueue
from spunto.host.deadlines import HostedDeadlines
from spunto.host.job_queue import LEASE_SECONDS


@pytest.mark.anyio
async def test_startup_coalesces_only_identical_synthetic_probes():
    pool = StartupProbes()
    probe = AsyncMock(return_value=4)

    def synthetic(model="one", disabled=False):
        gateway = object.__new__(Gateway)
        profile = Profile(name="local", base_url="http://localhost:11434/v1", embed_model=model)
        gateway.settings = SimpleNamespace(
            ai_bindings={} if disabled else {"embed": "local"}, ai_profiles={"local": profile}
        )
        gateway.queues = {"local": ProfileQueue(profile)}
        gateway._probe = probe
        gateway._quirk = AsyncMock(return_value=None)
        gateway.generation = 0
        return gateway

    try:
        spaces = [synthetic() for _ in range(100)]
        await asyncio.gather(*(pool.check(space) for space in spaces))
        assert probe.await_count == 1
        assert all(space.health[0]["dimension"] == 4 for space in spaces)
        assert len({id(space.health) for space in spaces}) == 100
        assert await pool.check(synthetic(disabled=True)) == []
        await pool.check(synthetic("two"))
        assert probe.await_count == 2
        await spaces[0].health_check()
        assert probe.await_count == 3
        other = synthetic()
        other.quota = SimpleNamespace(user_id="second")
        await pool.check(other)
        assert probe.await_count == 4
    finally:
        await pool.close()


@pytest.mark.anyio
async def test_shared_deadlines_idle_sweep_enqueue_and_exact_lease_timer():
    queue = HostedDeadlines()
    events = [asyncio.Event() for _ in range(1000)]
    tasks = [
        asyncio.create_task(queue.wait(event, 19 if i == 0 else None))
        for i, event in enumerate(events)
    ]
    try:
        await asyncio.sleep(0)
        start = asyncio.get_running_loop().time()
        assert len(queue._pending) == 1000
        # Even the latest staggered worker must see a new cross-process lease
        # in time to replace the sweep timer with its exact expiry.
        idle = [when - start for when, _, event in queue._heap if event is not events[0]]
        assert len(idle) == 999
        assert min(idle) > 30
        assert max(idle) <= LEASE_SECONDS - 30
        assert max(idle) - min(idle) > 60
        events[1].set()
        await tasks[1]
        assert queue.dispatch(start + 30) > 0
        assert events[0].is_set()
        assert not any(event.is_set() for event in events[2:])
        queue.dispatch(start + 600)
        assert 0 < sum(event.is_set() for event in events[2:]) <= queue.batch
        while queue.dispatch(start + 600) == 0:
            pass
        await asyncio.gather(*tasks)
        assert not queue._pending
    finally:
        for task in tasks:
            task.cancel()
        await queue.close()
