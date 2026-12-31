"""The sole note write path: notes, revisions, labels and FTS commit together."""

import asyncio
import base64
import builtins
import hashlib
import json
import re
import uuid
from datetime import UTC, date, datetime, timedelta

import aiosqlite

from spunto.api.errors import Problem
from spunto.auth.tokens import Principal
from spunto.core import label_queries
from spunto.core.merge import merge
from spunto.core.plugin_search import search_extra
from spunto.core.text import fold, label_key, labels, rewrite_labels, search_query, title_of
from spunto.core.text import set_labels as apply_labels
from spunto.store.db import Store, now_ms

MAX_BODY = 100_000
MAX_QUERY = 500
COALESCE_MS = 10 * 60 * 1000


def iso(ms: int | None) -> str | None:
    return (
        datetime.fromtimestamp(ms / 1000, UTC)
        .isoformat(timespec="milliseconds")
        .replace("+00:00", "Z")
        if ms is not None
        else None
    )


def _date_ms(value: date | str | None, *, end: bool = False) -> int | None:
    if value is None:
        return None
    try:
        day = date.fromisoformat(value) if isinstance(value, str) else value
        return int(
            datetime.combine(day + timedelta(days=int(end)), datetime.min.time(), UTC).timestamp()
            * 1000
        )
    except ValueError, TypeError, OverflowError:
        raise Problem(422, "validation_failed", "Use dates in YYYY-MM-DD form.") from None


def _body(value: str, *, allow_empty: bool = False) -> None:
    if not isinstance(value, str) or not int(not allow_empty) <= len(value) <= MAX_BODY:
        raise Problem(422, "validation_failed", "body must contain 1 to 100000 characters.")


def _extended(body: str, addition: str) -> str:
    if len(body) + len(addition) > MAX_BODY:
        raise Problem(
            422, "note_full", "This note has reached 100,000 characters. Start a new note."
        )
    return body + addition


def _id(value: str | None, now: int) -> str:
    if value is None:
        return str(uuid.uuid7())
    try:
        parsed = uuid.UUID(value)
        if (
            parsed.version != 7
            or parsed.variant != uuid.RFC_4122
            or parsed.int >> 80 > now + 86_400_000
        ):
            raise ValueError
        return str(parsed)
    except ValueError, TypeError, AttributeError:
        raise Problem(
            422, "validation_failed", "id must be a UUIDv7 dated no more than one day ahead."
        ) from None


def _cursor(value: str | None, fingerprint: str) -> list | None:
    if value is None:
        return None
    if len(value) > 8192:
        raise Problem(422, "validation_failed", "The cursor is too long.")
    try:
        payload = json.loads(base64.urlsafe_b64decode(value + "=" * (-len(value) % 4)))
        if payload[0] != fingerprint or not isinstance(payload[1], list):
            raise ValueError
        return payload[1]
    except ValueError, TypeError, IndexError, KeyError:
        raise Problem(
            422, "validation_failed", "The cursor does not belong to this query."
        ) from None


def _next(values: list, fingerprint: str) -> str:
    return (
        base64.urlsafe_b64encode(json.dumps([fingerprint, values], separators=(",", ":")).encode())
        .decode()
        .rstrip("=")
    )


def _tasks(body: str) -> int:
    from spunto.core.text import task_counts

    return task_counts(body)[0]


async def sequence(conn: aiosqlite.Connection) -> int:
    rows = await conn.execute_fetchall(
        "UPDATE meta SET value=CAST(value AS INTEGER)+1 WHERE key='change_seq' RETURNING value"
    )
    return int(rows[0][0])


class Notes:
    def __init__(self, store: Store, principal: Principal):
        self.store, self.principal = store, principal

    def _write_allowed(self) -> None:
        if not self.principal.writable:
            raise Problem(403, "read_only_token", "This token is read-only.")

    def _visibility(self, alias: str = "n") -> tuple[str, builtins.list]:
        conditions, args = [], []
        if not self.principal.private_ok:
            conditions.append(f"{alias}.private=0")
        if not self.principal.external_ok:
            conditions.append(f"{alias}.origin!='external'")
        return " AND ".join(conditions) or "1", args

    async def _row(self, conn, note_id: str, *, include_trashed: bool = False):
        visibility, args = self._visibility()
        rows = await conn.execute_fetchall(
            f"SELECT n.*, n.rowid AS fts_id FROM note n WHERE n.id=? AND ({visibility})"  # noqa: S608
            + ("" if include_trashed else " AND n.trashed_at IS NULL"),
            [note_id, *args],
        )
        if not rows:
            raise Problem(404, "not_found", "That note is unavailable.")
        return dict(rows[0])

    async def _serialize(
        self, conn, row, *, render: bool = False, include_plugins: bool = True
    ) -> dict:
        return (
            await self._serialize_many(conn, [row], render=render, include_plugins=include_plugins)
        )[0]

    async def _serialize_many(
        self, conn, rows, *, render: bool = False, include_plugins: bool = True
    ) -> builtins.list[dict]:
        if not rows:
            return []
        ids = [row["id"] for row in rows]
        placeholders = ",".join("?" for _ in ids)
        paths = {note_id: [] for note_id in ids}
        for path in await conn.execute_fetchall(
            "SELECT nl.note_id,l.path FROM label l JOIN note_label nl ON nl.label_id=l.id "  # noqa: S608
            f"WHERE nl.note_id IN ({placeholders}) ORDER BY l.id",
            ids,
        ):
            paths[path["note_id"]].append(path["path"])
        actor_ids = list({row["updated_by"] for row in rows})
        actors = {
            actor["id"]: actor["kind"]
            for actor in await conn.execute_fetchall(
                "SELECT id,kind FROM credential WHERE id IN ("  # noqa: S608
                + ",".join("?" for _ in actor_ids)
                + ")",
                actor_ids,
            )
        }
        proposals = {note_id: [] for note_id in ids}
        annotations = {note_id: [] for note_id in ids}
        if include_plugins:
            from spunto.core.suggestions import manages_receipts

            for proposal in await conn.execute_fetchall(
                "SELECT s.* FROM suggestion s JOIN plugin p ON p.id=s.plugin_id "  # noqa: S608
                "JOIN note n ON n.id=s.note_id "
                f"WHERE s.note_id IN ({placeholders}) AND ((s.status='pending' "
                "AND p.state='enabled' AND p.switch='on' AND s.created_at>?) OR "
                "(? AND s.status='accepted' AND s.receipt_hidden=0 AND s.receipt_version=n.version "
                "AND n.trashed_at IS NULL)) "
                "ORDER BY (s.status='pending') DESC,"
                "(s.plugin_id='link-enrichment' AND s.action='set_title') DESC,"
                "coalesce(s.confidence,0) DESC,p.position,"
                "s.created_at DESC",
                [*ids, now_ms() - 14 * 86400000, manages_receipts(self.principal)],
            ):
                proposals[proposal["note_id"]].append(proposal)
            for annotation in await conn.execute_fetchall(
                "SELECT a.* FROM annotation a JOIN plugin p ON p.id=a.plugin_id "  # noqa: S608
                f"WHERE a.note_id IN ({placeholders}) AND p.state='enabled' "
                "AND p.switch='on' ORDER BY p.position,a.plugin_id,a.kind",
                ids,
            ):
                annotations[annotation["note_id"]].append(
                    {**dict(annotation), "payload": json.loads(annotation["payload"])}
                )
        visible_ids = await self._visible_reference_ids(
            conn, [item["payload"] for group in annotations.values() for item in group]
        )
        results = []
        for row in rows:
            source = {"kind": row["source_kind"], "ref": row["source_ref"]}
            if row["source_url"]:
                source["url"] = row["source_url"]
            result = {
                "id": row["id"],
                "body": row["body"],
                "body_hash": row["body_hash"],
                "title": row["title"],
                "labels": paths[row["id"]],
                "version": row["version"],
                "change_seq": row["change_seq"],
                "created_at": iso(row["created_at"]),
                "updated_at": iso(row["updated_at"]),
                "pinned": bool(row["pinned"]),
                "archived": row["archived_at"] is not None,
                "trashed": row["trashed_at"] is not None,
                "private": bool(row["private"]),
                "flag_times": {
                    name: row[f"{name}_clock"]
                    for name in ("pinned", "archived", "trashed", "private")
                },
                "open_tasks": row["open_tasks"],
                "source": source,
                "origin": row["origin"],
                "updated_via_agent": actors.get(row["updated_by"]) == "pat",
                "machine": bool(row["machine"]),
                "conflict_of": row["conflict_of"],
                "suggestions": [],
                "annotations": [],
            }
            if not include_plugins:
                results.append(result)
                continue
            counts = {}
            for proposal in proposals[row["id"]]:
                from spunto.core.suggestions import receipt_actor, value, visible_payload

                count = counts.get(proposal["plugin_id"], 0)
                if proposal["status"] == "pending" and count >= 3:
                    continue
                if proposal["status"] == "accepted" and not await receipt_actor(
                    conn, self, proposal
                ):
                    continue
                payload = await visible_payload(conn, self, proposal, source=row)
                if payload is None and proposal["status"] == "pending":
                    continue
                if proposal["status"] == "pending":
                    counts[proposal["plugin_id"]] = count + 1
                item = value(dict(proposal), payload=payload or {}, note_version=row["version"])
                item["plugin_id"] = item.pop("plugin")
                for key in ("decided_at", "decided_by", "model"):
                    item[key] = proposal[key]
                result["suggestions"].append(item)
            meta = False
            for annotation in annotations[row["id"]]:
                item = dict(annotation)
                if item["kind"] == "meta":
                    if meta:
                        continue
                    meta = True
                item["payload"] = self._filter_components(item["payload"], visible_ids)
                if item["payload"] is None:
                    continue
                if render:
                    from spunto.host.vocabulary import render_output

                    item["payload"] = render_output(item["payload"])
                item["updated_at"] = iso(item["updated_at"])
                result["annotations"].append(item)
            if render:
                from spunto.core.render import render_markdown

                result["html"] = render_markdown(row["body"])
                if self.principal.workspace_id:
                    from urllib.parse import quote

                    result["html"] = re.sub(
                        r'(["\'])/a/([a-fA-F0-9-]{36})(?=["\'])',
                        lambda m: (
                            m[1]
                            + "/a/"
                            + m[2]
                            + "?workspace="
                            + quote(self.principal.workspace_id, safe="")
                        ),
                        result["html"],
                    )
            results.append(result)

        return results

    @staticmethod
    def _references(payload):
        if isinstance(payload, list):
            for item in payload:
                yield from Notes._references(item)
        elif isinstance(payload, dict):
            if payload.get("type") == "notes":
                for item in payload.get("ids", payload.get("items", [])):
                    yield item if isinstance(item, str) else item.get("id")
            else:
                for value in payload.values():
                    yield from Notes._references(value)

    async def _visible_reference_ids(self, conn, payload):
        from itertools import batched

        visibility, args = self._visibility()
        visible = set()
        for ids in batched(set(self._references(payload)), 400, strict=False):
            rows = await conn.execute_fetchall(
                f"SELECT n.id FROM note n WHERE ({visibility}) AND n.trashed_at IS NULL "  # noqa: S608
                + "AND n.id IN ("
                + ",".join("?" for _ in ids)
                + ")",
                [*args, *ids],
            )
            visible.update(row["id"] for row in rows)
        return visible

    async def _visible_components(self, conn, payload):
        return self._filter_components(payload, await self._visible_reference_ids(conn, payload))

    def _filter_components(self, payload, visible_ids):
        if isinstance(payload, list):
            return [
                result
                for item in payload
                if (result := self._filter_components(item, visible_ids)) is not None
            ]
        if not isinstance(payload, dict):
            return payload
        if payload.get("type") == "notes":
            key = "ids" if "ids" in payload else "items"
            visible = [
                item
                for item in payload.get(key, [])
                if (item if isinstance(item, str) else item.get("id")) in visible_ids
            ]
            return {**payload, key: visible} if visible else None
        return {key: self._filter_components(value, visible_ids) for key, value in payload.items()}

    async def _index(self, conn, row) -> None:
        prior = await conn.execute_fetchall(
            "SELECT l.key FROM note_label nl JOIN label l ON l.id=nl.label_id WHERE nl.note_id=?",
            (row["id"],),
        )
        parsed = labels(row["body"])
        if {item[0] for item in prior} != {item.key for item in parsed}:
            self.store.emit("labels.changed", row["id"], row["version"])
            await conn.execute("DELETE FROM note_label WHERE note_id=?", (row["id"],))
            for label in parsed:
                await conn.execute(
                    "INSERT OR IGNORE INTO label(key,path,created_at) VALUES (?,?,?)",
                    (label.key, label.path, now_ms()),
                )
                await conn.execute(
                    "INSERT OR IGNORE INTO note_label(note_id,label_id) "
                    "SELECT ?,id FROM label WHERE key=?",
                    (row["id"], label.key),
                )
        await conn.execute("DELETE FROM note_fts WHERE rowid=?", (row["fts_id"],))
        extra = await search_extra(conn, row["id"])
        await conn.execute(
            "INSERT INTO note_fts(rowid,title,body,extra) VALUES (?,?,?,?)",
            (
                row["fts_id"],
                fold(row["title"]),
                fold(row["body"]),
                extra,
            ),
        )
        attachment_ids = set(re.findall(r"/a/([0-9a-fA-F-]{36})(?![0-9a-fA-F-])", row["body"]))
        if shared_note_id := getattr(self.store, "shared_note_id", None):
            allowed = {
                link[0]
                for link in await conn.execute_fetchall(
                    "SELECT attachment_id FROM note_attachment WHERE note_id=?", (shared_note_id,)
                )
            }
            if attachment_ids - allowed:
                raise Problem(
                    403, "attachment_not_shared", "Only this note's attachments may be used."
                )
        prior_attachments = {
            link[0]
            for link in await conn.execute_fetchall(
                "SELECT attachment_id FROM note_attachment WHERE note_id=?", (row["id"],)
            )
        }
        await conn.execute("DELETE FROM note_attachment WHERE note_id=?", (row["id"],))
        for attachment_id in attachment_ids:
            await conn.execute(
                "INSERT OR IGNORE INTO note_attachment(note_id,attachment_id) "
                "SELECT ?,id FROM attachment WHERE id=?",
                (row["id"], attachment_id),
            )
            if attachment_id not in prior_attachments:
                linked = await conn.execute_fetchall(
                    "SELECT 1 FROM note_attachment WHERE note_id=? AND attachment_id=?",
                    (row["id"], attachment_id),
                )
                if linked:
                    self.store.emit(
                        "attachment.added", row["id"], row["version"], attachment_id=attachment_id
                    )

    async def _revision(self, conn, row, kind: str, *, coalesce: bool = True) -> None:
        if coalesce:
            previous = await conn.execute_fetchall(
                "SELECT * FROM note_revision WHERE note_id=? ORDER BY version DESC LIMIT 1",
                (row["id"],),
            )
            # Keep the initial ancestor and explicit restore points for offline edits and undo.
            if (
                previous
                and previous[0]["change_kind"] in {"edit", "append", "merge"}
                and previous[0]["changed_by"] == self.principal.id
                and row["updated_at"] - previous[0]["changed_at"] < COALESCE_MS
                and row["updated_by"] == self.principal.id
            ):
                await conn.execute(
                    "DELETE FROM note_revision WHERE note_id=? AND version=?",
                    (row["id"], previous[0]["version"]),
                )
        await conn.execute(
            "INSERT INTO note_revision(note_id,version,body,change_kind,changed_by,"
            "changed_at) "
            "VALUES (?,?,?,?,?,?)",
            (row["id"], row["version"], row["body"], kind, self.principal.id, row["updated_at"]),
        )

    async def _update(
        self, conn, row, body: str, kind: str, *, changes: dict | None = None, coalesce: bool = True
    ) -> dict:
        _body(body, allow_empty=True)
        previous_body, previous_hash, previous_machine = (
            row["body"],
            row["body_hash"],
            row["machine"],
        )
        previous_private, previous_trash = row["private"], row["trashed_at"]
        previous_credential = row["updated_by"]
        if self.principal.owner and body != row["body"]:
            row["machine"] = 0
        row.update(changes or {})
        if body != previous_body:
            row.update(
                body=body,
                title=title_of(body),
                body_hash=hashlib.sha256(body.encode()).hexdigest(),
                open_tasks=_tasks(body),
            )
        row.update(
            version=row["version"] + 1,
            change_seq=await sequence(conn),
            updated_at=now_ms(),
            # Metadata-only changes still record their actor in history. Keep
            # the author of the current text for attribution and From agents.
            updated_by=previous_credential if body == previous_body else self.principal.id,
        )
        columns = [k for k in row if k not in {"id", "fts_id"}]
        await conn.execute(
            "UPDATE note SET " + ",".join(f"{k}=?" for k in columns) + " WHERE id=?",  # noqa: S608
            [*[row[k] for k in columns], row["id"]],
        )
        if row["private"] or row["machine"] or row["trashed_at"] is not None:
            from spunto.ai.vectors import purge_note_vectors

            await purge_note_vectors(conn, row["id"])
        elif (
            previous_hash != row["body_hash"]
            or previous_machine
            or previous_private
            or previous_trash is not None
        ):
            self.store.emit("note.embed", row["id"], row["version"])
        # Labels, search text and attachment links all derive from the body.
        if body != previous_body:
            await self._index(conn, row)

        from spunto.core import agent_review

        if previous_body == body:
            await agent_review.remember_metadata(conn, row)
        elif self.principal.kind == "pat":
            if await agent_review.remember_edit(conn, row, previous_credential):
                coalesce = False
            await agent_review.clear(conn, row["id"], row["updated_at"])
        elif previous_credential != self.principal.id:
            await agent_review.forget_base(conn, row["id"])
        await self._revision(
            conn, row, kind, coalesce=coalesce and previous_credential == self.principal.id
        )
        await self._advance_proposals(conn, row, previous_body, kind)
        self.store.emit("note.saved", row["id"], row["version"])
        return await self._serialize(conn, row)

    async def _advance_proposals(self, conn, row, previous_body, kind):
        pending = await conn.execute_fetchall(
            "SELECT id,action,note_version FROM suggestion WHERE note_id=? "
            "AND action IN ('replace_body','set_title') AND status='pending' AND note_version!=?",
            (row["id"], row["version"]),
        )
        carry_title = False
        if kind in {"label_suggestion", "label_suggestion_undo"} and any(
            item["action"] == "set_title" for item in pending
        ):
            from spunto.core.quiet_changes import heading_span

            before = heading_span(previous_body)
            after = heading_span(row["body"])
            carry_title = (previous_body[slice(*before)] if before else None) == (
                row["body"][slice(*after)] if after else None
            )
        for item in pending:
            change_seq = await sequence(conn)
            if (
                carry_title
                and item["action"] == "set_title"
                and item["note_version"] == row["version"] - 1
            ):
                await conn.execute(
                    "UPDATE suggestion SET note_version=?,change_seq=? WHERE id=?",
                    (row["version"], change_seq, item["id"]),
                )
            else:
                await conn.execute(
                    "UPDATE suggestion SET status='superseded',change_seq=? WHERE id=?",
                    (change_seq, item["id"]),
                )

    async def _insert(
        self,
        conn,
        body: str,
        note_id: str,
        created: int,
        source: dict,
        private: bool,
        *,
        origin: str | None = None,
        conflict_of: str | None = None,
        allow_empty: bool = False,
        machine: bool = False,
        decision_journal=None,
    ) -> dict:
        _body(body, allow_empty=allow_empty or conflict_of is not None)
        now = now_ms()
        agent = self.principal.kind == "pat" and conflict_of is None
        row = {
            "id": note_id,
            "body": body,
            "title": title_of(body),
            "body_hash": hashlib.sha256(body.encode()).hexdigest(),
            "version": 1,
            "change_seq": await sequence(conn),
            "created_at": created,
            "updated_at": now,
            "private": int(private),
            "private_clock": now if private else 0,
            "machine": int(machine),
            "open_tasks": _tasks(body),
            "source_kind": "agent" if agent else source.get("kind", "api"),
            "source_ref": self.principal.name if agent else source.get("ref"),
            "source_url": source.get("url"),
            "origin": origin or ("agent" if agent else "owner"),
            "created_by": self.principal.id,
            "updated_by": self.principal.id,
            "conflict_of": conflict_of,
        }
        columns = list(row)
        await conn.execute(
            "INSERT INTO note("  # noqa: S608
            + ",".join(columns)
            + ") VALUES ("
            + ",".join("?" for _ in columns)
            + ")",
            list(row.values()),
        )
        row = dict(
            (
                await conn.execute_fetchall(
                    "SELECT *,rowid AS fts_id FROM note WHERE id=?", (note_id,)
                )
            )[0]
        )
        await self._index(conn, row)
        await self._revision(conn, row, "create", coalesce=False)
        if decision_journal is not None:
            from spunto.core.decision_capture import register_capture

            await register_capture(conn, row, decision_journal, self)
        if agent:
            from spunto.core.agent_review import remember_creation

            await remember_creation(conn, row)
        if not row["private"] and not row["machine"]:
            self.store.emit("note.embed", row["id"], row["version"])
        self.store.emit("note.saved", row["id"], row["version"])
        return await self._serialize(conn, row)

    async def create(
        self,
        body: str,
        id: str | None = None,
        created_at: int | None = None,
        source: dict | None = None,
        private: bool = False,
        op_id: str | None = None,
        dedupe: bool = False,
        *,
        decision_journal=None,
    ) -> dict:
        self._write_allowed()
        _body(body)
        now = now_ms()
        note_id = _id(id, now)
        if private and not self.principal.private_ok:
            raise Problem(403, "private_note_forbidden", "This token is not allowed private notes.")
        if created_at is not None and (created_at < 0 or created_at > now + 86_400_000):
            raise Problem(
                422,
                "validation_failed",
                "created_at must be a valid time no more than one day ahead.",
            )
        async with self.store.write() as conn:
            operation_owner = self.principal.id
            if op_id:
                journal = None if decision_journal is None else dict(decision_journal)
                fingerprint = hashlib.sha256(
                    json.dumps([body, id, created_at, source or {}, private, journal]).encode()
                ).hexdigest()
                # Browser drafts outlive a rotated cookie session. PAT and device
                # operations retain their individual credential namespaces.
                if self.principal.kind == "session":
                    owner_rows = await conn.execute_fetchall("SELECT created_at FROM owner")
                    if owner_rows:
                        operation_owner = f"owner-session:{owner_rows[0][0]}"
                prior = await conn.execute_fetchall(
                    "SELECT result FROM applied_op WHERE credential_id=? AND op_id=?",
                    (operation_owner, op_id),
                )
                if prior:
                    result = json.loads(prior[0][0])
                    # Receipts written before fingerprints were stored still replay.
                    if result.pop("request_fingerprint", fingerprint) != fingerprint:
                        raise Problem(
                            409, "idempotency_mismatch", "The request ID was already used."
                        )
                    await self._row(conn, result["id"])
                    return result
            if dedupe and decision_journal is None:
                duplicate = await conn.execute_fetchall(
                    (
                        "SELECT *,rowid AS fts_id FROM note WHERE created_by=? AND body_hash=? "
                        "AND body=? AND created_at>=? AND trashed_at IS NULL ORDER BY "
                        "created_at DESC LIMIT 1"
                    ),
                    (
                        self.principal.id,
                        hashlib.sha256(body.encode()).hexdigest(),
                        body,
                        now - COALESCE_MS,
                    ),
                )
                if (
                    duplicate
                    and (self.principal.private_ok or not duplicate[0]["private"])
                    and (self.principal.external_ok or duplicate[0]["origin"] != "external")
                ):
                    result = await self._serialize(conn, duplicate[0])
                    result["duplicate"] = True
                else:
                    result = await self._insert(
                        conn,
                        body,
                        note_id,
                        created_at if created_at is not None else now,
                        source or {},
                        private,
                    )
            else:
                exists = await conn.execute_fetchall(
                    (
                        "SELECT 1 FROM note WHERE id=? UNION SELECT 1 FROM tombstone WHERE "
                        "kind='note' AND id=?"
                    ),
                    (note_id, note_id),
                )
                if exists:
                    raise Problem(
                        409, "id_conflict", "A note with that id already exists or was deleted."
                    )
                result = await self._insert(
                    conn,
                    body,
                    note_id,
                    created_at if created_at is not None else now,
                    source or {},
                    private,
                    decision_journal=decision_journal,
                )
            if op_id:
                await conn.execute(
                    "INSERT INTO applied_op(credential_id,op_id,result,applied_at) "
                    "VALUES (?,?,?,?)",
                    (
                        operation_owner,
                        op_id,
                        json.dumps({**result, "request_fingerprint": fingerprint}),
                        now,
                    ),
                )
            return result

    async def get(
        self,
        id: str,
        include_trashed: bool = False,
        render: bool = False,
        *,
        note_tools: bool = False,
        agent_review: bool = False,
    ) -> dict:
        async with self.store.read() as conn:
            row = await self._row(conn, id, include_trashed=include_trashed)
            note = await self._serialize(conn, row, render=render)
            if note_tools:
                from spunto.core.note_tools import inputs

                note["note_tool_inputs"] = await inputs(conn, row, note)
            if agent_review:
                from spunto.core.agent_review import comparison

                if review := await comparison(conn, row, note):
                    note["agent_review"] = review
            return note

    async def adopt(self, id: str, base_version: int) -> dict:
        if not self.principal.owner:
            raise Problem(403, "owner_required", "Use an owner session or device.")
        self._write_allowed()
        async with self.store.write() as conn:
            row = await self._row(conn, id)
            if row["version"] != base_version:
                raise Problem(409, "version_conflict", "The note changed. Review it again.")
            if not row["machine"]:
                raise Problem(409, "note_not_machine_written", "This note does not need adoption.")
            return await self._update(
                conn, row, row["body"], "adopt", changes={"machine": 0}, coalesce=False
            )

    async def _edit_base(self, conn, row, incoming, version, *, restore=False):
        if version > row["version"] and not restore:
            raise Problem(409, "resync_required", "Reconcile after the server restore.")
        if version >= row["version"] or incoming == row["body"]:
            return None
        rows = await conn.execute_fetchall(
            "SELECT body FROM note_revision WHERE note_id=? AND version=?", (row["id"], version)
        )
        return rows[0][0] if rows else None

    @staticmethod
    async def _merge_body(row, incoming, version, ancestor):
        """None explicitly requests a preserved copy. Never approximate a missing base."""
        if version == row["version"] or incoming == row["body"]:
            return incoming
        if ancestor is None:
            return None
        merged = await asyncio.to_thread(merge, ancestor, row["body"], incoming)
        return merged if merged is not None and len(merged) <= MAX_BODY else None

    def _operation(self, kind, key, *args):
        if not key:
            return None
        actor = self.principal.id
        if self.principal.kind == "session":
            actor = self.principal.user_id or "local"
        # The scoped database already isolates workspaces. Keep direct shares distinct.
        path = "shared" if getattr(self.store, "shared_note_id", None) else "direct"
        scope = f"{kind}:{path}:{self.principal.kind}:{actor}"
        return scope, key, hashlib.sha256(json.dumps(args).encode()).hexdigest()

    @staticmethod
    async def _receipt(conn, operation):
        if operation:
            receipts = await conn.execute_fetchall(
                "SELECT result FROM applied_op WHERE credential_id=? AND op_id=?", operation[:2]
            )
            if receipts:
                prior = json.loads(receipts[0][0])
                if prior["digest"] != operation[2]:
                    raise Problem(409, "idempotency_mismatch", "The request ID was already used.")
                return prior["outcome"]
        return None

    @staticmethod
    async def _record(conn, operation, result):
        if operation:
            outcome = {
                k: result[k]
                for k in ("id", "version", "conflict", "conflict_id", "merged")
                if k in result
            }
            await conn.execute(
                "INSERT INTO applied_op(credential_id,op_id,result,applied_at) VALUES (?,?,?,?)",
                (
                    *operation[:2],
                    json.dumps({"digest": operation[2], "outcome": outcome}),
                    now_ms(),
                ),
            )

    async def edit(self, id: str, body: str, base_version: int, *, request_id=None) -> dict:
        self._write_allowed()
        _body(body, allow_empty=True)
        operation = self._operation("edit", request_id, id, body, base_version)
        while True:
            async with self.store.read() as conn:
                snapshot = await self._row(conn, id)
                ancestor = await self._edit_base(conn, snapshot, body, base_version)
            merged = await self._merge_body(snapshot, body, base_version, ancestor)
            async with self.store.write() as conn:
                row = await self._row(conn, id)
                prior = await self._receipt(conn, operation)
                if prior:
                    if prior.get("conflict"):
                        await self._row(conn, prior["conflict_id"])
                        return {**prior, "replayed": True}
                    # Acknowledge without applying the edit again. Always return a
                    # currently visible representation, even after later edits.
                    return {
                        **await self._serialize(conn, row),
                        **({"merged": True} if prior.get("merged") else {}),
                    }
                if row["version"] != snapshot["version"]:
                    continue
                result = await self._commit_edit(conn, row, body, base_version, merged)
                await self._record(conn, operation, result)
                return result

    async def edit_in_transaction(
        self, conn, id, body, base_version, *, restore=False, machine=False, coalesce=True
    ):
        """Sync stores both the domain result and the receipt in this transaction."""
        _body(body, allow_empty=True)
        row = await self._row(conn, id, include_trashed=restore)
        ancestor = await self._edit_base(conn, row, body, base_version, restore=restore)
        merged = await self._merge_body(row, body, base_version, ancestor)
        return await self._commit_edit(
            conn,
            row,
            body,
            base_version,
            merged,
            restore=restore,
            machine=machine,
            coalesce=coalesce,
        )

    async def _commit_edit(
        self, conn, row, body, base_version, merged, *, restore=False, machine=False, coalesce=True
    ):
        id, current = row["id"], row["version"]
        if merged is not None:
            result = await self._update(
                conn, row, merged, "edit" if base_version == current else "merge", coalesce=coalesce
            )
            if base_version != current:
                result["merged"] = True
            return result
        copy = await self._insert(
            conn,
            body,
            str(uuid.uuid7()),
            row["created_at"],
            {"kind": row["source_kind"], "ref": row["source_ref"], "url": row["source_url"]},
            bool(row["private"]),
            origin=row["origin"],
            conflict_of=id,
            machine=machine if restore else False,
        )
        return {"conflict": True, "conflict_id": copy["id"], "version": current, "note": copy}

    async def append(
        self,
        id: str,
        text: str,
        expected_version: int | None = None,
        separator: str = "paragraph",
        *,
        request_id: str | None = None,
    ) -> dict:
        self._write_allowed()
        if not text:
            raise Problem(422, "validation_failed", "text must not be empty.")
        async with self.store.write() as conn:
            row = await self._row(conn, id)
            if request_id:
                # A separate namespace keeps create and append identifiers independent.
                owner = "append:" + self.principal.id
                fingerprint = hashlib.sha256(
                    json.dumps([id, text, separator, expected_version]).encode()
                ).hexdigest()
                prior = await conn.execute_fetchall(
                    "SELECT result FROM applied_op WHERE credential_id=? AND op_id=?",
                    (owner, request_id),
                )
                if prior:
                    receipt = json.loads(prior[0][0])
                    if receipt["fingerprint"] != fingerprint:
                        raise Problem(
                            409, "id_conflict", "This request_id belongs to another append."
                        )
                    return {"id": id, "version": receipt["version"]}
            if expected_version is not None and expected_version != row["version"]:
                raise Problem(
                    409,
                    "version_conflict",
                    f"That note is now version {row['version']}; read it and retry.",
                )
            result = await self._update(
                conn,
                row,
                _extended(row["body"], ("\n" if separator == "line" else "\n\n") + text),
                "append",
            )
            if request_id:
                await conn.execute(
                    "INSERT INTO applied_op(credential_id,op_id,result,applied_at) "
                    "VALUES (?,?,?,?)",
                    (
                        owner,
                        request_id,
                        json.dumps({"fingerprint": fingerprint, "version": result["version"]}),
                        now_ms(),
                    ),
                )
            return result

    async def daily_entry(self, entry_id: str, day: date, captured_at: datetime, text: str):
        """One running note per workspace, account and client-selected local day."""
        self._write_allowed()
        if not self.principal.owner:
            raise Problem(403, "owner_required", "Use a session or paired device.")
        stamp = int(captured_at.timestamp() * 1000)
        if (
            stamp < 0
            or stamp > now_ms() + 86_400_000
            or (captured_at.date() - day).days not in (0, 1)
            or not text.strip()
            or len(text) > 20_000
        ):
            raise Problem(422, "validation_failed", "Check the entry text, day and time.")
        actor = self.principal.user_id or "local"
        key = f"daily:{actor}:{day.isoformat()}"
        operation = (
            f"daily:{actor}",
            entry_id,
            hashlib.sha256(
                json.dumps([day.isoformat(), captured_at.isoformat(), text]).encode()
            ).hexdigest(),
        )
        async with self.store.write() as conn:
            prior = await self._receipt(conn, operation)
            if prior:
                await self._row(conn, prior["id"], include_trashed=True)
                return prior
            # Reserve a namespace in the unique origin key, separate from import plugins.
            rows = await conn.execute_fetchall("SELECT id FROM note WHERE import_key=?", (key,))
            entry = f"{captured_at.isoformat(timespec='seconds')}\n\n{text}"
            if rows:
                row = await self._row(conn, rows[0][0], include_trashed=True)
                if row["trashed_at"] is not None:
                    raise Problem(409, "daily_note_unavailable", "Restore the daily note first.")
                result = await self._update(
                    conn, row, _extended(row["body"], "\n\n" + entry), "append", coalesce=False
                )
            else:
                result = await self._insert(
                    conn,
                    f"# {day.isoformat()}\n\n" + entry,
                    str(uuid.uuid7()),
                    stamp,
                    {"kind": "android", "ref": "daily"},
                    False,
                )
                await conn.execute("UPDATE note SET import_key=? WHERE id=?", (key, result["id"]))
            await self._record(conn, operation, result)
            return {"id": result["id"], "version": result["version"]}

    async def set_labels(
        self, id: str, add: builtins.list[str], remove: builtins.list[str]
    ) -> dict:
        self._write_allowed()
        try:
            for path in [*add, *remove]:
                label_key(path)
        except ValueError as exc:
            raise Problem(422, "validation_failed", str(exc)) from None
        async with self.store.write() as conn:
            row = await self._row(conn, id)
            try:
                body = apply_labels(row["body"], add, remove)
            except ValueError as exc:
                raise Problem(422, "validation_failed", str(exc)) from None
            if body == row["body"]:
                return await self._serialize(conn, row)
            return await self._update(conn, row, body, "label_rewrite", coalesce=False)

    async def flags(
        self, id: str, flags: dict, clocks: dict | None = None, *, expected_version=None
    ) -> dict:
        self._write_allowed()
        async with self.store.write() as conn:
            if expected_version is not None:
                row = await self._row(conn, id, include_trashed=True)
                self._require_version(row, expected_version)
            return await self.flags_in_transaction(conn, id, flags, clocks)

    async def flags_in_transaction(self, conn, id, flags, clocks=None):
        now, changes, moved = now_ms(), {}, {}
        row = await self._row(conn, id, include_trashed=True)
        for name, value in flags.items():
            if name not in {"pinned", "archived", "trashed", "private"} or not isinstance(
                value, bool
            ):
                raise Problem(
                    422,
                    "validation_failed",
                    "Use pinned, archived, trashed or private boolean flags.",
                )
            if name == "private" and not self.principal.private_ok:
                raise Problem(
                    403,
                    "private_note_forbidden",
                    "This token is not allowed to change privacy.",
                )
            clock = min((clocks or {}).get(name, now), now)
            if clock < row[f"{name}_clock"]:
                continue
            moved[f"{name}_clock"] = clock
            column = name if name in {"pinned", "private"} else f"{name}_at"
            current = bool(row[column]) if column == name else row[column] is not None
            if value != current:
                changes[column] = int(value) if column == name else now if value else None
        if not changes:
            # Repeating a flag settles later arrivals but is not an edit: the promised
            # deletion date, the version and the history stay as they are.
            moved = {column: clock for column, clock in moved.items() if clock > row[column]}
            if moved:
                await conn.execute(
                    "UPDATE note SET " + ",".join(f"{k}=?" for k in moved) + " WHERE id=?",  # noqa: S608
                    [*moved.values(), id],
                )
            return await self._serialize(conn, {**row, **moved})
        result = await self._update(conn, row, row["body"], "edit", changes={**changes, **moved})
        if changes.get("trashed_at") is not None:
            self.emit_trashed(result)
        return result

    def emit_trashed(self, note) -> None:
        self.store.emit(
            "note.trashed",
            note["id"],
            note["version"],
            private=note["private"],
            machine=note["machine"],
            origin=note["origin"],
            change_seq=note["change_seq"],
        )

    async def revisions(self, id: str) -> builtins.list[dict]:
        async with self.store.read() as conn:
            await self._row(conn, id, include_trashed=True)
            rows = await conn.execute_fetchall(
                (
                    "SELECT version,body,change_kind,changed_by,changed_at FROM "
                    "note_revision WHERE note_id=? ORDER BY version DESC"
                ),
                (id,),
            )
            return [{**dict(r), "changed_at": iso(r["changed_at"])} for r in rows]

    @staticmethod
    def _require_version(row, expected_version):
        if expected_version is not None and row["version"] != expected_version:
            raise Problem(409, "version_conflict", "The note changed. Review it again.")

    async def restore_revision(
        self, id: str, version: int, *, expected_version: int | None = None
    ) -> dict:
        self._write_allowed()
        if self.principal.kind != "session":
            raise Problem(403, "session_required", "Restore history from an owner session.")
        async with self.store.write() as conn:
            row = await self._row(conn, id, include_trashed=True)
            self._require_version(row, expected_version)
            revisions = await conn.execute_fetchall(
                "SELECT body FROM note_revision WHERE note_id=? AND version=?", (id, version)
            )
            if not revisions:
                raise Problem(404, "not_found", "That revision is unavailable.")
            return await self._update(conn, row, revisions[0][0], "restore", coalesce=False)

    async def _delete(self, conn, row) -> None:
        from spunto.ai.vectors import purge_note_vectors

        if row["source_kind"] == "plugin" and row["source_ref"] == "decision-journal":
            # Older installations could prune the original creation receipt while
            # the linked record still existed. Preserve the acknowledgement before
            # deleting the record and its prose via the note's foreign key.
            journal_records = await conn.execute_fetchall(
                "SELECT collection,id FROM plugin_record WHERE plugin_id='decision-journal' "
                "AND note_id=? AND collection IN ('decisions','outcomes')",
                (row["id"],),
            )
            for record in journal_records:
                prefix = "decision:" if record["collection"] == "decisions" else "outcome:"
                await conn.execute(
                    "INSERT INTO applied_op(credential_id,op_id,result,applied_at) "
                    "VALUES (?,?,?,?) "
                    "ON CONFLICT(credential_id,op_id) DO NOTHING",
                    (
                        "plugin:decision-journal",
                        prefix + record["id"],
                        json.dumps({"id": row["id"]}),
                        now_ms(),
                    ),
                )
        await purge_note_vectors(conn, row["id"])
        copies = await conn.execute_fetchall(
            "SELECT *,rowid AS fts_id FROM note WHERE conflict_of=?", (row["id"],)
        )
        for copy in copies:
            await self._update(
                conn,
                dict(copy),
                copy["body"],
                "edit",
                changes={"conflict_of": None},
                coalesce=False,
            )
        outputs = await conn.execute_fetchall(
            "SELECT 'suggestion' AS kind,id FROM suggestion WHERE note_id=? UNION ALL "
            "SELECT 'annotation',plugin_id||'/'||note_id||'/'||kind FROM annotation WHERE "
            "note_id=?",
            (row["id"], row["id"]),
        )
        for output in outputs:
            await conn.execute(
                "INSERT OR REPLACE INTO tombstone(kind,id,change_seq,deleted_at) VALUES (?,?,?,?)",
                (output["kind"], output["id"], await sequence(conn), now_ms()),
            )
        event_flags = {
            "private": bool(row["private"]),
            "machine": bool(row["machine"]),
            "origin": row["origin"],
        }
        await conn.execute("DELETE FROM note_fts WHERE rowid=?", (row["fts_id"],))
        await conn.execute("DELETE FROM note WHERE id=?", (row["id"],))
        deleted_seq = await sequence(conn)
        await conn.execute(
            (
                "INSERT INTO tombstone(kind,id,change_seq,deleted_at) "
                "VALUES ('note',?,?,?) ON CONFLICT(kind,id) DO "
                "UPDATE SET "
                "change_seq=excluded.change_seq,deleted_at=excluded.deleted_at"
            ),
            (row["id"], deleted_seq, now_ms()),
        )
        self.store.emit(
            "note.purged", row["id"], row["version"], **event_flags, change_seq=deleted_seq
        )

    async def delete(self, id: str) -> None:
        if self.principal.kind != "session":
            raise Problem(403, "session_required", "Delete forever from an owner session.")
        async with self.store.write() as conn:
            row = await self._row(conn, id, include_trashed=True)
            if row["trashed_at"] is None:
                raise Problem(
                    409, "not_trashed", "Move this note to the trash before deleting forever."
                )
            await self._delete(conn, row)

    @staticmethod
    def _selection_revision(rows, *context):
        digest = hashlib.sha256(json.dumps(context).encode())
        for row in rows:
            digest.update(json.dumps([row["id"], row["change_seq"]]).encode())
        return digest.hexdigest()

    async def trash_preview(self) -> dict:
        if self.principal.kind != "session":
            raise Problem(403, "session_required", "Review trash from an owner session.")
        async with self.store.read() as conn:
            rows = await conn.execute_fetchall(
                "SELECT id,change_seq FROM note WHERE trashed_at IS NOT NULL ORDER BY id"
            )
        return {"count": len(rows), "revision": self._selection_revision(rows, "trash")}

    async def empty_trash(self, revision: str) -> int:
        if self.principal.kind != "session":
            raise Problem(403, "session_required", "Empty the trash from an owner session.")
        async with self.store.write() as conn:
            rows = await conn.execute_fetchall(
                "SELECT *,rowid AS fts_id FROM note WHERE trashed_at IS NOT NULL ORDER BY id"
            )
            if self._selection_revision(rows, "trash") != revision:
                raise Problem(
                    409, "trash_changed", "Trash changed. Review it again before deleting."
                )
            for row in rows:
                await self._delete(conn, row)
            return len(rows)

    def _filters(
        self, label_paths: builtins.list[str], from_date, to_date
    ) -> tuple[builtins.list[str], builtins.list]:
        visibility, args = self._visibility()
        conditions = [f"({visibility})"]
        for path in label_paths:
            try:
                key = label_key(path)
            except ValueError as exc:
                raise Problem(422, "validation_failed", str(exc)) from None
            conditions.append(
                "EXISTS (SELECT 1 FROM note_label nl JOIN label l ON nl.label_id=l.id "
                "WHERE nl.note_id=n.id AND (l.key=? OR "
                "substr(l.key,1,length(?)+1)=?||'/'))"
            )
            args.extend([key, key, key])
        if (start := _date_ms(from_date)) is not None:
            conditions.append("n.created_at>=?")
            args.append(start)
        if (end := _date_ms(to_date, end=True)) is not None:
            conditions.append("n.created_at<?")
            args.append(end)
        return conditions, args

    async def list(
        self,
        view: str = "timeline",
        labels: builtins.list[str] | None = None,
        from_date=None,
        to_date=None,
        limit: int = 50,
        cursor: str | None = None,
        render: bool = False,
        titles_only: bool = False,
    ) -> dict:
        builtin_views = {
            "timeline",
            "archive",
            "trash",
            "conflicts",
            "all",
            "pinned",
            "active-pinned",
            "active-unlabeled",
            "recent",
            "search",
        }
        conditions, args = self._filters(labels or [], from_date, to_date)
        if view not in builtin_views:
            from spunto.host.views import compile_filter

            host = getattr(self.store, "plugin_host", None)
            plugin_id, _, view_id = view.partition("/")
            state = host.states.get(plugin_id) if host else None
            manifests = host.manifests if host else {}
            views = manifests.get(plugin_id, {}).get("contributes", {}).get("views", [])
            chosen = next((v for v in views if v["id"] == view_id), None)
            if not state or state["state"] != "enabled" or state["switch"] != "on" or not chosen:
                raise Problem(404, "not_found", "That view is unavailable.")
            async with self.store.read() as conn:
                hidden = await conn.execute_fetchall(
                    "SELECT value FROM setting WHERE key='hidden_views'"
                )
            if hidden and view in json.loads(hidden[0][0]):
                raise Problem(404, "not_found", "That view is unavailable.")
            extra, extra_args = compile_filter(chosen["filter"], plugin_id=plugin_id, now=now_ms())
            conditions.extend(["n.trashed_at IS NULL", extra])
            args.extend(extra_args)
        else:
            conditions.extend(
                {
                    "timeline": ["n.trashed_at IS NULL", "n.archived_at IS NULL"],
                    "archive": ["n.trashed_at IS NULL", "n.archived_at IS NOT NULL"],
                    "trash": ["n.trashed_at IS NOT NULL"],
                    "conflicts": ["n.trashed_at IS NULL", "n.conflict_of IS NOT NULL"],
                    "pinned": ["n.trashed_at IS NULL", "n.pinned=1"],
                    "active-pinned": [
                        "n.trashed_at IS NULL",
                        "n.archived_at IS NULL",
                        "n.pinned=1",
                    ],
                    "active-unlabeled": [
                        "n.trashed_at IS NULL",
                        "n.archived_at IS NULL",
                        "NOT EXISTS (SELECT 1 FROM note_label nl WHERE nl.note_id=n.id)",
                    ],
                    "recent": ["n.trashed_at IS NULL"],
                    "search": ["n.trashed_at IS NULL", "n.archived_at IS NULL"],
                    "all": [],
                }[view]
            )
        fingerprint = hashlib.sha256(
            json.dumps([self.principal.id, conditions, args, view]).encode()
        ).hexdigest()[:16]
        position = _cursor(cursor, fingerprint)
        recent = view in {"recent", "search"}
        if position:
            if (
                len(position) != (2 if recent else 3)
                or not all(type(value) is int for value in position[:-1])
                or not isinstance(position[-1], str)
            ):
                raise Problem(422, "validation_failed", "Invalid note cursor.")
            conditions.append(
                "(n.created_at,n.id)<(?,?)" if recent else "(n.pinned,n.created_at,n.id)<(?,?,?)"
            )
            args.extend(position)
        order = (
            "n.created_at DESC,n.id DESC" if recent else "n.pinned DESC,n.created_at DESC,n.id DESC"
        )
        async with self.store.read() as conn:
            # The fragments are fixed above; all caller values remain bound parameters.
            rows = await conn.execute_fetchall(
                (
                    "SELECT n.id,n.title,n.pinned,n.created_at,n.origin,n.source_kind,n.source_ref "
                    if titles_only
                    else "SELECT n.* "
                )
                + "FROM note n WHERE "  # noqa: S608
                + " AND ".join(conditions)
                + f" ORDER BY {order} LIMIT ?",
                [*args, limit + 1],
            )
            if titles_only:
                result = [
                    {
                        "id": r["id"],
                        "title": r["title"],
                        "pinned": bool(r["pinned"]),
                        "origin": r["origin"],
                        "source": {"kind": r["source_kind"], "ref": r["source_ref"]},
                    }
                    for r in rows[:limit]
                ]
            else:
                result = await self._serialize_many(conn, rows[:limit], render=render)
        last = rows[limit - 1] if len(rows) > limit else None
        return {
            "notes": result,
            "next_cursor": _next(
                (
                    [last["created_at"], last["id"]]
                    if recent
                    else [last["pinned"], last["created_at"], last["id"]]
                ),
                fingerprint,
            )
            if last
            else None,
        }

    async def _keyword_candidates(self, conn, conditions, args, match, ranked, position=None):
        conditions, args = list(conditions), list(args)
        conditions.append("note_fts MATCH ?")
        args.append(match)
        join = " JOIN note_fts ON note_fts.rowid=n.rowid"
        if position is not None:
            if not position:
                return []
            conditions.append("n.id IN (" + ",".join("?" for _ in position) + ")")
            candidates = await conn.execute_fetchall(
                "SELECT n.id FROM note n" + join + " WHERE " + " AND ".join(conditions),  # noqa: S608
                [*args, *position],
            )
            visible_ids = {row["id"] for row in candidates}
            candidates = [{"id": note_id} for note_id in position if note_id in visible_ids]
        else:
            # Resolve ties before applying the candidate limit.
            order = "score,n.updated_at DESC,n.id DESC" if ranked else "n.created_at DESC,n.id DESC"
            if ranked:
                conditions.append("note_fts.rank MATCH 'bm25(2.0,1.0,0.5)'")
            query = (
                "SELECT n.id"  # noqa: S608
                + (",n.updated_at,note_fts.rank AS score" if ranked else "")
                + " FROM note n"
                + join
                + " WHERE "
                + " AND ".join(conditions)
                + f" ORDER BY {order} LIMIT 50"
            )
            candidates = await conn.execute_fetchall(query, args)
        return candidates

    async def search(
        self,
        query: str = "",
        labels: builtins.list[str] | None = None,
        from_date=None,
        to_date=None,
        include_archived: bool = False,
        sort: str = "relevance",
        limit: int = 50,
        cursor: str | None = None,
        *,
        render: bool = False,
        mode: str = "hybrid",
        machine: bool | None = None,
        match_any: bool = False,
        note_ids: builtins.list[str] | None = None,
    ) -> dict:
        if len(query) > MAX_QUERY:
            raise Problem(
                422, "validation_failed", f"query must have at most {MAX_QUERY} characters."
            )
        match, inline = search_query(query, match_any=match_any)
        if not match and not inline and query.strip():
            # Punctuation alone has no words to match; listing every note would read as hits.
            return {"hits": [], "next_cursor": None, "semantic": "off"}
        # Fold data inside quoted terms, keeping FTS operators such as OR intact.
        match = re.sub(r'"[^"]*"', lambda term: fold(term[0]), match)
        conditions, args = self._filters([*(labels or []), *inline], from_date, to_date)
        conditions.append("n.trashed_at IS NULL")
        if note_ids is not None:
            if (
                not isinstance(note_ids, list)
                or len(note_ids) > 500
                or any(not isinstance(value, str) or len(value) != 36 for value in note_ids)
            ):
                raise Problem(422, "validation_failed", "Invalid note scope.")
            if not note_ids:
                return {"hits": [], "next_cursor": None, "semantic": "off"}
            conditions.append("n.id IN (" + ",".join("?" for _ in note_ids) + ")")
            args.extend(note_ids)
        if not include_archived:
            conditions.append("n.archived_at IS NULL")
        if machine is not None:
            conditions.append("n.machine=?")
            args.append(int(machine))

        host = getattr(self.store, "plugin_host", None)
        sources = bool(
            host
            and any(
                host.states[plugin_id]["state"] == "enabled" and plugin.handlers["search_source"]
                for plugin_id, plugin in host.plugins.items()
            )
        )

        async def full_rows(conn, candidates):
            ids = [row["id"] for row in candidates]
            if not ids:
                return []
            found = await conn.execute_fetchall(
                "SELECT * FROM note WHERE id IN (" + ",".join("?" for _ in ids) + ")",  # noqa: S608
                ids,
            )
            by_id = {row["id"]: row for row in found}
            return [by_id[note_id] for note_id in ids]

        if mode == "hybrid" and match and sources:
            fingerprint = hashlib.sha256(
                json.dumps(
                    [
                        self.principal.id,
                        match,
                        conditions,
                        args,
                        "hybrid",
                        sort,
                        host.plugins_rev,
                    ]
                ).encode()
            ).hexdigest()[:16]
            position = _cursor(cursor, fingerprint)
            semantic = "on"
            if position and isinstance(position[0], str) and position[0] in ("on", "unavailable"):
                semantic = position.pop(0)
            if position is None:

                async def keyword_page():
                    async with self.store.read() as conn:
                        return await self._keyword_candidates(
                            conn, conditions, args, match, sort == "relevance"
                        )

                keyword, rankings = await asyncio.gather(
                    keyword_page(),
                    host.search_sources(query, principal=self.principal),
                )
                semantic = "on" if any(ok for _, ok in rankings) else "unavailable"
                keyword_ids = [hit["id"] for hit in keyword]
                meaning_ids = {note_id for ids, _ in rankings for note_id in ids}
                # Search extensions can only nominate IDs; core enforces every scope and filter.
                if meaning_ids:
                    async with self.store.read() as conn:
                        allowed = await conn.execute_fetchall(
                            "SELECT n.id FROM note n WHERE "  # noqa: S608
                            + " AND ".join(conditions)
                            + " AND n.private=0 AND n.machine=0 AND n.id IN ("
                            + ",".join("?" for _ in meaning_ids)
                            + ")",
                            [*args, *meaning_ids],
                        )
                    meaning_ids.intersection_update(row[0] for row in allowed)
                scores = {}
                for ids in [keyword_ids, *[ids for ids, ok in rankings if ok]]:
                    for rank, note_id in enumerate(ids, 1):
                        if note_id in keyword_ids or note_id in meaning_ids:
                            scores[note_id] = scores.get(note_id, 0) + 1 / (60 + rank)
                if sort == "recent" and scores:
                    async with self.store.read() as conn:
                        newest = await conn.execute_fetchall(
                            "SELECT id FROM note WHERE id IN ("  # noqa: S608
                            + ",".join("?" for _ in scores)
                            + ") ORDER BY created_at DESC,id DESC LIMIT 50",
                            list(scores),
                        )
                    ordered = [row["id"] for row in newest]
                else:
                    ordered = sorted(scores, key=lambda note_id: (-scores[note_id], note_id))[:50]
                position = [
                    [
                        note_id,
                        "both"
                        if note_id in keyword_ids and note_id in meaning_ids
                        else "keyword"
                        if note_id in keyword_ids
                        else "meaning",
                    ]
                    for note_id in ordered
                ]
            if (
                not isinstance(position, list)
                or len(position) > 50
                or any(
                    not isinstance(item, list)
                    or len(item) != 2
                    or not isinstance(item[0], str)
                    or len(item[0]) != 36
                    or item[1] not in {"keyword", "meaning", "both"}
                    for item in position
                )
                or len({item[0] for item in position}) != len(position)
            ):
                raise Problem(422, "validation_failed", "Invalid hybrid search cursor.")
            if not position:
                return {"hits": [], "next_cursor": None, "semantic": semantic}
            async with self.store.read() as conn:
                rows = await conn.execute_fetchall(
                    "SELECT n.id,n.private,n.machine FROM note n WHERE "  # noqa: S608
                    + " AND ".join(conditions)
                    + " AND n.id IN ("
                    + ",".join("?" for _ in position)
                    + ")",
                    [*args, *[item[0] for item in position]],
                )
                found = {row["id"]: row for row in rows}
                keyword_matches = {note_id for note_id, kind in position if kind != "meaning"}
                if cursor and keyword_matches:
                    checked = await self._keyword_candidates(
                        conn, conditions, args, match, False, list(keyword_matches)
                    )
                    keyword_matches = {row["id"] for row in checked}
                eligible = []
                for note_id, kind in position:
                    row = found.get(note_id)
                    if row is None:
                        continue
                    keyword_hit = note_id in keyword_matches
                    meaning_hit = kind != "keyword" and not row["private"] and not row["machine"]
                    if keyword_hit or meaning_hit:
                        eligible.append(
                            (
                                note_id,
                                "both"
                                if keyword_hit and meaning_hit
                                else "keyword"
                                if keyword_hit
                                else "meaning",
                            )
                        )
                serialized = await self._serialize_many(
                    conn,
                    await full_rows(conn, [found[note_id] for note_id, _ in eligible[:limit]]),
                    render=render,
                )
                hits = [
                    {**note, "match": kind}
                    for note, (_, kind) in zip(serialized, eligible[:limit], strict=True)
                ]
            remaining = [list(item) for item in eligible[limit:]]
            return {
                "hits": hits,
                "next_cursor": _next([semantic, *remaining], fingerprint) if remaining else None,
                "semantic": semantic,
            }

        if not match:
            view = "recent" if include_archived else "search"
            fingerprint = hashlib.sha256(
                json.dumps([self.principal.id, conditions, args, view]).encode()
            ).hexdigest()[:16]
            position = _cursor(cursor, fingerprint)
            if position is not None:
                if (
                    len(position) != 2
                    or type(position[0]) is not int
                    or not isinstance(position[1], str)
                ):
                    raise Problem(422, "validation_failed", "Invalid note cursor.")
                conditions.append("(n.created_at,n.id)<(?,?)")
                args.extend(position)
            async with self.store.read() as conn:
                candidates = await conn.execute_fetchall(
                    "SELECT n.id,n.created_at FROM note n WHERE "  # noqa: S608
                    + " AND ".join(conditions)
                    + " ORDER BY n.created_at DESC,n.id DESC LIMIT ?",
                    [*args, limit + 1],
                )
                rows = await full_rows(conn, candidates[:limit])
                hits = [
                    {**note, "match": "keyword"}
                    for note in await self._serialize_many(conn, rows, render=render)
                ]
            last = candidates[limit - 1] if len(candidates) > limit else None
            return {
                "hits": hits,
                "next_cursor": _next([last["created_at"], last["id"]], fingerprint)
                if last
                else None,
                "semantic": "off",
            }
        ranked = sort == "relevance"
        fingerprint = hashlib.sha256(
            json.dumps([self.principal.id, match, conditions, args, ranked]).encode()
        ).hexdigest()[:16]
        position = _cursor(cursor, fingerprint)
        if position is not None and (
            len(position) > 50
            or not all(isinstance(value, str) and len(value) == 36 for value in position)
            or len(set(position)) != len(position)
        ):
            raise Problem(422, "validation_failed", "Invalid search cursor.")
        async with self.store.read() as conn:
            candidates = await self._keyword_candidates(
                conn, conditions, args, match, ranked, position
            )
            rows = await full_rows(conn, candidates[:limit])
            hits = [
                {**note, "match": "keyword"}
                for note in await self._serialize_many(conn, rows, render=render)
            ]
        # BM25 depends on live corpus statistics. Carry the bounded remaining candidates,
        # rather than live scores, so unrelated new notes cannot invalidate the next page.
        remaining = [row["id"] for row in candidates[limit:]]
        return {
            "hits": hits,
            "next_cursor": _next(remaining, fingerprint) if remaining else None,
            "semantic": "off",
        }

    async def labels(
        self,
        prefix: str | None = None,
        limit: int = 500,
        *,
        include_archived: bool = True,
        after: str | None = None,
    ) -> dict:
        """Labels with note counts. The web rail leaves archived notes out, so its
        counts match the label views, which never show archived notes."""
        visibility, args = self._visibility()
        async with self.store.read() as conn:
            result = await label_queries.vocabulary(
                conn,
                postgres=getattr(self.store, "backend", None) == "postgres",
                visibility=visibility,
                args=args,
                prefix=prefix,
                include_archived=include_archived,
            )
        total = len(result)
        if after is not None:
            result = [item for item in result if label_key(item["path"]) > after]
        return {"labels": result[:limit], "total": total}

    async def label_impact(self, old: str, new: str | None) -> dict:
        key = label_key(old)
        if new is not None:
            label_key(new)
        async with self.store.read() as conn:
            rows = await label_queries.candidates(conn, old)
        samples = []
        descendants = set()
        count = 0
        for row in rows:
            before = row["body"]
            after = rewrite_labels(before, old, new)
            if before == after:
                continue
            count += 1
            if len(descendants) < 50:
                descendants.update(t.path for t in labels(before) if t.key.startswith(key + "/"))
            if len(samples) < 3:
                at = next(
                    (i for i, (a, b) in enumerate(zip(before, after, strict=False)) if a != b),
                    min(len(before), len(after)),
                )
                start = max(0, at - 70)
                samples.append(
                    {
                        "id": row["id"],
                        "before": before[start : at + 160],
                        "after": after[start : at + 160],
                    }
                )
        return {
            "notes": count,
            "samples": samples,
            "descendants": sorted(descendants)[:50],
            "revision": self._selection_revision(rows, "label", old, new),
        }

    async def rewrite_label(
        self, old: str, new: str | None, *, expected_revision: str | None = None
    ) -> int:
        if self.principal.kind != "session":
            raise Problem(
                403, "session_required", "Change the label vocabulary from an owner session."
            )
        try:
            label_key(old)
            if new is not None:
                label_key(new)
            async with self.store.write() as conn:
                rows = await label_queries.candidates(conn, old)
                if expected_revision is not None and expected_revision != self._selection_revision(
                    rows, "label", old, new
                ):
                    raise Problem(
                        409, "label_changed", "The affected notes changed. Review the label again."
                    )
                changed = 0
                for row in rows:
                    body = rewrite_labels(row["body"], old, new)
                    if body != row["body"]:
                        await self._update(conn, dict(row), body, "label_rewrite", coalesce=False)
                        changed += 1
                return changed
        except ValueError as exc:
            raise Problem(422, "validation_failed", str(exc)) from None
