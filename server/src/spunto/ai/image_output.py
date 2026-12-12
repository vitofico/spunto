"""Bound the provider response and inspect still-image containers before preview."""

import asyncio
import base64
import json
import struct
import zlib

import httpx

from spunto.ai.errors import AIError
from spunto.ai.quota import used

MAX_IMAGE_BYTES = 10_000_000
# Limit a rendered RGBA preview to 64 MiB even for very compact images.
_MAX_PIXELS = 4096 * 4096


def _dimensions(width: int, height: int) -> None:
    if not 0 < width * height <= _MAX_PIXELS:
        raise ValueError


def _png(data: bytes) -> None:
    if data[8:16] != b"\x00\x00\x00\rIHDR":
        raise ValueError
    _dimensions(*struct.unpack_from(">II", data, 16))
    offset, pixels = 8, 0
    view = memoryview(data)
    while offset + 12 <= len(data):
        size, kind = struct.unpack_from(">I4s", data, offset)
        end = offset + 8 + size
        if end + 4 > len(data) or kind == b"acTL" or (kind == b"IHDR" and offset != 8):
            raise ValueError
        if zlib.crc32(view[offset + 4 : end]) != struct.unpack_from(">I", data, end)[0]:
            raise ValueError
        offset = end + 4
        if kind == b"IDAT":
            pixels += size
        if kind == b"IEND":
            if pixels and size == 0 and offset == len(data):
                return
            break
    raise ValueError


def _jpeg(data: bytes) -> None:
    if not data.endswith(b"\xff\xd9"):
        raise ValueError
    # Skip metadata by segment length, never by searching its contents for a frame marker.
    offset, frame = 2, False
    while offset + 4 < len(data) and data[offset] == 0xFF:
        offset += 1
        if data[offset] == 0xFF:
            continue
        marker, size = struct.unpack_from(">BH", data, offset)
        offset += 1
        if size < 2 or offset + size >= len(data) - 2:
            break
        if marker in (0xC0, 0xC1, 0xC2):
            if size < 11 or size != 8 + 3 * data[offset + 7]:
                break
            height, width = struct.unpack_from(">HH", data, offset + 3)
            _dimensions(width, height)
            frame = True
        if marker == 0xDA:
            if frame and size >= 8 and size == 6 + 2 * data[offset + 2]:
                return
            break
        offset += size
    raise ValueError


def _webp(data: bytes) -> None:
    if struct.unpack_from("<I", data, 4)[0] + 8 != len(data):
        raise ValueError
    offset, frame = 12, False
    while offset + 8 <= len(data):
        kind, size = struct.unpack_from("<4sI", data, offset)
        offset += 8
        if offset + size > len(data) or kind in (b"ANIM", b"ANMF"):
            raise ValueError
        if kind == b"VP8X":
            if size != 10 or data[offset] & 2:
                raise ValueError
            _dimensions(
                1 + int.from_bytes(data[offset + 4 : offset + 7], "little"),
                1 + int.from_bytes(data[offset + 7 : offset + 10], "little"),
            )
        elif kind in (b"VP8 ", b"VP8L"):
            if frame:
                raise ValueError
            frame = True
            if kind == b"VP8L":
                if size <= 5 or data[offset] != 0x2F:
                    raise ValueError
                bits = struct.unpack_from("<I", data, offset + 1)[0]
                _dimensions(1 + (bits & 0x3FFF), 1 + ((bits >> 14) & 0x3FFF))
            else:
                if size <= 10 or data[offset + 3 : offset + 6] != b"\x9d\x01\x2a":
                    raise ValueError
                width, height = struct.unpack_from("<HH", data, offset + 6)
                _dimensions(width & 0x3FFF, height & 0x3FFF)
        offset += size + (size & 1)
    if not frame or offset != len(data):
        raise ValueError


def _decode(body: bytearray, limit: int) -> tuple[bytes, str]:
    result = json.loads(body.decode("utf-8"))
    if not isinstance(result, dict):
        raise ValueError
    report = result.get("usage")
    if isinstance(report, dict):
        used(report.get("input_tokens"), report.get("output_tokens"))
    items = result.get("data")
    if not isinstance(items, list) or len(items) != 1 or not isinstance(items[0], dict):
        raise ValueError
    encoded = items[0].get("b64_json")
    if not isinstance(encoded, str) or items[0].get("url") is not None:
        raise ValueError
    data = base64.b64decode(encoded, validate=True)
    if len(data) > limit:
        raise ValueError
    if data.startswith(b"\x89PNG\r\n\x1a\n"):
        _png(data)
        return data, "image/png"
    if data.startswith(b"\xff\xd8\xff"):
        _jpeg(data)
        return data, "image/jpeg"
    if data.startswith(b"RIFF") and data[8:12] == b"WEBP":
        _webp(data)
        return data, "image/webp"
    raise ValueError


async def read_image(response: httpx.Response, limit: int) -> tuple[bytes, str]:
    # Enough for padded base64 plus bounded JSON metadata, including a revised prompt.
    maximum = 4 * ((limit + 2) // 3) + 128 * 1024
    try:
        # We requested identity. Avoid inflating a compressed response before enforcing the cap.
        if response.headers.get("content-encoding", "identity").lower() != "identity":
            raise ValueError
        length = response.headers.get("content-length")
        if length is not None and (not length.isdecimal() or int(length) > maximum):
            raise ValueError
        body = bytearray()
        async for chunk in response.aiter_bytes():
            if len(body) + len(chunk) > maximum:
                raise ValueError
            body.extend(chunk)
        return await asyncio.to_thread(_decode, body, limit)
    except ValueError, RecursionError, struct.error:
        raise AIError("validation", "ai_image_invalid") from None
