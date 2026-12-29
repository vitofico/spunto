"""Hierarchy queries shared by label previews, edits and vocabulary listing."""

from spunto.core.text import fold, label_key


async def vocabulary(conn, *, postgres, visibility, args, include_archived, prefix):
    # Expand the (usually small) vocabulary before joining memberships. One note
    # bearing both a branch and its child contributes once to the branch total.
    pos = "strpos" if postgres else "instr"
    archive = "" if include_archived else "AND n.archived_at IS NULL"
    statement = f"""WITH RECURSIVE tree(label_id,branch,rest) AS (
            SELECT id,substr(key,1,{pos}(key||'/','/')-1),substr(key,{pos}(key||'/','/')+1)
            FROM label
            UNION ALL
            SELECT label_id,branch||'/'||substr(rest,1,{pos}(rest||'/','/')-1),
                   substr(rest,{pos}(rest||'/','/')+1)
            FROM tree WHERE rest<>''
        ), totals AS (
            SELECT t.branch, min(t.label_id) AS first_id, count(DISTINCT n.id) AS total,
                   sum(CASE WHEN t.rest='' THEN 1 ELSE 0 END) AS direct
            FROM tree t JOIN note_label nl ON nl.label_id=t.label_id
            JOIN note n ON n.id=nl.note_id
            WHERE n.trashed_at IS NULL {archive} AND ({visibility})
            GROUP BY t.branch
        )
        SELECT t.branch,l.path,t.total,t.direct FROM totals t JOIN label l ON l.id=t.first_id"""  # noqa: S608
    rows = await conn.execute_fetchall(statement, args)
    # Retain Python's Unicode folding, ordering and first visible spelling.
    prefix_key = fold(prefix or "")
    result = []
    for row in sorted(rows, key=lambda row: row["branch"]):
        depth = row["branch"].count("/") + 1
        path = "/".join(row["path"].split("/")[:depth])
        if fold(path).startswith(prefix_key):
            result.append({"path": path, "count": row["total"], "own_count": row["direct"]})
    return result


async def candidates(conn, old, visibility="n.id IS NOT NULL"):
    """Match complete path segments, including archived and trashed notes."""
    key = label_key(old)
    return await conn.execute_fetchall(
        "SELECT n.*, n.rowid AS fts_id FROM note n WHERE n.id IN ("  # noqa: S608
        "SELECT nl.note_id FROM label l JOIN note_label nl ON nl.label_id=l.id "
        f"WHERE l.key=? OR substr(l.key,1,?)=?) AND ({visibility}) ORDER BY n.id",
        (key, len(key) + 1, key + "/"),
    )
