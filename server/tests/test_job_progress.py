"""A stalled queue is distinguishable from future scheduled work without payloads."""

import json
from contextlib import closing

import pytest

from spunto.api.access import _job_progress
from spunto.store.db import DB_NAME, Store, connect
from spunto.store.migrations import migrate


@pytest.mark.anyio
async def test_progress_distinguishes_due_jobs_retries_schedules_and_recovery(tmp_path):
    path = tmp_path / DB_NAME
    migrate(path, tmp_path / "backups")
    now = 1_800_000_000_000
    with closing(connect(path)) as conn:
        conn.execute(
            "INSERT INTO plugin(id,version,kind,switch,state,position,last_run_at) "
            "VALUES('synthetic','1','server','on','enabled',0,?)",
            (now - 50_000,),
        )
        for id, status, attempts, after, created in (
            (1, "queued", 0, now - 60_000, now - 100_000),
            (2, "queued", 2, now + 30_000, now - 100_000),
            (3, "queued", 0, now + 60_000, now - 100_000),
            (4, "running", 0, now, now - 20_000),
        ):
            conn.execute(
                "INSERT INTO job(id,plugin_id,kind,priority,args,status,attempts,run_after,"
                "created_at,updated_at) VALUES(?,'synthetic',?,0,?,?,?,?,?,?)",
                (
                    id,
                    f"task-{id}",
                    '{"private":"never expose this"}',
                    status,
                    attempts,
                    after,
                    created,
                    now,
                ),
            )
    store = await Store.open(path)
    try:
        progress = (await _job_progress(store, now))[0]
        assert progress["runnable_count"] == 1
        assert progress["scheduled_count"] == 1
        assert progress["running_count"] == 1
        assert progress["oldest_runnable_age_seconds"] == 60
        assert progress["last_success_at"] is not None
        assert progress["next_retry_at"] is not None
        assert "private" not in json.dumps(progress)
        # Unchanged queue ages as the worker stalls; future schedules do not age it.
        assert (await _job_progress(store, now + 10_000))[0]["oldest_runnable_age_seconds"] == 70
        async with store.write() as conn:
            await conn.execute("DELETE FROM job WHERE id=1")
            await conn.execute("UPDATE plugin SET last_run_at=?", (now + 10_000,))
        recovered = (await _job_progress(store, now + 10_000))[0]
        assert recovered["runnable_count"] == 0
        assert recovered["oldest_runnable_age_seconds"] is None
        assert recovered["last_success_at"] != progress["last_success_at"]
    finally:
        await store.close()
