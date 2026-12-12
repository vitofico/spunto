"""One deterministic keyword representation for saves and plugin lifecycle changes."""

from spunto.core.text import fold


async def search_extra(conn, note_id):
    rows = await conn.execute_fetchall(
        "SELECT t.text FROM note_text t JOIN plugin p ON p.id=t.plugin_id "
        "WHERE t.note_id=? AND p.state='enabled' AND p.switch='on' ORDER BY p.position,p.id",
        (note_id,),
    )
    return fold("\n".join(row[0] for row in rows))


async def refresh_extra(conn, note_id):
    text = await search_extra(conn, note_id)
    await conn.execute(
        "UPDATE note_fts SET extra=? WHERE rowid=(SELECT rowid FROM note WHERE id=?)",
        (text, note_id),
    )


async def repair_search_text(store):
    """Resume pre-folding installations in bounded transactions, leaving vectors untouched."""
    while True:
        async with store.write() as conn:
            progress = await conn.execute_fetchall(
                "SELECT value FROM meta WHERE key='plugin_search_fold_v1'"
            )
            after = progress[0][0] if progress else ""
            if after == "done":
                return
            rows = await conn.execute_fetchall(
                "SELECT DISTINCT note_id FROM note_text WHERE note_id>? ORDER BY note_id LIMIT 100",
                (after,),
            )
            for row in rows:
                await refresh_extra(conn, row[0])
            cursor = rows[-1][0] if len(rows) == 100 else "done"
            await conn.execute(
                "INSERT OR REPLACE INTO meta(key,value) VALUES('plugin_search_fold_v1',?)",
                (cursor,),
            )
            if cursor == "done":
                return
