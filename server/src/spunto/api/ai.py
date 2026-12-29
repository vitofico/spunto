"""AI model choices, provider checks and prompt-only image previews."""

import asyncio
from typing import Literal

from fastapi import APIRouter, Query, Request, Response
from pydantic import BaseModel, ConfigDict, Field

from spunto.ai import images
from spunto.ai.errors import AIError
from spunto.api.deps import PrincipalDep, ServicesDep, SessionDep
from spunto.api.errors import Problem

router = APIRouter(prefix="/api/v1/ai")


class ReindexBody(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)
    drop: bool = False


class ModelChoice(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)
    profile: str = Field(pattern=r"^[a-z][a-z0-9_]{0,23}$")
    model: str = Field(pattern=r"^[A-Za-z0-9][A-Za-z0-9._:/@+-]{0,199}$")


class ModelSelectionBody(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)
    revision: str = Field(min_length=1, max_length=64)
    selections: dict[Literal["chat", "embed", "transcribe", "vision"], ModelChoice]


def can_manage(principal):
    return principal.owner and principal.workspace_role == "owner"


def require_manage(principal):
    if not can_manage(principal):
        raise Problem(403, "owner_required", "Only the space owner can manage AI models.")


async def refresh(services, *, changed=False):
    await services.host.refresh_models(changed=changed)


async def status(services, principal):
    ai = await services.ai.status()
    if not can_manage(principal):
        # The allowance includes the owner's activity in their other, private spaces.
        ai["quota"] = None
    return {
        **ai,
        "indexing": await services.vectors.status(),
        "can_manage": can_manage(principal),
    }


def model_error(exc):
    code = exc.code
    if code == "ai_selection_changed":
        return Problem(409, code, "AI model choices changed. Reload before saving again.")
    if code == "ai_model_invalid":
        return Problem(422, code, "Choose an available model compatible with this capability.")
    return Problem(
        503, "ai_inventory_unavailable", "The provider could not verify the selected model."
    )


@router.get("")
async def configuration(services: ServicesDep, principal: PrincipalDep):
    if not principal.owner:
        raise Problem(403, "owner_required", "Use an owner session or device.")
    await refresh(services)
    return await status(services, principal)


@router.get("/models")
async def models(
    services: ServicesDep, principal: PrincipalDep, profile: str | None = Query(None, max_length=24)
):
    require_manage(principal)
    try:
        return await services.ai.selection.models(profile)
    except AIError as exc:
        raise model_error(exc) from None


@router.put("/models")
async def select_models(body: ModelSelectionBody, services: ServicesDep, principal: PrincipalDep):
    require_manage(principal)
    try:
        changed = await services.ai.selection.save(
            body.revision, {cap: choice.model_dump() for cap, choice in body.selections.items()}
        )
        await refresh(services, changed=changed)
    except AIError as exc:
        raise model_error(exc) from None
    return await status(services, principal)


@router.post("/check")
async def check(services: ServicesDep, session: SessionDep, principal: PrincipalDep):
    require_manage(principal)
    await refresh(services)
    health = await services.ai.health_check()
    try:
        await services.host.refresh_ai()
    except AIError as exc:
        return {"health": health, "refresh_error": exc.code}
    return {"health": health}


@router.post("/reindex")
async def reindex(
    body: ReindexBody, services: ServicesDep, session: SessionDep, principal: PrincipalDep
):
    require_manage(principal)
    await refresh(services)
    try:
        await services.vectors.reindex(drop=body.drop)
    except AIError as exc:
        raise Problem(503, exc.code, "The configured AI service is unavailable.") from None
    return {"indexing": await services.vectors.status()}


@router.get("/estimate")
async def estimate(
    services: ServicesDep,
    principal: PrincipalDep,
    action: Literal["embed", "ask", "labels"] = "embed",
):
    """Informational estimate only; never reserves or changes an allowance."""
    require_manage(principal)
    async with services.store.read() as conn:
        (counts,) = await conn.execute_fetchall(
            "SELECT count(*) FROM note WHERE private=0 AND machine=0 AND trashed_at IS NULL"
        )
        eligible = counts[0]
    if services.ai is None:
        raise Problem(503, "ai_unavailable", "The configured AI service is unavailable.")
    ledger = services.ai.quota
    quota = await ledger.status() if ledger is not None else None
    allowance = (
        next((row for row in quota["actions"] if row["action"] == action), None) if quota else None
    )
    return {
        "action": action,
        "estimated": True,
        "eligible_notes": eligible,
        "estimated_calls": None if action == "embed" else 1,
        "remaining": max(0, allowance["limit"] - allowance["used"])
        if allowance and allowance["limit"] is not None
        else None,
        "unlimited": allowance is None or allowance["limit"] is None,
        "resets_at": quota["resets_at"] if quota else None,
    }


class ImageChoice(ModelChoice):
    revision: str = Field(pattern=r"^[a-f0-9]{64}$")


class GenerateImage(ImageChoice):
    prompt: str = Field(min_length=1, max_length=4000, pattern=r"\S")


def require_image_editor(principal):
    if not principal.owner or not principal.writable:
        raise Problem(403, "owner_required", "Use an editable session or paired device.")


def image_problem(exc):
    if exc.code == "ai_image_changed":
        return Problem(409, exc.code, "The image route changed. Choose a model again.")
    if exc.code == "ai_quota_exhausted":
        return Problem(429, exc.code, "The monthly allowance for AI actions has been used.")
    if exc.code == "ai_image_invalid":
        return Problem(502, exc.code, "The provider did not return a supported image.")
    if exc.code == "ai_provider_timeout":
        return Problem(503, "ai_image_timeout", "Image generation timed out.")
    if exc.code == "ai_image_rejected":
        return Problem(
            422,
            exc.code,
            "The provider did not accept this description or size. Change it and try again.",
        )
    return Problem(503, "ai_image_unavailable", "Image generation is unavailable.")


def image_gateway(services):
    if services.ai is None:
        raise Problem(503, "ai_image_unavailable", "Image generation is unavailable.")
    return services.ai


@router.get("/images")
async def image_models(services: ServicesDep, principal: PrincipalDep):
    require_image_editor(principal)
    gateway = image_gateway(services)
    try:
        return await images.catalog(gateway, can_manage=can_manage(principal))
    except AIError as exc:
        raise image_problem(exc) from None


@router.put("/images")
async def select_image(body: ImageChoice, services: ServicesDep, principal: PrincipalDep):
    require_manage(principal)
    gateway = image_gateway(services)
    try:
        route = await images.resolve(gateway, body.profile, body.model, body.revision)
        return await images.save_default(gateway, route)
    except AIError as exc:
        raise image_problem(exc) from None


async def while_connected(request, operation):
    # FastAPI has consumed the JSON body. Uvicorn may keep the handler alive
    # after a disconnect, even while a paid request waits for a provider slot.
    async def disconnected():
        while (await request.receive())["type"] != "http.disconnect":
            pass

    watcher = asyncio.create_task(disconnected())
    job = asyncio.create_task(operation)
    try:
        done, _ = await asyncio.wait((watcher, job), return_when=asyncio.FIRST_COMPLETED)
        if job in done:
            return job.result()
        watcher.result()
        raise Problem(408, "ai_image_cancelled", "The client disconnected.")
    finally:
        for task in (watcher, job):
            if not task.done():
                task.cancel()
        await asyncio.gather(watcher, job, return_exceptions=True)


@router.post(
    "/images",
    response_class=Response,
    responses={
        200: {
            "content": {
                mime: {"schema": {"type": "string", "format": "binary"}}
                for mime in ("image/png", "image/jpeg", "image/webp")
            }
        }
    },
)
async def generate_image(
    request: Request, body: GenerateImage, services: ServicesDep, principal: PrincipalDep
):
    require_image_editor(principal)
    gateway = image_gateway(services)

    async def generate():
        route = await images.resolve(gateway, body.profile, body.model, body.revision)
        if route.remote and not principal.external_ok:
            raise Problem(403, "ai_external_refused", "Choose a local image model.")
        return await gateway.generate_image(route, body.prompt.strip())

    try:
        async with asyncio.timeout(305):
            data, mime = await while_connected(request, generate())
    except TimeoutError:
        raise image_problem(AIError("provider", "ai_provider_timeout")) from None
    except AIError as exc:
        raise image_problem(exc) from None
    return Response(data, media_type=mime, headers={"Cache-Control": "no-store"})
