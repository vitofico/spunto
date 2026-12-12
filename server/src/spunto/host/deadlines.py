"""Single process timer for scoped workspace workers, without a shared database role."""

import asyncio
import heapq
from itertools import count

from spunto.host.job_queue import LEASE_SECONDS


class HostedDeadlines:
    batch = 16
    sweep_seconds = 180
    stagger_seconds = LEASE_SECONDS - 30 - sweep_seconds

    def __init__(self):
        self._ids = count()
        self._pending = {}
        self._heap = []
        self._changed = asyncio.Event()
        self._dispatcher = None

    async def wait(self, event, due_in):
        loop = asyncio.get_running_loop()
        ticket = next(self._ids)
        # A lease claimed on another process does not set our local event.
        # Discover it at least 30s before expiry, then wake at its exact deadline.
        delay = self.sweep_seconds + ticket % self.stagger_seconds
        when = loop.time() + (delay if due_in is None else min(delay, due_in))
        self._pending[event] = ticket
        heapq.heappush(self._heap, (when, ticket, event))
        if self._dispatcher is None:
            self._dispatcher = asyncio.create_task(self._run(), name="workspace-deadlines")
        if self._heap[0][1] == ticket:
            self._changed.set()
        try:
            await event.wait()
        finally:
            self._pending.pop(event, None)
            if len(self._heap) > max(100, 2 * len(self._pending)):
                self._heap = [r for r in self._heap if self._pending.get(r[2]) == r[1]]
                heapq.heapify(self._heap)

    def dispatch(self, now):
        for _ in range(self.batch):
            if not self._heap:
                return None
            when, ticket, event = self._heap[0]
            if self._pending.get(event) == ticket:
                if when > now:
                    return when - now
                event.set()
            heapq.heappop(self._heap)
        return 0

    async def _run(self):
        loop = asyncio.get_running_loop()
        while True:
            self._changed.clear()
            delay = self.dispatch(loop.time())
            if delay == 0:
                await asyncio.sleep(0)
                continue
            try:
                async with asyncio.timeout(delay):
                    await self._changed.wait()
            except TimeoutError:
                pass

    async def close(self):
        if self._dispatcher:
            self._dispatcher.cancel()
            await asyncio.gather(self._dispatcher, return_exceptions=True)
            self._dispatcher = None
        self._heap.clear()
        self._pending.clear()
