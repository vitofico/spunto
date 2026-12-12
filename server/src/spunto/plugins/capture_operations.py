"""Minimal durable inbound review/progress metadata; never stores message text."""

from spunto.plugins._capture import identity


async def blocked(ctx, source, item_id, reason):
    key = identity(source, item_id)
    previous = await ctx.storage.kv.get("capture_review")
    if previous and previous.get("id") == key and previous.get("decision") == "skip":
        await ctx.storage.kv.delete("capture_review")
        return True
    if not previous or previous.get("id") != key:
        await ctx.storage.kv.set(
            "capture_review",
            {
                "id": key,
                "reason": reason,
                "created_at": ctx._host.clock(),
                "decision": None,
            },
        )
    return False


async def captured(ctx):
    await ctx.storage.kv.delete("capture_review")
    previous = await ctx.storage.kv.get("capture_progress") or {}
    await ctx.storage.kv.set(
        "capture_progress",
        {
            **previous,
            "last_success_at": ctx._host.clock(),
        },
    )


async def paused(ctx, reason, delay):
    previous = await ctx.storage.kv.get("capture_progress") or {}
    await ctx.storage.kv.set(
        "capture_progress",
        {
            **previous,
            "pause_reason": reason,
            "next_retry_at": ctx._host.clock() + delay,
        },
    )
