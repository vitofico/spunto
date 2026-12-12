"""Shared input limits and pure link selection for note tools and bundled commands."""

import re

from spunto.net.fetch import FetchError, parse_fetch_url

IMAGE_MIMES = {"image/png", "image/jpeg", "image/webp", "image/gif"}
AUDIO_MIMES = {"audio/ogg", "audio/opus", "audio/wav", "audio/x-wav"}
MIN_TITLE_WORDS = 300
MIN_LABEL_WORDS = 3
MAX_SINGLE = 20_000


def source_url(note):
    value = note.get("source", {}).get("url")
    if not value:
        found = re.search(r"https?://[^\s<>\]\)]+", note["body"])
        value = found[0] if found else None
    if value and len(value) <= 2048:
        try:
            parse_fetch_url(value)
        except FetchError:
            return None
        else:
            return value
    return None
