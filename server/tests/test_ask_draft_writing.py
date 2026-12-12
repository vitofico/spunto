"""Writing previews authorize the editor's target without adding note evidence."""

import asyncio
from dataclasses import replace

import pytest
from test_plugins_ai import OWNER
from test_plugins_ai import ai_host as ai_host

from spunto.ai.errors import AIError
from spunto.core.notes import Notes
from spunto.host import Ctx

pytestmark = pytest.mark.anyio


async def polish(host, draft, *, note_id=None, principal=OWNER):
    writing = {"action": "polish", "draft": draft}
    if note_id is not None:
        writing["note_id"] = note_id
    return await host.invoke_command("ask", "ask", {"writing": writing}, principal=principal)


async def test_writing_sends_only_selected_text_and_supports_new_drafts(ai_host):
    host, provider = ai_host
    notes = Notes(host.store, OWNER)
    selected = "A rough thought."
    outside = "A separate part of the note."
    note = await notes.create(selected + "\n" + outside)
    provider.output = {"body": "A clearer thought."}
    for note_id in (None, note["id"]):
        preview = await polish(host, selected, note_id=note_id)
        assert preview["type"] == "markdown" and preview["text"] == "A clearer thought."
    assert len(provider.chat_bodies) == 2
    for request in provider.chat_bodies:
        prompt = request["messages"][1]["content"]
        assert selected in prompt and outside not in prompt
        assert note["id"] not in prompt and "<note " not in prompt
    assert (await notes.get(note["id"]))["body"] == note["body"]


async def test_writing_rejects_an_ineligible_target_before_sending_text(ai_host):
    host, provider = ai_host
    notes = Notes(host.store, OWNER)
    source = "A rough thought."
    private = await notes.create(source, private=True)
    machine = await Ctx(host, "ask").notes.create(source)
    trashed = await notes.create(source)
    await notes.flags(trashed["id"], {"trashed": True})
    external = await notes.create(source)
    async with host.store.write() as conn:
        await conn.execute("UPDATE note SET origin='external' WHERE id=?", (external["id"],))
    provider.requests.clear()
    for note_id, principal in (
        (private["id"], OWNER),
        (machine["id"], OWNER),
        (trashed["id"], OWNER),
        ("unknown", OWNER),
        (external["id"], replace(OWNER, external_ok=False)),
    ):
        with pytest.raises(AIError, match="ai_note_refused"):
            await polish(host, source, note_id=note_id, principal=principal)
    assert not provider.requests


async def test_writing_rechecks_privacy_after_waiting_for_provider_capacity(ai_host):
    host, provider = ai_host
    notes = Notes(host.store, OWNER)
    note = await notes.create("A rough thought.")
    queue = host.gateway.queues["fixture"]
    provider.requests.clear()
    queue.active = host.gateway.profile_for("chat").concurrency
    task = asyncio.create_task(polish(host, note["body"], note_id=note["id"]))
    try:
        async with asyncio.timeout(3), queue.condition:
            await queue.condition.wait_for(lambda: bool(queue.pending))
        await notes.flags(note["id"], {"private": True})
    finally:
        async with queue.condition:
            queue.active = 0
            queue.condition.notify_all()
    async with asyncio.timeout(3):
        with pytest.raises(AIError, match="ai_note_refused"):
            await task
    assert not provider.requests


async def test_writing_rechecks_privacy_before_returning_preview(ai_host):
    host, provider = ai_host
    notes = Notes(host.store, OWNER)
    note = await notes.create("A rough thought.")
    provider.output = {"body": "A clearer thought."}

    async def hide_after_send():
        await notes.flags(note["id"], {"private": True})

    provider.on_chat = hide_after_send
    with pytest.raises(AIError, match="ai_note_refused"):
        await polish(host, note["body"], note_id=note["id"])
    assert len(provider.chat_bodies) == 1


@pytest.mark.parametrize("replacement", ["- [ ] Done\n\n```\nx\n```", "- [x] Done\n\n```\ny\n```"])
async def test_structural_change_requires_copy_only_preview(ai_host, replacement):
    from spunto.api.errors import Problem

    host, provider = ai_host
    original = "- [x] Done\n\n```\nx\n```"
    provider.output = {"body": replacement}
    with pytest.raises(Problem) as failure:
        await polish(host, original)
    assert failure.value.code == "writing_structure_changed"
    args = {"writing": {"action": "polish", "draft": original, "preview_structure": True}}
    result = await host.invoke_command("ask", "ask", args, principal=OWNER, details=True)
    assert result["structure_changed"] and result["text"] == replacement
    provider.output = {"body": original.replace("Done", "Finished")}
    assert "structure_changed" not in await host.invoke_command(
        "ask", "ask", args, principal=OWNER, details=True
    )
