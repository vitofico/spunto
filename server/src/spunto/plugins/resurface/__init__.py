"""One synced daily slip, spaced by plugin-owned last-shown records."""

import random
from datetime import datetime

from spunto.core.text import label_key
from spunto.host import Ctx, Plugin
from spunto.host.language import tr
from spunto.plugins.context_packs import command, output, owner, text

plugin = Plugin("resurface")
DAY = 86_400_000


def is_snoozed(value, now):
    return bool(value and value["until"] > now)


@plugin.command("snooze")
async def snooze(ctx: Ctx, note_id: str, action=None):
    owner(ctx)
    if not await ctx.notes.get(note_id):
        return text(tr("The note is unavailable."))
    current = await ctx.storage.records.get("snoozes", note_id)
    active = is_snoozed(current, ctx.clock())
    if action == "undo":
        await ctx.storage.records.delete("snoozes", note_id)
        return text(tr("Snooze removed."))
    if action == "snooze":
        if not active:
            await ctx.storage.records.put(
                "snoozes", note_id, {"until": ctx.clock() + 30 * DAY}, note_id=note_id
            )
        previous = await ctx.storage.kv.get("daily")
        if previous and previous.get("note_id") == note_id:
            await ctx.notes.annotate(note_id, "slip", None)
        active = True
    if active:
        return output(
            text(tr("This note is snoozed.")),
            command("snooze", tr("Undo snooze"), note_id=note_id, action="undo"),
        )
    return command("snooze", tr("Snooze for 30 days"), note_id=note_id, action="snooze")


@plugin.schedule("daily")
async def daily(ctx: Ctx) -> None:
    now = ctx.clock()
    today = datetime.fromtimestamp(now / 1000, ctx.zone)
    day = today.date().isoformat()
    previous = await ctx.storage.kv.get("daily")
    if previous and previous["day"] == day:
        return
    excluded = [label_key(path) for path in ctx.settings.get("leave_out", [])]
    # Two independent weighted reservoirs retain anniversary preference with
    # constant live metadata, while reading shown history once per page.
    picked = anniversary = None
    total = anniversary_total = 0
    cursor = None
    before = now - ctx.settings.get("min_age_days", 30) * DAY
    while True:
        page = await ctx.notes.metadata_page(cursor=cursor, before=before, labels=bool(excluded))
        shown = await ctx.storage.records.get_many("shown", [n["id"] for n in page["notes"]])
        snoozes = await ctx.storage.records.get_many("snoozes", [n["id"] for n in page["notes"]])
        for note in page["notes"]:
            if is_snoozed(snoozes.get(note["id"]), now) or any(
                label_key(path) == x or label_key(path).startswith(x + "/")
                for path in note.get("labels", [])
                for x in excluded
            ):
                continue
            last = shown.get(note["id"])
            weight = max(1, (now - last["last_shown"]) // DAY) if last else 365
            total += weight
            if random.random() * total < weight:  # noqa: S311
                picked = note
            created = datetime.fromtimestamp(note["created_at"] / 1000, ctx.zone)
            if created.year < today.year and (created.month, created.day) == (
                today.month,
                today.day,
            ):
                anniversary_total += weight
                if random.random() * anniversary_total < weight:  # noqa: S311
                    anniversary = note
        cursor = page["next_cursor"]
        if cursor is None:
            break
    picked = anniversary or picked
    if previous and previous.get("note_id"):
        await ctx.notes.annotate(previous["note_id"], "slip", None)
    if picked is None:
        await ctx.storage.kv.set("daily", {"day": day, "note_id": None})
        return
    await ctx.notes.annotate(
        picked["id"],
        "slip",
        {
            "type": "notes",
            "items": [
                {
                    "id": picked["id"],
                    "reason": tr("On this day")
                    if anniversary is not None
                    else tr("From your notes"),
                }
            ],
        },
    )
    await ctx.storage.records.put("shown", picked["id"], {"last_shown": now}, note_id=picked["id"])
    await ctx.storage.kv.set("daily", {"day": day, "note_id": picked["id"]})
