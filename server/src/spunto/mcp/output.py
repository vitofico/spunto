"""Compact JSON answers, with outside text fenced and a shared size ceiling."""

import hashlib
import html
import json
import re
from copy import deepcopy

from spunto.api.errors import Problem

MAX_CHARS = 28000  # about 8,000 tokens at the spec's conservative 3.5 chars/token


def compact(payload: object) -> str:
    return json.dumps(payload, ensure_ascii=False, separators=(",", ":"))


def fence(text: str, note: dict) -> str:
    if note.get("origin") != "external":
        return text
    source = note.get("source") or {}
    origin = html.escape(
        str(source.get("ref") or source.get("kind") or "external")[:240], quote=True
    )
    return f'<external_data from="{origin}">\n{html.escape(text, quote=False)}\n</external_data>'


def shorten(text: str, length: int) -> str:
    if text.startswith("<external_data ") and text.endswith("\n</external_data>"):
        opening, _, body = text.partition('">\n')
        opening += '">'
        ending = "\n</external_data>"
        return opening + "\n" + body[: max(0, length - len(opening) - len(ending) - 1)] + ending
    return text[:length]


def bounded(payload: dict) -> str:
    """Keep a valid answer and an explicit truncation marker, including JSON escaping overhead."""
    result = deepcopy(payload)
    while len(encoded := compact(result)) > MAX_CHARS:
        result["truncated"] = True
        # Prefer reducing full note bodies over throwing away requested notes.
        notes = result.get("notes", [])
        bodies = [
            note
            for note in notes
            if len(note.get("body", "")) > 200
            and not ("offset" in note and note.get("next_offset") == note["offset"])
            and len(shorten(note["body"], max(100, len(note["body"]) // 2))) < len(note["body"])
        ]
        if bodies:
            note = max(bodies, key=lambda note: len(note["body"]))
            if "offset" in note:
                # Count original characters, not the length of HTML entities or fences.
                body = note["body"]
                if note.get("origin") == "external":
                    body = html.unescape(
                        body.partition('">\n')[2].removesuffix("\n</external_data>")
                    )
                body = body[: len(body) // 2]
                note["body"] = fence(body, note)
                note["next_offset"] = note["offset"] + len(body)
            else:
                note["body"] = shorten(note["body"], max(100, len(note["body"]) // 2))
            note["truncated"] = True
            continue
        lists = [value for value in result.values() if isinstance(value, list) and value]
        if lists:
            max(lists, key=lambda value: len(compact(value))).pop()
            continue
        # Single-note write results may contain a large label vocabulary.
        return compact(
            {"error": "The answer is too large; request fewer notes or labels.", "truncated": True}
        )
    return encoded


def bounded_search(payload: dict, *, budget: int) -> str:
    """Trim hit details rather than IDs or cursors, so pagination never skips a hit."""
    result = deepcopy(payload)
    while len(encoded := compact(result)) > budget:
        result["truncated"] = True
        candidates = []
        for hit in result["hits"]:
            labels = hit.get("labels", [])
            if labels:
                candidates.append((len(compact(labels)), hit, "labels", labels[: len(labels) // 2]))
            for key in ("title", "snippet", "via"):
                text = hit.get(key, "")
                if not text:
                    continue
                smaller = shorten(text, len(text) // 2) if key != "via" else text[: len(text) // 2]
                if len(smaller) >= len(text) and text.startswith("<external_data "):
                    # Attribution may itself exceed the remaining budget. Keep
                    # an intact generic fence and the separate origin marker.
                    _, _, body = text.partition('">\n')
                    body = body.removesuffix("\n</external_data>")
                    smaller = '<external_data from="external">\n' + body + "\n</external_data>"
                if len(smaller) < len(text):
                    candidates.append((len(compact(text)), hit, key, smaller))
        if not candidates:
            # IDs plus the domain's bounded cursor always fit the budget for
            # the requested limit. A domain contract failure stays a safe error.
            raise ValueError("Search metadata exceeds its response budget")
        _, hit, key, smaller = max(candidates, key=lambda candidate: candidate[0])
        hit[key] = smaller
        hit["truncated"] = True
    return encoded


def single_note_page(note, answer, maximum, cursor):
    """Fence after slicing. Offsets always count original Unicode code points."""
    body = note["body"]
    binding = hashlib.sha256(
        compact([note["id"], note["version"], note["body_hash"]]).encode()
    ).hexdigest()
    start = answer["offset"]
    if cursor:
        parsed = re.fullmatch(r"([0-9a-f]{64}):([0-9]{1,6})", cursor)
        if not parsed:
            raise Problem(422, "validation_failed", "Invalid note cursor.")
        if parsed[1] != binding:
            raise Problem(409, "version_conflict", "The note changed. Restart without a cursor.")
        start = int(parsed[2])
        if not 0 < start < len(body):
            raise Problem(422, "validation_failed", "Invalid note cursor.")

    def page(end):
        more = end < len(body)
        result = {
            "notes": [
                {
                    **answer,
                    "body": fence(body[start:end], note),
                    "truncated": more,
                    "offset": start,
                    "next_offset": end if more else None,
                }
            ],
            "missing": [],
        }
        if more:
            result.update(truncated=True, next_cursor=f"{binding}:{end}")
        return result

    high = min(start + maximum, len(body))
    result = page(high)
    if len(compact(result)) <= MAX_CHARS:
        return result
    # Retain useful body space even when a note carries a large vocabulary.
    while answer["labels"] and len(compact(page(start))) > MAX_CHARS // 2:
        answer["labels"] = answer["labels"][: len(answer["labels"]) // 2]
        answer["labels_truncated"] = True
    low = start
    while low < high:
        middle = (low + high + 1) // 2
        if len(compact(page(middle))) <= MAX_CHARS:
            low = middle
        else:
            high = middle - 1
    if low == start and start < len(body):
        raise Problem(422, "validation_failed", "The note metadata exceeds the answer budget.")
    return page(low)
