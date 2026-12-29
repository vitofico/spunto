"""Owner plugin management and the enabled-only plugin dispatcher."""

import asyncio
import hashlib
import json
import math
import os
import unicodedata
from contextlib import contextmanager
from typing import Annotated, Literal

from fastapi import APIRouter, Body, Query, Request, Response
from pydantic import BaseModel, ConfigDict, Field, field_validator

from spunto.ai.errors import AIError
from spunto.ai.quota import TITLES, QuotaExceeded
from spunto.ai.vectors import VectorUnavailable
from spunto.api.deps import PrincipalDep, ServicesDep, SessionDep
from spunto.api.errors import Problem, problem_response
from spunto.host import ContextError, Ctx, ManifestError
from spunto.host.language import language, negotiate, tr, use_language
from spunto.host.themes import DEFAULT_THEME, canonical_theme_id
from spunto.plugins.context_packs.collections import CollectionRequest, collection_request

router = APIRouter(prefix="/api/v1", tags=["Plugins"])


class EnableBody(BaseModel):
    model_config = ConfigDict(extra="forbid")
    permissions: list[str] = Field(max_length=30)
    review_token: str | None = Field(None, max_length=64)


class ChangeMode(BaseModel):
    model_config = ConfigDict(extra="forbid")
    change_mode: Literal["ask_first", "automatic"]


class AIRoute(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)
    chat: str | None = None
    embed: str | None = None
    transcribe: str | None = None
    vision: str | None = None


class Preferences(BaseModel):
    model_config = ConfigDict(extra="forbid")
    plugin_order: list[str] | None = Field(None, max_length=100)
    hidden_mcp_tools: list[str] | None = Field(None, max_length=300)
    hidden_views: list[str] | None = Field(None, max_length=100)
    theme: str | None = Field(None, min_length=2, max_length=24)
    theme_accent: str | None = Field(None, min_length=2, max_length=24)
    owner_display_name: str | None = Field(None, max_length=80, strict=True)

    @field_validator("owner_display_name", mode="before")
    @classmethod
    def display_name(cls, value):
        if isinstance(value, str):
            value = value.strip()
            if any(unicodedata.category(char) in {"Cc", "Cs", "Zl", "Zp"} for char in value):
                raise ValueError("Use a single line without control characters.")
        return value


def _host(services, plugin_id=None, *, enabled=False, retained=False):
    host = services.host
    if host is None or (
        plugin_id is not None
        and plugin_id not in host.manifests
        and not (retained and plugin_id in host.removed_manifests)
    ):
        raise Problem(404, "not_found", tr("That plugin is unavailable."))
    if enabled and host.states[plugin_id]["state"] != "enabled":
        raise Problem(404, "not_found", tr("That plugin is unavailable."))
    return host


def _owner(principal):
    if not principal.owner:
        raise Problem(403, "owner_required", tr("Use an owner session or device."))


async def _call(awaitable):
    try:
        return await awaitable
    except Problem:
        raise
    except QuotaExceeded as error:
        wait = {"Retry-After": str(math.ceil(error.retry_after))}
        detail = error.detail
        if language() != "en":
            message = (
                "{action} is not included in your plan. Notes and search keep working."
                if error.limit == 0
                else "{action} has reached today's limit ({limit}). It resumes on {date}. "
                "Notes and search keep working."
                if error.resource == "ask_daily"
                else "{action} has reached its limit ({limit}). It resumes on {date}. "
                "Notes and search keep working."
            )
            detail = tr(
                message,
                action=tr(TITLES[error.action]),
                limit=error.amount,
                date=error.resets_at.date().isoformat(),
            )
        raise Problem(429, error.code, detail, wait) from None
    except AIError as error:
        if error.code == "ai_source_changed":
            raise Problem(409, error.code, tr(error.detail)) from None
        status = (
            422 if error.rejected else {"validation": 422, "refused": 403}.get(error.category, 503)
        )
        detail = tr(error.detail)
        headers = None
        if status == 503 and error.retry_after:
            seconds = max(1, math.ceil(error.retry_after))
            headers = {"Retry-After": str(seconds)}
            if error.code in {"ai_profile_paused", "ai_provider_unreachable"} or (
                error.code == "ai_provider_http_error"
                and (error.status is None or error.status == 408 or error.status >= 500)
            ):
                detail = tr(
                    "AI is temporarily unavailable. Try again in {seconds} s.", seconds=seconds
                )
            elif error.code == "ai_provider_timeout":
                detail = tr(
                    "AI timed out. Try again in {seconds} s or choose a faster model "
                    "in Settings → AI.",
                    seconds=seconds,
                )
        raise Problem(status, error.code, detail, headers) from None
    except VectorUnavailable:
        raise Problem(
            503,
            "vectors_unavailable",
            tr(
                "The note search index is still preparing. "
                "Check indexing in Settings → AI and try again."
            ),
        ) from None
    except KeyError:
        raise Problem(404, "not_found", tr("That plugin action is unavailable.")) from None
    except ContextError as error:
        code = str(error)
        if code == "plugin_review_changed":
            raise Problem(409, code, tr("Review the current plugin details.")) from None
        if code == "plugin_disabled":
            raise Problem(404, "not_found", tr("That plugin is unavailable.")) from None
        if code == "plugin_pinned_by_environment":
            raise Problem(409, "pinned_by_environment", tr("Set in the environment.")) from None
        known = {
            "owner_required",
            "route_token_denied",
            "write_scope_required",
            "permission_denied",
            "fetch_option_denied",
            "network_destination_unconfigured",
        }
        raise Problem(
            403,
            code if code in known else "plugin_call_denied",
            tr("This plugin call is not permitted."),
        ) from None
    except ManifestError, ValueError, TypeError:
        raise Problem(
            422, "validation_failed", tr("The plugin request does not match its contract.")
        ) from None
    except Exception:
        raise Problem(
            503, "plugin_call_failed", tr("The plugin could not complete this action.")
        ) from None


@contextmanager
def _localized(request, response, host, plugin_id):
    if host is None or host.catalog_metadata.get(plugin_id, {}).get("origin") != "bundled":
        yield
        return
    code = negotiate(request.headers.get("Accept-Language", ""))
    headers = {"Content-Language": code or "en", "Vary": "Accept-Language"}
    with use_language(code):
        try:
            yield
        except Problem as error:
            error.headers = {**(error.headers or {}), **headers}
            raise
    response.headers.update(headers)


def _permission_sentences(manifest):
    descriptions = {
        "notes.read": "Reads your notes",
        "notes.create": "Creates new notes",
        "notes.update_own": "Updates its own notes while they remain unedited",
        "notes.review": "Creates or edits notes only after your confirmation; offers guarded Undo",
        "suggest": "Proposes edits for your review",
        "annotate": "Adds note information",
        "search.text": "Attaches searchable text",
        "schedule": "Runs scheduled jobs",
        "routes": "Adds plugin routes",
        "mcp": "Adds tools for agents",
        "attachments.read": "Reads attachments",
        "attachments.write": "Writes attachments",
        "mic": "Uses your device microphone",
        "net.fetch": "Fetches public web pages",
    }
    sentences = []
    for permission in manifest["permissions"]:
        if permission.startswith("net.out:"):
            destination = next(iter(manifest.get("network_destinations", [])), None)
            sentences.append("Connects to " + (destination or "the configured host"))
        elif permission.startswith("ai."):
            destination = manifest.get("ai_destinations", {}).get(permission[3:])
            if destination:
                sentences.append(
                    "Uses "
                    + destination["model"]
                    + " on "
                    + (destination["host"] or destination["profile"])
                    + (
                        "; leaves your network"
                        if destination["leaves_network"]
                        else "; stays on your network"
                    )
                )
            else:
                sentences.append("Requires the " + permission[3:] + " model")
        else:
            sentences.append(descriptions[permission])
    if any(permission.startswith(("ai.", "net.")) for permission in manifest["permissions"]):
        sentences.append("Never reads private notes")
    return sentences


def _secret_status(manifest):
    result = {}
    for key, prop in manifest.get("settings", {}).get("properties", {}).items():
        if not prop.get("x-secret"):
            continue
        variable = f"SPUNTO_PLUGIN_{manifest['id'].replace('-', '_').upper()}_{key.upper()}"
        result[key] = {
            "set": bool(os.environ.get(variable) or os.environ.get(variable + "_FILE")),
            "source": "environment",
        }
    return result


class CatalogEntry(BaseModel):
    """The stable fields are typed. Plugins can supply further vocabulary."""

    model_config = ConfigDict(extra="allow")
    id: str
    name: str
    version: str
    description: str
    category: str
    kind: str
    permissions: list[str]
    position: int
    package_digest: str | None = None
    pinned_digest: str | None = None


class PluginCatalog(BaseModel):
    plugins: list[CatalogEntry]
    plugins_rev: int


@router.get("/plugins", response_model=PluginCatalog, response_model_exclude_unset=True)
async def catalog(principal: PrincipalDep, services: ServicesDep, stats: bool = True):
    _owner(principal)
    host = _host(services)
    # Capture the lifecycle revision with its rows before loading storage statistics.
    await host.wait_for_lifecycle()
    result = host.catalog()
    revision = host.plugins_rev
    for item in result:
        item.setdefault("category", "data")
        item["permission_sentences"] = _permission_sentences(item)
        item["secrets"] = _secret_status(host.manifests.get(item["id"], {}))
    if not stats:
        return {"plugins": result, "plugins_rev": revision}
    async with services.store.read() as conn:
        # Group once per table instead of issuing six queries per plugin.
        columns = {
            "plugin_kv": "value",
            "plugin_record": "data",
            "annotation": "payload",
            "suggestion": "payload",
            "note_text": "text",
        }
        by_table = {}
        for table, column in columns.items():
            rows = await conn.execute_fetchall(
                f"SELECT plugin_id,count(*) AS n,sum(length(CAST({column} AS BLOB))) AS size "  # noqa: S608
                f"FROM {table} GROUP BY plugin_id"
            )
            by_table[table] = {row["plugin_id"]: (row["n"], row["size"] or 0) for row in rows}
        for item in result:
            totals = {table: values.get(item["id"], (0, 0)) for table, values in by_table.items()}
            item["data_counts"] = {table: value[0] for table, value in totals.items()}
            item["data_size_bytes"] = sum(value[1] for value in totals.values())
            item["data_count"] = sum(item["data_counts"].values())
    return {"plugins": result, "plugins_rev": revision}


class PluginManifestEnvelope(BaseModel):
    model_config = ConfigDict(extra="allow", strict=True)
    ui: int
    plugins_rev: int
    plugins: list[dict[str, object]]
    features: list[str] = Field(default_factory=list)
    theme: dict[str, object] = Field(default_factory=dict)
    theme_catalog: list[dict[str, object]] = Field(default_factory=list)
    hidden_views: list[str] = Field(default_factory=list)


@router.get(
    "/plugins/manifest",
    response_model=PluginManifestEnvelope,
    responses={
        200: {"headers": {"ETag": {"schema": {"type": "string"}}}},
        304: {
            "description": "Unchanged manifest",
            "headers": {"ETag": {"schema": {"type": "string"}}},
        },
    },
)
async def manifest(request: Request, principal: PrincipalDep, services: ServicesDep):
    _owner(principal)
    host = _host(services)
    from fastapi.responses import JSONResponse

    preferences = await _preferences(services)
    await host.wait_for_lifecycle()
    payload = {
        **host.manifest(),
        "theme": host.themes.selected(preferences["theme"], preferences["theme_accent"]),
        "theme_catalog": host.themes.catalog(),
        "hidden_views": preferences["hidden_views"],
    }
    PluginManifestEnvelope.model_validate(payload)
    response = JSONResponse(payload)
    # Theme preferences are read asynchronously; hash the exact response so a
    # concurrent preference change cannot retain an older body under a new rev.
    etag = f'"{hashlib.sha256(response.body).hexdigest()}"'
    if request.headers.get("if-none-match") == etag:
        return Response(status_code=304, headers={"ETag": etag})
    response.headers["ETag"] = etag
    return response


def _toggle_receipt(host, plugin_id):
    row = next(item for item in host.catalog(include_retired=True) if item["id"] == plugin_id)
    return {**row, "plugins_rev": host.plugins_rev}


@router.post("/plugins/{plugin_id}/enable")
async def enable(plugin_id: str, body: EnableBody, principal: PrincipalDep, services: ServicesDep):
    _owner(principal)
    host = _host(services, plugin_id)
    permissions = host.manifests[plugin_id]["permissions"]
    if set(body.permissions) != set(permissions) or len(body.permissions) != len(
        set(body.permissions)
    ):
        response = problem_response(
            409, "permissions_changed", "Accept the current permission list."
        )
        payload = json.loads(response.body)
        payload["permissions"] = permissions
        payload["plugin"] = _toggle_receipt(host, plugin_id)
        from fastapi.responses import JSONResponse

        return JSONResponse(payload, 409, media_type="application/problem+json")
    if host.states[plugin_id]["switch"] != "on" and (reason := host.availability_reason(plugin_id)):
        raise Problem(409, "plugin_requirements_missing", reason)
    try:
        await _call(
            host.enable(plugin_id, body.permissions, reviewed=True, review_token=body.review_token)
        )
    except Problem as error:
        if error.code != "plugin_review_changed":
            raise
        from fastapi.responses import JSONResponse

        details = json.loads(problem_response(409, error.code, error.detail).body)
        return JSONResponse(
            {**details, "plugin": _toggle_receipt(host, plugin_id)},
            409,
            media_type="application/problem+json",
        )
    return _toggle_receipt(host, plugin_id)


@router.post("/plugins/{plugin_id}/disable")
async def disable(plugin_id: str, principal: PrincipalDep, services: ServicesDep):
    _owner(principal)
    await _call(_host(services, plugin_id, retained=True).disable(plugin_id))
    return _toggle_receipt(services.host, plugin_id)


@router.get("/plugins/{plugin_id}/settings")
async def get_settings(plugin_id: str, principal: PrincipalDep, services: ServicesDep):
    _owner(principal)
    host = _host(services, plugin_id)
    return {
        "schema": host.manifests[plugin_id].get("settings", {"type": "object", "properties": {}}),
        "values": host.get_settings(plugin_id),
        "secrets": _secret_status(host.manifests[plugin_id]),
    }


@router.patch("/plugins/{plugin_id}/settings")
async def change_mode(
    plugin_id: str, body: ChangeMode, principal: PrincipalDep, services: ServicesDep
):
    _owner(principal)
    host = _host(services, plugin_id)
    await _call(host.set_settings(plugin_id, body.model_dump(), partial=True))
    return {"values": host.get_settings(plugin_id)}


@router.put("/plugins/{plugin_id}/settings")
async def put_settings(
    plugin_id: str, session: SessionDep, services: ServicesDep, body: Annotated[dict, Body()]
):
    host = _host(services, plugin_id)
    await _call(host.set_settings(plugin_id, body))
    return {
        "values": host.get_settings(plugin_id),
        "secrets": _secret_status(host.manifests[plugin_id]),
    }


@router.delete("/plugins/{plugin_id}/data", status_code=204)
async def delete_data(plugin_id: str, session: SessionDep, services: ServicesDep):
    await _call(_host(services, plugin_id, retained=True).delete_data(plugin_id))
    return Response(status_code=204)


@router.put("/plugins/{plugin_id}/ai-route")
async def ai_route(plugin_id: str, body: AIRoute, session: SessionDep, services: ServicesDep):
    values = body.model_dump(exclude_unset=True)
    if any(value is None for value in values.values()):
        raise Problem(422, "validation_failed", "Omit capabilities to use their default profiles.")
    host = _host(services, plugin_id)
    return {"ai_route": await _call(host.set_ai_route(plugin_id, values))}


@router.get("/plugins/{plugin_id}/panel")
async def panel(
    plugin_id: str,
    note_id: str,
    request: Request,
    response: Response,
    principal: PrincipalDep,
    services: ServicesDep,
):
    with _localized(request, response, services.host, plugin_id):
        host = _host(services, plugin_id, enabled=True)
        return await _call(host.invoke_panel(plugin_id, note_id, principal=principal))


@router.get("/plugins/related/passage")
async def related_passage(
    note_id: str, target_id: str, principal: PrincipalDep, services: ServicesDep
):
    from spunto.host.vectors import related_passage as resolve_passage

    _owner(principal)
    host = _host(services, "related", enabled=True)
    if host.catalog_metadata["related"]["origin"] != "bundled":
        raise Problem(404, "not_found", tr("That plugin is unavailable."))
    context = Ctx(host, "related", principal=principal, operation="panel:passage")
    value = await _call(resolve_passage(context, note_id, target_id))
    if value is None:
        raise Problem(404, "not_found", tr("That source is unavailable."))
    return value


@router.post("/collections")
async def collections(
    body: CollectionRequest,
    request: Request,
    response: Response,
    principal: PrincipalDep,
    services: ServicesDep,
):
    with _localized(request, response, services.host, "context-packs"):
        _owner(principal)
        host = _host(services, "context-packs", enabled=True)
        context = Ctx(host, "context-packs", principal=principal, operation="command:collections")
        return await _call(collection_request(context, body))


@router.post("/note-assist/{workflow}")
async def note_assistance(
    workflow: Literal["collections", "decisions"],
    body: dict,
    request: Request,
    response: Response,
    principal: PrincipalDep,
    services: ServicesDep,
):
    plugin_id = "note-assist"
    with _localized(request, response, services.host, plugin_id):
        _owner(principal)
        host = _host(services, plugin_id, enabled=True)
        if host.catalog_metadata[plugin_id]["origin"] != "bundled":
            raise Problem(404, "not_found", tr("That plugin is unavailable."))
        decision_id = "decision-journal"
        if workflow == "decisions":
            _host(services, decision_id, enabled=True)
            if host.catalog_metadata[decision_id]["origin"] != "bundled":
                raise Problem(404, "not_found", tr("That plugin is unavailable."))
            decision_generation = host.generations[decision_id]
        _arguments(body)
        result = await _call(
            host.invoke_route(
                plugin_id, workflow, body, method="POST", principal=principal, vocabulary=False
            )
        )
        if workflow == "decisions":
            _host(services, decision_id, enabled=True)
            if host.generations[decision_id] != decision_generation:
                raise Problem(404, "not_found", tr("That plugin is unavailable."))
        return result


@router.get("/ai/ask-models")
async def ask_models(services: ServicesDep, principal: PrincipalDep):
    _owner(principal)
    if principal.workspace_role != "owner":
        raise Problem(403, "owner_required", tr("Only the space owner can manage this setting."))
    host = _host(services, "ask", enabled=True)

    async def inventory():
        if host.gateway is None:
            raise AIError("unavailable", "ai_capability_unbound")
        profile = host.gateway.profile_for("chat", host.states["ask"].get("ai_route"))
        return await host.gateway.selection.ask_models(profile)

    return await _call(inventory())


@router.post("/plugins/{plugin_id}/commands/{command}")
async def command(
    plugin_id: str,
    command: str,
    request: Request,
    response: Response,
    principal: PrincipalDep,
    services: ServicesDep,
    body: Annotated[dict | None, Body()] = None,
):
    with _localized(request, response, services.host, plugin_id):
        _owner(principal)
        host = _host(services, plugin_id, enabled=True)
        _arguments(body or {})
        return await _call(
            host.invoke_command(plugin_id, command, body or {}, principal=principal, details=True)
        )


async def _preferences(services):
    host = _host(services)
    result = {
        "plugin_order": [item["id"] for item in host.catalog()],
        "hidden_mcp_tools": [],
        "hidden_views": [],
        "theme": DEFAULT_THEME,
        "theme_accent": None,
        "owner_display_name": "",
    }
    async with services.store.read() as conn:
        rows = await conn.execute_fetchall(
            "SELECT key,value FROM setting WHERE key IN "
            "('hidden_mcp_tools','hidden_views','theme','theme_accent','owner_display_name')"
        )
    for row in rows:
        result[row["key"]] = json.loads(row["value"])
    result["theme"] = canonical_theme_id(result["theme"])
    return result


@router.get("/settings")
async def settings(session: SessionDep, services: ServicesDep):
    return await _preferences(services)


@router.put("/settings")
async def put_preferences(body: Preferences, session: SessionDep, services: ServicesDep):
    host = _host(services)
    values = body.model_dump(exclude_unset=True)
    if any(
        (value is None and key != "theme_accent")
        or (isinstance(value, list) and len(value) != len(set(value)))
        for key, value in values.items()
    ):
        raise Problem(422, "validation_failed", "Preferences require unique lists.")
    if "theme" in values:
        values["theme"] = canonical_theme_id(values["theme"])
    current = await _preferences(services)
    theme = values.get("theme", current["theme"])
    if "theme" in values and values["theme"] != current["theme"] and "theme_accent" not in values:
        values["theme_accent"] = None
    accent = values.get("theme_accent", current["theme_accent"])
    if ("theme" in values or "theme_accent" in values) and (
        not host.themes.available(theme) or not host.themes.valid_accent(theme, accent)
    ):
        raise Problem(422, "validation_failed", "That colour pack or accent is unavailable.")
    if "plugin_order" in values and set(values["plugin_order"]) != {
        item["id"] for item in host.catalog()
    }:
        raise Problem(422, "validation_failed", "plugin_order must name each plugin once.")
    declared_tools = {
        m["id"] + "_" + tool["name"]
        for m in host.manifests.values()
        for tool in m.get("contributes", {}).get("mcp_tools", [])
    }
    declared_views = {
        m["id"] + "/" + view["id"]
        for m in host.manifests.values()
        for view in m.get("contributes", {}).get("views", [])
    }
    if (
        set(values.get("hidden_mcp_tools", [])) - declared_tools
        or set(values.get("hidden_views", [])) - declared_views
    ):
        raise Problem(422, "validation_failed", "Preferences name an unknown contribution.")
    async with services.store.write() as conn:
        for key, value in values.items():
            await conn.execute(
                "INSERT INTO setting(key,value) VALUES(?,?) ON CONFLICT(key) "
                "DO UPDATE SET value=excluded.value",
                (key, json.dumps(value)),
            )
        for position, plugin_id in enumerate(values.get("plugin_order", [])):
            await conn.execute("UPDATE plugin SET position=? WHERE id=?", (position, plugin_id))
            host.states[plugin_id]["position"] = position
        if "plugin_order" in values and values["plugin_order"] != current["plugin_order"]:
            # Only notes with multiple enabled contributions can change ordering.
            rows = await conn.execute_fetchall(
                "SELECT t.note_id FROM note_text t JOIN plugin p ON t.plugin_id=p.id "
                "WHERE p.state='enabled' AND p.switch='on' GROUP BY t.note_id HAVING count(*)>1"
            )
            for row in rows:
                await host._reindex(conn, row["note_id"])
        await host._bump(conn)
    return await _preferences(services)


def _arguments(value):
    try:
        invalid = (
            not isinstance(value, dict) or len(json.dumps(value, allow_nan=False).encode()) > 65536
        )
    except ValueError, TypeError:
        invalid = True
    if invalid:
        raise Problem(
            422, "validation_failed", tr("Plugin arguments must be an object under 64 KB.")
        )


@router.get("/changes/wait")
async def changes(
    services: ServicesDep,
    principal: PrincipalDep,
    cursor: str | None = None,
    plugins_rev: int = Query(0, ge=0),
    wait_seconds: float = Query(25, ge=0, le=25, alias="timeout"),
):
    supplied_epoch, supplied_seq = None, 0
    if cursor:
        try:
            supplied_epoch, raw_seq = cursor.rsplit(".", 1)
            supplied_seq = int(raw_seq)
            if supplied_seq < 0 or not supplied_epoch:
                raise ValueError
        except ValueError:
            raise Problem(
                422, "validation_failed", "cursor must be sync_epoch.change_seq."
            ) from None
    deadline = asyncio.get_running_loop().time() + wait_seconds
    signal = services.store.change_event
    while True:
        seen = signal.count
        async with services.store.read() as conn:
            rows = await conn.execute_fetchall(
                "SELECT key,value FROM meta WHERE key IN ('sync_epoch','change_seq','plugins_rev')"
            )
        meta = {row["key"]: row["value"] for row in rows}
        seq, rev = int(meta["change_seq"]), int(meta["plugins_rev"])
        changed = bool(
            (supplied_epoch is not None and supplied_epoch != meta["sync_epoch"])
            or seq > supplied_seq
            or rev > plugins_rev
        )
        remaining = deadline - asyncio.get_running_loop().time()
        if changed or remaining <= 0:
            result = {
                "cursor": meta["sync_epoch"] + "." + str(seq),
                "plugins_rev": rev,
                "changed": changed,
            }
            if principal.kind == "device" and principal.user_id is not None:
                result["workspace_role"] = principal.workspace_role
            return result
        try:
            async with asyncio.timeout(remaining):
                await signal.wait_beyond(seen)
        except TimeoutError:
            continue


class CaptureReviewBody(BaseModel):
    model_config = ConfigDict(extra="forbid")
    id: str = Field(pattern=r"^[0-9a-f]{64}$")
    action: Literal["skip", "retry"]


class RetriedJobs(BaseModel):
    queued: int


@router.post("/jobs/{plugin_id}/retry", response_model=RetriedJobs)
async def retry_jobs(
    plugin_id: str, session: SessionDep, services: ServicesDep, principal: PrincipalDep
):
    """Queue the failed background jobs of one plugin, or of the core, once more."""
    if principal.workspace_role != "owner":
        raise Problem(403, "owner_required", tr("Only the space owner can manage this setting."))
    host = _host(services, None if plugin_id == "core" else plugin_id)
    return {"queued": await _call(host.retry_dead_jobs(plugin_id))}


@router.get("/plugins/{plugin_id}/operations")
async def plugin_operations(
    plugin_id: str, session: SessionDep, services: ServicesDep, principal: PrincipalDep
):
    if principal.workspace_role != "owner":
        raise Problem(403, "owner_required", "Only the space owner can inspect capture operations.")
    _host(services, plugin_id)
    if plugin_id not in {"email-in", "telegram", "webhooks"}:
        raise Problem(404, "not_found", "That plugin has no capture operations.")
    async with services.store.read() as conn:
        rows = await conn.execute_fetchall(
            "SELECT key,value FROM plugin_kv WHERE plugin_id=? AND key IN "
            "('capture_review','capture_progress')",
            (plugin_id,),
        )
        outcomes = await conn.execute_fetchall(
            "SELECT id,data FROM plugin_record WHERE plugin_id=? "
            "AND collection='delivery-outcomes' ORDER BY updated_at DESC,id LIMIT 100",
            (plugin_id,),
        )
    return {
        **{row["key"]: json.loads(row["value"]) for row in rows},
        "deliveries": [
            {
                "id": row["id"],
                **{
                    key: value
                    for key, value in json.loads(row["data"]).items()
                    if key not in {"args", "target"}
                },
            }
            for row in outcomes
        ],
    }


@router.post("/plugins/{plugin_id}/capture-review", status_code=204)
async def review_capture(
    plugin_id: str, body: CaptureReviewBody, session: SessionDep, services: ServicesDep
):
    if plugin_id not in {"email-in", "telegram"}:
        raise Problem(404, "not_found", "That plugin has no inbound capture queue.")
    host = _host(services, plugin_id, enabled=True)
    # Compare and decide atomically: a stale screen cannot skip a different source item.
    async with services.store.write() as conn:
        rows = await conn.execute_fetchall(
            "SELECT value FROM plugin_kv WHERE plugin_id=? AND key='capture_review'",
            (plugin_id,),
        )
        value = json.loads(rows[0][0]) if rows else None
        if not value or value.get("id") != body.id:
            raise Problem(
                409, "capture_review_changed", "Reload the capture queue before deciding."
            )
        value["decision"] = body.action
        await conn.execute(
            "UPDATE plugin_kv SET value=? WHERE plugin_id=? AND key='capture_review'",
            (json.dumps(value), plugin_id),
        )
    await host.enqueue(plugin_id, "poll", priority=5)
    return Response(status_code=204)


class ReplayDeliveryBody(BaseModel):
    model_config = ConfigDict(extra="forbid")
    event_id: str = Field(pattern=r"^[0-9a-f]{64}$")


@router.post("/plugins/webhooks/replay")
async def replay_delivery(body: ReplayDeliveryBody, session: SessionDep, services: ServicesDep):
    from spunto.plugins.webhooks import replay

    host = _host(services, "webhooks", enabled=True)
    try:
        sent = await replay(Ctx(host, "webhooks", operation="command:replay"), body.event_id)
    except ValueError:
        raise Problem(
            409,
            "delivery_no_longer_eligible",
            "That delivery is unavailable or its source/destination changed.",
        ) from None
    return {"replayed": sent}


@router.api_route(
    "/plugins/{plugin_id}/{path:path}",
    methods=["GET", "POST", "PUT", "PATCH", "DELETE"],
    include_in_schema=False,
)
async def dispatch(
    plugin_id: str,
    path: str,
    request: Request,
    response: Response,
    principal: PrincipalDep,
    services: ServicesDep,
):
    with _localized(request, response, services.host, plugin_id):
        host = _host(services, plugin_id, enabled=True)
        args = dict(request.query_params)
        if request.method != "GET":
            try:
                body = await request.json() if await request.body() else {}
            except ValueError:
                raise Problem(
                    422, "validation_failed", tr("Use a JSON object for plugin arguments.")
                ) from None
            if not isinstance(body, dict):
                raise Problem(
                    422, "validation_failed", tr("Use a JSON object for plugin arguments.")
                )
            args.update(body)
        _arguments(args)
        return await _call(
            host.invoke_route(plugin_id, path, args, method=request.method, principal=principal)
        )
