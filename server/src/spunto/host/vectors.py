"""Embedding access bound to the plugin generation, route and caller scope."""

from spunto.ai.errors import AIError
from spunto.ai.passages import unfenced
from spunto.host.plugin import ContextError


class ScopedVectors:
    def __init__(self, ctx):
        self.ctx = ctx

    async def nearest(
        self, *, note_id=None, text=None, k=50, include_chunks=False, labels=None, note_ids=None
    ):
        ctx, host = self.ctx, self.ctx._host
        ctx.check("ai.embed")
        if text is not None and any(unfenced(body, text) for body in ctx._borrowed_notes.values()):
            raise AIError("refused", "ai_unfenced_note")
        if host.vectors is None or host.gateway is None:
            raise ContextError("ai_unavailable")
        profile = host.gateway.profile_for("embed", host.states[ctx.plugin_id].get("ai_route"))
        result = await host.vectors.nearest(
            note_id=note_id,
            text=text,
            k=k,
            profile=profile.name,
            plugin_id=ctx.plugin_id,
            external_ok=ctx.principal is None or ctx.principal.external_ok,
            guard=lambda: ctx.check("ai.embed"),
            include_chunks=include_chunks,
            labels=labels,
            note_ids=note_ids,
        )
        ctx.check("ai.embed")
        return result


async def related_passage(ctx, note_id, target_id):
    """Authorize and resolve a live panel match only for the owner."""
    import asyncio
    import hashlib
    import re

    from spunto.ai.passages import evidence, passages
    from spunto.ai.vectors import chunks
    from spunto.core.notes import Notes

    if (
        ctx.plugin_id != "related"
        or ctx.operation != "panel:passage"
        or not ctx.principal
        or not ctx.principal.owner
        or ctx._host.catalog_metadata["related"]["origin"] != "bundled"
    ):
        raise ContextError("owner_required")
    candidates = await ctx.vectors.nearest(note_id=note_id, k=5, include_chunks=True)
    target = next((item for item in candidates if item["id"] == target_id), None)
    if not target or not target.get("chunks"):
        return None
    domain = Notes(ctx._host.store, ctx.principal)
    async with domain.store.read() as conn:
        seed = await domain._row(conn, note_id)
        row = await domain._row(conn, target_id)
        if any(note["private"] or note["machine"] for note in (seed, row)):
            return None
        parts, stamp = await evidence(conn, row)
    fresh = await asyncio.to_thread(chunks, parts[0], "\n\n".join(parts[1:]))
    match = target["chunks"][0]
    index = match["ordinal"]
    if (
        not 0 <= index < len(fresh)
        or hashlib.sha256(fresh[index].encode()).hexdigest() != match["text_hash"]
    ):
        return None
    excerpt = passages([fresh[index]], seed["title"], 240)
    first = excerpt.strip().split("\n", 1)[0].strip()
    paragraphs = re.split(r"\n\s*\n", row["body"])
    paragraph = next((i for i, body in enumerate(paragraphs, 1) if first and first in body), None)
    async with domain.store.read() as conn:
        latest = await domain._row(conn, target_id)
        current = await domain._row(conn, note_id)
        if (
            current["version"] != seed["version"]
            or latest["version"] != row["version"]
            or (await evidence(conn, latest))[1] != stamp
        ):
            return None
    ctx.check("ai.embed")
    return {"id": target_id, "version": row["version"], "excerpt": excerpt, "paragraph": paragraph}
