"""Prompt-only preview contract with real SQLite settings and synthetic providers."""

import asyncio
import base64
import json

import httpx
import pytest
from conftest import PUBLIC_URL
from test_api_plugins import setup

from spunto.ai import images, models
from spunto.ai.errors import AIError
from spunto.ai.gateway import Gateway
from spunto.ai.profiles import Profile, load_profiles
from spunto.ai.quota import QuotaExceeded
from spunto.errors import OperatorError

pytestmark = pytest.mark.anyio
ORIGIN = {"Origin": PUBLIC_URL}
PATH = "/api/v1/ai/images"
PNG = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR4nGNg+A8AAQIBAEK+vGgAAAAASUVORK5CYII="


class Studio:
    def __init__(self):
        self.rows = [
            {"id": "write", "surfaces": {"chat": "raw"}},
            {"id": "draw", "surfaces": {"images": "raw"}},
            {"id": "gpt-image-1", "surfaces": {"images": "unsupported"}},
        ]
        for row in self.rows:
            row.update(route_revision="1" * 64, locality="local")
        self.catalog = {"data": self.rows, "svincolo": {"api_version": 1}}
        self.calls = []
        self.result = {"data": [{"b64_json": PNG}]}
        self.status = 200

    def __call__(self, request):
        if request.method == "GET":
            assert request.url.path == "/v1/models"
            return httpx.Response(200, json=self.catalog)
        assert request.url.path == "/v1/images/generations"
        self.calls.append(request)
        return httpx.Response(self.status, json=self.result)


@pytest.fixture
async def studio(server):
    await setup(server)
    provider = Studio()
    profile = Profile(name="art", base_url="http://localhost:9000/v1", chat_model="write")
    settings = server.services.settings.model_copy(
        update={"ai_profiles": {"art": profile}, "ai_chat_profile": "art"}
    )
    gateway = Gateway(server.services.store, settings, transport=httpx.MockTransport(provider))
    server.services.ai = server.services.host.gateway = gateway
    return server, provider, gateway


async def choice(client, headers=None):
    response = await client.get(PATH, headers=headers)
    assert response.status_code == 200
    view = response.json()
    assert view["can_manage"]
    assert [row["model"] for row in view["models"]] == ["draw"]
    route = view["models"][0]
    assert route["destination"] == "localhost:9000"
    assert not route["leaves_network"]
    return {k: route[k] for k in ("profile", "model", "revision")}


async def test_image_choice_survives_reload_independently_of_writing(studio):
    server, provider, gateway = studio
    c = server.client
    body = await choice(c)
    before = gateway.selection.status()
    saved = await c.put(PATH, json=body, headers=ORIGIN)
    assert saved.json() == {"profile": "art", "model": "draw"}
    assert gateway.selection.status() == before
    restarted = Gateway(gateway.store, gateway.settings, transport=gateway.transport)
    assert (await images.catalog(restarted, can_manage=True))["default"] == saved.json()
    assert not provider.calls
    provider.rows.pop(1)
    assert (await c.get(PATH)).json()["default"] is None


async def test_preview_sends_only_typed_prompt_and_never_saves_a_note(studio):
    server, provider, gateway = studio
    c = server.client
    secret = "unrelated private text"
    await c.post("/api/v1/notes", json={"body": secret, "private": True}, headers=ORIGIN)
    before = (await c.get("/api/v1/notes")).json()
    body = await choice(c)
    response = await c.post(PATH, json={**body, "prompt": "  caffè ☕  "}, headers=ORIGIN)
    assert response.status_code == 200, response.text
    assert response.headers["cache-control"] == "no-store"
    assert response.headers["content-type"] == "image/png"
    assert response.content == base64.b64decode(PNG)
    (request,) = provider.calls
    assert json.loads(request.content) == {"prompt": "caffè ☕", "n": 1, "model": "draw"}
    assert request.headers["x-svincolo-expect-route-revision"] == "1" * 64
    assert request.headers["x-svincolo-require-locality"] == "local"
    assert before == (await c.get("/api/v1/notes")).json()
    async with gateway.store.read() as conn:
        stats = await conn.execute_fetchall(
            "SELECT capability,n FROM ai_stat WHERE plugin_id='image-generation'"
        )
        assert [tuple(r) for r in stats] == [("image", 1)]
        assert not await conn.execute_fetchall("SELECT * FROM attachment")


async def test_recheck_route_and_locality_before_sending(studio):
    server, provider, _ = studio
    body = await choice(server.client)
    for change in (
        {"locality": "cloud"},
        {"locality": "local", "route_revision": "2" * 64},
        {"surfaces": {"chat": "raw"}},
    ):
        provider.rows[1].update(change)
        stale = await server.client.post(PATH, headers=ORIGIN, json={**body, "prompt": "Forest"})
        assert stale.status_code == 409 and stale.json()["code"] == "ai_image_changed"
    assert not provider.calls


async def test_device_direct_inventory_and_embedded_image(studio):
    server, provider, _ = studio
    c = server.client
    grant = await c.post("/api/v1/auth/pairing", headers=ORIGIN)
    device = await c.post(
        "/api/v1/auth/pairing/exchange", json={"code": grant.json()["code"], "name": "Preview test"}
    )
    bearer = {"Authorization": "Bearer " + device.json()["token"]}
    c.cookies.clear()
    provider.catalog = {
        "data": [{"id": "write"}, {"id": "draw", "supported_endpoints": ["/v1/images/generations"]}]
    }
    body = await choice(c, bearer)
    result = await c.post(PATH, json={**body, "prompt": "Fog"}, headers=bearer)
    assert result.status_code == 200
    assert "x-svincolo-expect-route-revision" not in provider.calls[0].headers


async def test_profile_inventory_excludes_other_models(studio):
    server, provider, _ = studio
    provider.catalog = {
        "data": [
            {"id": "gpt-image-1"},
            {"id": "dall-e-3"},
            {"id": "unknown"},
            {"id": "gpt-image-2", "supported_endpoints": ["/chat/completions"]},
        ]
    }
    rows = (await server.client.get(PATH)).json()["models"]
    assert [r["model"] for r in rows] == ["dall-e-3", "gpt-image-1"]
    provider.catalog["data"] *= 2
    assert (await server.client.get(PATH)).status_code == 503


async def test_quota_and_invalid_preview(studio):
    from datetime import UTC, datetime, timedelta

    server, provider, gateway = studio

    class Quota:
        async def reserve(self, action, *, seconds):
            assert action == "chat" and seconds == 0
            now = datetime.now(UTC)
            raise QuotaExceeded(action, 0, now + timedelta(days=1), now)

    body = {**await choice(server.client), "prompt": "Bridge"}
    gateway.quota = Quota()
    denied = await server.client.post(PATH, headers=ORIGIN, json=body)
    assert denied.status_code == 429 and denied.json()["code"] == "ai_quota_exhausted"
    assert not provider.calls
    gateway.quota = None
    provider.result = {"data": [{"url": "https://example.invalid/ignore"}]}
    invalid = await server.client.post(PATH, headers=ORIGIN, json=body)
    assert invalid.status_code == 502 and invalid.json()["code"] == "ai_image_invalid"
    assert len(provider.calls) == 1


async def test_a_refused_description_is_not_reported_as_an_outage(studio):
    server, provider, _ = studio
    body = {**await choice(server.client), "prompt": "Bridge"}
    provider.status = 400
    refused = await server.client.post(PATH, headers=ORIGIN, json=body)
    assert refused.status_code == 422 and refused.json()["code"] == "ai_image_rejected"
    # The refusal concerns this description only, so the next one goes out at once.
    provider.status = 500
    outage = await server.client.post(PATH, headers=ORIGIN, json=body)
    assert outage.status_code == 503 and outage.json()["code"] == "ai_image_unavailable"
    assert len(provider.calls) == 2


@pytest.mark.parametrize("ceiling", ["provider", "request"])
async def test_a_slow_image_is_reported_as_a_timeout(studio, monkeypatch, ceiling):
    server, _, gateway = studio
    body = {**await choice(server.client), "prompt": "Bridge"}

    async def slow(*args):
        if ceiling == "provider":
            raise AIError("provider", "ai_provider_timeout")
        raise TimeoutError

    monkeypatch.setattr(gateway, "generate_image", slow)
    response = await server.client.post(PATH, headers=ORIGIN, json=body)
    assert response.status_code == 503 and response.json()["code"] == "ai_image_timeout"


async def test_prompt_limits_and_no_implicit_note_fields(studio):
    server, provider, _ = studio
    body = await choice(server.client)
    for fields in (
        {"prompt": "   "},
        {"prompt": "x" * 4001},
        {"prompt": "sea", "note": "not allowed"},
    ):
        assert (
            await server.client.post(PATH, headers=ORIGIN, json={**body, **fields})
        ).status_code == 422
    assert not provider.calls


async def test_no_profiles(server):
    await setup(server)
    assert (await server.client.get(PATH)).json() == {
        "default": None,
        "can_manage": True,
        "models": [],
    }


async def test_named_direct_model(env):
    env(SPUNTO_AI_ART_BASE_URL="http://localhost/v1", SPUNTO_AI_ART_IMAGE_MODEL="sketch-v1")
    assert load_profiles("art")["art"].image_model == "sketch-v1"
    env(SPUNTO_AI_ART_IMAGE_MODEL="not a valid id")
    with pytest.raises(OperatorError, match="IMAGE_MODEL"):
        load_profiles("art")


async def test_mixed_model_stays_available_for_writing(studio):
    server, provider, gateway = studio
    profile = Profile(
        name="art", base_url="http://localhost:9000", vision_model="both", image_model="both"
    )
    provider.catalog = {
        "data": [
            {"id": "draw", "supported_endpoints": ["/images/generations"]},
            {"id": "both", "supported_endpoints": ["/v1/images/generations", "chat/completions"]},
        ]
    }
    rows = await models.inventory(
        profile,
        transport=httpx.MockTransport(lambda request: httpx.Response(200, json=provider.catalog)),
    )
    assert [(row["id"], row["capabilities"]) for row in rows] == [
        ("both", ["chat", "vision"]),
        ("draw", []),
    ]
    assert [row["model"] for row in (await images.catalog(gateway, can_manage=True))["models"]] == [
        "both",
        "draw",
    ]
    server.services.ai = None
    assert (await server.client.get(PATH)).status_code == 503


async def test_disconnect_cancels_waiting_prompt_and_releases_allowance(studio):
    from fastapi import Request

    from spunto.api.ai import while_connected
    from spunto.api.errors import Problem

    server, provider, gateway = studio
    route = await images.resolve(gateway, "art", "draw", (await choice(server.client))["revision"])
    released = []

    class Quota:
        async def reserve(self, action, *, seconds):
            return ("unused",)

        async def release(self, *reservation):
            released.append(reservation)

    gateway.quota = Quota()
    queue = gateway.queues["art"]

    async def receive():
        async with queue.condition:
            await queue.condition.wait_for(lambda: bool(queue.pending))
        return {"type": "http.disconnect"}

    async with asyncio.timeout(3), queue.slot("busy", 1):
        with pytest.raises(Problem, match="disconnected") as error:
            await while_connected(
                Request({"type": "http"}, receive), gateway.generate_image(route, "Clouds")
            )
        assert error.value.status == 408
        assert not queue.pending
    assert released == [("unused",)]
    assert not provider.calls


async def test_image_ceiling_applies_to_image_models(studio):
    server, provider, _ = studio
    provider.catalog = {"data": [{"id": f"text-{i}"} for i in range(150)] + [{"id": "gpt-image-1"}]}
    assert [r["model"] for r in (await server.client.get(PATH)).json()["models"]] == ["gpt-image-1"]
    provider.catalog = {"data": [{"id": f"gpt-image-{i}"} for i in range(1200)]}
    assert len((await server.client.get(PATH)).json()["models"]) == 1000
