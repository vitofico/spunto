"""Post-commit event delivery shared by store backends."""

import asyncio
import logging
from collections.abc import Callable, Coroutine
from inspect import Parameter, signature
from typing import Any

log = logging.getLogger(__name__)


class ChangeSignal:
    """Wakes everyone waiting for a commit. Waiters share it and none of them resets it.

    Read the count before the data it covers: a commit in between then ends the wait at once.
    """

    def __init__(self) -> None:
        self.count = 0
        self._next = asyncio.Event()

    def set(self) -> None:
        self.count += 1
        self._next.set()
        self._next = asyncio.Event()

    async def wait_beyond(self, count: int) -> None:
        if self.count == count:
            await self._next.wait()


class PostCommitEvents:
    event_sink: Callable[..., Coroutine[Any, Any, None]] | None
    change_event: ChangeSignal
    _dispatch_tasks: set[asyncio.Task]

    def _dispatched(self, task: asyncio.Task) -> None:
        self._dispatch_tasks.discard(task)
        if not task.cancelled() and task.exception() is not None:
            log.error("hook_enqueue_failed")

    async def drain_events(self) -> None:
        while self._dispatch_tasks:
            tasks = tuple(self._dispatch_tasks)
            await asyncio.gather(*tasks, return_exceptions=True)
            # Python can finish gather immediately for already-completed tasks,
            # before their scheduled cleanup callbacks get an event-loop turn.
            self._dispatch_tasks.difference_update(tasks)

    def _publish_committed_events(self, events) -> None:
        """Shared post-commit delivery; each backend still owns transaction/cancellation rules."""
        self.change_event.set()
        if not self.event_sink:
            return
        parameters = signature(self.event_sink).parameters
        accepts_optional = any(p.kind == Parameter.VAR_KEYWORD for p in parameters.values())
        for event, note_id, version, metadata in events:
            optional = (
                metadata
                if accepts_optional
                else {key: value for key, value in metadata.items() if key in parameters}
            )
            task = asyncio.create_task(
                self.event_sink(event, note_id=note_id, note_version=version, **optional)
            )
            self._dispatch_tasks.add(task)
            task.add_done_callback(self._dispatched)
