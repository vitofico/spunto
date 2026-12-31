"""Second-wave contracts on real SQLite with a fenced, synthetic ASGI provider."""

import asyncio
import json
import re
from dataclasses import replace
from pathlib import Path

import httpx
import pytest
from fastapi import FastAPI, Request

from spunto.ai.errors import AIError
from spunto.ai.gateway import Gateway
from spunto.ai.profiles import Profile
from spunto.ai.vectors import VectorIndex
from spunto.api.errors import Problem
from spunto.auth.tokens import Principal
from spunto.core.notes import MAX_BODY, Notes
from spunto.core.plugin_notes import PluginNotes
from spunto.core.suggestions import decide, pending
from spunto.host import ContextError, Ctx, Host, validate_output
from spunto.host.language import use_language
from spunto.host.testing import FakeClock
from spunto.plugins import (
    develop,
    digest,
    duplicates,
    label_gardener,
    links,
    tidy,
    translate,
)

pytestmark = pytest.mark.anyio
OWNER = Principal("owner", "session", "Owner", "write", private_ok=True)
PLUGINS = [
    "title-summary",
    "tidy",
    "duplicates",
    "label-gardener",
    "links",
    "digest",
    "develop",
    "translate",
]


class Provider:
    def __init__(self):
        self.app = FastAPI()
        self.app.post("/v1/chat/completions")(self.chat)
        self.app.post("/v1/embeddings")(self.embed)
        self.requests = []
        self.override = None
        self.callback = None

    async def chat(self, request: Request):
        value = await request.json()
        self.requests.append(value)
        prompt = value["messages"][1]["content"]
        ids = re.findall(r'<note id="([^"]+)"', prompt)
        if self.callback:
            await self.callback()
        if "Propose a concise" in prompt:
            answer = {"title": "Synthetic long note", "summary": "A short faithful summary."}
        elif "Tidy punctuation" in prompt:
            answer = {"body": "Synthetic sentence.\n\nSecond paragraph.", "meaning_preserved": True}
        elif "Translate the note" in prompt:
            answer = {"body": "Testo sintetico."}
        elif "label improvements" in prompt:
            answer = {
                "proposals": [
                    {
                        "old": None,
                        "new": "synthesis",
                        "note_ids": ids[:2],
                        "reason": "Two notes share a theme.",
                    }
                ]
            }
        else:
            answer = {"body": "Synthetic grounded follow-up.", "citations": ids[:2]}
        content = self.override if self.override is not None else json.dumps(answer)
        return {"choices": [{"finish_reason": "stop", "message": {"content": content}}]}

    async def embed(self, request: Request):
        value = await request.json()
        self.requests.append(value)
        return {
            "data": [
                {"index": i, "embedding": [1.0, 0.2, 0.1]} for i, _ in enumerate(value["input"])
            ]
        }


@pytest.fixture
async def wave(server):
    provider = Provider()
    profile = Profile(
        name="fixture",
        base_url="http://provider.test/v1",
        chat_model="fixture-chat",
        embed_model="fixture-embed",
        rate_per_min=100000,
        timeout_s=1,
    )
    settings = server.services.settings.model_copy(
        update={
            "ai_profiles": {"fixture": profile},
            "ai_chat_profile": "fixture",
            "ai_embed_profile": "fixture",
        }
    )
    gateway = Gateway(server.services.store, settings, transport=httpx.ASGITransport(provider.app))
    vectors = VectorIndex(server.services.store, gateway)
    host = Host(
        server.services.store, settings, notes_factory=PluginNotes, gateway=gateway, vectors=vectors
    )
    await host.discover()
    for plugin_id in PLUGINS:
        await host.enable(plugin_id, permissions=host.manifests[plugin_id]["permissions"])
    await vectors.sync_routes(
        {id: "fixture" for id in PLUGINS if "ai.embed" in host.manifests[id]["permissions"]}
    )
    provider.requests.clear()
    try:
        yield host, provider, Notes(host.store, OWNER)
    finally:
        await host.close()
        await gateway.close()


def ctx(host, id, *, unattended=False):
    return Ctx(host, id, principal=OWNER, unattended=unattended)


async def review(host):
    return (await pending(host.store, OWNER, scope="review"))["suggestions"]


async def test_wave_manifests_opt_in_and_api(wave):
    host, _, _ = wave
    assert all(host.manifests[id]["default"] == "off" for id in PLUGINS)
    assert host.manifests["duplicates"]["permissions"] == ["notes.read", "suggest", "ai.embed"]
    assert not any(x.startswith(("ai.", "net.")) for x in host.manifests["links"]["permissions"])


async def test_title_summary_and_tidy_are_proposals_with_ordinary_history(wave):
    host, provider, notes = wave
    note = await notes.create(" ".join(["synthetic"] * 300))
    result = await host.invoke_command(
        "title-summary", "summarize", {"note_id": note["id"]}, principal=OWNER
    )
    validate_output(result)
    current = await notes.get(note["id"])
    assert current["body"] == note["body"] and current["version"] == 1
    assert current["annotations"][0]["payload"]["text"] == "A short faithful summary."
    await decide(host.store, OWNER, result["suggestion_id"], "accept")
    assert (await notes.get(note["id"]))["body"].startswith("# Synthetic long note")
    short = await notes.create("synthetic sentence second paragraph")
    before = await notes.get(short["id"])
    result = await host.invoke_command("tidy", "tidy", {"note_id": short["id"]}, principal=OWNER)
    assert result["items"][0]["type"] == "diff"
    assert (await notes.get(short["id"]))["body"] == before["body"]
    await decide(host.store, OWNER, result["items"][1]["suggestion_id"], "dismiss")
    count = len(provider.requests)
    await tidy.tidy(ctx(host, "tidy"), short["id"])
    assert len(provider.requests) == count


async def test_tidy_preview_focuses_on_changed_lines_and_keeps_full_proposal(wave):
    host, provider, notes = wave
    before = [f"Synthetic unchanged line {index}." for index in range(24)]
    after = [*before]
    after[12] = "Synthetic corrected sentence."
    note = await notes.create("\n".join(before))
    provider.override = json.dumps({"body": "\n".join(after), "meaning_preserved": True})
    result = await host.invoke_command("tidy", "tidy", {"note_id": note["id"]}, principal=OWNER)
    hunks = result["items"][0]["hunks"]
    assert len(hunks) == 1
    assert hunks[0]["old_start"] == hunks[0]["new_start"] == 11
    assert hunks[0]["old_lines"] == before[10:15]
    assert hunks[0]["new_lines"] == after[10:15]
    assert result["items"][1]["label"] == "Apply changes"
    await decide(host.store, OWNER, result["items"][1]["suggestion_id"], "accept")
    assert (await notes.get(note["id"]))["body"] == "\n".join(after)


@pytest.mark.parametrize("many_changes", [False, True])
async def test_tidy_preview_keeps_final_newlines_and_native_hunk_budget(wave, many_changes):
    host, provider, notes = wave
    if many_changes:
        before, after = [], []
        for index in range(101):
            before.append(f"Sentence {index}")
            after.append(f"Sentence {index}.")
            context = [f"Same {index}.{line}" for line in range(5)]
            before.extend(context)
            after.extend(context)
        original, proposed = "\n".join(before), "\n".join(after)
    else:
        original, proposed = "Synthetic sentence.", "Synthetic sentence.\n"
    note = await notes.create(original)
    provider.override = json.dumps({"body": proposed, "meaning_preserved": True})
    result = await host.invoke_command("tidy", "tidy", {"note_id": note["id"]}, principal=OWNER)
    preview = result["items"][0]
    assert preview["type"] == "diff" and 1 <= len(preview["hunks"]) <= 100
    assert preview["hunks"][0]["old_lines"] != preview["hunks"][0]["new_lines"]
    if not many_changes:
        assert preview["hunks"][0]["new_lines"] == ["Synthetic sentence.", ""]
    await decide(host.store, OWNER, result["items"][1]["suggestion_id"], "accept")
    assert (await notes.get(note["id"]))["body"] == proposed


async def test_links_choose_notes_by_title_and_search_with_revision_guards(wave):
    host, _, notes = wave
    source = await notes.create("Source note for links")
    destination = await notes.create("# Synthetic chosen target\nUseful evidence")
    await notes.create("# Synthetic chosen target\nDifferent note, same title")
    result = await host.invoke_command(
        "links", "link", {"note_id": source["id"], "query": "chosen"}, principal=OWNER
    )
    validate_output(result)
    schema = result["items"][1]["schema"]
    assert "target_id" not in schema["properties"]
    choices = schema["properties"]["target"]["enum"]
    assert len(choices) == len(set(choices)) == 3
    assert all("Synthetic chosen target" in choice for choice in choices[1:])
    assert all(destination["id"] not in choice for choice in choices)
    args = {key: value["default"] for key, value in schema["properties"].items()}
    index = next(
        index
        for index, choice in enumerate(args["source_choices"], 1)
        if choice.startswith(destination["id"])
    )
    args["target"] = choices[index]
    await notes.edit(destination["id"], "Changed target words", destination["version"])
    with pytest.raises(Problem, match="note changed"):
        await host.invoke_command("links", "link", args, principal=OWNER)
    assert not await review(host)
    await notes.edit(source["id"], "Changed source words", source["version"])
    with pytest.raises(Problem, match="This note changed"):
        await host.invoke_command("links", "link", args, principal=OWNER)


async def test_links_direct_target_compatibility_and_duplicate_protection(wave):
    host, _, notes = wave
    source = await notes.create("Source note for linking")
    destination = await notes.create("Destination note")
    args = {"note_id": source["id"], "target_id": destination["id"]}
    result = await host.invoke_command("links", "link", args, principal=OWNER)
    await decide(host.store, OWNER, result["suggestion_id"], "accept")
    assert "[Destination note]" in (await notes.get(source["id"]))["body"]
    result = await host.invoke_command("links", "link", args, principal=OWNER)
    assert result["text"] == "This note already links to the selected note."
    assert len(links.targets((await notes.get(source["id"]))["body"])) == 1


@pytest.mark.parametrize("private_source", [False, True])
async def test_link_captions_escape_markdown_and_do_not_publish_private_titles(
    wave, private_source
):
    host, _, notes = wave
    source = await notes.create("Source note", private=private_source)
    for private in (False, True):
        destination = await notes.create(r"A \[bracket\] and backslash \\", private=private)
        result = await host.invoke_command(
            "links",
            "link",
            {"note_id": source["id"], "target_id": destination["id"]},
            principal=OWNER,
        )
        await decide(host.store, OWNER, result["suggestion_id"], "accept")
        body = (await notes.get(source["id"]))["body"]
        assert destination["id"] in links.targets(body)
        if private:
            assert f"[Linked note](/n/{destination['id']})" in body
        else:
            assert r"[A \[bracket\] and backslash \\]" in body


async def test_direct_link_insert_guards_versions_and_retries_concurrently(wave):
    host, _, notes = wave
    source = await notes.create("Source before insertion")
    destination = await notes.create("Current target title")
    args = {
        "note_id": source["id"],
        "target_id": destination["id"],
        "base_version": source["version"],
        "target_version": destination["version"],
        "insert": True,
    }

    async def insert():
        return await host.invoke_command("links", "link", args, principal=OWNER)

    with pytest.raises(ValueError, match="versions must be positive integers"):
        await host.invoke_command(
            "links", "link", {**args, "target_version": None}, principal=OWNER
        )
    source = await notes.edit(source["id"], "Source after edit", source["version"])
    with pytest.raises(Problem, match="This note changed"):
        await insert()
    args["base_version"] = source["version"]
    destination = await notes.flags(destination["id"], {"private": True})
    with pytest.raises(Problem, match="That note changed"):
        await insert()
    args["target_version"] = destination["version"]
    assert (await notes.get(source["id"]))["version"] == source["version"]

    with use_language("it"):
        results = await asyncio.gather(insert(), insert())
    assert {item["text"] for item in results} == {
        "Link inserted.",
        "This note already links to the selected note.",
    }
    saved = await notes.get(source["id"])
    assert saved["version"] == source["version"] + 1
    assert saved["body"] == f"Source after edit\n\n[Linked note](/n/{destination['id']})"
    assert not await review(host)
    await notes.flags(destination["id"], {"trashed": True})
    with pytest.raises(Problem) as error:
        await insert()
    assert error.value.status == 404


async def test_direct_link_preserves_notes_when_append_is_too_large(wave):
    host, _, notes = wave
    source = await notes.create("a" * MAX_BODY)
    destination = await notes.create("Destination")
    with pytest.raises(Problem) as error:
        await host.invoke_command(
            "links",
            "link",
            {
                "note_id": source["id"],
                "base_version": source["version"],
                "target_id": destination["id"],
                "target_version": destination["version"],
                "insert": True,
            },
            principal=OWNER,
        )
    assert error.value.status == 422
    assert (await notes.get(source["id"]))["version"] == source["version"]


async def test_legacy_link_refreshes_caption_when_privacy_changes(wave):
    host, _, notes = wave
    source = await notes.create("Private source", private=True)
    destination = await notes.create("Original caption")
    pill = await host.invoke_command(
        "links", "link", {"note_id": source["id"], "target_id": destination["id"]}, principal=OWNER
    )
    suggestion_id = pill["suggestion_id"]
    # Reproduce the old on-disk payload that included the title.
    async with host.store.write() as conn:
        await conn.execute(
            "UPDATE suggestion SET payload=? WHERE id=?",
            (json.dumps({"text": f"[Original caption](/n/{destination['id']})"}), suggestion_id),
        )

    async def previews():
        return [
            (await notes.get(source["id"]))["suggestions"][0]["payload"]["text"],
            (await review(host))[0]["payload"]["text"],
        ]

    assert all("Original caption" in text for text in await previews())
    destination = await notes.edit(destination["id"], "Updated caption", destination["version"])
    assert all("Updated caption" in text for text in await previews())
    await notes.flags(destination["id"], {"private": True})
    safe = f"[Linked note](/n/{destination['id']})"
    assert await previews() == [safe, safe]
    applied = await decide(host.store, OWNER, suggestion_id, "accept")
    assert applied["suggestion"]["payload"]["text"] == safe
    assert applied["result"]["body"] == "Private source\n\n" + safe
    retry = await decide(host.store, OWNER, suggestion_id, "accept")
    assert retry["suggestion"]["payload"]["text"] == safe
    assert retry["applied"] is False
    await notes.flags(destination["id"], {"trashed": True})
    redacted = await decide(host.store, OWNER, suggestion_id, "accept")
    assert redacted["suggestion"]["status"] == "accepted"
    assert redacted["suggestion"]["payload"] == {} and redacted["applied"] is False


@pytest.mark.parametrize("unavailable", ["trashed", "inaccessible", "malformed"])
async def test_legacy_link_does_not_expose_or_apply_unavailable_destination(wave, unavailable):
    host, _, notes = wave
    source = await notes.create("Source note")
    destination = await notes.create("Destination caption")
    pill = await host.invoke_command(
        "links", "link", {"note_id": source["id"], "target_id": destination["id"]}, principal=OWNER
    )
    principal = OWNER
    if unavailable == "trashed":
        await notes.flags(destination["id"], {"trashed": True})
    elif unavailable == "inaccessible":
        await notes.flags(destination["id"], {"private": True})
        principal = replace(OWNER, private_ok=False)
    else:
        async with host.store.write() as conn:
            await conn.execute(
                "UPDATE suggestion SET payload=? WHERE id=?",
                (
                    json.dumps({"text": f"[Caption](/n/{destination['id']}) and extra text"}),
                    pill["suggestion_id"],
                ),
            )
    assert not (await Notes(host.store, principal).get(source["id"]))["suggestions"]
    assert not (await pending(host.store, principal))["suggestions"]
    with pytest.raises(Problem) as error:
        await decide(host.store, principal, pill["suggestion_id"], "accept")
    assert error.value.status == 404
    assert (await notes.get(source["id"]))["version"] == source["version"]


async def test_legacy_link_accept_leaves_existing_reference_unchanged(wave):
    host, _, notes = wave
    source = await notes.create("Source note")
    destination = await notes.create("Destination caption")
    pill = await host.invoke_command(
        "links", "link", {"note_id": source["id"], "target_id": destination["id"]}, principal=OWNER
    )
    manually_linked = await notes.edit(
        source["id"],
        f"Source note [with link][ref]\n\n[ref]: /n/{destination['id']}",
        source["version"],
    )
    await decide(host.store, OWNER, pill["suggestion_id"], "accept")
    saved = await notes.get(source["id"])
    assert saved["body"] == manually_linked["body"]
    assert saved["version"] == manually_linked["version"]


async def test_private_machine_and_stale_sources_never_mutate(wave):
    host, provider, notes = wave
    private = await notes.create("synthetic secret", private=True)
    machine = await ctx(host, "develop").notes.create("synthetic prior output")
    for id in (private["id"], machine["id"]):
        assert (await translate.translate(ctx(host, "translate"), id, "it"))["type"] == "text"
        result = await host.invoke_command(
            "title-summary", "summarize", {"note_id": id}, principal=OWNER
        )
        assert result["text"] == "This note is unavailable for Title and summary."
    trashed = await notes.create("synthetic trashed note")
    await notes.flags(trashed["id"], {"trashed": True})
    result = await host.invoke_command(
        "title-summary", "summarize", {"note_id": trashed["id"]}, principal=OWNER
    )
    assert result["text"] == "This note is unavailable for Title and summary."
    assert not provider.requests
    note = await notes.create("synthetic sentence")

    async def change():
        await notes.edit(note["id"], "new owner body", base_version=note["version"])

    provider.callback = change
    with pytest.raises(Problem, match="source changed"):
        await translate.translate(ctx(host, "translate"), note["id"], "it")
    assert not (await ctx(host, "translate").storage.records.list("results"))


async def test_translate_live_explicit_save_idempotent_and_develop_links(wave):
    host, provider, notes = wave
    seed = await notes.create("Synthetic Italian translation seed")
    result = await host.invoke_command(
        "translate", "translate", {"note_id": seed["id"], "language": "it"}, principal=OWNER
    )
    assert result["items"][0]["html"]
    assert len((await notes.list())["notes"]) == 1
    key = result["items"][-1]["args"]["result_id"]
    first = await translate.save(ctx(host, "translate"), key)
    second = await translate.save(ctx(host, "translate"), key)
    assert first == second
    saved = await notes.get(first["ids"][0])
    assert (
        saved["machine"] and saved["source"]["ref"] == "translate" and seed["id"] in saved["body"]
    )
    developed = await develop.develop(ctx(host, "develop"), seed["id"])
    assert developed == await develop.develop(ctx(host, "develop"), seed["id"])
    assert (await notes.get(seed["id"]))["body"] == seed["body"]
    assert (await notes.get(developed["ids"][0]))["machine"]


async def test_translation_language_choices_and_previews_are_user_scoped(wave):
    host, provider, notes = wave
    first = replace(OWNER, user_id="test-user-a")
    second = replace(OWNER, user_id="test-user-b")
    note = await notes.create("Synthetic translation source")

    async def run(principal, **options):
        return await host.invoke_command(
            "translate", "translate", {"note_id": note["id"], **options}, principal=principal
        )

    with use_language("it"):
        form = (await run(first))["schema"]["properties"]
        assert form["source_language"] == {
            "type": "string",
            "enum": ["auto", "en", "it", "es", "fr", "de"],
            "title": "Lingua di origine",
            "default": "auto",
        }
        assert form["language"]["default"] == "it"
        assert form["language"]["title"] == "Traduci in"
        with pytest.raises(Problem) as error:
            await run(first, source_language="fr", language="fr")
        assert error.value.code == "translation_same_language"
        assert not provider.requests
        result = await run(first, source_language="en", language="fr")
        assert result["items"][-2] == {
            "type": "command",
            "id": "translate",
            "title": "Cambia lingue",
            "args": {"note_id": note["id"]},
        }
        assert "from English into French" in provider.requests[-1]["messages"][1]["content"]
        receipt = result["items"][-1]["args"]
        blocked = await host.invoke_command(
            "translate", "save-translation", receipt, principal=second
        )
        assert blocked["type"] == "text"
        assert len((await notes.list())["notes"]) == 1

    with use_language("es"):
        form = (await run(first))["schema"]["properties"]
        assert (form["source_language"]["default"], form["language"]["default"]) == ("en", "fr")
        form = (await run(second))["schema"]["properties"]
        assert (form["source_language"]["default"], form["language"]["default"]) == ("auto", "es")
        await run(second, source_language="auto", language="de")
        prompt = provider.requests[-1]["messages"][1]["content"]
        assert "into German" in prompt and "Detect the source language" in prompt
        saved = await host.invoke_command("translate", "save-translation", receipt, principal=first)
        assert note["id"] in (await notes.get(saved["ids"][0]))["body"]
        assert (await notes.get(note["id"]))["body"] == note["body"]


async def test_translation_defaults_can_be_saved_without_a_note_or_model_call(wave):
    host, provider, notes = wave
    first = replace(OWNER, user_id="test-user-a")
    second = replace(OWNER, user_id="test-user-b")
    note = await notes.create("Synthetic translation source")

    form = await host.invoke_command("translate", "language-settings", principal=first)
    assert set(form["schema"]["properties"]) == {"source_language", "language"}
    saved = await host.invoke_command(
        "translate",
        "language-settings",
        {"source_language": "fr", "language": "it"},
        principal=first,
    )
    assert saved["feedback"] == "success"
    for principal, source, target in ((first, "fr", "it"), (second, "auto", "en")):
        form = await host.invoke_command(
            "translate", "translate", {"note_id": note["id"]}, principal=principal
        )
        fields = form["schema"]["properties"]
        assert fields["source_language"]["default"] == source
        assert fields["language"]["default"] == target
    assert not provider.requests


async def test_repeat_translation_refreshes_an_expired_preview(wave, monkeypatch):
    host, _, notes = wave
    note = await notes.create("Synthetic source for a repeat translation")
    context = ctx(host, "translate")
    first = await translate.translate(context, note["id"], "it")
    key = first["items"][-1]["args"]["result_id"]
    now = host.clock()
    monkeypatch.setattr(host, "clock", lambda: now + 900_001)
    assert (await translate.save(context, key))["type"] == "text"
    assert await translate.translate(context, note["id"], "it") == first
    assert (await translate.save(context, key))["type"] == "notes"


async def test_translation_preserves_inherited_note_links_and_previews_complete_markdown(wave):
    host, provider, notes = wave
    linked = await notes.create("Referenced synthetic note")
    href = f"/n/{linked['id']}"
    source = await notes.create(f"Synthetic body [linked note]({href})")
    body = "x" * 3985 + f" [note citée]({href})\n\n```text\n" + "same line " * 460 + "\n```"
    provider.override = json.dumps({"body": body})

    async def run():
        return await host.invoke_command(
            "translate", "translate", {"note_id": source["id"], "language": "fr"}, principal=OWNER
        )

    preview = await run()
    fragments = [item["text"] for item in preview["items"] if item["type"] == "markdown"]
    assert len(fragments) == 3 and "".join(fragments) == body
    assert f'href="{href}"' in preview["preview_html"]
    assert preview["preview_html"].count("<pre>") == 1
    saved = await translate.save(ctx(host, "translate"), preview["items"][-1]["args"]["result_id"])
    saved_note = await notes.get(saved["ids"][0])
    assert saved_note["body"].startswith(body + "\n\n")
    assert f"(/n/{source['id']})" in saved_note["body"]
    assert href in saved_note["body"] and (await notes.get(source["id"]))["body"] == source["body"]

    fake = "/n/0192f3c4-1111-7000-8000-123456789012"
    provider.override = json.dumps({"body": f"{body}\n\n[fake]({fake})"})
    with pytest.raises(AIError, match="ai_invalid_output"):
        await run()
    provider.override = json.dumps({"body": f"{body}\n\nFake reference {fake}"})
    with pytest.raises(AIError, match="ai_invalid_output"):
        await run()


async def test_gardener_cluster_atomic_and_refusal_permanent(wave):
    host, provider, notes = wave
    a = await notes.create("synthetic theme one")
    b = await notes.create("synthetic theme two")
    await label_gardener.weekly(ctx(host, "label-gardener", unattended=True))
    proposal = (await review(host))[0]
    assert set(proposal["payload"]["note_ids"]) == {a["id"], b["id"]}
    await decide(host.store, OWNER, proposal["id"], "dismiss")
    await ctx(host, "label-gardener").storage.kv.delete("week")
    await label_gardener.weekly(ctx(host, "label-gardener", unattended=True))
    assert not await review(host)
    proposal = await ctx(host, "label-gardener").notes.suggest(
        None, "label_change", {"new": "shared", "note_ids": [a["id"], b["id"]]}
    )
    await notes.edit(b["id"], "changed synthetic body", base_version=b["version"])
    with pytest.raises(Problem):
        await decide(host.store, OWNER, proposal["id"], "accept")
    assert (await notes.get(a["id"]))["labels"] == []


@pytest.mark.parametrize("invalid", ["wrong_types", "label_spaces"])
async def test_gardener_validation_retry_spells_schema_and_can_abstain(wave, invalid):
    host, provider, notes = wave
    first = await notes.create("Synthetic first unlabeled evidence")
    second = await notes.create("Synthetic second unlabeled evidence")
    attempts = 0

    async def answer():
        nonlocal attempts
        attempts += 1
        provider.override = json.dumps(
            {"proposals": []}
            if attempts > 1
            else {"proposals": "No useful improvements"}
            if invalid == "wrong_types"
            else {
                "proposals": [
                    {
                        "old": None,
                        "new": "has spaces",
                        "note_ids": [first["id"], second["id"]],
                        "reason": "Synthetic shared theme.",
                    }
                ]
            }
        )

    provider.callback = answer
    result = await host.invoke_command("label-gardener", "review-now", principal=OWNER)
    assert result["text"].startswith("No new label changes to review.")
    chats = [request for request in provider.requests if "messages" in request]
    assert len(chats) == 2
    assert "Required schema" in chats[1]["messages"][0]["content"]
    assert "without # or spaces" in chats[0]["messages"][1]["content"]
    assert 'Return {"proposals":[]}' in chats[0]["messages"][1]["content"]
    assert not await review(host)
    assert (await notes.get(first["id"]))["body"] == first["body"]
    assert (await notes.get(second["id"]))["body"] == second["body"]
    stats = (await host.gateway.status())["stats"]
    assert any(
        row["plugin_id"] == "label-gardener" and row["outcome"] == "retried_ok" for row in stats
    )


async def test_accepted_rename_reads_only_notes_with_the_label(wave, monkeypatch):
    from spunto.core import suggestions

    host, _, notes = wave
    kept = [await notes.create(f"synthetic unrelated {index} #workshop") for index in range(5)]
    used = [
        await notes.create("exact #Work"),
        await notes.create("nested #work/deep and #work"),
        await notes.create("archived #work/deep"),
    ]
    await notes.flags(used[2]["id"], {"archived": True})
    # A script token without private access must neither rename nor count this one.
    private = await notes.create("hidden #work", private=True)
    rewritten = []
    original = suggestions.rewrite_labels
    monkeypatch.setattr(
        suggestions,
        "rewrite_labels",
        lambda body, old, new: rewritten.append(body) or original(body, old, new),
    )
    limited = Notes(host.store, Principal("limited", "session", "Limited", "full"))
    visibility, _ = limited._visibility()
    async with host.store.write() as conn:
        result = await suggestions._rename_cluster(
            conn, limited, visibility, {"old": "work", "new": "job"}
        )
    assert result == {"changed": 3} and len(rewritten) == 3
    assert [(await notes.get(n["id"]))["labels"] for n in used] == [
        ["job"],
        ["job", "job/deep"],
        ["job/deep"],
    ]
    for note in (*kept, private):
        assert (await notes.get(note["id"]))["body"] == note["body"]


async def test_cluster_accept_ordinary_edits_and_history_scope(wave):
    host, _, notes = wave
    a = await notes.create("synthetic one")
    b = await notes.create("synthetic two")
    proposal = await ctx(host, "label-gardener").notes.suggest(
        None, "label_change", {"new": "shared", "note_ids": [a["id"], b["id"]]}
    )
    result = await decide(host.store, OWNER, proposal["id"], "accept")
    assert result["result"] == {"changed": 2}
    assert (await notes.get(a["id"]))["labels"] == ["shared"]
    assert (await ctx(host, "label-gardener").notes.suggestion_history())["suggestions"][0][
        "status"
    ] == "accepted"
    assert (await ctx(host, "tidy").notes.suggestion_history())["suggestions"] == []


async def test_duplicates_vector_only_and_backlinks_machine_privacy(wave):
    host, provider, notes = wave
    a = await notes.create("synthetic duplicate one")
    b = await notes.create("synthetic duplicate two")
    await host.vectors.index_notes([a["id"], b["id"]])
    await duplicates.compare(ctx(host, "duplicates"), a["id"])
    assert (await review(host))[0]["action"] == "merge_notes"
    assert all("messages" not in value for value in provider.requests)
    machine = await ctx(host, "develop").notes.create(f"Follow up [seed](/n/{a['id']})")
    private = await notes.create(f"Private [seed](/n/{a['id']})", private=True)
    await links.index(ctx(host, "links"), machine["id"])
    await links.index(ctx(host, "links"), private["id"])
    panel = next(x for x in (await notes.get(a["id"]))["annotations"] if x["plugin_id"] == "links")
    assert panel["payload"]["ids"] == [machine["id"]]
    await notes.edit(machine["id"], "Owner removed link", base_version=machine["version"])
    await links.index(ctx(host, "links"), machine["id"])
    assert not (await notes.get(a["id"]))["annotations"]


async def test_digest_quiet_excluded_sources_schedule_idempotence(wave):
    host, provider, notes = wave
    assert (await digest.digest(ctx(host, "digest")))["type"] == "text"
    assert not provider.requests
    for i in range(3):
        await notes.create(f"Synthetic weekly theme {i}")
    private = await notes.create("hidden weekly theme", private=True)
    await notes.create("Excluded weekly theme #exclude")
    host.states["digest"]["settings"]["leave_out"] = ["exclude"]
    result = await digest.weekly(ctx(host, "digest", unattended=True))
    assert result == await digest.digest(ctx(host, "digest"))
    note = await notes.get(result["ids"][0])
    assert note["machine"] and "Coverage:" in note["body"]
    chat = next(x for x in provider.requests if "messages" in x)
    assert private["id"] not in json.dumps(chat) and "Excluded weekly" not in json.dumps(chat)
    latest = await digest.latest(ctx(host, "digest"))
    validate_output(latest)
    assert latest["items"][-1] == result


async def test_atomic_source_guard_and_delayed_jobs(wave):
    host, _, notes = wave
    note = await notes.create("dictated synthetic", source={"kind": "android", "ref": "dictation"})
    await tidy.saved(ctx(host, "tidy"), note["id"])
    async with host.store.read() as conn:
        jobs = await conn.execute_fetchall(
            "SELECT run_after,args FROM job WHERE plugin_id='tidy' AND kind='job:tidy'"
        )
    assert jobs and jobs[0]["run_after"] >= host.clock() + 59_000
    await notes.edit(note["id"], "later synthetic edit", base_version=note["version"])
    with pytest.raises(Problem):
        await ctx(host, "develop").notes.create(
            "stale machine output", source_versions={note["id"]: note["version"]}
        )
    with pytest.raises(Problem):
        await ctx(host, "title-summary").notes.annotate(
            note["id"], "panel", {"type": "text", "text": "stale"}, note_version=note["version"]
        )
    with pytest.raises(ValueError):
        await ctx(host, "tidy").enqueue("tidy", delay_ms=86_400_001)


@pytest.mark.parametrize(
    "id,command,args",
    [
        ("translate", "translate", {"language": "it"}),
        ("tidy", "tidy", {}),
        ("title-summary", "summarize", {}),
    ],
)
async def test_malformed_output_fails_closed(wave, id, command, args):
    host, provider, notes = wave
    note = await notes.create(" ".join(["synthetic"] * 300))
    provider.override = "not structured JSON"
    with pytest.raises(AIError):
        await host.invoke_command(id, command, {"note_id": note["id"], **args}, principal=OWNER)
    current = await notes.get(note["id"])
    assert (
        current["body"] == note["body"]
        and not current["annotations"]
        and not current["suggestions"]
    )


async def test_import_metadata_preserves_provenance_and_canonical_labels(wave):
    host, _, notes = wave
    await host.enable(
        "markdown-import", permissions=host.manifests["markdown-import"]["permissions"]
    )
    importer = ctx(host, "markdown-import")
    metadata = {
        "source": {"kind": "plugin", "ref": "ask"},
        "origin": "plugin",
        "machine": True,
        "conflict_of": None,
        "labels": ["Ideas"],
    }
    note = await importer.notes.create(
        "Synthetic prior answer #IDEAS", import_key="metadata-fixture", import_metadata=metadata
    )
    assert note["machine"] and note["origin"] == "plugin" and note["source"]["ref"] == "ask"
    assert note["body"].endswith("#IDEAS") and note["labels"] == ["Ideas"]
    owner = await notes.create("Owner canonical #Existing")
    metadata["labels"] = ["EXISTING"]
    second = await importer.notes.create("Imported #existing", import_metadata=metadata)
    assert second["labels"] == owner["labels"] == ["Existing"]
    async with host.store.read() as conn:
        row = (
            await conn.execute_fetchall("SELECT created_by FROM note WHERE id=?", (note["id"],))
        )[0]
        assert row["created_by"] == "plugin:markdown-import"
    with pytest.raises(ContextError, match="owner_import_only"):
        await ctx(host, "markdown-import", unattended=True).notes.create(
            "Synthetic", import_metadata=metadata
        )
    with pytest.raises(ContextError, match="owner_import_only"):
        await ctx(host, "develop").notes.create("Synthetic", import_metadata=metadata)
    with pytest.raises(ValueError, match="must match"):
        await importer.notes.create("No labels", import_metadata=metadata)


async def test_persistent_tidy_delay_and_weekly_slots_survive_host_restart(wave):
    host, _, notes = wave
    note = await notes.create("Synthetic dictation", source={"kind": "android", "ref": "dictation"})
    await tidy.saved(ctx(host, "tidy"), note["id"])
    restart = Host(
        host.store,
        host.settings,
        notes_factory=PluginNotes,
        gateway=host.gateway,
        vectors=host.vectors,
    )
    await restart.discover()
    try:
        async with restart.store.read() as conn:
            rows = await conn.execute_fetchall(
                "SELECT args,run_after FROM job WHERE plugin_id='tidy' AND kind='job:tidy'"
            )
        assert len(rows) == 1 and json.loads(rows[0]["args"])["note_id"] == note["id"]
        assert rows[0]["run_after"] > restart.clock()
        for id in ("digest", "label-gardener"):
            schedule = restart.manifests[id]["contributes"]["schedules"][0]
            slot, next_slot = restart._scheduled_slot(
                schedule, restart.states[id]["settings"], restart.clock()
            )
            assert next_slot - slot == 7 * 86_400_000
    finally:
        await restart.close()


async def test_unattended_machine_creation_budget_and_command_exemption(wave):
    host, _, _ = wave
    unattended = ctx(host, "develop", unattended=True)
    for i in range(5):
        await unattended.notes.create(f"Synthetic budget {i}")
    with pytest.raises(ContextError, match="creation_daily_limit"):
        await unattended.notes.create("Over budget")
    assert (await ctx(host, "develop").notes.create("Explicit command remains available"))[
        "machine"
    ]


async def test_links_parser_ignores_code_and_supports_reference_links(wave):
    _, _, notes = wave
    target = await notes.create("Synthetic target")
    body = f"`[example](/n/{target['id']})`\n\n[real][target]\n\n[target]: /n/{target['id']}"
    assert links.targets(body) == [target["id"]]
    assert links.targets(f"```\n[example](/n/{target['id']})\n```") == []


async def test_shared_cluster_fixture(wave):
    host, _, notes = wave
    fixture = json.loads(
        (Path(__file__).parents[2] / "spec/fixtures/wave2-cluster.json").read_text()
    )
    for input in fixture["notes"]:
        await notes.create(**input)
    proposal = await ctx(host, "label-gardener").notes.suggest(
        None, "label_change", fixture["proposal"]
    )
    device = Principal("fixture-phone", "device", "Fixture", "write", private_ok=True)
    with pytest.raises(Problem) as failure:
        await decide(host.store, device, proposal["id"], "accept")
    assert failure.value.code == fixture["expected"]["device_decision"]
    result = await decide(host.store, OWNER, proposal["id"], "accept")
    assert result["result"]["changed"] == fixture["expected"]["changed"]
    for input in fixture["notes"]:
        current = await notes.get(input["id"])
        assert current["labels"] == fixture["expected"]["labels"]
        assert current["body"].startswith(input["body"])


@pytest.mark.parametrize(
    "original,replacement", [("x" * 6000, "y" * 6000), ("x\n" * 5001, "y\n" * 5001)]
)
async def test_tidy_honest_bounded_preview_keeps_full_proposal(wave, original, replacement):
    host, provider, notes = wave
    note = await notes.create(original)
    provider.override = json.dumps({"body": replacement, "meaning_preserved": True})
    result = await tidy.tidy(ctx(host, "tidy"), note["id"])
    validate_output(result)
    assert result["items"][0]["type"] == "text"
    assert "full original" in result["items"][0]["text"]
    assert (await notes.get(note["id"]))["body"] == original
    suggestion = (await review(host))[0]
    assert suggestion["payload"]["body"] == replacement
    await decide(host.store, OWNER, suggestion["id"], "accept")
    assert (await notes.get(note["id"]))["body"] == replacement


@pytest.mark.parametrize("invalid", ["unknown", "duplicate"])
async def test_gardener_mixed_valid_invalid_batch_has_no_persistent_effect(wave, invalid):
    host, provider, notes = wave
    await notes.create("Existing vocabulary #ideas #idea")
    a = await notes.create("Synthetic unlabeled one")
    b = await notes.create("Synthetic unlabeled two")
    ids = (
        [a["id"], b["id"], a["id"]]
        if invalid == "duplicate"
        else [a["id"], "01980000-0000-7000-8000-000000000099"]
    )
    provider.override = json.dumps(
        {
            "proposals": [
                {"old": "idea", "new": "ideas", "note_ids": [], "reason": "Merge variants."},
                {"old": None, "new": "shared", "note_ids": ids, "reason": "Shared cluster."},
            ]
        }
    )
    with pytest.raises(AIError):
        await label_gardener.weekly(ctx(host, "label-gardener", unattended=True))
    assert not await review(host)
    assert (await ctx(host, "label-gardener").notes.suggestion_history())["suggestions"] == []
    assert await ctx(host, "label-gardener").storage.kv.get("week") is None


async def test_suggestion_batch_rolls_back_on_late_budget_failure(wave):
    host, _, notes = wave
    a = await notes.create("Synthetic unlabeled one")
    b = await notes.create("Synthetic unlabeled two")
    adapter = ctx(host, "label-gardener").notes
    for old, new in (("one", "two"), ("three", "four")):
        await adapter.suggest(None, "label_change", {"old": old, "new": new})
    with pytest.raises(ValueError, match="at most three"):
        await adapter.suggest_batch(
            [
                {
                    "note_id": None,
                    "action": "label_change",
                    "payload": {"old": "five", "new": "six"},
                },
                {
                    "note_id": None,
                    "action": "label_change",
                    "payload": {"new": "shared", "note_ids": [a["id"], b["id"]]},
                },
            ]
        )
    assert len((await adapter.suggestion_history())["suggestions"]) == 2
    assert len(await review(host)) == 2


async def test_develop_chat_only_approved_permissions(wave):
    host, provider, notes = wave
    profile = host.settings.ai_profiles["fixture"].model_copy(update={"embed_model": None})
    host.gateway.settings.ai_profiles["fixture"] = profile
    host.gateway.settings.ai_embed_profile = None
    seed = await notes.create("Synthetic development seed #project")
    await notes.create("Synthetic related planning #project")
    result = await develop.develop(ctx(host, "develop"), seed["id"])
    assert result["type"] == "notes"
    assert host.manifests["develop"]["permissions"] == ["notes.read", "notes.create", "ai.chat"]
    assert host.manifests["develop"]["requires"] == ["ai.chat"]
    assert all("input" not in value for value in provider.requests)


@pytest.mark.parametrize("id", ["digest", "develop"])
async def test_existing_unsupplied_citations_fail_before_machine_creation(wave, id):
    from spunto.plugins._wave2 import write_machine

    host, provider, notes = wave
    seed = await notes.create("Synthetic bounded source")
    unrelated = await notes.create("Existing but unrelated citation #exclude")
    provider.override = json.dumps({"body": "Unsupported claim.", "citations": [unrelated["id"]]})
    if id == "digest":
        host.states["digest"]["settings"]["min_notes"] = 1
        host.states["digest"]["settings"]["leave_out"] = ["exclude"]
        operation = digest.digest(ctx(host, id))
    else:
        operation = develop.develop(ctx(host, id), seed["id"])
    with pytest.raises(AIError):
        await operation
    with pytest.raises(AIError, match="ai_invalid_output"):
        await write_machine(
            ctx(host, id), "Unsupported claim.", [unrelated["id"]], [seed], "outside"
        )
    assert len((await notes.list())["notes"]) == 2
    assert not await ctx(host, id).storage.kv.get("outside")


@pytest.mark.parametrize(
    "operation,automatic",
    [("hook:note.saved", True), ("job:summarize", False), ("command:summarize", False)],
)
async def test_quiet_title_only_on_new_note_event(wave, operation, automatic):
    from spunto.plugins import title_summary

    host, provider, notes = wave
    async with host.store.write() as conn:
        await conn.execute(
            "INSERT INTO credential(id,kind,name,scope,created_at) "
            "VALUES (?,'session','Owner','full',0)",
            (OWNER.id,),
        )
    await host.set_settings("title-summary", {"change_mode": "automatic"})
    note = await notes.create("Opening words " * 180)
    job = Ctx(host, "title-summary", operation=operation, capture_note_id=note["id"])
    await title_summary.saved(job, note["id"], note["version"])
    current = await notes.get(note["id"])
    assert current["body"] == ("# Synthetic long note\n\n" if automatic else "") + note["body"]
    assert len(current["suggestions"]) == 1
    assert current["suggestions"][0]["status"] == ("accepted" if automatic else "pending")
    await title_summary.saved(job, note["id"], current["version"])
    if automatic:
        await decide(host.store, OWNER, current["suggestions"][0]["id"], "undo")
        restored = await notes.get(note["id"])
        await title_summary.saved(job, note["id"], restored["version"])
        assert (await notes.get(note["id"]))["body"] == note["body"]
    assert len(provider.requests) == 1


@pytest.mark.parametrize(
    "body,expected",
    [
        ("Heading\n=====\n\nwords", "# New\n\nwords"),
        ("\nFirst\r\nsecond\r\n ===\r\nend", "\n# New\r\nend"),
        ("#\nbody", "# New\nbody"),
        ("\n  # Current\nbody", "\n  # New\nbody"),
        ("quote\n---", "# New\n\nquote\n---"),
        ("    code\n    ===", "# New\n\n    code\n    ==="),
    ],
)
async def test_replace_only_leading_markdown_h1(body, expected):
    from spunto.core.quiet_changes import titled_body

    assert titled_body(body, "New") == expected


async def test_assisted_decision_outcome_uses_only_later_public_evidence_and_requires_confirmation(
    wave,
):
    host, provider, notes = wave
    for plugin_id in ("decision-journal", "note-assist"):
        await host.enable(plugin_id, permissions=host.manifests[plugin_id]["permissions"])
    await notes.create("Orchid rollout predecision old evidence 30 minutes.")
    original = await host.invoke_command(
        "decision-journal", "record-decision", {"decision": "Use Orchid backup."}, principal=OWNER
    )
    root = await notes.get(original["ids"][0])
    await asyncio.sleep(0.01)
    later = await notes.create("Orchid backup result: restored in three minutes.")
    private = await notes.create("Orchid backup private sentinel data.", private=True)
    provider.override = json.dumps(
        {
            "supported": True,
            "outcome": "The Orchid restore completed in three minutes.",
            "reflection": "",
            "citations": [later["id"]],
        }
    )

    result = await host.invoke_route(
        "note-assist",
        "decisions",
        {"note_id": root["id"]},
        method="POST",
        principal=OWNER,
        vocabulary=False,
    )
    assert {source["id"] for source in result["sources"]} == {later["id"]}
    assert result["sources"][0]["passage"] in later["body"]
    assert (await notes.get(root["id"]))["body"] == root["body"]
    assert len((await notes.list())["notes"]) == 4
    sent = json.dumps([item for item in provider.requests if "messages" in item])
    assert "predecision old evidence" not in sent and private["id"] not in sent

    form = await host.invoke_command(
        "decision-journal", "review-decision", {"note_id": root["id"]}, principal=OWNER
    )
    request = form["schema"]["properties"]["request_id"]["default"]
    evidence = {
        source["id"]: {"version": source["version"], "fingerprint": source["fingerprint"]}
        for source in [*result["sources"], result["basis"]]
    }
    confirmed = await host.invoke_command(
        "decision-journal",
        "review-decision",
        {
            "note_id": root["id"],
            "outcome": result["draft"]["outcome"],
            "base_version": 1,
            "status": "reviewed",
            "request_id": request,
            "evidence": evidence,
        },
        principal=OWNER,
    )
    assert f"/n/{later['id']}" in (await notes.get(confirmed["ids"][0]))["body"]
    assert (await notes.get(root["id"]))["body"] == root["body"]


async def test_develop_reviews_and_omits_deselected_evidence(wave):
    host, provider, notes = wave
    seed = await notes.create("Seed #development")
    dropped = await notes.create("DoNotInclude #development")

    async def run(args):
        return await host.invoke_command("develop", "develop", args, principal=OWNER)

    review = await run({"note_id": seed["id"]})
    toggle = next(item for item in review["items"] if item.get("title") == "Remove 2")
    changed = await run(toggle["args"])
    assert not provider.requests
    result = await run(changed["items"][-1]["args"])
    assert len(provider.requests) == 1
    assert "DoNotInclude" not in str(provider.requests) and dropped["id"] not in str(
        provider.requests
    )
    assert seed["id"] in (await notes.get(result["ids"][0]))["body"]


async def test_unlinked_mentions_link_one_with_undo_and_zero_models(wave):
    host, provider, notes = wave
    target = await notes.create("Blue Rose")
    for i in range(10):
        suffix = f" [linked](/n/{target['id']})" if i < 2 else ""
        await notes.create(f"Track {i} Blue Rose plan" + suffix)
    result = await host.invoke_command(
        "links", "mentions", {"note_id": target["id"], "phrase": "Blue Rose"}, principal=OWNER
    )
    refs = result["items"][0]["items"]
    assert len({ref["id"] for ref in refs}) == len(refs) == 8
    args = result["items"][1]["args"]
    before = await notes.get(args["note_id"])
    await host.invoke_command("links", "link", args, principal=OWNER)
    edited = await notes.get(args["note_id"])
    assert target["id"] in edited["body"]
    await notes.restore_revision(
        edited["id"], before["version"], expected_version=edited["version"]
    )
    assert (await notes.get(edited["id"]))["body"] == before["body"]
    assert not provider.requests


async def test_backlinks_can_page_beyond_panel_preview_and_recheck_visibility(wave):
    host, _, notes = wave
    target = await notes.create("Backlink target")
    expected = set()
    for i in range(13):
        source = await notes.create(f"Backlink {i} [target](/n/{target['id']})")
        expected.add(source["id"])
        await links.index(ctx(host, "links"), source["id"])
    first = await links.backlinks(ctx(host, "links"), target["id"])
    assert len(first["items"][0]["ids"]) == 10
    followup = first["items"][1]["args"]
    second = await links.backlinks(ctx(host, "links"), **followup)
    assert len(second["items"][0]["ids"]) == 3
    assert set(first["items"][0]["ids"] + second["items"][0]["ids"]) == expected


async def test_digest_balanced_days_keeps_earlier_sources_after_import_burst(wave):
    from datetime import UTC, datetime

    host, _, notes = wave
    now = host.clock()
    midnight = int(
        datetime.fromtimestamp(now / 1000, UTC)
        .replace(hour=0, minute=0, second=0, microsecond=0)
        .timestamp()
        * 1000
    )
    earlier = await notes.create("Earlier weekly decision", created_at=midnight - 2 * 86_400_000)
    for i in range(55):
        await notes.create(f"Import burst note {i}", created_at=midnight + i)
    host.states["digest"]["settings"]["selection"] = "balanced_days"
    result = await digest.make(ctx(host, "digest"))
    # The published digest's source set must include the earlier decision.
    generated = await notes.get(result["ids"][0])
    assert earlier["id"] in generated["body"]


async def test_link_command_returns_stable_transport_outcome(wave):
    host, _, notes = wave
    source = await notes.create("Source for explicit link")
    target = await notes.create("Target for explicit link")
    args = {
        "note_id": source["id"],
        "target_id": target["id"],
        "base_version": source["version"],
        "target_version": target["version"],
        "insert": True,
    }
    first = await host.invoke_command("links", "link", args, principal=OWNER)
    assert first["outcome"] == "link_inserted" and first["feedback"] == "success"
    args["base_version"] = (await notes.get(source["id"]))["version"]
    second = await host.invoke_command("links", "link", args, principal=OWNER)
    assert second["outcome"] == "already_linked"


async def test_long_notes_do_not_fail_background_tidy_and_duplicates(wave):
    host, _, notes = wave
    note = await notes.create("synthetic " * 2500, source={"kind": "android", "ref": "dictation"})
    neighbour = await notes.create("synthetic short neighbour")
    await host.vectors.index_notes([note["id"], neighbour["id"]])
    async with host.store.write() as conn:
        await conn.execute("DELETE FROM job")
    for _ in range(6):
        for plugin_id in ("tidy", "duplicates"):
            for note_id in (note["id"], neighbour["id"]):
                await host._queue(
                    plugin_id, "hook:note.saved", {"note_id": note_id}, note_id=note_id
                )
        while row := await host._claim():
            await host._run(row)
    async with host.store.read() as conn:
        assert not await conn.execute_fetchall("SELECT id FROM job")
    assert {host.states[id]["state"] for id in ("tidy", "duplicates")} == {"enabled"}
    assert not await review(host)


async def test_command_on_a_long_note_says_what_to_correct(wave):
    host, provider, notes = wave
    note = await notes.create("synthetic " * 2500)
    with use_language("it"), pytest.raises(Problem) as failure:
        await host.invoke_command(
            "translate", "translate", {"note_id": note["id"], "language": "fr"}, principal=OWNER
        )
    assert (failure.value.status, failure.value.code) == (422, "note_too_long")
    assert failure.value.detail == "Questo comando funziona con note fino a 20000 caratteri."
    assert not [request for request in provider.requests if "messages" in request]


async def test_dismissed_duplicate_pair_is_not_offered_again_after_an_edit(wave):
    host, _, notes = wave
    first = await notes.create("synthetic duplicate one")
    second = await notes.create("synthetic duplicate two")
    await host.vectors.index_notes([first["id"], second["id"]])
    await duplicates.compare(ctx(host, "duplicates"), first["id"])
    [offer] = await review(host)
    await decide(host.store, OWNER, offer["id"], "dismiss")
    await notes.edit(second["id"], "synthetic duplicate two!", base_version=second["version"])
    third = await notes.create("synthetic duplicate three")
    await host.vectors.index_notes([second["id"], third["id"]])
    await duplicates.compare(ctx(host, "duplicates"), first["id"])
    # Only the pair without an answer is offered.
    pairs = [
        {item["payload"]["source_id"], item["payload"]["target_id"]} for item in await review(host)
    ]
    assert pairs == [{first["id"], third["id"]}]


async def test_scheduled_digest_covers_notes_after_an_early_manual_one(wave, monkeypatch):
    host, provider, notes = wave
    clock = FakeClock(1_795_219_200_000)  # Saturday 21 November 2026, so the week does not turn.
    monkeypatch.setattr(host, "clock", clock)
    for i in range(3):
        await notes.create(f"Synthetic weekly theme {i}", created_at=clock() - 1000)
    early = await digest.digest(ctx(host, "digest"))
    assert await digest.weekly(ctx(host, "digest", unattended=True)) == early
    clock.advance(3_600_000)
    late = await notes.create("Synthetic later thought", created_at=clock() - 1000)
    # The command keeps opening the digest that exists.
    assert await digest.digest(ctx(host, "digest")) == early
    provider.requests.clear()
    full = await digest.weekly(ctx(host, "digest", unattended=True))
    assert full != early and late["id"] in json.dumps(provider.requests)
    assert await digest.weekly(ctx(host, "digest", unattended=True)) == full
    assert await digest.digest(ctx(host, "digest")) == full
    assert len([request for request in provider.requests if "messages" in request]) == 1


async def test_tidy_note_is_sent_once_for_each_version(wave):
    host, provider, notes = wave
    note = await notes.create("Already tidy.")
    provider.override = json.dumps({"body": note["body"], "meaning_preserved": True})
    for _ in range(2):
        answer = await tidy.tidy(ctx(host, "tidy"), note["id"])
        assert answer["text"] == "The text is already tidy."
    assert len(provider.requests) == 1
    await notes.edit(note["id"], "Edited since.", note["version"])
    await tidy.tidy(ctx(host, "tidy"), note["id"])
    assert len(provider.requests) == 2


@pytest.mark.parametrize("plugin_id", ["translate", "tidy", "develop"])
async def test_badly_shaped_model_answer_is_not_called_an_invalid_request(wave, plugin_id):
    from spunto.api.errors import Problem
    from spunto.api.plugins import _call

    host, provider, notes = wave
    note = await notes.create("Synthetic source #kept")
    related = await notes.create("Related source #kept")
    provider.override = json.dumps(
        {
            "translate": {"body": "Fonte sintetica"},
            "tidy": {"body": "Synthetic source", "meaning_preserved": True},
            "develop": {"body": "Follow-up.", "citations": [related["id"]]},
        }[plugin_id]
    )
    call = {
        "translate": lambda c: translate.translate(c, note["id"], language="it"),
        "tidy": lambda c: tidy.tidy(c, note["id"]),
        "develop": lambda c: develop.develop(c, note["id"]),
    }[plugin_id]
    with pytest.raises(Problem) as failure:
        await _call(call(ctx(host, plugin_id)))
    assert (failure.value.status, failure.value.code) == (422, "ai_invalid_output")
    assert failure.value.detail.startswith("The model returned an invalid answer.")


async def test_translation_can_be_longer_than_its_source(wave):
    host, provider, notes = wave
    note = await notes.create("word " * 3_800)
    body = ("parola " * 3_429)[:24_000].strip()
    provider.override = json.dumps({"body": body})
    preview = await host.invoke_command(
        "translate", "translate", {"note_id": note["id"], "language": "it"}, principal=OWNER
    )
    assert "".join(i["text"] for i in preview["items"] if i["type"] == "markdown") == body
    saved = await translate.save(ctx(host, "translate"), preview["items"][-1]["args"]["result_id"])
    assert (await notes.get(saved["ids"][0]))["body"].startswith(body)
