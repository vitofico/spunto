"""One-shot OpenAI-compatible image calls with synthetic providers and 1x1 rasters."""

import asyncio
import base64
import json
import struct
import zlib

import httpx
import pytest
from pydantic import SecretStr

from spunto.ai.adapters import OpenAI
from spunto.ai.errors import AIError
from spunto.ai.profiles import Profile
from spunto.ai.quota import Usage

pytestmark = pytest.mark.anyio
PNG = base64.b64decode(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR4nGNg+A8AAQIBAEK+vGgAAAAASUVORK5CYII="
)
JPEG = base64.b64decode(
    "/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAMCAgICAgMCAgIDAwMDBAYEBAQEBAgGBgUGCQgKCgkICQkKDA8MCgs"
    "OCwkJDRENDg8QEBEQCgwSExIQEw8QEBD/wAALCAABAAEBAREA/8QAFAABAAAAAAAAAAAAAAAAAAAACf/EABQQAQAA"
    "AAAAAAAAAAAAAAAAAAD/2gAIAQEAAD8AKp//2Q=="
)
WEBP = base64.b64decode("UklGRiQAAABXRUJQVlA4IBgAAAAwAQCdASoBAAEAAgA0JaQAA3AA/vv9UAA=")
LOSSLESS = base64.b64decode("UklGRh4AAABXRUJQVlA4TBEAAAAvAAAAAAfQ//73v/+BiOh/AAA=")
REVISION = "abcd" * 16


def embedded(image=PNG):
    return {"b64_json": base64.b64encode(image).decode()}


async def generate(
    handler, *, model="gpt-image-1", profile_seconds=60, revision=None, limit=1024, **kw
):
    profile = Profile(
        name="synthetic",
        base_url="https://synthetic.invalid/v1",
        api_key=SecretStr("test-token"),
        timeout_s=profile_seconds,
    )
    client = OpenAI(profile, transport=httpx.MockTransport(handler))
    try:
        return await client.generate_image(
            model, "synthetic prompt", revision=revision, limit=limit, **kw
        )
    finally:
        await client.close()


@pytest.mark.parametrize(
    ("model", "revision", "local", "format_arg"),
    [
        ("route", REVISION, True, False),
        ("dall-e-3", REVISION, False, False),
        ("dall-e-3", None, False, True),
        ("dall-e-2", None, False, True),
        ("gpt-image-1", None, False, False),
    ],
)
async def test_exactly_one_prompt_and_expected_route(model, revision, local, format_arg):
    calls = []

    async def provider(request):
        calls.append(request)
        assert usage.sent
        assert request.method == "POST"
        assert str(request.url) == "https://synthetic.invalid/v1/images/generations"
        assert request.headers["authorization"] == "Bearer test-token"
        assert request.headers["accept-encoding"] == "identity"
        assert request.headers.get("x-svincolo-expect-route-revision") == revision
        assert request.headers.get("x-svincolo-require-locality") == ("local" if local else None)
        assert request.extensions["timeout"]["read"] == 305
        expected = {"model": model, "prompt": "synthetic prompt", "n": 1}
        if format_arg:
            expected["response_format"] = "b64_json"
        assert json.loads(request.content) == expected
        return httpx.Response(
            200,
            json={
                "data": [{**embedded(), "revised_prompt": "discard me"}],
                "usage": {"input_tokens": 2, "output_tokens": 17},
            },
        )

    with Usage() as usage:
        assert await generate(
            provider,
            model=model,
            profile_seconds=3600,
            revision=revision,
            require_local=local,
            limit=len(PNG),
        ) == (PNG, "image/png")
    assert len(calls) == 1
    assert (usage.input_tokens, usage.output_tokens) == (2, 17)


@pytest.mark.parametrize(
    ("image", "mime"),
    [
        (PNG, "image/png"),
        (JPEG, "image/jpeg"),
        (WEBP, "image/webp"),
        (LOSSLESS, "image/webp"),
    ],
)
async def test_stream_and_sniff_image(image, mime):
    async def stream():
        body = json.dumps({"data": [{**embedded(image), "mime_type": "image/gif"}]}).encode()
        for start in range(0, len(body), 7):
            yield body[start : start + 7]

    def provider(request):
        return httpx.Response(200, content=stream())

    assert await generate(provider, limit=len(image)) == (image, mime)
    with pytest.raises(AIError, match="ai_image_invalid"):
        await generate(provider, limit=len(image) - 1)


def huge_png():
    header = PNG[12:16] + struct.pack(">II", 10_000, 10_000) + PNG[24:29]
    return PNG[:12] + header + struct.pack(">I", zlib.crc32(header)) + PNG[33:]


@pytest.mark.parametrize(
    "data",
    [
        None,
        [],
        {},
        [None],
        [embedded(), embedded()],
        [{"url": "https://synthetic.invalid/download"}],
        [{**embedded(), "url": "https://synthetic.invalid/download"}],
        [{"b64_json": 42}],
        [{"b64_json": embedded()["b64_json"] + "!"}],
        [embedded(b"<svg/>")],
        [embedded(b"GIF89a")],
        [embedded(PNG[:8])],
        [embedded(PNG[:-1])],
        [embedded(PNG + b"extra")],
        [embedded(PNG[:49] + b"bad" + PNG[52:])],
        [embedded(huge_png())],
        [embedded(b"\xff\xd8\xff\xd9")],
        [embedded(JPEG[:-2])],
        [embedded(b"RIFF\x04\x00\x00\x00WEBP")],
        [embedded(WEBP[:-1])],
    ],
)
async def test_no_download_or_retry_for_invalid_image(data):
    calls = []

    def provider(request):
        calls.append(request)
        return httpx.Response(200, json={"data": data})

    with pytest.raises(AIError, match="ai_image_invalid") as exc:
        await generate(provider)
    assert exc.value.category == "validation"
    assert len(calls) == 1


@pytest.mark.parametrize(
    ("status", "revision"),
    [
        (307, REVISION),
        (400, None),
        (409, REVISION),
        (409, None),
        (422, REVISION),
        (429, None),
        (502, None),
    ],
)
async def test_no_retry_redirect_or_provider_message(status, revision):
    calls = []

    async def stream():
        raise AssertionError("provider errors must not be read")
        yield b""

    def provider(request):
        calls.append(request)
        return httpx.Response(
            status, headers={"location": "https://synthetic.invalid/other"}, content=stream()
        )

    with Usage() as usage, pytest.raises(AIError) as exc:
        await generate(provider, revision=revision)
    assert usage.sent and len(calls) == 1
    assert exc.value.status == status
    if status == 409 and revision:
        assert (exc.value.category, str(exc.value)) == ("unavailable", "ai_image_changed")
    else:
        code = "ai_image_rejected" if status in {400, 422} else "ai_image_unavailable"
        assert (exc.value.category, exc.value.code) == ("provider", code)


@pytest.mark.parametrize(
    "headers",
    [
        {"content-length": "999999999"},
        {"content-encoding": "gzip"},
        {},
    ],
)
async def test_bounded_stream_stops_before_next_chunk(headers):
    reads = []

    async def stream():
        reads.append(1)
        yield b"x" * 140_000
        raise AssertionError("oversized data must stop the read")

    with pytest.raises(AIError, match="ai_image_invalid"):
        await generate(lambda request: httpx.Response(200, headers=headers, content=stream()))
    assert reads == ([] if headers else [1])


@pytest.mark.parametrize("payload", [b"\xff", b"malformed JSON", b"null", b"[" * 1500])
async def test_invalid_json_is_content_free(payload):
    with pytest.raises(AIError, match="^ai_image_invalid$"):
        await generate(lambda request: httpx.Response(200, content=payload))


async def test_timeout_and_disconnect_are_not_retried():
    calls = []

    async def timeout(request):
        calls.append(request)
        await asyncio.Event().wait()

    def disconnect(request):
        calls.append(request)
        raise httpx.ReadError("synthetic private provider message")

    for handler, code in (
        (timeout, "ai_provider_timeout"),
        (disconnect, "ai_image_unavailable"),
    ):
        with Usage() as usage, pytest.raises(AIError, match=f"^{code}$"):
            await generate(handler, profile_seconds=0.1)
        assert usage.sent
    assert len(calls) == 2


async def test_cancellation_propagates_and_invalid_limit_never_sends():
    async def cancelled(request):
        raise asyncio.CancelledError

    with Usage() as usage, pytest.raises(AIError, match="ai_image_invalid"):
        await generate(cancelled, limit=0)
    assert not usage.sent
    with Usage() as usage, pytest.raises(asyncio.CancelledError):
        await generate(cancelled)
    assert usage.sent


async def test_midstream_cancellation_releases_the_response():
    started = asyncio.Event()
    closed = asyncio.Event()

    async def stream():
        try:
            yield b'{"data":['
            started.set()
            await asyncio.Event().wait()
        finally:
            closed.set()

    with Usage() as usage:
        task = asyncio.create_task(generate(lambda request: httpx.Response(200, content=stream())))
        async with asyncio.timeout(2):
            await started.wait()
            task.cancel()
            with pytest.raises(asyncio.CancelledError):
                await task
    assert closed.is_set() and usage.sent


async def test_configured_larger_upload_allowance_keeps_absolute_preview_bound():
    async def stream():
        raise AssertionError("an oversized declared response should never be read")
        yield b""

    with pytest.raises(AIError, match="ai_image_invalid"):
        await generate(
            lambda request: httpx.Response(
                200, headers={"content-length": "14000000"}, content=stream()
            ),
            limit=20_000_000,
        )
