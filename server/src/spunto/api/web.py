"""Read-only SPA hosting with safe theme attributes before the first paint."""

import asyncio
import gzip
import json
import re
from functools import lru_cache
from pathlib import Path
from urllib.parse import unquote

from fastapi import APIRouter, Request
from fastapi.responses import FileResponse, HTMLResponse, Response

from spunto.api.deps import ServicesDep, accepts_gzip
from spunto.api.errors import Problem
from spunto.host.themes import DEFAULT_THEME, canonical_theme_id, theme_ids

router = APIRouter(include_in_schema=False)
SUFFIXES = {
    ".js",
    ".css",
    ".woff2",
    ".svg",
    ".ico",
    ".png",
    ".jpg",
    ".jpeg",
    ".webp",
    ".gif",
    ".txt",
    ".json",
}
# Fonts and photographs are already compressed.
COMPRESSIBLE = {".js", ".css", ".svg", ".txt", ".json"}


@lru_cache(maxsize=256)
def _gzipped(target: Path, modified: int, size: int) -> bytes:
    """Compress a built file once; a replaced file has another time or size."""
    return gzip.compress(target.read_bytes(), mtime=0)


def _asset(target: Path, headers: dict, *, compress: bool) -> Response:
    stat = target.stat()
    plain = FileResponse(target, headers=headers, stat_result=stat)
    if not compress or stat.st_size < 1024:
        return plain
    # The two encodings are different bytes, so they need different strong validators.
    return Response(
        _gzipped(target, stat.st_mtime_ns, stat.st_size),
        media_type=plain.media_type,
        headers={
            **headers,
            "Content-Encoding": "gzip",
            "ETag": plain.headers["etag"][:-1] + '-gzip"',
            "Last-Modified": plain.headers["last-modified"],
        },
    )


async def attributes(services, request):
    theme = DEFAULT_THEME
    accent = None
    # Public hosted routes have no workspace context, even with a session cookie.
    # Preferences and operator packs hydrate through the authenticated client API.
    public_hosted = (
        services.hosted is not None and getattr(services.store, "_context", None) is None
    )
    registry = None if public_hosted else services.host.themes
    if registry is not None:
        async with services.store.read() as conn:
            rows = await conn.execute_fetchall(
                "SELECT key,value FROM setting WHERE key IN ('theme','theme_accent')"
            )
            for row in rows:
                try:
                    chosen = json.loads(row["value"])
                    if row["key"] == "theme":
                        chosen = canonical_theme_id(chosen)
                    if row["key"] == "theme" and registry.available(chosen):
                        theme = chosen
                    elif row["key"] == "theme_accent" and isinstance(chosen, str):
                        accent = chosen
                except ValueError, TypeError:
                    pass
    cookie = {}
    raw = request.cookies.get("theme", "")
    if len(raw) <= 1024:
        try:
            parsed = json.loads(unquote(raw))
            if isinstance(parsed, dict):
                cookie = parsed
        except ValueError, TypeError:
            pass
    value = canonical_theme_id(cookie.get("theme"))
    available = (
        registry.available(value) if registry else isinstance(value, str) and value in theme_ids()
    )
    if available:
        if value != theme:
            accent = None
        theme = value
    if "accent" in cookie:
        accent = cookie["accent"]
    if registry is None or not isinstance(accent, str) or not registry.valid_accent(theme, accent):
        accent = None
    mode = cookie.get("mode")
    reading = cookie.get("reading")
    size = cookie.get("size")
    return dict(
        theme=theme,
        **({"accent": accent} if accent is not None else {}),
        mode=mode if mode in ("system", "light", "dark") else "system",
        reading=reading if reading in ("serif", "sans") else "serif",
        size=size if size in ("s", "m", "l") else "m",
    )


@router.api_route(
    "/{path:path}", methods=["GET", "HEAD", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"]
)
async def spa(path: str, request: Request, services: ServicesDep):
    if (
        request.method not in ("GET", "HEAD")
        or path.startswith(("api/", "a/"))
        or path in ("api", "a", "mcp", "healthz", "readyz")
    ):
        raise Problem(404, "not_found", "That endpoint is unavailable.")
    if path == "index.html":
        path = ""
    root = services.settings.web_dir.resolve()
    target = (root / path).resolve()
    if not target.is_relative_to(root) or any(part.startswith(".") for part in Path(path).parts):
        raise Problem(404, "not_found", "That file is unavailable.")
    if path and await asyncio.to_thread(target.is_file):
        if target.suffix not in SUFFIXES:
            raise Problem(404, "not_found", "That file is unavailable.")
        # Vite puts its hashed output in assets/; the fonts carry a digest in their name.
        hashed = path.startswith("assets/") or re.search(r"\.[0-9a-f]{12}\.\w+$", path)
        headers = {
            "Cache-Control": "public, max-age=31536000, immutable"
            if hashed
            else "public, max-age=3600"
        }
        if target.suffix not in COMPRESSIBLE:
            return FileResponse(target, headers=headers)
        headers["Vary"] = "Accept-Encoding"
        # Byte ranges address the plain file.
        compress = accepts_gzip(request) and "range" not in request.headers
        return await asyncio.to_thread(_asset, target, headers, compress=compress)
    if Path(path).suffix or path.startswith(("assets/", "fonts/")):
        raise Problem(404, "not_found", "That file is unavailable.")
    index = root / "index.html"
    if not await asyncio.to_thread(index.is_file):
        raise Problem(404, "web_not_built", "Build the local web client before opening this page.")
    html = await asyncio.to_thread(index.read_text)
    attrs = await attributes(services, request)
    opening = (
        '<html lang="en" ' + " ".join(f'data-{key}="{value}"' for key, value in attrs.items()) + ">"
    )
    html = re.sub(r"<html\b[^>]*>", opening, html, count=1, flags=re.IGNORECASE)
    if attrs["theme"] not in theme_ids():
        stylesheet = "/api/v1/themes/" + attrs["theme"] + ".css"
        if attrs.get("accent"):
            stylesheet += "?accent=" + attrs["accent"]
        html = re.sub(
            r"</head>",
            f'<link rel="stylesheet" href="{stylesheet}"></head>',
            html,
            count=1,
            flags=re.IGNORECASE,
        )
    return HTMLResponse(html, headers={"Cache-Control": "no-store", "Vary": "Cookie"})
