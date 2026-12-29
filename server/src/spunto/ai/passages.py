"""Fresh, bounded source passages and exact retrieval-evidence fingerprints."""

import hashlib
import json
import math
import re
from collections import Counter

from spunto.core.text import fold

_WORDS = re.compile(r"[^\W_]+", re.UNICODE)
_STOP = set(
    "a an and are as at be by do does for from how i in is it of on or that the this to "
    "was what when where which who why with you "
    "a al alla che chi come con da dal dalla dei del della di e gli i il in la le lo "
    "nel nella o per quale quando quanto se sono su un una uno "
    "au aux avec ce ces dans de des du elle en est et eux il je les leur lui mais ne nous "
    "pas pour que qui quoi sur une vous où pourquoi comment "
    "aber als am an auf aus bei das dass dem den der des die ein eine einer eines er es "
    "für im ist mit nicht oder sie sind und von wann warum was wie wir zu zum zur "
    "al como con cuál cuándo de del el ella ellos en es esta este la las lo los más "
    "para pero por porque qué quien se sin sobre son su sus te tu un una y yo".split()
)
_GAP = "\n[…]\n"
_CANARY_CHARS = 16


def unfenced(body, *texts):
    """Whether a note a plugin has read was pasted into text outside its fence.

    A shorter note, such as "ok", also occurs in ordinary instructions.
    """
    return len(body.strip()) >= _CANARY_CHARS and any(body in text for text in texts)


async def evidence(conn, note):
    """Read enabled extracted text in the caller's source transaction."""
    rows = await conn.execute_fetchall(
        "SELECT t.plugin_id,t.text FROM note_text t JOIN plugin p ON p.id=t.plugin_id "
        "WHERE t.note_id=? AND p.state='enabled' AND p.switch='on' ORDER BY p.position,p.id",
        (note["id"],),
    )
    parts = [note["body"], *(row["text"] for row in rows)]
    payload = [note["id"], note["body"], [(r["plugin_id"], r["text"]) for r in rows]]
    fingerprint = hashlib.sha256(
        json.dumps(payload, ensure_ascii=False, separators=(",", ":")).encode()
    ).hexdigest()
    return parts, fingerprint


def passages(parts, query, limit):
    """Rank overlapping windows, retaining original text and deterministic order."""
    text = "\n\n".join(part for part in parts if part)
    if len(text) <= limit:
        return text
    terms = set(_WORDS.findall(fold(query))) - _STOP
    # Candidate cost depends on source length, not on an arbitrarily tiny budget.
    width = 800
    # Overlap protects facts and phrases at a window boundary.
    step = width * 3 // 4
    windows = []
    frequencies = Counter()
    for start in range(0, len(text), step):
        end = min(len(text), start + width)
        words = Counter(_WORDS.findall(fold(text[start:end])))
        hits = {term: words[term] for term in terms.intersection(words)}
        frequencies.update(hits)
        windows.append((hits, start, end))
        if end == len(text):
            break
    # Downweight repeated question stems independent of the language. Preserve
    # the original order for ties and queries with no lexical overlap.
    weights = {word: 1 / (1 + math.log(count)) ** 2 for word, count in frequencies.items()}
    ranked = [
        (
            -math.fsum((4 + min(count, 3)) * weights[word] for word, count in hits.items()),
            start,
            end,
        )
        for hits, start, end in windows
    ]
    selected = []
    remaining = limit
    for _, start, end in sorted(ranked):
        if any(start < prior_end and end > prior_start for prior_start, prior_end in selected):
            continue
        available = remaining - (len(_GAP) if selected else 0)
        if available <= 0:
            break
        if end - start > available:
            # Use a smaller fresh window around the matching word, rather than
            # cutting the high-scoring evidence off the end of a window.
            matches = (
                (weights[word], -m.start())
                for m in _WORDS.finditer(text[start:end])
                if (word := fold(m[0])) in weights
            )
            focus = -max(matches, default=(0, 0))[1]
            # A matching name can land exactly at a ranking-window edge.
            # Keep its trailing evidence when the first excerpt can use it.
            boundary = end if selected else len(text)
            start += max(0, min(focus - available // 3, boundary - start - available))
            end = start + available
        selected.append((start, end))
        remaining -= end - start + (len(_GAP) if len(selected) > 1 else 0)
    return _GAP.join(text[start:end] for start, end in sorted(selected))


def source_passages(parts, query, limit, hints=()):
    """Resolve semantic hints against freshly reconstructed chunks only."""
    from spunto.ai.vectors import chunks

    if not hints:
        return passages(parts, query, limit)
    fresh = chunks(parts[0], "\n\n".join(parts[1:]))
    preferred = []
    seen = set()
    for hint in hints:
        ordinal = hint["ordinal"]
        if (
            ordinal < len(fresh)
            and ordinal not in seen
            and hashlib.sha256(fresh[ordinal].encode()).hexdigest() == hint["text_hash"]
        ):
            preferred.append(fresh[ordinal])
            seen.add(ordinal)
    if not preferred:
        return passages(parts, query, limit)
    # Semantic neighbours may tie on routine body chunks. Reserve room for a
    # lexical match anywhere in the full evidence, including extracted text.
    # Keep the strongest semantic chunk whole whenever both can fit.
    lexical_limit = min(
        limit // 2,
        max(min(256, limit // 3), limit - len(preferred[0]) - len(_GAP)),
    )
    lexical = passages(parts, query, lexical_limit) if lexical_limit else ""
    terms = set(_WORDS.findall(fold(query))) - _STOP
    if not terms.intersection(_WORDS.findall(fold(lexical))):
        lexical = ""
    selected = []
    remaining = limit - len(lexical) - (len(_GAP) if lexical else 0)
    for text in preferred:
        available = remaining - (len(_GAP) if selected else 0)
        if available <= 0:
            break
        part = passages([text], query, available)
        selected.append(part)
        remaining -= len(part) + (len(_GAP) if len(selected) > 1 else 0)
    if lexical:
        selected.append(lexical)
    return _GAP.join(selected)


def evidence_budgets(notes, total, minimum=512):
    """Allocate fresh evidence fairly, returning unused short-source capacity.

    Source order is relevance order; leftover characters prefer earlier notes.
    """
    if not notes:
        return {}
    lengths = [
        max(1, len("\n\n".join(note.get("evidence_parts", [note["body"]])))) for note in notes
    ]
    budgets = [min(length, minimum, total // len(notes)) for length in lengths]
    remaining = total - sum(budgets)
    while remaining:
        candidates = [i for i, length in enumerate(lengths) if budgets[i] < length]
        if not candidates:
            break
        share = max(1, remaining // len(candidates))
        for i in candidates:
            added = min(share, lengths[i] - budgets[i], remaining)
            budgets[i] += added
            remaining -= added
    return {note["id"]: budget for note, budget in zip(notes, budgets, strict=True)}
