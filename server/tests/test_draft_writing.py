"""Composer previews use one generation call and leave saved notes alone."""

import json
from dataclasses import replace

import pytest
from test_plugins_ai import OWNER, state
from test_plugins_ai import ai_host as ai_host

from spunto.ai.errors import AIError
from spunto.core.notes import Notes
from spunto.host import ContextError

pytestmark = pytest.mark.anyio


@pytest.mark.parametrize(
    ("action", "draft", "instruction"),
    [
        ("polish", "A rough <draft>.", ""),
        ("develop", "An outline for a garden.", ""),
        ("write", "", "Write a two-line thank you."),
        ("translate", "Una buona idea.", "English"),
    ],
)
async def test_returns_preview_with_only_supplied_text(ai_host, action, draft, instruction):
    host, provider = ai_host
    saved_note = "A confidential saved note outside the composer"
    await Notes(host.store, OWNER).create(saved_note)
    before = await state(host)
    provider.requests.clear()
    provider.output = {"body": "Proposed text"}
    result = await host.invoke_command(
        "ask",
        "ask",
        {"writing": {"action": action, "draft": draft, "instruction": instruction}},
        principal=OWNER,
    )
    assert result["type"] == "markdown" and result["text"] == "Proposed text"
    assert [request["path"] for request in provider.requests] == ["/v1/chat/completions"]
    prompt = provider.chat_bodies[0]["messages"][1]["content"]
    assert saved_note not in prompt
    source = prompt.split("<draft-data>", 1)[1].split("</draft-data>", 1)[0]
    assert "<" not in source
    assert json.loads(source) == {"draft": draft, "instruction": instruction}
    assert await state(host) == before


@pytest.mark.parametrize(
    "arguments",
    [
        {"action": "save-answer"},
        {"action": "polish", "draft": " "},
        {"action": "polish", "draft": "a" * 2501},
        {"action": "develop", "draft": 1},
        {"action": "write", "instruction": ""},
        {"action": "translate", "draft": "Text", "instruction": "English\nAnother instruction"},
    ],
)
async def test_rejects_invalid_input_before_inference(ai_host, arguments):
    host, provider = ai_host
    provider.requests.clear()
    with pytest.raises(ValueError):
        await host.invoke_command("ask", "ask", {"writing": arguments}, principal=OWNER)
    assert not provider.requests


async def test_viewer_cannot_generate_a_preview(ai_host):
    host, provider = ai_host
    provider.requests.clear()
    with pytest.raises(ContextError, match="write_scope_required"):
        await host.invoke_command(
            "ask",
            "ask",
            {"writing": {"action": "polish", "draft": "A draft."}},
            principal=replace(OWNER, workspace_role="viewer"),
        )
    assert not provider.requests


@pytest.mark.parametrize("body", ["Une idée #garden", "Une idée [source](/a/fixture)"])
async def test_revision_cannot_drop_links_or_labels(ai_host, body):
    host, provider = ai_host
    provider.output = {"body": body}
    args = {
        "action": "translate",
        "draft": "An idea [source](/a/fixture) #garden",
        "instruction": "French",
    }
    with pytest.raises(AIError) as error:
        await host.invoke_command("ask", "ask", {"writing": args}, principal=OWNER)
    assert error.value.code == "ai_invalid_output"
