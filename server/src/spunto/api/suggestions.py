"""The enabled-plugin Review queue and owner suggestion decisions."""

from typing import Literal

from fastapi import APIRouter, Query
from pydantic import BaseModel, ConfigDict, Field

from spunto.api.deps import PrincipalDep, ServicesDep
from spunto.core.notes import MAX_BODY
from spunto.core.suggestions import decide, pending

router = APIRouter(prefix="/api/v1/suggestions", tags=["Suggestions"])


@router.get("")
async def list_suggestions(
    principal: PrincipalDep,
    services: ServicesDep,
    note_id: str | None = None,
    scope: Literal["note", "review"] = "note",
    limit: int = Query(100, ge=1, le=500),
):
    return await pending(services.store, principal, note_id=note_id, scope=scope, limit=limit)


class ReviewedEdit(BaseModel):
    model_config = ConfigDict(extra="forbid")
    accepted_body: str = Field(max_length=MAX_BODY)
    reviewed_version: int = Field(ge=1, strict=True)


@router.post("/{id}/accept")
async def accept(
    id: str, principal: PrincipalDep, services: ServicesDep, body: ReviewedEdit | None = None
):
    return await decide(
        services.store, principal, id, "accept", **(body.model_dump() if body else {})
    )


@router.post("/{id}/dismiss")
async def dismiss(id: str, principal: PrincipalDep, services: ServicesDep):
    return await decide(services.store, principal, id, "dismiss")


@router.post("/{id}/undo")
async def undo(id: str, principal: PrincipalDep, services: ServicesDep):
    return await decide(services.store, principal, id, "undo")
