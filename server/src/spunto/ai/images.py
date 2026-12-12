"""Prompt-only image routes. Preview bytes never enter the attachment store here."""

import asyncio
import hashlib
import json
from dataclasses import dataclass
from urllib.parse import urlsplit

from spunto.ai.errors import AIError
from spunto.ai.models import inventory
from spunto.ai.profiles import Profile

DEFAULT_KEY = "ai_image_choice"


@dataclass(frozen=True)
class ImageRoute:
    profile: Profile
    model: str
    remote: bool
    route_revision: str | None

    @property
    def choice(self):
        return {"profile": self.profile.name, "model": self.model}

    @property
    def revision(self):
        # Bind the user's selection to the destination and current route, without
        # exposing a proxy path or treating a local router as a local model.
        fields = (self.choice, self.profile.base_url, self.remote, self.route_revision)
        return hashlib.sha256(json.dumps(fields).encode()).hexdigest()

    def public(self):
        endpoint = urlsplit(self.profile.base_url)
        return {
            **self.choice,
            "destination": endpoint.netloc,
            "leaves_network": self.remote,
            "revision": self.revision,
        }


async def _routes(gateway, profile):
    rows = await inventory(profile, transport=gateway.transport, images_only=True)
    by_name = {}
    for row in rows:
        name = row["id"]
        if name in by_name:
            raise AIError("unavailable", "ai_image_unavailable")
        by_name[name] = ImageRoute(profile, name, row["leaves_network"], row.get("route_revision"))
    return by_name


async def catalog(gateway, *, can_manage):
    profiles = [p for p in gateway.settings.ai_profiles.values() if p.provider == "openai"]
    results = await asyncio.gather(*(_routes(gateway, p) for p in profiles), return_exceptions=True)
    routes = []
    failures = 0
    for result in results:
        if isinstance(result, AIError):
            failures += 1
        elif isinstance(result, BaseException):
            raise result
        else:
            routes.extend(result.values())
    if not routes and failures:
        raise AIError("unavailable", "ai_image_unavailable")
    async with gateway.store.read() as conn:
        rows = await conn.execute_fetchall("SELECT value FROM setting WHERE key=?", (DEFAULT_KEY,))
    saved = json.loads(rows[0][0]) if rows else None
    default = next((route.choice for route in routes if route.choice == saved), None)
    if default is None and not saved:
        default = next((r.choice for r in routes if r.model == r.profile.image_model), None)
    return {"models": [r.public() for r in routes], "default": default, "can_manage": can_manage}


async def resolve(gateway, name, model, revision):
    profile = gateway.settings.ai_profiles.get(name)
    if profile is not None and profile.provider == "openai":
        route = (await _routes(gateway, profile)).get(model)
        if route and route.revision == revision:
            return route
    raise AIError("unavailable", "ai_image_changed")


async def save_default(gateway, route):
    async with gateway.store.write() as conn:
        await conn.execute(
            "INSERT INTO setting(key,value) VALUES(?,?) ON CONFLICT(key) "
            "DO UPDATE SET value=excluded.value",
            (DEFAULT_KEY, json.dumps(route.choice)),
        )
    return route.choice
