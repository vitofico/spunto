"""Bounded model metadata from operator-configured origins; never download models."""

import asyncio
import json
import re

import httpx

from spunto.ai.adapters import quiet_provider_logs
from spunto.ai.errors import AIError
from spunto.ai.profiles import CAPABILITIES

MODEL_ID = re.compile(r"[A-Za-z0-9][A-Za-z0-9._:/@+-]{0,199}\Z")
ROUTE_REVISION = re.compile(r"[a-f0-9]{64}\Z")
MAX_MODELS = 1000
# Each native model needs a further request for its capabilities.
MAX_NATIVE_MODELS = 128
MAX_BYTES = 1_048_576


def latest_router_releases(rows):
    """Keep the latest numbered chat release of each Svincolo model line."""
    families = {}
    for row in rows:
        # Aliases are operator choices and can point to deliberately pinned releases.
        if row.get("upstream_model") or "chat" not in (row["capabilities"] or []):
            continue
        provider = row.get("router_provider")
        if provider == "openai":
            match = re.fullmatch(r"gpt-(?P<version>\d+(?:\.\d+)*)-(?P<line>[a-z]+)", row["id"])
        elif provider == "anthropic":
            match = re.fullmatch(r"claude-(?P<line>[a-z]+)-(?P<version>\d+(?:[.-]\d+)*)", row["id"])
        else:
            continue
        if match:
            key = provider, match["line"], row["leaves_network"]
            version = tuple(map(int, re.split(r"[.-]", match["version"])))
            families.setdefault(key, {})[row["id"]] = version
    older = set()
    for versions in families.values():
        latest = max(versions.values())
        older.update(name for name, version in versions.items() if version < latest)
    return [row for row in rows if row["id"] not in older]


def router_model(profile, row, name):
    surfaces = row.get("surfaces")
    revision = row.get("route_revision")
    if (
        not isinstance(surfaces, dict)
        or not isinstance(revision, str)
        or not (ROUTE_REVISION.fullmatch(revision))
    ):
        raise AIError("provider", "ai_inventory_unavailable")
    capabilities = []
    if ("messages" if profile.provider == "anthropic" else "chat") in surfaces:
        capabilities.append("chat")
        if name == profile.vision_model:
            capabilities.append("vision")
    if profile.provider == "openai":
        if "embeddings" in surfaces:
            capabilities.append("embed")
        if "transcriptions" in surfaces:
            capabilities.append("transcribe")
    model = {
        "id": name,
        "capabilities": capabilities,
        # The catalog describes HTTP surfaces, not image input.
        "vision_unverified": "chat" in capabilities and "vision" not in capabilities,
        "route_revision": revision,
        "leaves_network": row.get("locality") != "local"
        or profile.with_model("chat", name).leaves_network("chat"),
    }
    provider = row.get("provider")
    if isinstance(provider, str) and MODEL_ID.fullmatch(provider):
        model["router_provider"] = provider
    upstream = row.get("upstream_model")
    if isinstance(upstream, str) and upstream != name and MODEL_ID.fullmatch(upstream):
        model["upstream_model"] = upstream
    return model


def named_rows(rows, key):
    """The rows with a usable model ID; one unusual ID must not hide all the others."""
    if not isinstance(rows, list):
        raise AIError("provider", "ai_inventory_unavailable")
    named = [
        row
        for row in rows
        if isinstance(row, dict) and isinstance(row.get(key), str) and MODEL_ID.fullmatch(row[key])
    ]
    if rows and not named:
        raise AIError("provider", "ai_inventory_unavailable")
    return named


def bounded(rows, key, profile, limit):
    """At most this many rows, starting with the models the operator configured."""
    configured = {getattr(profile, cap + "_model") for cap in (*CAPABILITIES, "image")}
    return sorted(rows, key=lambda row: row[key] not in configured)[:limit]


def supports_endpoint(row, endpoint):
    paths = row.get("supported_endpoints")
    return isinstance(paths, list) and any(
        isinstance(path, str) and path.removeprefix("/").removeprefix("v1/") == endpoint
        for path in paths
    )


def image_endpoint(row, name, profile):
    """Prefer advertised endpoints. Only infer known image IDs for plain catalogs."""
    if "surfaces" in row:
        surfaces = row["surfaces"]
        return isinstance(surfaces, dict) and surfaces.get("images") == "raw"
    if "supported_endpoints" in row:
        return supports_endpoint(row, "images/generations")
    return (
        name == profile.image_model
        or name in {"dall-e-2", "dall-e-3", "chatgpt-image-latest"}
        or bool(re.fullmatch(r"gpt-image-[0-9]+(?:[.][0-9]+)?(?:-[a-zA-Z0-9-]+)?", name))
    )


async def inventory(profile, *, transport=None, images_only=False):
    quiet_provider_logs()
    key = profile.api_key.get_secret_value()
    headers = (
        {"x-api-key": key, "anthropic-version": "2023-06-01"}
        if profile.provider == "anthropic"
        else {"Authorization": "Bearer " + key}
        if key
        else {}
    )
    async with httpx.AsyncClient(
        transport=transport,
        timeout=min(profile.timeout_s, 10),
        follow_redirects=False,
        headers=headers,
    ) as client:

        async def request(method, url, **kwargs):
            async with client.stream(method, url, **kwargs) as response:
                if not response.is_success:
                    raise AIError(
                        "provider", "ai_inventory_unavailable", status=response.status_code
                    )
                chunks, size = [], 0
                async for chunk in response.aiter_bytes():
                    size += len(chunk)
                    if size > MAX_BYTES:
                        raise AIError("provider", "ai_inventory_unavailable")
                    chunks.append(chunk)
                return json.loads(b"".join(chunks))

        async def native():
            root = profile.base_url.removesuffix("/v1")
            value = await request("GET", root + "/api/tags")
            rows = bounded(
                named_rows(value.get("models"), "name"), "name", profile, MAX_NATIVE_MODELS
            )
            semaphore = asyncio.Semaphore(4)

            async def model(row):
                name = row["name"]
                capabilities = None
                try:
                    async with semaphore:
                        details = await request("POST", root + "/api/show", json={"model": name})
                    caps = details.get("capabilities")
                    if isinstance(caps, list) and all(isinstance(cap, str) for cap in caps):
                        capabilities = []
                        if "completion" in caps:
                            capabilities.append("chat")
                            if "vision" in caps:
                                capabilities.append("vision")
                        if "embedding" in caps:
                            capabilities.append("embed")
                        # Audio/vision embedding is not generative vision or transcription.
                        if "transcription" in caps:
                            capabilities.append("transcribe")
                except (
                    AIError,
                    httpx.HTTPError,
                    TimeoutError,
                    ValueError,
                    TypeError,
                    AttributeError,
                ):
                    pass  # Listed model, but compatibility metadata is unavailable.
                return {"id": name, "capabilities": capabilities}

            return await asyncio.gather(*(model(row) for row in rows))

        try:
            async with asyncio.timeout(20):
                if (
                    not images_only
                    and profile.provider == "openai"
                    and profile.base_url.endswith("/v1")
                ):
                    try:
                        models = await native()
                    except (
                        AIError,
                        httpx.HTTPError,
                        TimeoutError,
                        ValueError,
                        TypeError,
                        AttributeError,
                    ):
                        # A generic OpenAI proxy may reject or repurpose /api/tags.
                        # The configured standard endpoint still defines its inventory.
                        models = None
                else:
                    models = None
                if models is None:
                    path = (
                        f"/v1/models?limit={MAX_MODELS}"
                        if profile.provider == "anthropic"
                        else "/models"
                    )
                    value = await request("GET", profile.base_url + path)
                    rows = named_rows(value.get("data"), "id")
                    if images_only:
                        rows = [row for row in rows if image_endpoint(row, row["id"], profile)]
                    models = []
                    router = value.get("svincolo")
                    if (
                        images_only
                        and "svincolo" in value
                        and (not isinstance(router, dict) or router.get("api_version") != 1)
                    ):
                        raise AIError("provider", "ai_inventory_unavailable")
                    for row in bounded(rows, "id", profile, MAX_MODELS):
                        name = row["id"]
                        if isinstance(router, dict) and router.get("api_version") == 1:
                            models.append(router_model(profile, row, name))
                            continue
                        caps = None
                        if profile.provider == "openai" and image_endpoint(row, name, profile):
                            # Do not offer a dedicated image model in the writing picker.
                            caps = [
                                cap
                                for cap, endpoint in (
                                    ("chat", "chat/completions"),
                                    ("embed", "embeddings"),
                                    ("transcribe", "audio/transcriptions"),
                                    ("vision", None),
                                )
                                if name == getattr(profile, cap + "_model")
                                or (endpoint and supports_endpoint(row, endpoint))
                            ]
                        if profile.provider == "anthropic":
                            caps = ["chat"]
                            info = row.get("capabilities")
                            if isinstance(info, dict):
                                if info.get("image_input", {}).get("supported"):
                                    caps.append("vision")
                            else:
                                caps = None
                        models.append({"id": name, "capabilities": caps})
                return sorted(
                    [
                        {
                            "leaves_network": profile.with_model("chat", row["id"]).leaves_network(
                                "chat"
                            ),
                            **row,
                        }
                        for row in models
                    ],
                    key=lambda row: row["id"],
                )
        except httpx.HTTPError, TimeoutError, ValueError, TypeError, AttributeError:
            raise AIError("provider", "ai_inventory_unavailable") from None
