"""Persistent job claim, lease recovery and completion rules.

The host supplies allowed generations/concurrency and retains the receipt registry.
This module owns only database transitions; it never schedules a second worker.
"""

import uuid

LEASE_SECONDS = 300
RENEW_SECONDS = 120


async def recover_expired(conn, now):
    # Another PostgreSQL worker may still own a valid lease and receipt.
    await conn.execute(
        "DELETE FROM job WHERE status='running' AND (lease_until IS NULL OR lease_until<=?) "
        "AND EXISTS (SELECT 1 FROM job q WHERE q.plugin_id=job.plugin_id "
        "AND q.kind=job.kind AND ifnull(q.note_id,'')=ifnull(job.note_id,'') "
        "AND (q.status='queued' OR (q.status='running' "
        "AND (q.lease_until IS NULL OR q.lease_until<=?) "
        "AND (q.updated_at,q.id)>(job.updated_at,job.id))))",
        (now, now),
    )
    await conn.execute(
        "UPDATE job SET status='queued',lease_until=NULL,run_receipt=NULL "
        "WHERE status='running' AND (lease_until IS NULL OR lease_until<=?)",
        (now,),
    )


async def renew(store, receipts, now):
    """Extend the leases this process still holds; a retired receipt matches no row."""
    async with store.write() as conn:
        for job_id, receipt in list(receipts.items()):
            await conn.execute(
                "UPDATE job SET lease_until=? WHERE id=? AND run_receipt=? AND status='running'",
                (now + LEASE_SECONDS * 1000, job_id, receipt),
            )


async def claim(store, allowed, now, batch_size):
    marks = ",".join("?" for _ in allowed)
    receipt = uuid.uuid4().hex
    async with store.write() as conn:
        if getattr(store, "backend", None) == "postgres":
            await recover_expired(conn, now)
        rows = await conn.execute_fetchall(
            "WITH next AS MATERIALIZED (SELECT j.id,j.plugin_id,j.kind,j.priority FROM job j "  # noqa: S608
            "LEFT JOIN plugin p ON p.id=j.plugin_id WHERE j.status='queued' "
            "AND j.run_after<=? AND coalesce(j.last_error,'')!='plugin_removed' "
            f"AND j.plugin_id IN ({marks}) "  # noqa: S608
            "AND (j.plugin_id='core' OR p.state='enabled' "
            "OR (p.state='waiting' AND j.kind='migrate')) "
            "ORDER BY j.priority,j.run_after,j.id LIMIT 1) "
            "UPDATE job SET status='running',lease_until=?,updated_at=?,run_receipt=? "
            "WHERE id IN ("
            "SELECT j.id FROM job j,next n WHERE j.id=n.id OR "
            "(n.plugin_id='core' AND n.kind='embed' AND j.plugin_id='core' "
            "AND j.kind='embed' AND j.status='queued' AND j.priority=n.priority "
            "AND coalesce(j.last_error,'')!='plugin_removed' "
            "AND j.run_after<=?) ORDER BY j.priority,j.run_after,j.id "
            "LIMIT CASE WHEN (SELECT plugin_id='core' AND kind='embed' FROM next) "
            "THEN ? ELSE 1 END) RETURNING *",
            (
                now,
                *allowed,
                now + LEASE_SECONDS * 1000,
                now,
                receipt,
                now,
                batch_size,
            ),
        )
    return rows


async def complete(conn, row, *, running=False):
    query = (
        "DELETE FROM job WHERE id=? AND plugin_id=? AND run_receipt IS ? AND status='running'"
        if running
        else "DELETE FROM job WHERE id=? AND plugin_id=? AND run_receipt IS ?"
    )
    await conn.execute(
        query,
        (row["id"], row["plugin_id"], row.get("run_receipt")),
    )
